import type { Program } from '../types.js';

/**
 * One channel's retained XMLTV programmes stored as columns. A guide with 200,000 programmes then
 * holds four arrays per channel instead of 200,000 objects (and their boxed timestamps); the few
 * programmes a guide page or a now/next lookup needs are materialized on request.
 */
export class ChannelSchedule {
  private starts: number[] = [];
  private ends: number[] = [];
  private titles: string[] = [];
  private descriptions: Array<string | undefined> = [];
  constructor(readonly channelId: string) {}
  get length() { return this.starts.length; }
  push(start: number, end: number, title: string, description?: string) {
    this.starts.push(start); this.ends.push(end); this.titles.push(title); this.descriptions.push(description);
  }
  /** Chronological order (start, then end); providers usually send it already sorted. */
  sort() {
    const { starts, ends } = this;
    let sorted = true;
    for (let i = 1; i < starts.length && sorted; i++) sorted = starts[i - 1]! < starts[i]! || (starts[i - 1] === starts[i] && ends[i - 1]! <= ends[i]!);
    if (sorted) return;
    const order = starts.map((_, index) => index).sort((a, b) => starts[a]! - starts[b]! || ends[a]! - ends[b]!);
    this.starts = order.map(i => starts[i]!); this.ends = order.map(i => ends[i]!);
    this.titles = order.map(i => this.titles[i]!); this.descriptions = order.map(i => this.descriptions[i]);
  }
  /** Programmes overlapping [start, end), as plain objects. */
  between(start = -Infinity, end = Infinity): Program[] {
    const result: Program[] = [];
    for (let i = 0; i < this.starts.length; i++) {
      if (this.ends[i]! <= start || this.starts[i]! >= end) continue;
      const description = this.descriptions[i];
      result.push({ channelId: this.channelId, title: this.titles[i]!, ...(description ? { description } : {}), start: this.starts[i]!, end: this.ends[i]! });
    }
    return result;
  }
  /** Compact persistence rows: [start, end, title, description?]. */
  rows(): Array<[number, number, string] | [number, number, string, string]> {
    return this.starts.map((start, i) => { const description = this.descriptions[i]; return description ? [start, this.ends[i]!, this.titles[i]!, description] : [start, this.ends[i]!, this.titles[i]!]; });
  }
}
