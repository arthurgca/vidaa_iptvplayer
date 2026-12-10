/** Longest stretch of catalog/EPG work before other requests get the event loop back. */
export const SLICE_MS = 12;

export const yieldToRequests = () => new Promise<void>(resolve => setImmediate(resolve));

/** Cooperative time slicing for long loops: await `slice()` per item; it yields only when the budget is spent. */
export function slicer(budget = SLICE_MS) {
  let started = performance.now();
  return async () => {
    if (performance.now() - started < budget) return;
    await yieldToRequests(); started = performance.now();
  };
}
