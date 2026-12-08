/**
 * Implements coordinator task, approval, and fleet storage in memory for tests
 * and development; records do not survive process restarts.
 */

import type { Task } from "../coordinator/types.ts";
import type { ApprovalRecord } from "../coordinator/approval.ts";
import type { FleetRecord } from "../fleet/types.ts";
import type { CoordinatorStateStore, StateTransaction } from "./types.ts";

/** Development/test store only: no persistence across process restarts. */
export class MemoryStateStore implements CoordinatorStateStore {
  private tasks = new Map<string, Task>();
  private approvals = new Map<string, ApprovalRecord>();
  private fleets = new Map<string, FleetRecord>();

  getTask(id: string): Promise<Task | undefined> {
    const task = this.tasks.get(id);
    return Promise.resolve(task ? structuredClone(task) : undefined);
  }

  listTasks(domain?: string): Promise<readonly Task[]> {
    const tasks = [...this.tasks.values()].filter(
      (task) => domain === undefined || task.domain === domain,
    );
    return Promise.resolve(structuredClone(tasks));
  }

  saveTask(task: Task): Promise<void> {
    this.tasks.set(task.id, structuredClone(task));
    return Promise.resolve();
  }

  async transaction<T>(callback: (transaction: StateTransaction) => T): Promise<T> {
    const tasks = structuredClone(this.tasks);
    const approvals = structuredClone(this.approvals);
    const fleets = structuredClone(this.fleets);
    let active = true;
    const check = (): void => { if (!active) throw new Error("State transaction is no longer active."); };
    const transaction: StateTransaction = {
      getTask: (id) => { check(); return structuredClone(tasks.get(id)); },
      listTasks: (domain) => { check(); return structuredClone([...tasks.values()].filter((task) => domain === undefined || task.domain === domain)); },
      saveTask: (task) => { check(); tasks.set(task.id, structuredClone(task)); },
      getApproval: (id) => { check(); return structuredClone(approvals.get(id)); },
      listApprovals: () => { check(); return structuredClone([...approvals.values()]); },
      saveApproval: (record) => { check(); approvals.set(record.action.id, structuredClone(record)); },
      getFleet: (domain) => { check(); return structuredClone(fleets.get(domain)); },
      saveFleet: (record) => { check(); fleets.set(record.domain, structuredClone(record)); },
    };
    let result: T;
    try { result = callback(transaction); }
    finally { active = false; }
    if (result instanceof Promise) {
      void result.catch(() => {});
      throw new Error("State transactions must be synchronous.");
    }
    this.tasks = tasks;
    this.approvals = approvals;
    this.fleets = fleets;
    return structuredClone(result);
  }
}
