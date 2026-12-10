// @vitest-environment jsdom
// Gate: long remote lists keep at most 50 focus targets mounted at once (VIDAA TVs have little memory).
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api/client';
import { emptyCatalogQuery } from '../src/catalogQuery';
import { useFocusManager } from '../src/navigation/FocusContext';
import type { FocusManager } from '../src/navigation/FocusManager';
import { LiveTV } from '../src/screens/LiveTV';
import { MediaCatalog } from '../src/screens/MediaCatalog';
import { SeriesDetails } from '../src/screens/SeriesDetails';
import type { Episode, VodItem } from '../src/types';
import { clearEpgCache } from '../src/api/epg';

const BUDGET = 50;
let container: HTMLDivElement; let focus: FocusManager; let peak = 0;
// Every registered focus target (Focusable buttons and the virtualized rows/cards that register themselves).
const mounted = () => focus.size;
const settle = (ms = 0) => act(() => new Promise<void>(resolve => setTimeout(resolve, ms)));
async function key(name: string) {
  act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true })); });
  await settle(); peak = Math.max(peak, mounted());
}
const categories = Array.from({ length: 300 }, (_, i) => ({ id: `c${i}`, name: `Category ${i}` }));

beforeEach(() => { container = document.createElement('div'); document.body.append(container); peak = 0; });
afterEach(() => { act(() => render(null, container)); container.remove(); clearEpgCache(); vi.restoreAllMocks(); });

describe('focus budget', () => {
  it('Live TV category picker with 300 categories', async () => {
    const channels = Array.from({ length: 2000 }, (_, i) => ({ id: String(i), name: `Channel ${i}`, categoryId: 'c1', number: i + 1 }));
    vi.spyOn(api, 'liveCategories').mockResolvedValue(categories);
    vi.spyOn(api, 'liveCatalog').mockResolvedValue(channels);
    vi.spyOn(api, 'favorites').mockResolvedValue([]);
    vi.spyOn(api, 'epg').mockResolvedValue({ progress: 0 });
    function Harness() { focus = useFocusManager(); const [query, setQuery] = useState({ category: '', search: '', offset: 0 }); return <LiveTV query={query} setQuery={setQuery} play={vi.fn()} guide={vi.fn()} />; }
    act(() => render(<Harness />, container)); await settle(20);
    act(() => { focus.focus('live:categories'); focus.select(); }); await settle(20);
    expect(focus.focused).toBe('live:selector:0'); peak = mounted();
    for (let i = 0; i < 150; i++) await key('ArrowDown');
    expect(focus.focused).toBe('live:selector:150');
    for (let i = 0; i < 30; i++) await key('PageDown');
    expect(focus.focused).toBe('live:selector:300'); // the last category, reached by page jumps outside the window
    for (let i = 0; i < 60; i++) await key('PageUp');
    expect(focus.focused).toBe('live:selector:close');
    await key('ArrowDown'); expect(focus.focused).toBe('live:selector:0');
    console.info(`[focus budget] live categories peak ${peak}`);
    expect(peak).toBeLessThanOrEqual(BUDGET);
  });

  it('Movies category picker with 300 categories', async () => {
    const movies: VodItem[] = Array.from({ length: 2000 }, (_, i) => ({ id: String(i), name: `Movie ${i}`, categoryId: 'c1' }));
    vi.spyOn(api, 'vodCategories').mockResolvedValue(categories);
    vi.spyOn(api, 'movieWindow').mockImplementation(async (_category, offset = 0) => ({ items: movies.slice(offset, offset + 120), total: movies.length, offset, limit: 120 }));
    function Harness() { focus = useFocusManager(); const [query, setQuery] = useState(emptyCatalogQuery()); return <MediaCatalog kind="movies" query={query} setQuery={setQuery} open={vi.fn()} />; }
    act(() => render(<Harness />, container)); await settle(80);
    act(() => { focus.focus('movies:categories'); focus.select(); }); await settle(80);
    expect(focus.focused).toBe('movies:selector:0'); peak = mounted();
    for (let i = 0; i < 120; i++) await key('ArrowDown');
    expect(focus.focused).toBe('movies:selector:120');
    for (let i = 0; i < 30; i++) await key('PageDown');
    expect(focus.focused).toBe('movies:selector:300');
    console.info(`[focus budget] movie categories peak ${peak}`);
    expect(peak).toBeLessThanOrEqual(BUDGET);
    await key('Enter'); await settle(80);
    expect(container.querySelector('.movies-modal')).toBeNull();
  });

  it('Series details with 300 episodes in one season', async () => {
    const seed = { id: 'show', name: 'Show', categoryId: 'c' };
    const episodes: Episode[] = Array.from({ length: 300 }, (_, i) => ({ id: `e${i}`, season: 1, episode: i + 1, name: `Episode ${i + 1}`, extension: 'mkv' }));
    // Resume points give a second (restart) target on many rows: the worst case for the budget.
    vi.spyOn(api, 'history').mockResolvedValue(episodes.filter((_, i) => i % 2 === 0).map((item, i) => ({ type: 'series' as const, id: item.id, item, series: seed, position: 120, duration: 2400, watchedAt: i })));
    vi.spyOn(api, 'seriesInfo').mockResolvedValue({ item: seed, episodes, seasons: [{ id: '1', number: 1 }] });
    vi.spyOn(api, 'favorites').mockResolvedValue([]);
    function Harness() { focus = useFocusManager(); return <SeriesDetails seed={seed} play={vi.fn()} back={vi.fn()} saveContext={vi.fn()} />; }
    act(() => render(<Harness />, container)); await settle(); await settle(80);
    act(() => { focus.focus('series-detail:episode:e0'); }); await settle(); peak = mounted();
    // The router turns unhandled remote arrows into focus moves; do the same here.
    const move = async (direction: 'up' | 'down') => { act(() => { focus.move(direction); }); peak = Math.max(peak, mounted()); };
    for (let i = 0; i < 299; i++) await move('down');
    expect(focus.focused).toBe('series-detail:episode:e299');
    for (let i = 0; i < 299; i++) await move('up');
    expect(focus.focused).toBe('series-detail:episode:e0');
    console.info(`[focus budget] series episodes peak ${peak}`);
    expect(peak).toBeLessThanOrEqual(BUDGET);
  }, 20000);
});
