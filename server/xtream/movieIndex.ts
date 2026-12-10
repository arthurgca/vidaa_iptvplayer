import type { VodItem } from '../types.js';
import { normalizeSeriesRow, normalizeVodRow } from './normalizer.js';
import { slicer } from '../util/slicer.js';

const indexes = new WeakMap<object, MovieIndex>();
const searchable = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const SHARED_FIELDS = ['categoryId', 'rating', 'year', 'genre', 'extension', 'duration'] as const;
const SORTS = ['title-asc', 'title-desc', 'added-desc', 'added-asc', 'release-desc', 'release-asc', 'rating-desc', 'rating-asc'];
const dateValue = (value: unknown): number | undefined => {
  const text = String(value ?? '').trim();
  if (!/^\d{4}(-\d{2}-\d{2})?$/.test(text)) return undefined;
  const date = Date.parse(text); return Number.isFinite(date) ? date : undefined;
};
export class MovieIndex {
  readonly items: VodItem[] = [];
  private categories = new Map<string, number[]>();
  private memberships: Map<string, Set<number>> | undefined = new Map();
  private names: string[] = [];
  private searches = new Map<string, number[]>();
  // Sort values as plain number columns (NaN = unknown): no per-item objects for 50,000 rows.
  private added: number[] = [];
  private release: number[] = [];
  private rating: number[] = [];
  private orders = new Map<string, number[]>();
  private ids = new Map<string, number>();
  private normalize: typeof normalizeVodRow;
  private pool: Map<string, string> | undefined = new Map();
  private shared(value: string) {
    const pool = this.pool ??= new Map(); let shared = pool.get(value);
    if (shared === undefined) { shared = value; pool.set(value, value); }
    return shared;
  }
  /** `raw` is a provider array; pass `null` to fill the index row by row with add() and then finish(). */
  constructor(raw: unknown, private kind: 'movies' | 'series' = 'movies') {
    this.normalize = kind === 'series' ? normalizeSeriesRow : normalizeVodRow;
    if (raw === null) return;
    for (const row of Array.isArray(raw) ? raw : []) this.add(row);
    this.finish();
  }
  add(input: unknown) {
    const item = this.normalize(input);
    if (!item) return;
    // Categories, ratings, years, genres and containers repeat across thousands of rows; JSON.parse
    // gives every row its own copy, so the index keeps one shared string per distinct value.
    for (const field of SHARED_FIELDS) { const value = item[field]; if (typeof value === 'string') (item as unknown as Record<string, string>)[field] = this.shared(value); }
    const row = input as Record<string, unknown>;
    let index = this.ids.get(item.id);
    if (index === undefined) {
      index = this.items.length; this.ids.set(item.id, index); this.items.push(item); this.names.push(searchable(item.name));
      const added = Number(this.kind === 'series' ? row.last_modified : row.added); const rating = Number(item.rating);
      this.added.push(added > 0 && Number.isFinite(added) ? added : NaN);
      this.release.push(dateValue(row.release_date ?? row.releasedate ?? row.releaseDate ?? row.year) ?? NaN);
      this.rating.push(rating > 0 && rating <= 10 ? rating : NaN);
    }
    const memberships = this.memberships!;
    const add = (category: unknown) => {
      if (category == null || String(category) === '') return;
      const key = String(category); let members = memberships.get(key);
      if (!members) { members = new Set(); memberships.set(key, members); }
      members.add(index);
    };
    add(row.category_id);
    if (Array.isArray(row.category_ids)) for (const category of row.category_ids) add(category);
  }
  finish() {
    for (const [category, members] of this.memberships || []) this.categories.set(category, [...members].sort((a, b) => a - b));
    this.memberships = undefined; this.pool = undefined;
    return this;
  }
  /** O(1) lookup for details and playback: never re-normalize the provider catalog for one item. */
  getById(id: string): VodItem | undefined {
    const index = this.ids.get(id);
    return index === undefined ? undefined : this.items[index];
  }
  private comparator(sort: string) {
    const [field, direction] = sort.split('-'); const sign = direction === 'asc' ? 1 : -1;
    if (field === 'title') {
      const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
      return (a: number, b: number) => sign * collator.compare(this.items[a]!.name, this.items[b]!.name) || a - b;
    }
    const values = field === 'added' ? this.added : field === 'release' ? this.release : this.rating;
    return (a: number, b: number) => {
      const av = values[a]!, bv = values[b]!;
      if (av !== av || bv !== bv) return (av !== av) === (bv !== bv) ? a - b : av !== av ? 1 : -1;
      return sign * (av - bv) || a - b;
    };
  }
  /**
   * Builds an ordering in time slices: sorted runs of 1,024 rows, then merged pairwise. A title sort of
   * 50,000 localized names costs hundreds of milliseconds of CPU; spread out, the server keeps answering.
   */
  async prepare(sort: string) {
    if (!SORTS.includes(sort) || this.orders.has(sort)) return;
    const compare = this.comparator(sort); const slice = slicer();
    let runs: number[][] = [];
    for (let start = 0; start < this.items.length; start += 1024) {
      const run: number[] = []; for (let i = start; i < Math.min(this.items.length, start + 1024); i++) run.push(i);
      runs.push(run.sort(compare)); await slice();
    }
    while (runs.length > 1) {
      const next: number[][] = [];
      for (let r = 0; r < runs.length; r += 2) {
        const left = runs[r]!, right = runs[r + 1];
        if (!right) { next.push(left); continue; }
        const merged = new Array<number>(left.length + right.length); let i = 0, j = 0, k = 0;
        while (i < left.length && j < right.length) {
          merged[k++] = compare(left[i]!, right[j]!) <= 0 ? left[i++]! : right[j++]!;
          if ((k & 1023) === 0) await slice();
        }
        while (i < left.length) merged[k++] = left[i++]!;
        while (j < right.length) merged[k++] = right[j++]!;
        next.push(merged);
      }
      runs = next;
    }
    if (!this.orders.has(sort)) this.orders.set(sort, runs[0] || []);
  }
  page(category = '', search = '', offset = 0, limit = 120, anchor = '', requestedSort = '') {
    const term = searchable(search.trim());
    let candidates = category ? this.categories.get(category) || [] : undefined;
    if (term) {
      const key = JSON.stringify([category, term]);
      let matches = this.searches.get(key);
      if (!matches) {
        matches = [];
        if (candidates) { for (const index of candidates) if (this.names[index]!.includes(term)) matches.push(index); }
        else { for (let i = 0; i < this.items.length; i++) if (this.names[i]!.includes(term)) matches.push(i); }
        this.searches.set(key, matches);
        if (this.searches.size > 8) this.searches.delete(this.searches.keys().next().value!);
      } else { this.searches.delete(key); this.searches.set(key, matches); }
      candidates = matches;
    }
    // Cache each requested ordering once (prepare() builds it without blocking). Unknown values sort last.
    if (SORTS.includes(requestedSort)) {
      let order = this.orders.get(requestedSort);
      if (!order) { order = this.items.map((_, index) => index).sort(this.comparator(requestedSort)); this.orders.set(requestedSort, order); }
      if (candidates) {
        const key = JSON.stringify([category, term, requestedSort]); let sorted = this.searches.get(key);
        if (!sorted) {
          const eligible = new Set(candidates); sorted = order.filter(index => eligible.has(index));
          this.searches.set(key, sorted); if (this.searches.size > 8) this.searches.delete(this.searches.keys().next().value!);
        } else { this.searches.delete(key); this.searches.set(key, sorted); }
        candidates = sorted;
      } else candidates = order;
    }
    const total = candidates?.length ?? this.items.length;
    limit = Number.isFinite(limit) ? Math.min(120, Math.max(1, Math.floor(limit))) : 120;
    offset = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
    if (anchor) {
      const position = this.ids.get(anchor);
      const index = position === undefined ? -1 : candidates ? candidates.indexOf(position) : position;
      if (index >= 0) offset = Math.floor(index / limit) * limit;
    }
    if (offset >= total) offset = Math.floor(Math.max(0, total - 1) / limit) * limit;
    const items = candidates ? candidates.slice(offset, offset + limit).map(index => this.items[index]!) : this.items.slice(offset, offset + limit);
    return { items, total, offset, limit };
  }
}

/** Raw cache identity controls lifetime; provider refresh/account changes cannot reuse an old index. */
export function movieIndex(raw: unknown) {
  if (!raw || typeof raw !== 'object') return new MovieIndex([]);
  let index = indexes.get(raw);
  if (!index) { index = new MovieIndex(raw); indexes.set(raw, index); }
  return index;
}

const seriesIndexes = new WeakMap<object, MovieIndex>();
export function seriesIndex(raw: unknown) {
  if (!raw || typeof raw !== 'object') return new MovieIndex([]);
  let index = seriesIndexes.get(raw);
  if (!index) { index = new MovieIndex(raw, 'series'); seriesIndexes.set(raw, index); }
  return index;
}
