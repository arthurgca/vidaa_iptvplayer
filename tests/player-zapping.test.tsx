// @vitest-environment jsdom
// Gate 3 (client): live format choice, the one-time auto fallback, and clean teardown while zapping.
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const engines = vi.hoisted(() => [] as Array<{ url?: string; media?: HTMLMediaElement; destroyed: boolean }>);
vi.mock('hls.js', () => {
  class FakeHls {
    static isSupported() { return true; }
    static Events = { MANIFEST_PARSED: 'parsed', LEVEL_SWITCHED: 'level', AUDIO_TRACKS_UPDATED: 'a1', AUDIO_TRACK_SWITCHED: 'a2', SUBTITLE_TRACKS_UPDATED: 's1', SUBTITLE_TRACK_SWITCH: 's2', ERROR: 'error' };
    static ErrorTypes = { NETWORK_ERROR: 'network', MEDIA_ERROR: 'media' };
    record = { destroyed: false } as (typeof engines)[number];
    levels = []; audioTracks = []; subtitleTracks = [];
    constructor() { engines.push(this.record); }
    on() { /* events are not needed by these checks */ }
    loadSource(url: string) { this.record.url = url; }
    attachMedia(media: HTMLMediaElement) { this.record.media = media; }
    startLoad() { /* recovery hook */ }
    recoverMediaError() { /* recovery hook */ }
    destroy() { this.record.destroyed = true; }
  }
  return { default: FakeHls };
});

import { api } from '../src/api/client';
import { clearEpgCache } from '../src/api/epg';
import { Player, type Playable } from '../src/player/Player';
import type { RemoteAction } from '../src/platform/remote';
import type { TrackVideo } from '../src/player/tracks';
import type { Channel } from '../src/types';

let container: HTMLDivElement; let video: HTMLVideoElement;
let action: ((action: RemoteAction) => boolean) | null = null;
const channels: Channel[] = Array.from({ length: 30 }, (_, i) => ({ id: String(100 + i), name: `Channel ${i}`, categoryId: 'news', number: i + 1, extension: 'ts' }));
const live = (channel = channels[0]!, list: Channel[] | null = channels): Playable => ({ type: 'live', id: channel.id, item: channel, extension: channel.extension, ...(list ? { channels: list } : {}) });
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const setFormat = async (preferredLiveFormat: 'auto' | 'hls' | 'ts') => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ version: '1', configured: true, preferredLiveFormat })));
  await api.status();
};
async function mount(media: Playable) {
  act(() => render(<Player media={media} registerAction={handler => { action = handler; }} close={() => undefined} />, container));
  video = container.querySelector('video')!; await flush();
}
const live_engines = () => engines.filter(engine => !engine.destroyed);

beforeEach(() => {
  vi.useFakeTimers(); clearEpgCache(); engines.length = 0; action = null;
  container = document.createElement('div'); document.body.append(container);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
  vi.spyOn(HTMLMediaElement.prototype, 'textTracks', 'get').mockReturnValue(Object.assign(new EventTarget(), { length: 0 }) as TextTrackList);
  vi.spyOn(HTMLMediaElement.prototype as TrackVideo, 'audioTracks', 'get').mockReturnValue(Object.assign(new EventTarget(), { length: 0 }) as NonNullable<TrackVideo['audioTracks']>);
  vi.spyOn(api, 'watched').mockImplementation(async row => ({ ...row, watchedAt: Date.now() }));
  vi.spyOn(api, 'historyVersion').mockResolvedValue(1);
  vi.spyOn(api, 'epg').mockResolvedValue({ progress: 0 });
});
afterEach(async () => {
  act(() => render(null, container)); container.remove();
  await setFormat('auto'); vi.useRealTimers(); vi.restoreAllMocks();
});

describe('live format', () => {
  it("uses hls.js for 'hls' even when the channel advertises MPEG-TS", async () => {
    await setFormat('hls');
    await mount(live());
    expect(engines).toHaveLength(1);
    expect(engines[0]!.url).toBe('/api/play/live/100?ext=m3u8');
    expect(engines[0]!.media).toBe(video);
    expect(video.getAttribute('src')).toBeNull();
  });

  it("plays MPEG-TS natively for 'ts' and never loads hls.js", async () => {
    await setFormat('ts');
    await mount(live({ ...channels[0]!, extension: 'm3u8' }));
    expect(engines).toHaveLength(0);
    expect(video.getAttribute('src')).toBe('/api/play/live/100?ext=ts');
  });

  it('falls back once from .ts to .m3u8 in auto mode before spending the recovery budget', async () => {
    await setFormat('auto');
    await mount(live());
    expect(video.getAttribute('src')).toBe('/api/play/live/100?ext=ts');
    act(() => { video.dispatchEvent(new Event('error')); }); await flush();
    expect(engines).toHaveLength(1);
    expect(engines[0]!.url).toBe('/api/play/live/100?ext=m3u8');
    expect(video.getAttribute('src')).toBeNull(); // the failed native source was released
    expect(container.querySelector('.player-error')).toBeNull();
  });
});

describe('zapping', () => {
  it('leaves one engine, no timers and a released <video> after 20 rapid channel switches', async () => {
    await setFormat('hls');
    await mount(live());
    for (let i = 0; i < 20; i++) { act(() => { action?.('CHANNEL_DOWN'); }); }
    await flush(); await flush();
    expect(live_engines()).toHaveLength(1);
    expect(live_engines()[0]!.url).toBe(`/api/play/live/${channels[20]!.id}?ext=m3u8`);
    const element = video;
    act(() => render(null, container)); await flush();
    expect(live_engines()).toHaveLength(0);
    expect(element.getAttribute('src')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hydrates the full channel list when live playback starts outside Live TV', async () => {
    const catalog = vi.spyOn(api, 'liveCatalog').mockResolvedValue(channels);
    await setFormat('ts');
    await mount(live(channels[5], null));
    await flush();
    expect(catalog).toHaveBeenCalledTimes(1);
    act(() => { action?.('CHANNEL_DOWN'); }); await flush();
    expect(video.getAttribute('src')).toBe(`/api/play/live/${channels[6]!.id}?ext=ts`);
  });
});

describe('remote-only end states', () => {
  it('moves between Retry and Back with Left/Right and activates with OK', async () => {
    await setFormat('ts');
    const close = vi.fn();
    act(() => render(<Player media={live()} registerAction={handler => { action = handler; }} close={close} />, container));
    video = container.querySelector('video')!; await flush();
    // 'ts' is explicit, so there is no alternate format: each failure spends the recovery budget until the error screen.
    for (let i = 0; i < 20 && !container.querySelector('.player-error'); i++) {
      act(() => { video.dispatchEvent(new Event('error')); });
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    }
    const buttons = () => [...container.querySelectorAll<HTMLButtonElement>('.player-error .player-action')];
    expect(buttons().map(button => button.classList.contains('selected'))).toEqual([true, false]);
    act(() => { action?.('NAV_RIGHT'); });
    expect(buttons().map(button => button.classList.contains('selected'))).toEqual([false, true]);
    act(() => { action?.('SELECT'); });
    expect(close).toHaveBeenCalledTimes(1);
  });
});
