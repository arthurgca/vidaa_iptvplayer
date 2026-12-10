import type { Channel } from '../types.js';
import { normalizeChannels } from './normalizer.js';

/**
 * One normalized live catalog per cached provider response. Channel, category and
 * search lookups never rescan or re-normalize 15,000 rows per request.
 */
export class LiveIndex {
  readonly items: Channel[];
  private byId = new Map<string, Channel>();
  private byCategory = new Map<string, Channel[]>();
  private names: string[] | undefined;
  private serialized: string | undefined;
  /** `raw` is a provider array; LiveIndex.of() takes rows already normalized while streaming. */
  constructor(raw: unknown, normalized?: Channel[]) {
    this.items = normalized ?? normalizeChannels(raw);
    for (const channel of this.items) {
      if (!this.byId.has(channel.id)) this.byId.set(channel.id, channel);
      let group = this.byCategory.get(channel.categoryId);
      if (!group) { group = []; this.byCategory.set(channel.categoryId, group); }
      group.push(channel);
    }
  }
  static of(channels: Channel[]) { return new LiveIndex(undefined, channels); }
  get(id: string) { return this.byId.get(id); }
  /** Category rows in provider order; a search term filters with names lowered once per catalog. */
  channels(categoryId = '', search = ''): Channel[] {
    const source = categoryId ? this.byCategory.get(categoryId) || [] : this.items;
    const term = search.trim().toLowerCase();
    if (!term) return source;
    if (source !== this.items) return source.filter(channel => channel.name.toLowerCase().includes(term));
    const names = this.names ??= this.items.map(channel => channel.name.toLowerCase());
    return this.items.filter((_, index) => names[index]!.includes(term));
  }
  /** The full catalog JSON is produced once per provider response, not on every TV request. */
  json() { return this.serialized ??= JSON.stringify(this.items); }
}

const indexes = new WeakMap<object, LiveIndex>();
export function liveIndex(raw: unknown): LiveIndex {
  if (!raw || typeof raw !== 'object') return new LiveIndex([]);
  let index = indexes.get(raw);
  if (!index) { index = new LiveIndex(raw); indexes.set(raw, index); }
  return index;
}
