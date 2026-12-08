/**
 * Defines parent-verification contracts and fingerprints terminal process
 * identity so viewers can remain attached to an explicitly verified coordinator.
 */

import { createHash } from "node:crypto";
import type { AgentSession } from "../adapters/types.ts";
import type { HerdrParentBinding } from "../coordinator/ownership.ts";
import type { TerminalSnapshot } from "./types.ts";
import type { ViewerLocation } from "./viewer-types.ts";

export class ViewerParentUnavailableError extends Error {
  constructor() {
    super("Parent needs rebinding: verify an unambiguous live agent session, foreground process and Herdr space. No viewer was launched.");
  }
}

export interface ParentContextResolver {
  bind(session: AgentSession, location: ViewerLocation): Promise<HerdrParentBinding>;
}

export function parentFingerprint(terminal: TerminalSnapshot): string {
  return createHash("sha256").update(JSON.stringify({
    address: terminal.address, argv: terminal.argv, foreground: terminal.foreground,
    createdAtMs: terminal.createdAtMs, space: terminal.labels["herdr.space"],
  })).digest("hex");
}
