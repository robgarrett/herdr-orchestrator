/**
 * Defines persisted task, operation, and viewer state alongside the coordinator's
 * lifecycle contract. Presentation state is separate from execution and capacity.
 */

import type { AdapterId, AgentSession, ModelSelection } from "../adapters/types.ts";
import type { AgentStatus } from "../adapters/types.ts";
import type { ActionRequest } from "./approval.ts";
import type { ViewerPlan } from "../herdr/viewer-types.ts";
import type { TerminalHandle } from "../herdr/types.ts";
import type { PromptReceipt } from "../adapters/types.ts";
import type { ManagedWorktree } from "../workspace/git-worktrees.ts";
import type { CoordinatorOwner } from "./ownership.ts";

export type TaskStatus =
  | "queued"
  | "working"
  | "waiting-for-user"
  | "review"
  | "done"
  | "parked";

export interface TaskOperation {
  readonly action: ActionRequest;
  readonly phase: "approval" | "executing" | "uncertain";
  readonly ownerPid?: number;
}

/** Presentation state is orthogonal to execution status, operations, and worker reservations. */
export interface TaskViewer {
  readonly plan: ViewerPlan;
  readonly action: ActionRequest;
  readonly phase: "approval" | "opening" | "open" | "uncertain" | "denied" | "closed" | "deferred";
  readonly terminal?: TerminalHandle;
  readonly issue?: string;
}

export interface Task {
  readonly id: string;
  readonly domain: string;
  readonly title: string;
  readonly brief: string;
  readonly adapterId: AdapterId;
  readonly directory: string;
  readonly status: TaskStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly model?: ModelSelection;
  readonly session?: AgentSession;
  readonly workspaceId?: string;
  readonly terminalId?: string;
  readonly instructions?: string;
  /** A task with a reserved slot counts against the cap even while blocked/uncertain. */
  readonly slotReserved?: boolean;
  readonly operation?: TaskOperation;
  readonly promptDelivered?: boolean;
  /** New turns include a request for a final report; absent on legacy turns. */
  readonly reportRequested?: boolean;
  readonly observedWorking?: boolean;
  readonly agentStatus?: AgentStatus;
  readonly issue?: string;
  readonly viewer?: TaskViewer;
  readonly worktree?: ManagedWorktree;
  readonly promptReceipt?: PromptReceipt;
  readonly turn?: number;
  readonly previousBriefs?: readonly string[];
  readonly interruptRequested?: boolean;
  readonly owner?: CoordinatorOwner;
  readonly previousOwners?: readonly CoordinatorOwner[];
  /** Presentation-only failure; never changes execution status or worker reservation. */
  readonly viewerIssue?: string;
  readonly previousViewers?: readonly TaskViewer[];
}

export interface CoordinatorOptions {
  readonly domain: string;
  readonly maxWorkingDelegates: number;
}

/** Minimal task lifecycle; concrete engine also supports refresh, interruption, and results. */
export interface Coordinator {
  enqueue(task: Task): Promise<void>;
  dispatch(taskId: string): Promise<void>;
  getTask(taskId: string): Promise<Task | undefined>;
  listTasks(): Promise<readonly Task[]>;
}
