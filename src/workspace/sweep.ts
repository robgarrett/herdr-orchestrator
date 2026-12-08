/**
 * Combines task/session safety checks with worktree inspection to preview and
 * apply human-authorized cleanup, rechecking the exact plan before removal.
 */

import { createHash } from "node:crypto";
import type { CoordinatorStateStore } from "../state/types.ts";
import type { SessionPolicy } from "../coordinator/session-policy.ts";
import type { Task } from "../coordinator/types.ts";
import { CoordinatorError } from "../coordinator/errors.ts";
import type { GitWorktrees, SweepInspection } from "./git-worktrees.ts";

export interface TaskSweep {
  readonly taskId: string;
  readonly inspection: SweepInspection;
  readonly blockers: readonly string[];
  readonly fingerprint: string;
  readonly taskIdentity: string;
}

function identity(task: Task): string {
  return JSON.stringify({
    id: task.id, domain: task.domain, status: task.status, session: task.session, operation: task.operation,
    slotReserved: task.slotReserved, worktree: task.worktree, turn: task.turn, viewer: task.viewer,
  });
}

/** Inspection plus human-only removal of coordinator-owned worktrees. */
export class FleetSweep {
  private readonly store: CoordinatorStateStore;
  private readonly policy: SessionPolicy;
  private readonly workspaces: GitWorktrees;
  private readonly domain: string;
  constructor(options: { store: CoordinatorStateStore; policy: SessionPolicy; workspaces: GitWorktrees; domain: string }) {
    this.store = options.store;
    this.policy = options.policy;
    this.workspaces = options.workspaces;
    this.domain = options.domain;
  }

  async inspect(taskId: string): Promise<TaskSweep> {
    const task = await this.store.getTask(taskId);
    if (!task || task.domain !== this.domain || !task.worktree) throw new CoordinatorError("No owned worktree for this task/domain.");
    const inspection = await this.workspaces.inspect(task.worktree);
    const blockers = [...inspection.blockers];
    if (task.status !== "done" || task.slotReserved || task.operation) blockers.push("Task must be reviewed, done, and have no reserved slot or operation.");
    if (task.viewer && !["closed", "denied"].includes(task.viewer.phase)) blockers.push("Close and refresh the viewer before removing its working directory.");
    if (!task.session || (await this.policy.resolveSession(task.session).getStatus(task.session)).state !== "idle") {
      blockers.push("Native worker must be verified idle; blocked/unknown/failed sessions cannot be swept.");
    }
    const fingerprint = createHash("sha256").update(JSON.stringify({ task: identity(task), inspection, blockers })).digest("hex");
    return { taskId, inspection, blockers, fingerprint, taskIdentity: identity(task) };
  }

  /** Human terminal only. No automatic sweeps, force flags, terminal/process cleanup, or history deletion. */
  async apply(approved: TaskSweep): Promise<void> {
    const fresh = await this.inspect(approved.taskId);
    if (fresh.fingerprint !== approved.fingerprint || fresh.blockers.length) throw new CoordinatorError("Sweep changed or has blockers; preview again.");
    await this.store.transaction((tx) => {
      const task = tx.getTask(approved.taskId);
      if (!task || identity(task) !== fresh.taskIdentity || task.worktree?.phase !== "ready") throw new CoordinatorError("Task changed before cleanup.");
      tx.saveTask({ ...task, worktree: { ...task.worktree, phase: "removing" } });
    });
    try {
      await this.workspaces.remove(fresh.inspection);
      await this.store.transaction((tx) => {
        const task = tx.getTask(approved.taskId)!;
        tx.saveTask({ ...task, worktree: { ...task.worktree!, phase: "removed" } });
      });
    } catch {
      await this.store.transaction((tx) => {
        const task = tx.getTask(approved.taskId)!;
        tx.saveTask({
          ...task, worktree: { ...task.worktree!, phase: "uncertain" },
          issue: "Cleanup failed or acknowledgement was lost. Inspect worktree/branch; no automatic retry or rollback.",
        });
      });
      throw new CoordinatorError("Cleanup is uncertain. Inspect Git state; do not retry blindly.");
    }
  }
}
