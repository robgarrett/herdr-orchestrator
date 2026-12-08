/**
 * Supplies a minimal synthetic adapter for registration and policy tests,
 * exposing session creation without contacting any agent product.
 */

import type { AgentCapabilities, AgentSession, CreateSessionOptions } from "../../src/adapters/types.ts";
import { ScaffoldAdapter } from "../../src/adapters/scaffold-adapter.ts";

/** Synthetic extension used to test product-independent registration and policy. No agent I/O. */
export class FixtureAdapter extends ScaffoldAdapter {
  override capabilities(): AgentCapabilities {
    return { ...super.capabilities(), createSession: true };
  }

  override async createSession(options: CreateSessionOptions): Promise<AgentSession> {
    return { adapterId: this.id, sessionId: "fixture-session", directory: options.directory };
  }
}
