import type { Program } from '../types.js';

const PLACEHOLDER = /^(no programmes?|no programs?|no programme information|sem programa[cç][aã]o)[.!]?$/i;

export function scheduleWindow(programs: Program[], start: number, end: number) {
  const seen = new Set<string>();
  return programs.filter((program) => {
    // Cheap range checks first: a channel's retained day is mostly outside a three-hour guide page.
    if (!Number.isFinite(program.start) || !Number.isFinite(program.end) || program.end <= program.start || program.end <= start || program.start >= end) return false;
    const title = program.title.trim();
    if (!title || PLACEHOLDER.test(title)) return false;
    const key = `${program.channelId}\u0000${program.start}\u0000${program.end}\u0000${program.title}`;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  }).sort((a, b) => a.start - b.start || a.end - b.end);
}

export function guideStart(value: unknown, now = Date.now()) {
  const parsed = typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(parsed) ? Math.max(now - 6 * 3600_000, Math.min(now + 45 * 3600_000, parsed)) : Math.floor(now / 3600_000) * 3600_000;
}
