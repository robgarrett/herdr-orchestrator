/**
 * Coordinates approved, ownership-bound viewer launches and their recovery.
 * Manages presentation independently of worker execution, prompts, and slots.
 */

import { randomUUID } from "node:crypto";
import type { CoordinatorStateStore, StateTransaction } from "../state/types.ts";
import type { SessionViewer, ViewerLocation, ViewerPlan } from "../herdr/viewer-types.ts";
import type { ApprovalGate, ActionRequest } from "./approval.ts";
import type { SessionPolicy } from "./session-policy.ts";
import type { Task, TaskViewer } from "./types.ts";
import { CoordinatorError } from "./errors.ts";
import { sameCoordinator } from "./ownership.ts";
import { ViewerParentUnavailableError } from "../herdr/parent-context.ts";
import { SessionViewerRegistry } from "../herdr/presentation-registry.ts";

/** Optional presentation controller. Never invokes an agent lifecycle mutation or changes its task status/slot. */
export class ViewerCoordinator {
  private readonly store: CoordinatorStateStore;
  private readonly policy: SessionPolicy;
  private readonly gate: ApprovalGate;
  private readonly domain: string;
  private readonly providers: SessionViewerRegistry;
  private readonly now: () => string;

  constructor(options: {
    store: CoordinatorStateStore; policy: SessionPolicy; approvals: ApprovalGate;
    domain: string; provider?: SessionViewer; now: () => string;
    providers?: SessionViewerRegistry;
  }) {
    this.store = options.store;
    this.policy = options.policy;
    this.gate = options.approvals;
    this.domain = options.domain;
    this.providers = options.providers ?? new SessionViewerRegistry(options.provider ? [options.provider] : []);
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
    const provider = this.providers.get(task.session.adapterId);
    if (!provider) {
      throw new CoordinatorError("No optional viewer provider is configured for this adapter.");
    }
    return provider;
  }

  private action(task: Task, plan: ViewerPlan): ActionRequest {
    const readOnly = plan.mode !== "interactive";
    return {
      id: randomUUID(), kind: "terminal.open",
      summary: `Open ${readOnly ? "read-only viewer" : "interactive native session"} for task ${task.id}: ${task.title}`,
      targets: [
        task.directory, `session:${task.session!.sessionId}`, `connection:${task.session!.connectionId ?? "local"}`,
        `viewer:${plan.id}`, `space:${plan.terminal.spaceId}`,
        ...(plan.terminal.parentAddress ? [`parent:${plan.terminal.parentAddress}`] : []),
      ],
      details: { taskId: task.id, session: task.session, plan, readOnly, ...(task.owner ? { owner: task.owner } : {}) },
      expiresAt: new Date(Date.parse(this.now()) + 15 * 60_000).toISOString(),
    };
  }

  async openDefault(taskId: string): Promise<void> {
    const task = await this.get(taskId);
    if (task.session && !task.viewer && !task.viewerIssue && this.providers.get(task.session.adapterId)) {
      await this.open(taskId);
    }
  }

  async open(taskId: string, location: ViewerLocation = {}): Promise<Task> {
    let snapshot = await this.get(taskId);
    const provider = this.presentation(snapshot);
    const binding = snapshot.owner?.presentation;
    if ((location.parentAddress !== undefined && binding && location.parentAddress !== binding.parentAddress)
      || (location.spaceId !== undefined && binding && location.spaceId !== binding.spaceId)) {
      throw new CoordinatorError("Viewer location differs from the task owner's binding or pending approval; explicit rebind required.");
    }
    if (snapshot.viewer?.phase === "open") snapshot = await this.refresh(taskId);
    if (snapshot.viewer && ["open", "opening", "uncertain", "deferred"].includes(snapshot.viewer.phase)) return snapshot;
    if (!binding) return this.defer(taskId, "Parent needs rebinding: register the main session and explicitly bind this task's viewer. No viewer was launched.");
    if (snapshot.viewer?.phase === "approval") {
      const previous = snapshot.viewer.plan.terminal;
      if ((location.spaceId !== undefined && location.spaceId !== previous.spaceId)
        || (location.parentAddress !== undefined && location.parentAddress !== previous.parentAddress)) {
        throw new CoordinatorError("Viewer location differs from the pending approval.");
      }
    } else {
      let plan: ViewerPlan;
      try { plan = await provider.prepare(snapshot.session!, snapshot, randomUUID(), binding); }
      catch {
        return this.defer(taskId, "Parent/session could not be verified. Inspect ownership and explicitly rebind the viewer; no viewer was launched.");
      }
      if (JSON.stringify(plan.session) !== JSON.stringify(snapshot.session) || plan.taskId !== snapshot.id
        || JSON.stringify(plan.owner) !== JSON.stringify(snapshot.owner)) {
        throw new CoordinatorError("Viewer plan does not match the existing task session.");
      }
      await this.store.transaction((tx) => {
        const task = this.require(tx, taskId);
        if (JSON.stringify(task.session) !== JSON.stringify(snapshot.session) || task.title !== snapshot.title
          || JSON.stringify(task.owner) !== JSON.stringify(snapshot.owner)) {
          throw new CoordinatorError("Task session changed while preparing its viewer.");
        }
        if (task.viewer && !["denied", "closed"].includes(task.viewer.phase)) return;
        tx.saveTask({
          ...task, viewerIssue: "", updatedAt: this.now(),
          viewer: { plan, action: this.action(task, plan), phase: "approval" },
        });
      });
    }
    return this.consume(taskId);
  }

  private defer(taskId: string, message: string, pending = false): Promise<Task> {
    return this.store.transaction((tx) => {
      const task = this.require(tx, taskId);
      const result: Task = {
        ...task, viewerIssue: message, updatedAt: this.now(),
        ...(pending && task.viewer?.phase === "approval" ? { viewer: { ...task.viewer, phase: "deferred" } } : {}),
      };
      tx.saveTask(result);
      return result;
    });
  }

  /** Explicit same-coordinator presentation change, never implicit adoption/reparenting of live viewers. */
  async rebind(taskId: string, adoptUnowned: boolean): Promise<Task> {
    const snapshot = await this.refresh(taskId);
    if (snapshot.viewer && !["closed", "denied", "deferred"].includes(snapshot.viewer.phase)) {
      throw new CoordinatorError("Close/refresh an existing viewer and resolve pending/uncertain opens before rebinding.");
    }
    const owner = await this.store.transaction((tx) => tx.getFleet(this.domain)?.owner);
    if (!owner?.presentation) throw new CoordinatorError("Register a verified main session and parent first.");
    if (snapshot.owner ? !sameCoordinator(snapshot.owner, owner) : !adoptUnowned) {
      throw new CoordinatorError("Task belongs to another coordinator, or explicit adoptUnowned is required for a legacy task.");
    }
    await this.presentation(snapshot).verifyOwner(owner);
    return this.store.transaction((tx) => {
      const task = this.require(tx, taskId);
      if (JSON.stringify(task.owner) !== JSON.stringify(snapshot.owner)
        || JSON.stringify(task.session) !== JSON.stringify(snapshot.session)
        || JSON.stringify(task.viewer) !== JSON.stringify(snapshot.viewer)
        || JSON.stringify(tx.getFleet(this.domain)?.owner) !== JSON.stringify(owner)) {
        throw new CoordinatorError("Ownership changed while rebinding; inspect again.");
      }
      const { viewer: previous, terminalId: _terminal, ...rest } = task;
      const rebound: Task = {
        ...rest, owner, viewerIssue: "", updatedAt: this.now(),
        ...(task.owner ? { previousOwners: [...(task.previousOwners ?? []), task.owner] } : {}),
        ...(previous ? { previousViewers: [...(task.previousViewers ?? []), previous] } : {}),
      };
      tx.saveTask(rebound);
      return rebound;
    });
  }

  private async consume(taskId: string): Promise<Task> {
    const snapshot = await this.get(taskId);
    const viewer = snapshot.viewer;
    if (!viewer || viewer.phase !== "approval") return snapshot;
    const provider = this.presentation(snapshot);
    if (!snapshot.owner || JSON.stringify(snapshot.owner) !== JSON.stringify(viewer.plan.owner)) {
      throw new CoordinatorError("Viewer owner inputs changed after approval; resolve the old request before rebinding.");
    }
    const action = viewer.action;
    const decision = action.expiresAt && Date.parse(action.expiresAt) <= Date.parse(this.now())
      ? { approved: false as const, requestId: action.id, reason: "Expired." }
      : await this.gate.request(action);
    if (decision.requestId !== action.id) throw new CoordinatorError("Viewer approval response did not match its request.");
    if (decision.approved) {
      try { await provider.verifyOwner(snapshot.owner); }
      catch { return this.defer(taskId, "Parent needs rebinding before this viewer can open. No viewer was launched.", true); }
    }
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
        || JSON.stringify(task.owner) !== JSON.stringify(viewer.plan.owner)
        || JSON.stringify(action.details?.owner) !== JSON.stringify(task.owner)
        || JSON.stringify(action.details?.plan) !== JSON.stringify(viewer.plan)
        || JSON.stringify(action.details?.session) !== JSON.stringify(task.session)
        || action.details?.taskId !== task.id || action.kind !== "terminal.open"
        || action.details?.readOnly !== (viewer.plan.mode !== "interactive")
        || JSON.stringify(action.targets) !== JSON.stringify(this.action(task, viewer.plan).targets)
        || action.summary !== this.action(task, viewer.plan).summary) {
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
    } catch (error) {
      await this.store.transaction((tx) => {
        const task = this.require(tx, taskId);
        if (task.viewer?.action.id !== action.id) return;
        tx.saveTask({
          ...task, updatedAt: this.now(),
          ...(error instanceof ViewerParentUnavailableError ? { viewerIssue: error.message } : {}),
          viewer: {
            ...task.viewer, phase: error instanceof ViewerParentUnavailableError ? "deferred" : "uncertain",
            issue: error instanceof ViewerParentUnavailableError ? error.message
              : "Viewer opening was not acknowledged. It may exist; refresh/inspect it before proceeding. No automatic retry.",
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
      const rebound = JSON.stringify(snapshot.session) !== JSON.stringify(viewer.plan.session)
        || JSON.stringify(snapshot.owner) !== JSON.stringify(viewer.plan.owner);
      updated = rebound ? {
        ...rest, ...(terminal ? { terminal } : {}),
        phase: terminal || !viewer.terminal ? "uncertain" : "closed",
        issue: "Task session binding changed. Disconnect/inspect the previous viewer before requesting another; no session was changed by this refresh.",
      } : terminal ? { ...rest, phase: "open", terminal }
        : { ...rest, phase: viewer.phase === "open" ? "closed" : viewer.phase,
          issue: viewer.phase === "open" ? "Viewer disconnected; native execution/history was not changed."
             : "No live viewer was verified. Inspect hc ls --all; opening will not be retried automatically." };
      if (terminal && snapshot.owner && !rebound) {
        try { await provider.verifyOwner(snapshot.owner); }
        catch { updated = { ...updated, issue: "Parent needs rebinding. Existing viewer was retained; no reparenting or duplicate launch was attempted." }; }
      }
      if (terminal && !snapshot.owner) {
        updated = { ...updated, issue: "Legacy viewer has no verified coordinator owner. Close/refresh before explicit adoption; no reparenting was attempted." };
      }
    } catch {
      updated = { ...viewer, issue: "Viewer identity could not be verified. No terminal or native session was changed." };
    }
    return this.store.transaction((tx) => {
      const task = this.require(tx, taskId);
      if (JSON.stringify(task.viewer) !== JSON.stringify(viewer)
        || JSON.stringify(task.session) !== JSON.stringify(snapshot.session)
        || JSON.stringify(task.owner) !== JSON.stringify(snapshot.owner)) return task;
      const result: Task = { ...task, updatedAt: this.now(), viewer: updated };
      tx.saveTask(result);
      return result;
    });
  }
}
