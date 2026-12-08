/**
 * Reads explicitly configured adapter IDs for Herdr's agent chooser without
 * initializing runtime state or filling missing configuration from defaults.
 */

import { loadOrchestratorConfig } from "../coordinator/config.ts";

/** Read-only menu data. Never creates runtime/state or uses built-in adapter defaults. */
export async function readAgentMenu(path?: string): Promise<{ adapters: string[]; status: "ready" | "missing" | "unavailable" }> {
  if (!path) return { adapters: [], status: "missing" };
  try {
    const loaded = await loadOrchestratorConfig({ path });
    return { adapters: Object.keys(loaded.config.adapters), status: "ready" };
  } catch {
    // No config contents, credentials, or unrelated policy settings reach the UI.
    return { adapters: [], status: "unavailable" };
  }
}
