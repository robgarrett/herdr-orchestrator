/**
 * Defines persisted fleet registration, coordinator ownership, observations,
 * pending notices, and wake-delivery state for each orchestration domain.
 */

import type { AgentSession } from "../adapters/types.ts";
import type { CoordinatorOwner } from "../coordinator/ownership.ts";

export interface FleetWake {
  readonly id: string;
  readonly text: string;
  readonly phase: "pending" | "sending" | "sent" | "uncertain";
  readonly ownerPid?: number;
}

/** One explicit existing coordinator target per domain; no terminal identity guessing. */
export interface FleetRecord {
  readonly domain: string;
  readonly target: AgentSession;
  readonly owner?: CoordinatorOwner;
  readonly enabled: boolean;
  readonly observed: Readonly<Record<string, string>>;
  readonly pending: readonly string[];
  readonly wake?: FleetWake;
  readonly heartbeat?: string;
  readonly issue?: string;
}
