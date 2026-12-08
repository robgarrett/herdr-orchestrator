/**
 * Defines exact action requests, recorded decisions, and the approval boundary
 * used before mutations, including a deny-by-default programmatic gate.
 */

export type ActionKind =
  | "agent.start"
  | "agent.send"
  | "agent.interrupt"
  | "agent.resume"
  | "task.reconcile"
  | "terminal.open"
  | "terminal.close"
  | "workspace.create"
  | "workspace.park"
  | "workspace.remove"
  | "branch.push"
  | "branch.delete";

/** Exact resources must be presented to the user before requesting approval. */
export interface ActionRequest {
  readonly id: string;
  readonly kind: ActionKind;
  readonly summary: string;
  readonly targets: readonly string[];
  /** Exact immutable input shown to the human approver. */
  readonly details?: Readonly<Record<string, unknown>>;
  readonly expiresAt?: string;
}

export type ApprovalDecision =
  | { readonly approved: true; readonly requestId: string }
  | { readonly approved: false; readonly requestId: string; readonly reason: string; readonly pending?: boolean };

export interface ApprovalRecord {
  readonly action: ActionRequest;
  readonly createdAt: string;
  readonly decision?: ApprovalDecision;
  readonly decidedAt?: string;
  readonly authority?: "human" | "automatic-policy";
}

/** Policy belongs above adapters and transports, not in provider launch flags. */
export interface ApprovalGate {
  request(action: ActionRequest): Promise<ApprovalDecision>;
}

/** Safe programmatic default: it cannot authorize any external or destructive action. */
export class DenyByDefaultApprovalGate implements ApprovalGate {
  request(action: ActionRequest): Promise<ApprovalDecision> {
    return Promise.resolve({
      approved: false,
      requestId: action.id,
      reason: "No approval authority was configured for this coordinator.",
    });
  }
}
