import { describe, expect, it } from 'vitest';
import { forEachJsonRow } from '../server/xtream/jsonRows';
import { MovieIndex } from '../server/xtream/movieIndex';

async function* chunks(text: string, size: number) {
  const bytes = Buffer.from(text, 'utf8');
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}
const read = async (text: string, size = 7) => { const rows: unknown[] = []; const array = await forEachJsonRow(chunks(text, size), row => rows.push(row)); return { array, rows }; };

describe('streamed provider rows', () => {
  it('parses rows split anywhere, including inside strings, escapes and multi-byte characters', async () => {
    const rows = Array.from({ length: 700 }, (_, i) => ({ stream_id: i, name: `Ação "${i}", [x] {y} \\ ü 🎬`, nested: { list: [1, [2, { a: ']' }]] }, n: null }));
    const text = ` \n${JSON.stringify(rows)}`.replace(/,(?=\{)/g, ', \n');
    for (const size of [1, 5, 64, 4096]) expect(await read(text, size)).toEqual({ array: true, rows });
    expect(await read('[]')).toEqual({ array: true, rows: [] });
    expect(await read('﻿[1, "two", true]')).toEqual({ array: true, rows: [1, 'two', true] });
  });

  it('reports objects (Xtream auth errors) and rejects truncated arrays', async () => {
    expect((await read('{"user_info":{"auth":0}}')).array).toBe(false);
    expect((await read('')).array).toBe(false);
    await expect(read('[{"stream_id":1},{"stream_id":')).rejects.toThrow();
  });
});

describe('incremental movie index', () => {
  const raw = Array.from({ length: 5000 }, (_, i) => ({ stream_id: i, name: `Título ${(i * 7919) % 5000}`, category_id: `c${i % 7}`, category_ids: [`x${i % 3}`], added: String(1_600_000_000 + ((i * 31) % 997)), rating: String(i % 11), year: i % 5 ? String(1990 + (i % 30)) : '' }));
  it('builds the same index row by row as from the whole array', () => {
    const whole = new MovieIndex(raw);
    const streamed = new MovieIndex(null); for (const row of raw) streamed.add(row); streamed.finish();
    const cases: Array<Parameters<MovieIndex['page']>> = [['c3', '', 0, 120, '', 'added-desc'], ['x1', 'título 1', 0, 50, '', 'rating-asc'], ['', '', 240, 120, '42', 'release-desc']];
    for (const args of cases) {
      expect(streamed.page(...args)).toEqual(whole.page(...args));
    }
  });
  it('produces exactly the synchronous ordering when the sort is prepared in slices', async () => {
    for (const sort of ['title-asc', 'title-desc', 'added-desc', 'release-asc', 'rating-desc']) {
      const sliced = new MovieIndex(raw); await sliced.prepare(sort);
      const direct = new MovieIndex(raw);
      expect(sliced.page('', '', 1200, 120, '', sort)).toEqual(direct.page('', '', 1200, 120, '', sort));
      expect(sliced.page('c2', 'título', 0, 120, '', sort)).toEqual(direct.page('c2', 'título', 0, 120, '', sort));
    }
  });
});
