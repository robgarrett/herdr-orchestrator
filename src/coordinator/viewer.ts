import { randomUUID } from "node:crypto";
import type { CoordinatorStateStore, StateTransaction } from "../state/types.ts";
import type { SessionViewer, ViewerLocation, ViewerPlan } from "../herdr/viewer-types.ts";
import type { ApprovalGate, ActionRequest } from "./approval.ts";
import type { SessionPolicy } from "./session-policy.ts";
import type { Task, TaskViewer } from "./types.ts";
import { CoordinatorError } from "./errors.ts";

/** Optional presentation controller. Never invokes an agent lifecycle mutation or changes its task status/slot. */
export class ViewerCoordinator {
  private readonly store: CoordinatorStateStore;
  private readonly policy: SessionPolicy;
  private readonly gate: ApprovalGate;
  private readonly domain: string;
  private readonly provider: SessionViewer | undefined;
  private readonly now: () => string;

  constructor(options: {
    store: CoordinatorStateStore; policy: SessionPolicy; approvals: ApprovalGate;
    domain: string; provider?: SessionViewer; now: () => string;
  }) {
    this.store = options.store;
    this.policy = options.policy;
    this.gate = options.approvals;
    this.domain = options.domain;
    this.provider = options.provider;
    this.now = options.now;
  }

  private require(tx: StateTransaction, id: string): Task {
    const task = tx.getTask(id);
    if (!task || task.domain !== this.domain) throw new CoordinatorError("Viewer task not found in this domain.");
    return task;
  }

  private get(id: string): Promise<Task> {
    return this.store.transaction((tx) => this.require(tx, id));
  }

  private presentation(task: Task): SessionViewer {
    if (!task.session || task.session.adapterId !== task.adapterId || task.session.directory !== task.directory) {
      throw new CoordinatorError("A viewer requires a verified existing task session.");
    }
    this.policy.resolveSession(task.session);
    if (!this.provider || this.provider.adapterId !== task.session.adapterId) {
      throw new CoordinatorError("No optional viewer provider is configured for this adapter.");
    }
    return this.provider;
  }

  private action(task: Task, plan: ViewerPlan): ActionRequest {
    return {
      id: randomUUID(), kind: "terminal.open",
      summary: `Open read-only viewer for task ${task.id}: ${task.title}`,
      targets: [
        task.directory, `session:${task.session!.sessionId}`, `connection:${task.session!.connectionId ?? "local"}`,
        `viewer:${plan.id}`, `space:${plan.terminal.spaceId}`,
        ...(plan.terminal.parentAddress ? [`parent:${plan.terminal.parentAddress}`] : []),
      ],
      details: { taskId: task.id, session: task.session, plan, readOnly: true },
      expiresAt: new Date(Date.parse(this.now()) + 15 * 60_000).toISOString(),
    };
  }

  async open(taskId: string, location: ViewerLocation = {}): Promise<Task> {
    let snapshot = await this.get(taskId);
    const provider = this.presentation(snapshot);
    if (snapshot.viewer?.phase === "open") snapshot = await this.refresh(taskId);
    if (snapshot.viewer && ["open", "opening", "uncertain"].includes(snapshot.viewer.phase)) return snapshot;
    if (snapshot.viewer?.phase === "approval") {
      const previous = snapshot.viewer.plan.terminal;
      if ((location.spaceId !== undefined && location.spaceId !== previous.spaceId)
        || (location.parentAddress !== undefined && location.parentAddress !== previous.parentAddress)) {
        throw new CoordinatorError("Viewer location differs from the pending approval.");
      }
    } else {
      let plan: ViewerPlan;
      try { plan = await provider.prepare(snapshot.session!, snapshot, randomUUID(), location); }
      catch {
        throw new CoordinatorError("Could not prepare a viewer. Verify the existing session and provide a local spaceId or a live parentAddress with a space label.");
      }
      if (JSON.stringify(plan.session) !== JSON.stringify(snapshot.session) || plan.taskId !== snapshot.id) {
        throw new CoordinatorError("Viewer plan does not match the existing task session.");
      }
      await this.store.transaction((tx) => {
        const task = this.require(tx, taskId);
        if (JSON.stringify(task.session) !== JSON.stringify(snapshot.session) || task.title !== snapshot.title) {
          throw new CoordinatorError("Task session changed while preparing its viewer.");
        }
        if (task.viewer && !["denied", "closed"].includes(task.viewer.phase)) return;
        tx.saveTask({
          ...task, updatedAt: this.now(),
          viewer: { plan, action: this.action(task, plan), phase: "approval" },
        });
      });
    }
    return this.consume(taskId);
  }

  private async consume(taskId: string): Promise<Task> {
    const snapshot = await this.get(taskId);
    const viewer = snapshot.viewer;
    if (!viewer || viewer.phase !== "approval") return snapshot;
    const provider = this.presentation(snapshot);
    const action = viewer.action;
    const decision = action.expiresAt && Date.parse(action.expiresAt) <= Date.parse(this.now())
      ? { approved: false as const, requestId: action.id, reason: "Expired." }
      : await this.gate.request(action);
    if (decision.requestId !== action.id) throw new CoordinatorError("Viewer approval response did not match its request.");
    const claimed = await this.store.transaction((tx) => {
      const task = this.require(tx, taskId);
      if (task.viewer?.action.id !== action.id || task.viewer.phase !== "approval") return undefined;
      if (!decision.approved) {
        tx.saveTask({
          ...task, updatedAt: this.now(),
          viewer: {
            ...task.viewer, phase: decision.pending ? "approval" : "denied",
            issue: decision.pending ? "Awaiting human terminal.open approval." : "Viewer opening denied or expired; no terminal was opened.",
          },
        });
        return undefined;
      }
      if (JSON.stringify(task.viewer) !== JSON.stringify(viewer)
        || JSON.stringify(task.session) !== JSON.stringify(viewer.plan.session)
        || JSON.stringify(action.details?.plan) !== JSON.stringify(viewer.plan)
        || JSON.stringify(action.details?.session) !== JSON.stringify(task.session)
        || action.details?.taskId !== task.id || action.kind !== "terminal.open"
        || action.details?.readOnly !== true
        || JSON.stringify(action.targets) !== JSON.stringify(this.action(task, viewer.plan).targets)
        || action.summary !== `Open read-only viewer for task ${task.id}: ${task.title}`) {
        throw new CoordinatorError("Viewer inputs changed after approval.");
      }
      if (action.expiresAt && Date.parse(action.expiresAt) <= Date.parse(this.now())) throw new CoordinatorError("Viewer approval expired.");
      this.presentation(task);
      const { issue: _issue, ...rest } = task.viewer;
      tx.saveTask({ ...task, updatedAt: this.now(), viewer: { ...rest, phase: "opening" } });
      return task.viewer.plan;
    });
    if (!claimed) return this.get(taskId);
    try {
      const terminal = await provider.open(claimed);
      if (!terminal.address) throw new Error("No viewer terminal identity.");
      await this.store.transaction((tx) => {
        const task = this.require(tx, taskId);
        if (task.viewer?.action.id !== action.id) throw new Error("Viewer ownership changed.");
        const { issue: _issue, ...rest } = task.viewer;
        tx.saveTask({
          ...task, updatedAt: this.now(), terminalId: terminal.address,
          viewer: { ...rest, phase: "open", terminal },
        });
      });
    } catch {
      await this.store.transaction((tx) => {
        const task = this.require(tx, taskId);
        if (task.viewer?.action.id !== action.id) return;
        tx.saveTask({
          ...task, updatedAt: this.now(),
          viewer: {
            ...task.viewer, phase: "uncertain",
            issue: "Viewer opening was not acknowledged. It may exist; refresh/inspect it before proceeding. No automatic retry.",
          },
        });
      });
    }
    return this.get(taskId);
  }

  async refresh(taskId: string): Promise<Task> {
    const snapshot = await this.get(taskId);
    const viewer = snapshot.viewer;
    if (!viewer || !["open", "opening", "uncertain"].includes(viewer.phase)) return snapshot;
    const provider = this.presentation(snapshot);
    let updated: TaskViewer;
    try {
      const terminal = await provider.find(viewer.plan, viewer.terminal);
      const { issue: _issue, ...rest } = viewer;
      const rebound = JSON.stringify(snapshot.session) !== JSON.stringify(viewer.plan.session);
      updated = rebound ? {
        ...rest, ...(terminal ? { terminal } : {}),
        phase: terminal || !viewer.terminal ? "uncertain" : "closed",
        issue: "Task session binding changed. Disconnect/inspect the previous viewer before requesting another; no session was changed by this refresh.",
      } : terminal ? { ...rest, phase: "open", terminal }
        : { ...rest, phase: viewer.phase === "open" ? "closed" : viewer.phase,
          issue: viewer.phase === "open" ? "Viewer disconnected; native execution/history was not changed."
            : "No live viewer was verified. Inspect hc ls --all; opening will not be retried automatically." };
    } catch {
      updated = { ...viewer, issue: "Viewer identity could not be verified. No terminal or native session was changed." };
    }
    return this.store.transaction((tx) => {
      const task = this.require(tx, taskId);
      if (JSON.stringify(task.viewer) !== JSON.stringify(viewer)
        || JSON.stringify(task.session) !== JSON.stringify(snapshot.session)) return task;
      const result: Task = { ...task, updatedAt: this.now(), viewer: updated };
      tx.saveTask(result);
      return result;
    });
  }
}
