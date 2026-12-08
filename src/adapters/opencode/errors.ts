/**
 * Represents OpenCode request failures and partially configured sessions.
 * Setup failures retain native handles so recovery does not recreate sessions.
 */

import type { AgentSession } from "../types.ts";

export class OpenCodeAdapterError extends Error {
  readonly operation: string;
  readonly reason: "not-found" | "authentication" | "request-failed";

  constructor(operation: string, reason: OpenCodeAdapterError["reason"]) {
    super(`OpenCode ${operation} failed (${reason}); inspect the server/session before retrying.`);
    this.name = "OpenCodeAdapterError";
    this.operation = operation;
    this.reason = reason;
  }
}

/** A partially configured session is retained, not deleted or recreated silently. */
export class OpenCodeSessionSetupError extends Error {
  readonly session: AgentSession;

  constructor(session: AgentSession) {
    super(`OpenCode session ${session.sessionId} was created, but its instructions could not be configured. The session was retained.`);
    this.name = "OpenCodeSessionSetupError";
    this.session = session;
  }
}
