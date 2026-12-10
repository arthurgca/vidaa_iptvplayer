import { slicer } from '../util/slicer.js';

const BATCH = 256;
const enum Char { Quote = 34, Backslash = 92, Comma = 44, OpenBracket = 91, CloseBracket = 93, OpenBrace = 123, CloseBrace = 125 }

/**
 * Reads a JSON array of rows from a byte stream and hands each row to `onRow`, a batch at a time,
 * yielding to other requests between slices. Neither the whole response text nor the whole parsed
 * array ever exists: a 50,000-row provider catalog costs one small batch of memory at a time and
 * never blocks the event loop for one large `JSON.parse`.
 * Returns false when the payload is not a JSON array (Xtream reports some errors as an object).
 */
export async function forEachJsonRow(body: AsyncIterable<Uint8Array>, onRow: (row: unknown) => void): Promise<boolean> {
  const decoder = new TextDecoder('utf-8');
  const slice = slicer();
  let text = '', scan = 0, batchStart = -1, count = 0;
  let depth = 0, inString = false, escaped = false, started = false, finished = false;
  const flush = (end: number) => {
    const rows = text.slice(batchStart, end);
    if (rows.trim()) for (const row of JSON.parse(`[${rows}]`) as unknown[]) onRow(row);
    batchStart = end + 1; count = 0;
  };
  const consume = (chunk: string) => {
    text = text.slice(Math.max(0, batchStart)) + chunk; scan -= Math.max(0, batchStart); batchStart = started ? 0 : -1;
    for (let i = scan; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (inString) {
        if (escaped) escaped = false;
        else if (code === Char.Backslash) escaped = true;
        else if (code === Char.Quote) inString = false;
        continue;
      }
      if (!started) {
        if (code <= 32 || code === 0xfeff) continue;
        if (code !== Char.OpenBracket) return false;
        started = true; depth = 1; batchStart = i + 1; continue;
      }
      if (code === Char.Quote) inString = true;
      else if (code === Char.OpenBrace || code === Char.OpenBracket) depth++;
      else if (code === Char.CloseBrace || code === Char.CloseBracket) {
        depth--;
        if (depth === 0) { flush(i); finished = true; return true; }
      } else if (code === Char.Comma && depth === 1 && ++count >= BATCH) flush(i);
    }
    scan = text.length;
    return true;
  };
  for await (const chunk of body) {
    if (!consume(decoder.decode(chunk, { stream: true }))) return false;
    if (finished) return true;
    await slice();
  }
  if (!consume(decoder.decode()) || !finished) {
    if (!started) return false;
    throw new Error('The provider catalog ended before the JSON array closed.');
  }
  return true;
}
