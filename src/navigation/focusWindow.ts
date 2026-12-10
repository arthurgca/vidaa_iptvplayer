/** Rows kept mounted in a long remote-driven list (category pickers): far more than fit on screen. */
export const OPTION_WINDOW = 21;
/** Episode rows can carry a second (restart) target, so fewer rows keep the screen under its focus budget. */
export const EPISODE_WINDOW = 15;

/**
 * The `[start, end)` slice of a list of `total` rows to mount around `cursor`. Long lists (hundreds of
 * categories or episodes) then keep a bounded number of focus targets on a TV with little memory;
 * the window follows the cursor, so the row the remote moves to next is always mounted.
 */
export function focusWindow(cursor: number, total: number, size = OPTION_WINDOW): [number, number] {
  const start = Math.max(0, Math.min(cursor - (size >> 1), total - size));
  return [start, Math.min(total, start + size)];
}
