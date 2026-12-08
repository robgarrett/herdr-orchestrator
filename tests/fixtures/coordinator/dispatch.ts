/**
 * Runs one synthetic dispatch in a child process against shared SQLite state,
 * allowing concurrency tests to observe real cross-process reservation claims.
 */

// A separate process exercising SQLite claims with a synthetic adapter only.
import { SqliteStateStore } from "../../../src/state/sqlite-store.ts";
import { approveAll, coordinatorHarness } from "../../helpers/coordinator.ts";

const store = await SqliteStateStore.open(process.argv[2]!);
try {
  const { engine, calls } = coordinatorHarness({ store, gate: approveAll, limit: 1 });
  let error: string | undefined;
  try { await engine.dispatch(process.argv[3]!); }
  catch (failure) { error = failure instanceof Error ? failure.message : "Failed"; }
  console.log(JSON.stringify({ calls, error }));
} finally { store.close(); }
