export type Direction = 'up'|'down'|'left'|'right';
/** A neighbor may list fallbacks; the first key that resolves wins. `@previous` means "wherever focus came from". */
export type NeighborTarget = string | string[];
export const PREVIOUS_FOCUS = '@previous';
export interface FocusNode {
  key: string; group: string; index: number; columns?: number; orientation?: 'vertical'|'horizontal'|'grid';
  neighbors?: Partial<Record<Direction, NeighborTarget>>; onSelect: () => void; element: HTMLElement;
  /** Nodes opted out of auto-focus are still reachable by arrow keys, but never claim focus on their own. */
  autoFocus?: boolean;
}

export class FocusManager {
  private nodes = new Map<string, FocusNode>();
  private current = '';
  private previousKey = '';
  private scope = 'root';
  private listeners = new Set<(key: string) => void>();

  register(node: FocusNode) {
    const previous = this.nodes.get(node.key);
    this.nodes.set(node.key, node);
    // Updating navigation metadata is not a focus transition. In particular,
    // focusing an input's proxy here would close the native TV keyboard.
    if (previous?.element === node.element) return;
    if (!this.current && node.autoFocus !== false) this.focus(node.key);
    else if (this.current === node.key && !node.element.contains?.(node.element.ownerDocument?.activeElement ?? null)) this.focusWithoutScrolling(node.element);
  }
  unregister(key: string, element?: HTMLElement) {
    const registered = this.nodes.get(key);
    // A replaced button may clean up after its successor registered with the same key.
    if (!registered || (element && registered.element !== element)) return;
    this.nodes.delete(key); if (this.previousKey === key) this.previousKey = '';
  }
  subscribe(listener: (key: string) => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  get focused() { return this.current; }
  /** Focus targets currently registered (screens keep this bounded; see tests/focus-budget). */
  get size() { return this.nodes.size; }
  get focusedGroup() { return this.nodes.get(this.current)?.group; }
  get rootScope() { return this.scope === 'root'; }
  focusGroupFirst(group: string) {
    const first = [...this.nodes.values()].filter(node => node.group === group && this.inScope(node)).sort((a, b) => a.index - b.index)[0];
    return first ? this.focus(first.key) : false;
  }
  get previous() { return this.previousKey; }
  setScope(scope: string, initial?: string) { this.scope = scope; if (initial) this.focus(initial); }
  focus(key: string, reveal = true) {
    const node = this.nodes.get(key); if (!node || !this.inScope(node)) return false;
    if (this.current && this.current !== key) this.previousKey = this.current;
    this.current = key; this.focusWithoutScrolling(node.element); if (reveal) this.scrollNearestContainer(node.element);
    this.listeners.forEach((listener) => listener(key)); return true;
  }
  select() { this.nodes.get(this.current)?.onSelect(); }
  jumpRow(offset: number) {
    const node = this.nodes.get(this.current);
    return node?.orientation === 'horizontal' ? this.jump(node.group, offset) : false;
  }
  /** Move by an exact number of items without leaving the list or activating a selection. */
  jump(group: string, offset: number) {
    const nodes = [...this.nodes.values()].filter((node) => node.group === group && this.inScope(node)).sort((a, b) => a.index - b.index);
    if (!nodes.length) return false;
    const index = nodes.findIndex((node) => node.key === this.current);
    const target = index < 0 ? 0 : Math.max(0, Math.min(nodes.length - 1, index + offset));
    return target !== index && this.focus(nodes[target]!.key);
  }
  /** Jump roughly one visible page within a list, preserving the grid column where possible. */
  page(direction: -1 | 1, groups: string[]) {
    const current = this.nodes.get(this.current);
    const available = [...this.nodes.values()].filter((node) => groups.includes(node.group) && this.inScope(node));
    const group = current && groups.includes(current.group) ? current.group : groups.find((value) => available.some((node) => node.group === value));
    const nodes = available.filter((node) => node.group === group).sort((a, b) => a.index - b.index);
    if (!nodes.length) return false;
    if (!current || current.group !== group) return this.focus(nodes[0]!.key);
    const rect = current.element.getBoundingClientRect?.();
    if (rect && rect.height > 0 && rect.width > 0) {
      let height = window.innerHeight || rect.height * 5;
      let container = current.element.parentElement;
      while (container) {
        if (container.clientHeight > 0 && /^(auto|scroll)$/.test(window.getComputedStyle(container).overflowY)) {
          height = container.clientHeight; break;
        }
        container = container.parentElement;
      }
      const target = rect.top + direction * Math.max(rect.height, height * .9);
      const candidates = nodes.map((node) => ({ node, rect: node.element.getBoundingClientRect() }))
        .filter((entry) => entry.rect.height > 0 && direction * (entry.rect.top - rect.top) > 1)
        .sort((a, b) => (Math.abs(a.rect.top - target) + Math.abs(a.rect.left - rect.left) * .01)
          - (Math.abs(b.rect.top - target) + Math.abs(b.rect.left - rect.left) * .01));
      return candidates[0] ? this.focus(candidates[0].node.key) : false;
    }
    const index = nodes.findIndex((node) => node.key === current.key);
    const step = (current.orientation === 'grid' ? current.columns || 1 : 1) * 5;
    const target = Math.max(0, Math.min(nodes.length - 1, index + direction * step));
    return target !== index && this.focus(nodes[target]!.key);
  }
  move(direction: Direction) {
    const current = this.nodes.get(this.current);
    if (!current) return this.focusFirst();
    for (const neighbor of this.neighborKeys(current.neighbors?.[direction])) if (this.focus(neighbor)) return true;
    const spatial = this.spatialNeighbor(current, direction);
    if (spatial) return this.focus(spatial.key);
    return this.focusLogicalNeighbor(current, direction);
  }
  private focusLogicalNeighbor(current: FocusNode, direction: Direction) {
    const group = [...this.nodes.values()].filter((node) => node.group === current.group && this.inScope(node)).sort((a,b) => a.index - b.index);
    const orientation = current.orientation || 'vertical';
    const position = group.findIndex((node) => node.key === current.key);
    let targetPosition = -1;
    if (orientation === 'vertical' && direction === 'up') targetPosition = position - 1;
    if (orientation === 'vertical' && direction === 'down') targetPosition = position + 1;
    if (orientation === 'horizontal' && direction === 'left') targetPosition = position - 1;
    if (orientation === 'horizontal' && direction === 'right') targetPosition = position + 1;
    if (orientation === 'grid') {
      const columns = current.columns || 1; const column = position % columns;
      if (direction === 'left' && column > 0) targetPosition = position - 1;
      if (direction === 'right' && column < columns - 1) targetPosition = position + 1;
      if (direction === 'up') targetPosition = position - columns;
      if (direction === 'down') targetPosition = position + columns;
    }
    const target = group[targetPosition];
    return target ? this.focus(target.key) : false;
  }
  focusFirst() {
    const candidates = [...this.nodes.values()].filter((node) => this.inScope(node)).sort((a,b) => a.index-b.index);
    const first = candidates.find((node) => node.autoFocus !== false) || candidates[0];
    return first ? this.focus(first.key) : false;
  }
  private neighborKeys(target: NeighborTarget | undefined) {
    if (!target) return [];
    return (Array.isArray(target) ? target : [target]).flatMap((key) => key !== PREVIOUS_FOCUS ? [key]
      : this.previousKey && this.previousKey !== this.current ? [this.previousKey] : []);
  }
  /** Screen geometry is the source of truth; logical indexes only cover runtimes that cannot report layout. */
  private spatialNeighbor(current: FocusNode, direction: Direction) {
    if (typeof current.element.getBoundingClientRect !== 'function') return undefined;
    const origin = current.element.getBoundingClientRect();
    if (origin.width <= 0 || origin.height <= 0) return undefined;
    const originX = (origin.left + origin.right) / 2; const originY = (origin.top + origin.bottom) / 2;
    let best: FocusNode | undefined; let bestScore = Number.POSITIVE_INFINITY;
    for (const candidate of this.nodes.values()) {
      if (candidate.key === current.key || !this.inScope(candidate) || typeof candidate.element.getBoundingClientRect !== 'function') continue;
      const rect = candidate.element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const dx = (rect.left + rect.right) / 2 - originX; const dy = (rect.top + rect.bottom) / 2 - originY;
      const primary = direction === 'left' ? -dx : direction === 'right' ? dx : direction === 'up' ? -dy : dy;
      if (primary <= 1) continue;
      const horizontal = direction === 'left' || direction === 'right';
      const crossCenter = horizontal ? Math.abs(dy) : Math.abs(dx);
      // Stay inside a 90-degree cone: Left/Right must be primarily horizontal, and Up/Down vertical.
      if (crossCenter > primary) continue;
      const crossGap = horizontal
        ? Math.max(0, origin.top - rect.bottom, rect.top - origin.bottom)
        : Math.max(0, origin.left - rect.right, rect.left - origin.right);
      // Controls sharing a row/column win; center distance breaks ties within that lane.
      const score = primary + crossGap * 4 + crossCenter * .01;
      if (score < bestScore) { best = candidate; bestScore = score; }
    }
    return best;
  }
  private inScope(node: FocusNode) { return this.scope === 'root' || node.key.startsWith(`${this.scope}:`); }
  private focusWithoutScrolling(element: HTMLElement) {
    const positions: Array<{ element: HTMLElement; top: number; left: number }> = [];
    let ancestor = element.parentElement;
    while (ancestor) {
      positions.push({ element: ancestor, top: ancestor.scrollTop, left: ancestor.scrollLeft });
      ancestor = ancestor.parentElement;
    }
    element.focus({ preventScroll: true });
    positions.forEach((position) => {
      position.element.scrollTop = position.top;
      position.element.scrollLeft = position.left;
    });
  }
  private scrollNearestContainer(element: HTMLElement) {
    let container = element.parentElement;
    while (container) {
      const style = window.getComputedStyle(container);
      const scrollsY = /^(auto|scroll)$/.test(style.overflowY) && container.scrollHeight > container.clientHeight;
      const scrollsX = /^(auto|scroll)$/.test(style.overflowX) && container.scrollWidth > container.clientWidth;
      if (scrollsY || scrollsX) {
        const item = element.getBoundingClientRect();
        const viewport = container.getBoundingClientRect();
        const margin = 8;
        if (scrollsY && item.top < viewport.top + margin) container.scrollTop += item.top - viewport.top - margin;
        else if (scrollsY && item.bottom > viewport.bottom - margin) container.scrollTop += item.bottom - viewport.bottom + margin;
        if (scrollsX && item.left < viewport.left + margin) container.scrollLeft += item.left - viewport.left - margin;
        else if (scrollsX && item.right > viewport.right - margin) container.scrollLeft += item.right - viewport.right + margin;
      }
      container = container.parentElement;
    }
  }
}
