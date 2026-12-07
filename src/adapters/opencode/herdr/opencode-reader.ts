import { OpenCodeAdapter } from "../index.ts";
import { getOnlyFetch } from "../../../herdr/session-reader.ts";
import type { SessionReader } from "../../../herdr/session-reader.ts";

export function createOpenCodeSessionReader(): SessionReader {
  return new OpenCodeAdapter({ fetch: getOnlyFetch() });
}
