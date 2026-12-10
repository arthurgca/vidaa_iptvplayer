# Auditoria Técnica Profunda & Plano de Execução — VIDAA IPTV Player

> **Decisões Arquiteturais Definidas (Escopo Fechado para Execução):**
> * **1. Customização e Categorias na Home:** **MANTER E OTIMIZAR** (preservar `HomeSettings.tsx` e os trilhos de categorias na Home; unificar o carregamento padrão no `MovieIndex`, adicionar cache de categorias VOD/Séries no cliente e corrigir layout para Chromium 69).
> * **2. Modo Demo em Produção (`demoMode` / `server/demo.ts`):** **REMOVER** do código de produção (manter fixtures apenas em `tests/`).
> * **3. Servidor HTTP (Opção 3B Definida — Manter `express`):** **MANTER `express@^5.1.0`**, movendo `preact` e `hls.js` para `devDependencies`, corrigindo o bug de `Cache-Control` nos estáticos e adicionando middleware próprio enxuto (~20 linhas) de compressão `gzip` com `node:zlib` (sem instalar pacotes extras).
> * **4. Entrega de Mídia (Opção 4B Definida — Proxy Pass-Through Total no Node):** **`/api/play` fará proxy pass-through completo** de streams Live/VOD e manifestos/segmentos HLS pelo servidor Node na LAN (ocultando 100% das credenciais Xtream da TV e eliminando falhas de CORS no `hls.js` e Mixed Content).

---

## Sumário Executivo (Baseline Medido vs Metas)

Todas as métricas abaixo foram medidas diretamente nos artefatos compilados (`npm run build`), na árvore de dependências (`npm ls --omit=dev --all`) e em benchmarks executados sobre `build-server/` com `node --expose-gc` simulando escala real de provedores IPTV (**15.000 canais Live**, **50.000 filmes VOD** e **42,88 MB de XMLTV / 192.000 programas**).

| Dimensão | Medição Atual (Baseline) | Problema Estrutural Detectado | Meta Pós-Refatoração |
| :--- | :--- | :--- | :--- |
| **App Shell (`dist/`)** | `177,07 KB` JS (`54,50 KB` gz) + `44,89 KB` CSS (`8,76 KB` gz) | Ambos os dicionários `src/i18n/en.ts` + `src/i18n/pt.ts` (`36,9 KB`) embutidos eagerly; CSS com regras mortas/duplicadas | **< `140 KB` JS (`< 42 KB` gz)** + **`< 36 KB` CSS (`< 7,2 KB` gz)** |
| **Chunk `hls.js` (Lazy)** | `605,06 KB` raw (`186,36 KB` gz) | Servido **sem compressão gzip** e com `Cache-Control: no-store` por bug de ordem de middleware | **`186 KB` over-the-wire** (`gzip` + `immutable` cache) |
| **Dependências de Produção** | `express` + `hls.js` + `preact` em `dependencies` (`69` pacotes) | `hls.js` e `preact` instalados à toa no `/app/node_modules` do container Node | Apenas `express` em `dependencies` (`preact` e `hls.js` em `devDependencies`) |
| **Escala EPG (`42,9 MB` XMLTV)** | **`996 ms` bloqueio síncrono** (`851 ms` parse + `145 ms` stringify) e **`379,1 MB` RSS** | String monolítica em RAM, zero suporte a `.xml.gz` (retorna `0` canais silenciosamente) e busca $O(N)$ em 192k programas | Suporte nativo a `.xml.gz`, bloqueio máx. **< `40 ms`**, RSS **< `180 MB`**, lookup **< `0,1 ms`** |
| **Lookup Guia EPG (6 canais)** | **`39,98 ms` CPU síncrona** por página (`10,47 ms`/canal fuzzy) | `server/epg/matcher.ts` roda 3 regexes em 4.000 canais por chamada + `.filter()` linear em 192k itens | **< `0,5 ms`** por página via `Map` pré-indexado |
| **Compatibilidade VIDAA (`chrome69`)** | **`43` regras `flex` + `gap`** e `aspect-ratio` no CSS final | Chromium 69 **não suporta `gap` em Flexbox** (Chrome 84+) nem `aspect-ratio` (Chrome 88+) | **`0` propriedades incompatíveis** com Chromium 69 |
| **Superfície de Código & API** | `4.375` linhas client (`45` arqs), `1.261` linhas server (`18` arqs), **`35` rotas** | Rotas legadas mortas, `vod()` sem índice, `demoMode` espalhado em produção | **`~28` rotas**, zero rotas duplicadas e zero código demo em produção |

---

## 1. Build, Bundle, Express (`3B`) e Self-Containment

### Achados & Especificação de Correção
1. **Mover `preact` e `hls.js` para `devDependencies` (`package.json:16-20`, `Dockerfile:12`):**
   * Hoje `preact` e `hls.js` estão em `dependencies`, sendo reinstalados à toa no estágio 2 do `Dockerfile` (`npm ci --omit=dev`) mesmo já estando empacotados em `dist/`. Apenas `express` deve permanecer em `dependencies`.
2. **Corrigir Bug de Cache Estático no Express (`server/index.ts:25-30` e `257`):**
   * O middleware global na linha 28 aplica `res.setHeader('Cache-Control', 'no-store')` em **todas** as requisições antes de `express.static(root, { maxAge: '1h' })`. Como o módulo interno `send` do Express verifica `if (!res.getHeader('Cache-Control'))`, o `maxAge` nunca é enviado e a TV rebaixa `827 KB` de JS/CSS a cada boot.
   * **Correção:** aplicar `Cache-Control: no-store` **somente** nas rotas `/api/*`, `/health` e no fallback HTML (`index.html`), e configurar `express.static` em `/assets` com `{ maxAge: '365d', immutable: true }`.
3. **Middleware `gzip` Nativo com `node:zlib` no Express (Sem Pacotes Extras):**
   * Hoje `GET /api/xtream/live/catalog` (15.000 canais) envia **`2,33 MB` de JSON descomprimido** pela Wi-Fi da TV em vez de **`220,6 KB` com gzip** (10,8× maior), e `hls-*.js` envia `605 KB` em vez de `186 KB`.
   * **Correção:** adicionar um middleware enxuto (~20 linhas usando `zlib.gzip` / `zlib.createGzip` da stdlib do Node quando `req.headers['accept-encoding']` inclui `gzip`) para comprimir respostas JSON (`> 1 KB`) e assets estáticos `.js`/`.css`/`.html` — **excluindo explicitamente `/api/play/*`** (nunca comprimir streams de vídeo/áudio!).
   * *Nota sobre `hls.light.mjs`:* verificamos `hls.js/dist/hls.light.mjs` (`116,6 KB` gz), porém ela define `audioTrackController: undefined` e `subtitleTrackController: undefined`, o que quebraria a seleção de faixas de áudio/legenda em `src/player/PlayerOptions.tsx`. Manter o `hls.js` completo em chunk *lazy* com `gzip` + cache imutável.
4. **Hardening LAN / CSP e Remoção do `demoMode`:**
   * Adicionar cabeçalho `Content-Security-Policy`: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src * data:; media-src 'self' blob:; connect-src 'self'`. (Graças à Opção **4B**, `media-src` e `connect-src` do player ficam restritos a `'self'` + `blob:`, aumentando drasticamente o isolamento!).
   * Remover `server/demo.ts` (`5,0 KB`), `DEMO_MODE` / `demoMode` de `server/config.ts`, `server/configValidation.ts`, `server/index.ts`, `server/epg/service.ts` e `src/screens/Settings.tsx`, movendo mocks necessários apenas para `tests/`.

---

## 2. Pipeline de Mídia, Zapping e Proxy Pass-Through (`4B`)

### Achados Críticos & Especificação de Correção
1. **[P0] Configurar `Formato Ao Vivo = HLS` quebra a reprodução Live em browsers sem HLS nativo (`server/xtream/normalizer.ts:24`, `src/player/Player.tsx:167-168`, `server/xtream/client.ts:31`):**
   * Provedores Xtream não enviam `container_extension` em `get_live_streams`; `normalizeChannels` preenche `extension: 'ts'`.
   * Ao abrir o canal, `Player.tsx` monta `url = api.playUrl('live', id, 'ts')` (`/api/play/live/123?ext=ts`) e calcula `isHls = active.extension === 'm3u8' || url.includes('ext=m3u8')` → **`false`**, pulando o `hls.js` e atribuindo a URL direto em `video.src`.
   * No servidor, `streamUrl()` vê `preferredLiveFormat === 'hls'`, ignora `ext=ts` e entrega `.m3u8` para `<video src>` sem `hls.js` → `MEDIA_ERR_SRC_NOT_SUPPORTED` (`code === 4`) → erro fatal imediato.
   * **Correção:** não chumbar `'ts'` artificialmente em `normalizeChannels` quando `container_extension` vier vazio; incluir `preferredLiveFormat` em `/api/status` (e atualizá-lo ao salvar Settings) para que `Player.tsx` saiba determinísticamente quando a sessão Live usará `m3u8` (`hls.js`) vs `ts` (`<video src>`).
2. **[P0] Vazamento de socket HTTP e trava de decoder de hardware no teardown do `<video>` (`src/player/Player.tsx:166` e `257`):**
   * Tanto em `start()` quanto no `cleanup` ao sair do Player, o código chama `hls.current?.destroy()`, mas **nunca limpa o `<video>` nativo** (`element.pause(); element.removeAttribute('src'); element.load();`).
   * Em streams `.ts` / `.mp4` / `.mkv`, sair do Player mantém a conexão HTTP contínua e o decoder de hardware ocupados até o GC rodar — causando sobra de áudio após `Back`, bloqueio do decoder no próximo canal e mantendo a sessão presa no painel Xtream.
   * **Correção:** criar helper `resetVideoElement(element)` chamado após `hls.current?.destroy()` tanto em `start()` quanto no unmount de `<Player>`.
3. **[P0 — Crítico para Opção 4B] Especificação do Proxy Pass-Through Total (`/api/play`):**
   Substituir o `res.redirect(302, ...)` em `server/index.ts:242-254` por streaming pass-through direto no Node obedecendo 4 invariantes obrigatórios de IPTV:
   * **Invariante A — Aborto Imediato de Upstream no Zapping (Proteção de `max_connections = 1`):** Contas Xtream geralmente permitem apenas **1 conexão simultânea**. Ao receber `req.on('close')` ou `res.on('close')` da TV, o servidor Node deve abortar imediatamente o `AbortController` do `fetch` upstream e destruir o stream de leitura (`body?.cancel()` / `stream.destroy()`), liberando o slot no provedor em milissegundos antes do próximo canal abrir.
   * **Invariante B — Suporte a `Range` / `206 Partial Content` para Seek e Resume em VOD/Séries:** Repassar o cabeçalho `Range` enviado pelo `<video>` da TV para o provedor Xtream (seguindo redirects `302` dos load-balancers Xtream) e devolver fielmente o status (`200` ou `206`) e os cabeçalhos `Content-Type`, `Content-Length`, `Content-Range` e `Accept-Ranges` (com `Cache-Control: no-store` e `X-Accel-Buffering: no`).
   * **Invariante C — Reescrita Segura de Manifestos HLS (`.m3u8`):** Quando a resposta upstream for uma playlist HLS (`Content-Type` contendo `mpegurl` ou URL `.m3u8` / corpo iniciando com `#EXTM3U`), resolver cada linha de URI (variantes, segmentos `.ts`/`.m4s` e `#EXT-X-KEY`/`#EXT-X-MAP` `URI="..."`) **relativa à URL final pós-redirect (`upstreamResponse.url`)** e reescrevê-la para uma rota interna autenticada/registrada em memória (ex.: `GET /api/play/hls/:token`, com tabela LRU efêmera em memória mapeando `token → targetUrl`, evitando tanto exposição da URL/credenciais do provedor quanto vulnerabilidade de *open proxy / SSRF*).
   * **Invariante D — Timeouts Corretos:** Usar timeout curto de conexão/headers (ex.: `15 s` até receber os headers do provedor), mas **desativar timeout total de leitura** assim que o pipe de vídeo começar (para que filmes de 2h ou canais Live contínuos não sejam cortados no meio).
4. **[P1] Fallback Automático `MPEG-TS` ↔ `HLS` no Modo `auto`:**
   * Em `preferredLiveFormat: 'auto'`, se a tentativa inicial falhar por formato não suportado ou erro fatal inicial antes de iniciar reprodução, alternar automaticamente uma vez para o formato alternativo (`?ext=m3u8` via `hls.js` ↔ `?ext=ts` nativo) antes de esgotar o `RecoveryBudget`.
5. **[P1] Zapping Completo ao Abrir Canal Live via Favoritos, Home ou Recentes (`src/App.tsx:149-155`):**
   * Hidratar `channels` a partir de `api.liveCatalog()` quando um canal Live for aberto fora da tela `LiveTV` (em vez de `channels: [row.item]`), permitindo `CH+`/`CH-` e browse bar normal.
6. **[P2] Eliminar Botões Fantasma (Somente Mouse) no Player (`src/player/Player.tsx:351`, `366`, `375-376`):**
   * Tornar `Tentar novamente` / `Voltar` (no estado `error`) e `Próximo episódio` / `Voltar` (no estado `ended`) navegáveis por D-Pad (`Left`/`Right` + `OK`), e integrar/simplificar os indicadores de proporção e botão de opções no overlay para não exibir `<button>` inacessíveis ao controle remoto.

---

## 3. Escala Real de Dados IPTV (Memória, CPU e Event Loop)

### Gargalos Medidos (`15k` Live, `50k` VOD, `42,88 MB` XMLTV / `192k` programas) & Correções
1. **Suporte a `.xml.gz` + Parse XMLTV Não-Bloqueante (`server/epg/service.ts:51-56`, `server/epg/xmltv.ts:34-59`):**
   * Hoje `.xml.gz` (`0,76 MB` na rede vs `42,88 MB` aberto) falha silenciosamente retornando `0` canais e `0` programas, enquanto XML aberto bloqueia o event loop por **`996 ms`** (`851 ms` parse + `145 ms` `JSON.stringify`) com pico de **`379,12 MB` RSS**.
   * **Correção:** detectar magic bytes gzip (`0x1f 0x8b`) no stream de resposta e descompactar via `zlib.createGunzip()` (impondo limite de bytes descomprimidos de 100 MB durante a leitura), extrair tags `<channel>` e `<programme>` por varredura incremental de chunks cedendo o event loop com `setImmediate` a cada ~15 ms, descartar programas fora da janela `[-3h, +36h]` imediatamente e persistir cache compacto já agrupado por canal.
2. **Indexação $O(1)$ de EPG por Canal e Nome Normalizado (`server/epg/matcher.ts:10-18`, `server/epg/service.ts:83-86`):**
   * Hoje `matchEpgChannel` roda 3 regexes em todos os 4.000 canais XMLTV a cada consulta sem match direto de ID, e `cache.programs.filter(...)` varre linearmente 192.000 programas (`10,47 ms`/canal; `39,98 ms` por página de 6 canais em `/api/guide`).
   * **Correção:** manter em memória `programsByChannel: Map<string, Program[]>` e `channelIdByNormalizedName: Map<string, string | null>` (`null` quando houver ambiguidade entre 2+ canais XMLTV com mesmo nome normalizado, preservando a regra atual `exact.length === 1`), reduzindo o lookup para **`< 0,05 ms`**.
3. **Unificação de Consultas VOD/Séries no `MovieIndex` (`server/xtream/movieIndex.ts:24`, `server/index.ts:61-65`, `172`, `252`):**
   * Extrair `normalizeVodRow(row)` e `normalizeSeriesRow(row)` sem alocar arrays unitários `[row]` no loop de 50.000 itens, adicionar `getById(id): VodItem | undefined` (`Map<string, number>`) em `MovieIndex`, substituir todas as chamadas à função não indexada `vod()` por `movieIndex(...).getById(id)` e remover as 5 rotas duplicadas/mortas (`GET /api/xtream/live-categories`, `GET /api/xtream/live-streams`, branch `streams` de `GET /api/xtream/:kind/live` + `api.channels`, `GET /api/xtream/vod`, `GET /api/xtream/series`).

---

## 4. Melhorias na Customização e Categorias da Home (Preservando 100% da Feature)

1. **Preview Padrão via `MovieIndex`:** Em `src/screens/Home.tsx:45`, substituir `api.vod(undefined, 0, '', 12)` / `api.series(undefined, 0, '', 12)` por `api.movieWindow('', 0, '', '', 'added-desc')` (ou `limit=12` no endpoint `/catalog` / `/api/home/catalog/:kind`), aproveitando o índice `WeakMap` sem re-normalizar o catálogo bruto.
2. **Cache de Categorias VOD/Séries e Carga Sob Demanda em `HomeSettings.tsx`:** Adicionar cache em memória de 5 minutos para `vodCategories()` e `seriesCategories()` em `src/api/client.ts` (limpo em `clearMovieWindows()`, idêntico a `getLiveCategories`) e carregar em `src/screens/HomeSettings.tsx:22-23` apenas as categorias da aba ativa (`movies` ou `series`).
3. **Ajuste Visual Chrome 69:** Garantir espaçamento sem `flex`+`gap` em `.home-settings-controls` e `.artwork-track`.

---

## 5. Ergonomia D-Pad, Orçamento de DOM e Compatibilidade Chromium 69

1. **[P0] Eliminar `43` Regras `display: flex` + `gap` e `aspect-ratio` (`src/styles.css`):**
   * Substituir `gap` em todos os containers Flexbox por margens entre irmãos adjacentes (`> * + *`) ou converter para `display: grid` (onde `gap` é nativo no Chrome 69); substituir `aspect-ratio: 2 / 3` em `.poster` e `.detail-poster` por dimensões compatíveis com Chrome 69; remover as 7 classes CSS órfãs (`category-panel`, `media-layout`, `media-panel`, `play-glyph`, `toggle-control`, `recent-entry-live`, `selection-summary`) e blocos duplicados sobrescritos.
2. **Evitar *Forced Reflows* em Listas Virtualizadas (`src/navigation/FocusManager.ts`, `LiveTV.tsx`, `CatalogBrowser.tsx`):**
   * Passar `reveal = false` (`focus.focus(key, false)`) quando a tela virtualizada já posicionou `scrollTop`, eliminando chamadas síncronas desnecessárias a `getComputedStyle` e `getBoundingClientRect` por tecla pressionada.
3. **Janelamento DOM ($O(1)$) em Modais de Categoria e `SeriesDetails.tsx`:**
   * Limitar os nós `<Focusable>` simultaneamente montados nos diálogos de categorias (`LiveTV.tsx`, `CatalogBrowser.tsx`) e na lista de episódios de temporadas longas (`SeriesDetails.tsx`) a uma janela paginada/virtualizada (`≤ 50` itens montados), evitando lentidão em listas com 300+ categorias ou novelas/animes com 300+ episódios.
4. **Lazy-Load do Segundo Idioma (`src/i18n/`):**
   * Manter um idioma base síncrono ou carregar o dicionário não ativo via `import()` dinâmico para enxugar o bundle principal inicial.

---

## 6. Ordem de Execução Recomendada & Gates de Aceitação

### Ordem de Execução
1. **Fase 1 — Limpeza de Produção & Camada Express (`3B`):** Remover `demoMode`/`server/demo.ts` e as 5 rotas Xtream legadas; mover `preact`/`hls.js` para `devDependencies`; corrigir `Cache-Control` (`immutable` em `/assets/*`, `no-store` em `/api/*` e HTML); adicionar middleware `gzip` (`node:zlib`) exceto em `/api/play/*`; adicionar `Content-Security-Policy`.
2. **Fase 2 — Índices em Escala (VOD, Home e EPG `.xml.gz`):** Otimizar `MovieIndex` (`getById`, normalização unitária), unificar `Home.tsx` e `HomeSettings.tsx` no índice/cache de categorias, e implementar descompressão `.xml.gz` + parse XMLTV em chunks não-bloqueantes + `Map` $O(1)$ de canais/programas em `server/epg/`.
3. **Fase 3 — Proxy Pass-Through (`4B`) & Blindagem do `Player.tsx`:** Implementar proxy de streams e reescrita segura de manifestos `.m3u8` com aborto imediato em `req.on('close')` e suporte a `Range`; corrigir detecção `isHls` com `preferredLiveFormat`; adicionar teardown completo do `<video>`, fallback `ts` ↔ `m3u8` em modo `auto`, hidratação de lista de canais no zapping via Favoritos/Home/Recentes e foco D-Pad nos controles modais do Player.
4. **Fase 4 — Compatibilidade Chromium 69, DOM $O(1)$ e Bundle:** Corrigir todas as regras `flex`+`gap` e `aspect-ratio` em `src/styles.css`, remover CSS morto, janelar modais de categorias e episódios longos em `SeriesDetails.tsx`, evitar reflows redundantes em `FocusManager` e separar o chunk do idioma secundário.

### Gates Objetivos de Aceitação (Todos Obrigatórios)
* **Gate 1 (Build, Express `3B` & Bundle):** `npm run typecheck`, `npm run build` e `npm test` 100% verdes; apenas `express` em `dependencies`; `dist/assets/index-*.js` **< `42 KB` gzip**; `Content-Encoding: gzip` ativo em `/api/*` e `/assets/*` (e desativado em `/api/play/*`) + `Cache-Control: public, max-age=31536000, immutable` verificado em `/assets/*`.
* **Gate 2 (Escala IPTV):** benchmark com `15k` canais + `50k` VODs + XMLTV `.xml.gz` (`4k` canais / `192k` programas) processado com RSS **< `180 MB`**, bloqueio máximo do event loop **< `40 ms`** e resposta de `/api/guide` (6 canais) **< `1 ms`**.
* **Gate 3 (Proxy `4B` & Player):**
  * Teste HTTP real em `/api/play` validando: (a) ocultação total de usuário/senha Xtream, (b) reescrita de URIs relativas/absolutas em manifesto `.m3u8` pós-redirect, (c) repasse de `Range` (`206 Partial Content`), e (d) aborto imediato do `fetch` upstream quando o cliente encerra o socket.
  * `preferredLiveFormat: 'hls'` aciona `hls.js`; falha em `.ts` faz fallback para `.m3u8`; 20 trocas rápidas de canal deixam **1** sessão ativa, **0** timers órfãos e `<video>` com `src` limpo no unmount.
* **Gate 4 (Chromium 69 & DOM Budget):** **0** blocos `display: flex` usando `gap` e **0** `aspect-ratio` sem fallback no CSS final compilado em `dist/assets/*.css`; **≤ `50` nós `<Focusable>`** montados simultaneamente mesmo com 300 categorias ou 300 episódios.
