/**
 * Defines storage and synchronous transaction contracts for tasks, approvals,
 * and fleets so schedulers can claim work atomically before external I/O.
 */

import type { Task } from "../coordinator/types.ts";
import type { ApprovalRecord } from "../coordinator/approval.ts";
import type { FleetRecord } from "../fleet/types.ts";

/** Storage contract. A persistent implementation will need atomic writes. */
export interface StateStore {
  getTask(id: string): Promise<Task | undefined>;
  listTasks(domain?: string): Promise<readonly Task[]>;
  saveTask(task: Task): Promise<void>;
}

/** Synchronous callback only: external I/O must never happen inside a transaction. */
export interface StateTransaction {
  getTask(id: string): Task | undefined;
  listTasks(domain?: string): readonly Task[];
  saveTask(task: Task): void;
  getApproval(id: string): ApprovalRecord | undefined;
  listApprovals(): readonly ApprovalRecord[];
  saveApproval(record: ApprovalRecord): void;
  getFleet(domain: string): FleetRecord | undefined;
  saveFleet(record: FleetRecord): void;
}

export interface CoordinatorStateStore extends StateStore {
  transaction<T>(callback: (transaction: StateTransaction) => T): Promise<T>;
}
