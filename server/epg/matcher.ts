import type { Channel } from '../types.js';

export function normalizeChannelName(name: string): string {
  return name.toLowerCase()
    .replace(/\b(uhd|fhd|hd|sd|4k|1080p|720p)\b/g, '')
    .replace(/\b(us|uk|br|pt|en):\s*/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * XMLTV channel lookup built once per guide refresh. A normalized name shared by two or more
 * XMLTV channels maps to null: like the original exact.length === 1 rule, ambiguity never guesses.
 */
export class EpgChannelIndex {
  private ids: Set<string>;
  private byName = new Map<string, string | null>();
  constructor(channelNames: Map<string, string[]> | Record<string, string[]>, extraIds: Iterable<string> = []) {
    const entries = channelNames instanceof Map ? [...channelNames] : Object.entries(channelNames);
    this.ids = new Set([...entries.map(([id]) => id), ...extraIds]);
    for (const [id, names] of entries) {
      for (const key of new Set([id, ...names].map(normalizeChannelName))) {
        if (!key) continue;
        const known = this.byName.get(key);
        this.byName.set(key, known === undefined || known === id ? id : null);
      }
    }
  }
  match(channel: Channel): string | undefined {
    if (channel.epgChannelId && this.ids.has(channel.epgChannelId)) return channel.epgChannelId;
    const normalized = normalizeChannelName(channel.name);
    if (normalized.length < 2) return undefined;
    return this.byName.get(normalized) ?? undefined;
  }
}

export function matchEpgChannel(channel: Channel, channelNames: Record<string, string[]>): string | undefined {
  return new EpgChannelIndex(channelNames).match(channel);
}
