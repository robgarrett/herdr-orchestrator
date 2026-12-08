/**
 * Runs non-overlapping fleet passes at a configured interval and reports errors.
 * Cancellation stops the watcher, not native workers or their persisted state.
 */

import { setTimeout } from "node:timers/promises";

/** One bounded pass at a time. Ending the runner never interrupts native workers or deletes state. */
export async function runFleet(options: {
  tick: () => Promise<unknown>; intervalMs: number; signal: AbortSignal; onError?: () => void;
}): Promise<void> {
  if (!Number.isSafeInteger(options.intervalMs) || options.intervalMs < 100) throw new Error("Invalid fleet interval.");
  while (!options.signal.aborted) {
    try { await options.tick(); }
    catch { options.onError?.(); }
    try { await setTimeout(options.intervalMs, undefined, { signal: options.signal }); }
    catch (error) { if (!options.signal.aborted) throw error; }
  }
}
