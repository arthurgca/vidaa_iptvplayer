import { scheduleForChannel } from './epg/service.js';
import { guideStart } from './epg/schedule.js';
import type { LiveIndex } from './xtream/liveIndex.js';

export const GUIDE_PAGE_SIZE = 6;

/** One guide page: indexed category/search rows, then six O(1) EPG lookups. */
export async function guidePage(index: LiveIndex, query: { start?: unknown; offset?: unknown; category?: string; search?: string }) {
  const start = guideStart(query.start);
  const end = start + 3 * 3600_000;
  const channels = index.channels(query.category || '', query.search || '');
  const rawOffset = Number(query.offset);
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
  const items = await Promise.all(channels.slice(offset, offset + GUIDE_PAGE_SIZE).map(async (channel) => ({ channel, programs: await scheduleForChannel(channel, start, end) })));
  return { items, total: channels.length, offset, limit: GUIDE_PAGE_SIZE, start, end };
}
