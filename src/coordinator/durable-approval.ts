/**
 * Persists approval requests and decisions against their exact action inputs.
 * Applies configured lifecycle policy while retaining separate human decisions
 * for operations that cannot be authorized automatically.
 */

import type { CoordinatorStateStore } from "../state/types.ts";
import type { ActionRequest, ApprovalDecision, ApprovalGate, ApprovalRecord } from "./approval.ts";

/** No interactive input on an agent's transport. A separate human CLI records decisions. */
export class DurableApprovalGate implements ApprovalGate {
  private readonly store: CoordinatorStateStore;
  private readonly now: () => string;
  private readonly mode: "automatic" | "manual";

  constructor(store: CoordinatorStateStore, now = () => new Date().toISOString(), mode: "automatic" | "manual" = "manual") {
    this.store = store;
    this.now = now;
    this.mode = mode;
  }

  request(action: ActionRequest): Promise<ApprovalDecision> {
    return this.store.transaction((tx) => {
      let record = tx.getApproval(action.id);
      if (record && JSON.stringify(record.action) !== JSON.stringify(action)) {
        throw new Error("Approval request ID was reused for different inputs.");
      }
      const fresh = !record;
      if (!record) {
        record = { action, createdAt: this.now() };
        tx.saveApproval(record);
      }
      if (action.expiresAt && Date.parse(action.expiresAt) <= Date.parse(this.now())) {
        return { approved: false, requestId: action.id, reason: "Approval expired; submit a new dispatch request." };
      }
      // A policy change never silently approves an existing manual request or overrides a denial.
      if (fresh && this.mode === "automatic" && [
        "agent.start", "agent.send", "agent.interrupt", "agent.resume", "terminal.open", "workspace.create",
      ].includes(action.kind)) {
        record = {
          ...record, authority: "automatic-policy", decidedAt: this.now(),
          decision: { approved: true, requestId: action.id },
        };
        tx.saveApproval(record);
      }
      return record.decision ?? {
        approved: false, requestId: action.id, pending: true, reason: "Awaiting a human decision in the operator CLI.",
      };
    });
  }

  list(): Promise<readonly ApprovalRecord[]> {
    return this.store.transaction((tx) => tx.listApprovals());
  }

  /** Trusted operator API. Deliberately NOT exposed as an MCP tool. */
  decide(id: string, approved: boolean): Promise<ApprovalRecord> {
    return this.store.transaction((tx) => {
      const record = tx.getApproval(id);
      if (!record) throw new Error("Approval request not found.");
      if (record.decision) throw new Error("This approval already has a decision.");
      if (record.action.expiresAt && Date.parse(record.action.expiresAt) <= Date.parse(this.now())) {
        throw new Error("This approval has expired.");
      }
      const actionable = tx.listTasks().some((task) =>
        (task.operation?.action.id === id && task.operation.phase === "approval")
        || (task.viewer?.action.id === id && task.viewer.phase === "approval"))
        || (typeof record.action.details?.fleetDomain === "string"
          && tx.getFleet(record.action.details.fleetDomain)?.wake?.id === id
          && tx.getFleet(record.action.details.fleetDomain)?.wake?.phase === "pending");
      if (!actionable) throw new Error("This approval is no longer actionable.");
      const updated: ApprovalRecord = {
        ...record, authority: "human", decidedAt: this.now(),
        decision: approved ? { approved: true, requestId: id }
          : { approved: false, requestId: id, reason: "Denied by human operator." },
      };
      tx.saveApproval(updated);
      return updated;
    });
  }
}
