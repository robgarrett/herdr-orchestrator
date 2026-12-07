import type { AgentSession } from "../adapters/types.ts";

export interface HerdrParentBinding {
  readonly parentAddress: string;
  readonly spaceId: string;
  readonly fingerprint: string;
}

/** Stable coordinator identity plus a snapshot of its explicitly verified presentation. */
export interface CoordinatorOwner {
  readonly id: string;
  readonly session: AgentSession;
  readonly presentation?: HerdrParentBinding;
}

export function sameCoordinator(a: CoordinatorOwner, b: CoordinatorOwner): boolean {
  return a.id === b.id && JSON.stringify(a.session) === JSON.stringify(b.session);
}
