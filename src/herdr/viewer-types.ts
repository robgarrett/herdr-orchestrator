/**
 * Defines viewer locations, immutable launch plans, and presentation-provider
 * operations without granting prompt delivery or native session lifecycle access.
 */

import type { AgentSession } from "../adapters/types.ts";
import type { OpenTerminalOptions, TerminalHandle } from "./types.ts";
import type { CoordinatorOwner } from "../coordinator/ownership.ts";

export interface ViewerLocation {
  /** Explicit Herdr space, or inherited from a verified parent terminal's label. */
  readonly spaceId?: string;
  readonly parentAddress?: string;
}

export interface ViewerPlan {
  readonly id: string;
  readonly taskId: string;
  readonly session: AgentSession;
  /** Omitted on existing plans, which are always read-only. */
  readonly mode?: "interactive";
  readonly terminal: OpenTerminalOptions;
  readonly parentFingerprint?: string;
  readonly owner?: CoordinatorOwner;
}

/** Presentation only: there are deliberately no prompt, resume, interrupt, or delete methods. */
export interface SessionViewer {
  readonly adapterId: string;
  /** Whether new presentations may accept input in the native client. */
  readonly mode?: "interactive";
  verifyOwner(owner: CoordinatorOwner): Promise<void>;
  prepare(session: AgentSession, task: { id: string; title: string; owner?: CoordinatorOwner }, id: string, location: ViewerLocation): Promise<ViewerPlan>;
  open(plan: ViewerPlan): Promise<TerminalHandle>;
  find(plan: ViewerPlan, terminal?: TerminalHandle): Promise<TerminalHandle | undefined>;
}
