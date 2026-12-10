import type { Program } from '../types.js';
import { ChannelSchedule } from './channelSchedule.js';

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function decodeXml(value: string): string {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (_, code: string) => {
    if (code.startsWith('#')) { const hex = code.toLowerCase().startsWith('#x'); return String.fromCharCode(parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10)); }
    return entities[code] || `&${code};`;
  }).replace(/<[^>]+>/g, '').trim();
}

export function parseXmltvDate(raw: string): number {
  const match = raw.trim().match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\s*([+-])(\d{2})(\d{2})?)?$/);
  if (!match) return /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? Date.parse(raw) || 0 : 0;
  const [, y, mo, d, h, mi, s = '00', sign = '+', oh = '00', om = '00'] = match;
  const utc = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  const date = new Date(utc);
  if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() + 1 !== Number(mo) || date.getUTCDate() !== Number(d) || Number(h) > 23 || Number(mi) > 59 || Number(s) > 59 || Number(oh) > 23 || Number(om) > 59) return 0;
  const offset = (Number(oh) * 60 + Number(om)) * 60_000;
  return utc - (sign === '+' ? offset : -offset);
}

const ATTRIBUTES = { start: /\bstart=["']([^"']*)["']/i, stop: /\bstop=["']([^"']*)["']/i, channel: /\bchannel=["']([^"']*)["']/i, id: /\bid=["']([^"']*)["']/i };
const ELEMENT = /<(channel|programme)\b([^>]*)>([\s\S]*?)<\/\1>/g;
const DISPLAY_NAME = /<display-name\b[^>]*>([\s\S]*?)<\/display-name>/gi;
const TITLE = /<title\b[^>]*>([\s\S]*?)<\/title>/i;
const DESCRIPTION = /<desc\b[^>]*>([\s\S]*?)<\/desc>/i;

const attr = (tag: string, name: keyof typeof ATTRIBUTES) => { const match = ATTRIBUTES[name].exec(tag); return match ? decodeXml(match[1]!) : ''; };
const content = (block: string, pattern: RegExp) => { const match = pattern.exec(block); return match ? decodeXml(match[1]!) : ''; };
/** Copy a value out of the network chunk it was sliced from, so retained programmes never pin whole chunks in memory. */
export const detach = (value: string) => value.length < 13 ? value : Buffer.from(value, 'utf8').toString('utf8');

/**
 * One copy of each distinct text. Guides repeat titles and synopses across reruns and channels, and
 * every regex match or JSON.parse yields a fresh string: sharing them keeps a large guide small.
 */
export class StringPool {
  private values = new Map<string, string>();
  get(value: string) {
    let shared = this.values.get(value);
    if (shared === undefined) { shared = detach(value); this.values.set(shared, shared); }
    return shared;
  }
}

export interface ParsedXmltv { programs: Program[]; channelNames: Record<string, string[]> }

/**
 * Incremental XMLTV reader: feed decoded text in any chunking; complete <channel> and <programme>
 * elements are consumed and the buffer keeps only the unfinished tail. Programmes outside the
 * retention window are dropped immediately and the rest are grouped by channel.
 */
export class XmltvScanner {
  readonly channelNames = new Map<string, string[]>();
  readonly programs = new Map<string, ChannelSchedule>();
  programCount = 0;
  private buffer = '';
  private text = new StringPool();
  constructor(private windowStart: number, private windowEnd: number) {}
  push(text: string) {
    const buffer = this.buffer + text;
    ELEMENT.lastIndex = 0;
    let consumed = 0; let match: RegExpExecArray | null;
    while ((match = ELEMENT.exec(buffer))) {
      consumed = ELEMENT.lastIndex;
      if (match[1] === 'channel') this.channel(match[2]!, match[3]!); else this.programme(match[2]!, match[3]!);
    }
    // Keep from the last unfinished element only; text between elements is never needed again.
    const tail = buffer.slice(consumed);
    const open = Math.max(tail.lastIndexOf('<channel'), tail.lastIndexOf('<programme'));
    this.buffer = open >= 0 ? detach(tail.slice(open)) : tail.slice(-16);
  }
  private channel(attributes: string, body: string) {
    const id = attr(attributes, 'id'); if (!id) return;
    const names: string[] = [];
    DISPLAY_NAME.lastIndex = 0; let name: RegExpExecArray | null;
    while ((name = DISPLAY_NAME.exec(body))) { const value = decodeXml(name[1]!); if (value) names.push(detach(value)); }
    this.channelNames.set(detach(id), names);
  }
  private programme(attributes: string, body: string) {
    const start = parseXmltvDate(attr(attributes, 'start'));
    const end = parseXmltvDate(attr(attributes, 'stop'));
    if (!start || !end || end <= start || end < this.windowStart || start > this.windowEnd) return;
    const channelId = attr(attributes, 'channel');
    const title = content(body, TITLE);
    if (!channelId || !title) return;
    let list = this.programs.get(channelId);
    if (!list) { list = new ChannelSchedule(detach(channelId)); this.programs.set(list.channelId, list); }
    const description = content(body, DESCRIPTION);
    list.push(start, end, this.text.get(title), description ? this.text.get(description) : undefined);
    this.programCount++;
  }
}

export function parseXmltv(xml: string, windowStart = Date.now() - 6 * 3600_000, windowEnd = Date.now() + 48 * 3600_000): ParsedXmltv {
  const scanner = new XmltvScanner(windowStart, windowEnd);
  scanner.push(xml);
  const channelNames: Record<string, string[]> = {};
  for (const [id, names] of scanner.channelNames) channelNames[id] = names;
  const programs = [...scanner.programs.values()].flatMap(list => list.between()).sort((a, b) => a.start - b.start);
  return { programs, channelNames };
}
