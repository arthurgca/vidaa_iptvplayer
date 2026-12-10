# VIDAA IPTV

> **AI disclaimer:** This project was created using artificial intelligence (AI).

A lightweight, self-hosted Xtream IPTV player for Hisense and Toshiba televisions running VIDAA OS. It provides Live TV with EPG, movies, series, favorites, playback history, and a simple 10-foot interface controlled entirely by a TV remote.

There are no application accounts, cloud services, transcoders, Redis, or external databases. One Docker container holds the provider credentials, reads Xtream metadata and XMLTV, serves the UI to the TV, and passes playback through unchanged, so the TV never sees the provider's address or account.

> This project does not include IPTV service or credentials. Use only sources you are authorized to access.

## Main features

- **Live TV and EPG** — browse and search channels by category, preview now/next programmes, and open a three-hour TV guide.
- **Movies** — browse poster catalogs with category filters, sorting, search, details, resume, and start-over controls.
- **Series** — choose seasons and episodes, track watched episodes, and continue automatically to the next episode.
- **Personal library** — save and reorder favorites, revisit recently watched items, and resume unfinished titles.
- **Customizable Home** — choose movie and series categories, show favorites and Continue Watching, and reorder sections.
- **TV remote navigation** — visible focus, predictable Back behavior, and playback controls, with English and Brazilian Portuguese interfaces.
- **Installs on the TV** — opened in a VIDAA TV's browser, the app offers to add itself to the TV's app list.

[Quick start](#quick-start-with-docker) · [Install on the TV](#install-on-the-tv) · [Configuration](#configuration) · [Using the app](#using-the-app) · [Troubleshooting](#troubleshooting) · [For developers](#for-developers)

## Quick start with Docker

```bash
git clone https://github.com/arthurgca/vidaa_iptvplayer.git
cd vidaa_iptvplayer
cp .env.example .env
# Edit .env with your Xtream provider, or leave it blank and use Settings.
docker compose up -d
```

Open `http://SERVER-IP:8080`. Check the container with:

```bash
curl http://SERVER-IP:8080/health
# {"status":"ok","version":"1.2.2"}
```

Configuration, EPG cache, favorites, and history persist in the `vidaa-iptv-data` Docker volume (mounted as `/data`). The fixed volume name keeps the data across Portainer Git-stack repulls and ordinary redeployments. One shared profile is intentional.

## Install on the TV

1. Make sure the TV and the server are on the same network, and give the server a fixed address (a DHCP reservation in your router). From another device, `http://SERVER-IP:8080/health` should answer.
2. On the TV, open the browser and go to `http://SERVER-IP:8080`. Use the server's network address, not `localhost`: the TV saves this address with the app.
3. On first use the app offers to add itself to the TV's app list. Choose **Install**.
4. From then on, open **VIDAA IPTV** from the TV's Apps menu. On some models the new app appears only after the TV is switched fully off and on again.

![The install offer shown on first use in the TV browser, with Install, Not now, and Don't ask again](docs/screenshots/install.png)

**Not now** asks again next time, **Don't ask again** stops asking, and **Settings → General → TV app** installs the app at any time, or again after the server's address changes. If the TV refuses, the app says so, shows what the TV answered, and keeps working in the browser; see [Troubleshooting](#troubleshooting). Desktop browsers never see the offer. VIDAA's own developer tools are another route: see [`vidaa/README.md`](vidaa/README.md).

The first time the app runs without a provider, it opens **Settings** so you can enter your Xtream server, username, and password.

## Screenshots

These six screenshots show the actual app running in a desktop browser at 1920 × 1080 with a sample catalog. Channel logos, posters, titles, and schedules are sample data; your provider supplies the content when configured.

### Home

Jump to Live TV, Movies, Series, Favorites, Recently Watched, or Settings, and browse library previews from one screen.

![Home screen with main navigation and movie library previews](docs/screenshots/home.png)

### Live TV

Search channels, filter by category, inspect the highlighted channel's current and next programmes, and add it to favorites.

![Live TV channel browser with now and next programme information and an Add Favorite action](docs/screenshots/live-tv.png)

### TV Guide

Browse a three-hour schedule for six channels at a time. Move through earlier or later windows, return to Now, or select a programme to tune its live channel.

![TV Guide showing six channels and a three-hour programme schedule](docs/screenshots/tv-guide.png)

### Movies

Explore the movie catalog using category, sort, and search controls. Select a poster to open details and playback actions.

![Movie catalog with category and sort selectors, search, posters, years, and ratings](docs/screenshots/movies.png)

### Series and episodes

Open a series to read its synopsis, save it as a favorite, choose a season, and play an episode.

![Series details for Northern Lights with season selection and playable episodes](docs/screenshots/series.png)

### Settings

Configure language, provider connection, playback, EPG and data, and Home layout through separate tabs. Save applies your changes; environment-managed settings are identified on screen.

![Settings screen with General, Provider and connection, Playback, EPG and data, and Home tabs](docs/screenshots/settings.png)

## Configuration

| Variable | Default | Description |
|---|---:|---|
| `XTREAM_BASE_URL` | — | Provider origin, e.g. `http://provider.example:8080` |
| `XTREAM_USERNAME` | — | Xtream username |
| `XTREAM_PASSWORD` | — | Xtream password |
| `XMLTV_URL` | — | Optional arbitrary HTTP(S) XMLTV URL |
| `EPG_REFRESH_HOURS` | `6` | XMLTV refresh interval |
| `LANGUAGE` | — | Interface language, `en` or `pt`; overrides the Settings choice |
| `PREFERRED_LIVE_FORMAT` | `auto` | `auto`, `hls`, or `ts` |
| `AUTOPLAY_LIVE` | `true` | Start selected live channels immediately |
| `REMEMBER_LAST_CHANNEL` | `true` | Retain the recently selected live channel |
| `PORT` | `8080` | Host port used by Compose |

Environment variables override Settings. The Settings password is returned blank by the API; leaving it blank preserves an existing saved password.

### Language

The interface ships in English and Brazilian Portuguese. Choose **Settings → General → Language**, then **Save** to apply the choice for every device. Language is also available during first-run setup. Until someone chooses, the TV's own language decides: any `pt` variant starts in Portuguese, anything else in English. Setting `LANGUAGE` pins the interface and hides that guess.

Provider and connection errors are relayed from the backend and stay in English.

For a Portainer Git stack, define any desired variables in Portainer's stack environment. Compose passes them into the container directly; an `env_file` is not required. If credentials are entered through the app instead, they are stored in the `vidaa-iptv-data` volume and survive repository repulls.

### Xtream setup

Set the provider origin only—do not include `player_api.php` or credentials in `XTREAM_BASE_URL`. The server uses fixed, non-open-proxy calls for live, VOD, series, details, episodes, and short EPG. Use **Settings → Test Connection** before saving.

Large catalogs are paged: press Down past the last row to reach **Previous / Next**. Back from details or playback returns to the same filters, page, and item.

### XMLTV setup

Set `XMLTV_URL` to the normal Xtream endpoint:

```text
http://provider.example:8080/xmltv.php?username=USER&password=PASSWORD
```

or another XMLTV URL, plain or gzip-compressed (`.xml.gz`). Channels are matched by their EPG ID, then by exact name; channels without a safe match use the provider's own short EPG.

## Using the app

### Remote controls

| Remote | Desktop | Action |
|---|---|---|
| Up / Down / Left / Right | Arrow keys | Navigate; Left/Right seeks −10/+30 seconds during VOD playback |
| OK | Enter | Select or play; during playback show information, then open playback options |
| Back / Return | Escape or Backspace | Close overlay, player, detail, section, then app |
| Play / Pause / Stop | Media keys | Playback control |
| P UP / P DOWN (Channel + / −) | Page Up / Page Down | Jump five channels in the Live TV list; previous/next Movies, Series, or TV Guide page; jump a screenful in Favorites, Recently Watched, episodes/seasons, and Settings; previous/next live channel during playback |
| Left (live playback) | Arrow Left | Open the channel browse bar: Up/Down previews now/next, P UP/P DOWN jumps six channels, OK tunes |
| Fast-forward / Rewind | Media keys | ±30/−10 seconds for VOD |
| Up (VOD) / Right (live) | Arrow Up / Arrow Right | Cycle Auto, 16:9, 4:3, Zoom, and Stretch display modes |
| Down (VOD) | Arrow Down | Open playback options |
| — | M or Context Menu | Open/close playback options |

### Playback and library

Movie details offer **Resume** and **Start over** for unfinished movies. Episode rows resume their saved position, show **Watched** for completed episodes, and provide a separate start-over action when unfinished. Series details include a shortcut to continue the most recently watched episode or its successor. Recently Watched restarts completed items from the beginning.

Episodes automatically continue in season/episode order. **Playback options** offers **Next episode** and an autoplay switch saved on that device. While playback information is visible, press OK to open the options panel; Back closes it. The panel also lists audio languages and captions/subtitles exposed by native playback or HLS. Embedded track selection depends on the stream and TV runtime; unavailable tracks are identified in the panel.

Temporary playback failures and stalls are retried automatically, keeping the current position.

Open **Live TV → TV Guide** for a three-hour schedule grid. Earlier/Later changes the time window, Now returns to the current hour, and selecting any programme tunes that channel live.

In **Favorites → Edit favorites**, move entries up/down or remove them. Recently Watched has a Remove action for each entry. Changes persist in the shared server profile.

### Customize Home

Open **Settings → Home** (**Configurações → Início** in Portuguese). Toggle Continue Watching or Favorites, select Movie or Series Categories, and use OK to choose provider categories. **Display Order** offers explicit **Move Up / Move Down** controls. Save applies the layout when returning Home.

The original Home remains the default. **Use original preview** restores the first 12 provider items for the current content type; turning it off with no categories selected hides that area. **Restore Home defaults**, followed by Save, resets this provider's Home customization.

### Playback and codec limitations

Playback first uses the TV's native `<video>` and hardware decoder. HLS uses native support when available; otherwise the fallback is loaded only when needed. MPEG-TS, HLS, and MP4 success still depends on the VIDAA model, firmware, container, codecs, audio, and provider headers. There is no FFmpeg fallback by design.

**Autoplay live** starts Live TV when the app opens. **Remember last channel** resumes the last watched channel; otherwise the first channel plays.

Watch progress is saved every 15 seconds and whenever playback pauses, ends, or the app closes.

If one channel fails while others work, try **Settings → Live format → HLS** or **TS**. A codec/container mismatch must be corrected at the provider/source.

### Network and HTTPS

Metadata and playback both go through this server, so Xtream servers without CORS headers work, and the TV only ever connects to the server. Playback is passed through as it arrives: no transcoding, buffering, or caching. Because the TV never fetches provider URLs itself, serving the UI over HTTPS (behind a reverse proxy, for example) also works with HTTP-only providers. Keep the reverse proxy from adding its own Content-Security-Policy, or the TV cannot reach its own install services.

Request bodies are limited, upstream calls time out, URL schemes are validated, provider actions are allow-listed, and passwords are omitted from logs and API responses. Because there is intentionally no authentication, expose this only to a trusted LAN/VPN—not the public internet.

## Troubleshooting

**Blank/unreachable app** — Open `/health` from another LAN device, check port 8080/firewall, avoid client-isolated Wi-Fi, and use the server LAN IP rather than `localhost` on the TV.

**Provider test fails** — Include a custom port if needed but omit `player_api.php`; check credentials/account expiry; inspect `docker compose logs iptv` (passwords are not logged).

**Channels load but video fails** — Try HLS/TS, another channel, provider TV access, and mixed-content settings. Codec errors cannot be repaired without transcoding.

**EPG is empty** — Refresh IPTV data, verify XMLTV from the Docker host, and compare Xtream `epg_channel_id` with XMLTV IDs. Name fallback is intentionally conservative.

**Remote Back exits too early** — Firmware may emit a different value. Use `?debug=1` during development and update only `src/platform/remote.ts` after device confirmation.

**UI looks soft or incorrectly scaled** — Install the debug app at 1080 resolution; a 720 app surface will be enlarged by the TV even on a 4K panel. Append `?debug=1` to the app URL to see the viewport size and device-pixel ratio reported by the TV. The UI includes fixed fallbacks for older VIDAA browsers that do not support CSS `clamp()`.

**The app does not install on the TV** — Read `http://SERVER-IP:8080/api/install-log` on a computer: it shows the TV's OS version, which install bridges exist, and each answer. A `NetworkError` on `http://localhost:9009` means the page was not allowed to reach the TV's own services; the server's Content-Security-Policy permits `localhost`, so check for a reverse proxy that adds a stricter policy. If the offer never appears, use **Settings → General → Install diagnostics**, which also shows whether an old entry still makes the app look installed (then choose **Install again**). An installed app that spins and fails with error 118 (connection timed out), usually with a blank icon, points to a server address the TV cannot reach, such as an old IP: open the app from the right address in the TV browser, install again, then switch the TV fully off and on so the launcher reloads its list. `hisense://debug` and VIDAA's developer tooling remain alternatives; see [`vidaa/README.md`](vidaa/README.md).

## For developers

### Development

Requires Node.js 20+.

```bash
npm install
npm run dev
```

Vite runs at `http://localhost:5173` and proxies to Express on 8080. Configure an Xtream provider in Settings or `.env`; the tests use local provider fixtures and need no account.

```bash
npm run typecheck
npm test
npm run build
npm start
```

Tests cover focus movement, Back-stack restoration, Xtream normalization, stream URL generation, XMLTV parsing/date offsets, EPG matching, the playback proxy over real HTTP, compression and cache headers, player format selection and zapping teardown, the focus-target budget of long lists, and that every version source agrees.

Further checks after `npm run build`:

```bash
npm run check:css     # compiled CSS has no flexbox gap or aspect-ratio (VIDAA's Chromium 69)
npm run bench:scale   # 15k channels, 50k movies, gzip XMLTV with 192k programmes: memory, event loop, guide time
npm run test:browser  # UI regressions in a local Chrome or Edge (BROWSER_PATH to choose one)
```

### Architecture

```text
VIDAA TV / browser
  ├─ static Preact UI ────────┐
  ├─ metadata requests ───────┼─> Express ─> Xtream player_api.php
  └─ video / HLS <────────────┘       ├─────> XMLTV source (.xml or .xml.gz)
                                      ├─────> /data JSON caches
                                      └─────> IPTV media origin (pass-through)
```

- `src/navigation` — explicit focus manager and stack helpers
- `src/platform` — browser/VIDAA key translation and the VIDAA launcher installer
- `src/player` — native video first, dynamically loaded HLS fallback
- `src/screens` — remote-first screens and complete async states
- `server/xtream` — fixed-endpoint client, TTL caching, normalization, streamed catalog indexes
- `server/epg` — incremental XMLTV parser, conservative matcher, persistent cache
- `server/play` — playback pass-through proxy and HLS manifest rewriting
- `server/store.ts` — atomic JSON persistence for one shared profile
- `vidaa` — hosted-app deployment metadata and device instructions

`/api/play/:kind/:id` is a pass-through proxy: the TV only ever talks to this server, so provider credentials and hosts never reach the browser. Bytes are forwarded as they arrive (no buffering, transcoding or caching), `Range` requests return `206`, and the provider connection is closed as soon as the TV disconnects (for example while zapping). HLS manifests are rewritten so every segment, key and init URI points to an opaque `/api/play/hls/<token>` route, resolved against the URL the provider finally redirected to.

### Remote key handling

The central adapter uses documented VIDAA values: arrows `37–40`, Enter `13`, Backspace `8`, rewind `412`, stop `413`, play `415`, fast-forward `417`, and channel up/down `427/428`. It also accepts key-name fallbacks and known Back variants because firmware runtimes differ. Raw key codes never appear in screens or player code.

Focus is application-managed; browser spatial navigation is not used. Lists, grids, sidebars, cross-column neighbors, and the player browse bar are deterministic. Routes save the focused key, so Back restores the previous item. At Home, Back calls `window.close()`.

In development, append `?debug=1` to show route, focus key, and last remote action. It is not enabled in production.

### API overview

- `GET /health`, `/api/status`, `/api/config`
- `PUT /api/config`, `POST /api/config/test`, `POST /api/refresh`
- `GET /api/xtream/categories/live`, `/api/xtream/live/catalog`
- `GET /api/xtream/vod/categories`, `/api/xtream/vod/catalog`, `/api/xtream/vod/:id`
- `GET /api/xtream/series/categories`, `/api/xtream/series/catalog`, `/api/xtream/series/:id`
- `GET /api/epg/:channelId`, `/api/play/:kind/:id`, `/api/play/hls/:token`
- `GET /api/live/selection` (current channel and catalog page selected by the playback preferences)
- `GET /api/guide` (`start`, `offset`, `category_id`, `search`; six channels per page)
- `GET/POST /api/install-log` (TV launcher install reports, as plain text), `POST /api/csp-report` (Content-Security-Policy violations, added to the same log)
- `GET/PUT /api/favorites`, `DELETE /api/favorites/:type/:id`, `POST /api/favorites/move`
- `GET/POST /api/history`, `DELETE /api/history/:type/:id`
