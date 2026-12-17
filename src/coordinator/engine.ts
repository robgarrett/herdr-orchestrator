/**
 * Coordinates durable task submission, capacity reservations, approvals, and
 * agent lifecycle transitions. Claims precede external mutations; uncertain
 * outcomes retain state for inspection instead of triggering automatic replay.
 */

import { randomUUID } from "node:crypto";
import { isAbsolute, normalize } from "node:path";
import type { AgentSession, CreateSessionOptions, MessagePage, MessageQuery, PromptReceipt, PromptOutcome } from "../adapters/types.ts";
import type { CoordinatorStateStore, StateTransaction } from "../state/types.ts";
import { DenyByDefaultApprovalGate } from "./approval.ts";
import type { ActionKind, ActionRequest, ApprovalGate } from "./approval.ts";
import { SessionPolicy } from "./session-policy.ts";
import type { SessionRequest } from "./session-policy.ts";
import type { Coordinator, CoordinatorOptions, Task, TaskOperation } from "./types.ts";
import { ViewerCoordinator } from "./viewer.ts";
import type { SessionViewer, ViewerLocation } from "../herdr/viewer-types.ts";
import { GitWorktrees } from "../workspace/git-worktrees.ts";
import type { SessionViewerRegistry } from "../herdr/presentation-registry.ts";

export interface SubmitTask extends SessionRequest {
  readonly title: string;
  readonly brief: string;
  readonly worktree?: boolean;
  readonly coordinatorSessionId?: string;
}

import { CoordinatorError, CapacityError } from "./errors.ts";
export { CoordinatorError, CapacityError } from "./errors.ts";

function nonempty(value: string, label: string): void {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) {
    throw new CoordinatorError(`${label} must be non-empty and contain no NUL.`);
  }
}

function workerPrompt(task: Task): string {
  return task.reportRequested
    ? `${task.brief}\n\nBefore finishing, provide a final report to the coordinator covering the information requested in this task, what you did, relevant verification, and any failures, limitations, or unanswered items. Do not claim unverified results.`
    : task.brief;
}

/** On-demand scheduler. All durable claims precede external mutations; ambiguous mutations are never retried. */
export class CoordinatorEngine implements Coordinator {
  private readonly store: CoordinatorStateStore;
  private readonly policy: SessionPolicy;
  private readonly gate: ApprovalGate;
  private readonly options: CoordinatorOptions;
  private readonly now: () => string;
  private readonly viewers: ViewerCoordinator;
  private readonly workspaces: GitWorktrees;

  constructor(options: {
    store: CoordinatorStateStore;
    policy: SessionPolicy;
    coordinator: CoordinatorOptions;
    approvals?: ApprovalGate;
    now?: () => string;
    viewer?: SessionViewer;
    viewers?: SessionViewerRegistry;
    workspaces?: GitWorktrees;
  }) {
    nonempty(options.coordinator.domain, "Domain");
    if (!Number.isSafeInteger(options.coordinator.maxWorkingDelegates) || options.coordinator.maxWorkingDelegates < 1) {
      throw new CoordinatorError("Working-delegate limit must be a positive integer.");
    }
    this.store = options.store;
    this.policy = options.policy;
    this.options = { ...options.coordinator };
    this.gate = options.approvals ?? new DenyByDefaultApprovalGate();
    this.now = options.now ?? (() => new Date().toISOString());
    this.workspaces = options.workspaces ?? new GitWorktrees();
    this.viewers = new ViewerCoordinator({
      store: this.store, policy: this.policy, approvals: this.gate,
      domain: this.options.domain, now: this.now,
      ...(options.viewer === undefined ? {} : { provider: options.viewer }),
      ...(options.viewers === undefined ? {} : { providers: options.viewers }),
    });
  }

  async submit(input: SubmitTask, id: string = randomUUID()): Promise<Task> {
    nonempty(id, "Task ID");
    nonempty(input.title, "Title");
    nonempty(input.brief, "Brief");
    if (!isAbsolute(input.directory) || input.directory.includes("\0")) {
      throw new CoordinatorError("An absolute task directory is required.");
    }
    if (input.instructions !== undefined) nonempty(input.instructions, "Instructions");
    const { adapter, options } = this.policy.resolveCreate(input);
    const worktree = input.worktree ? await this.workspaces.plan(normalize(input.directory), id) : undefined;
    const task: Task = {
      id, domain: this.options.domain, title: input.title, brief: input.brief,
      directory: worktree?.path ?? normalize(input.directory), adapterId: adapter.id, status: "queued",
      createdAt: this.now(), updatedAt: this.now(),
      ...(options.model === undefined ? {} : { model: options.model }),
      ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
      ...(worktree ? { worktree } : {}),
      turn: 1, reportRequested: true,
    };
    return this.store.transaction((tx) => {
      if (tx.getTask(id)) throw new CoordinatorError("Task ID already exists.");
      const fleet = tx.getFleet(this.options.domain);
      if ((fleet && input.coordinatorSessionId !== fleet.target.sessionId)
        || (!fleet && input.coordinatorSessionId !== undefined)) {
        throw new CoordinatorError("Supply the registered main coordinatorSessionId for this domain; no task was queued.");
      }
      // Snapshot ownership when queuing. Later registration/rebinding of the
      // main agent must not silently move an existing task or its viewer.
      const owned = { ...task, ...(fleet?.owner ? { owner: fleet.owner } : {}) };
      tx.saveTask(owned);
      return owned;
    });
  }

  async enqueue(task: Task): Promise<void> {
    if (task.domain !== this.options.domain || task.status !== "queued" || task.session
      || task.operation || task.slotReserved || task.promptDelivered) {
      throw new CoordinatorError("Enqueue accepts only new queued tasks in this domain.");
    }
    await this.submit({
      title: task.title, brief: task.brief, directory: task.directory, adapterId: task.adapterId,
      ...(task.model === undefined ? {} : { model: task.model }),
      ...(task.instructions === undefined ? {} : { instructions: task.instructions }),
      ...(task.owner ? { coordinatorSessionId: task.owner.session.sessionId } : {}),
    }, task.id);
  }

  async getTask(id: string): Promise<Task | undefined> {
    const task = await this.store.getTask(id);
    return task?.domain === this.options.domain ? task : undefined;
  }

  listTasks(): Promise<readonly Task[]> { return this.store.listTasks(this.options.domain); }

  private require(tx: StateTransaction, id: string): Task {
    const task = tx.getTask(id);
    if (!task || task.domain !== this.options.domain) throw new CoordinatorError("Task not found in this domain.");
    return task;
  }

  private async task(id: string): Promise<Task> {
    const task = await this.getTask(id);
    if (!task) throw new CoordinatorError("Task not found in this domain.");
    return task;
  }

  private adapter(task: Task) {
    // Defaults were resolved at submission. Do not reinterpret a stored default as a forbidden override.
    if (task.session) this.validateHandle(task, task.session);
    return this.policy.resolveSession(task.session ?? {
      adapterId: task.adapterId, sessionId: "uncreated", directory: task.directory,
    });
  }

  private createOptions(task: Task): CreateSessionOptions {
    return {
      directory: task.directory, title: task.title,
      ...(task.model === undefined ? {} : { model: task.model }),
      ...(task.instructions === undefined ? {} : { instructions: task.instructions }),
    };
  }

  private action(task: Task, kind: ActionKind): ActionRequest {
    return {
      id: randomUUID(), kind,
      summary: `${kind} for task ${task.id}: ${task.title}`,
      targets: [
        task.directory, `adapter:${task.adapterId}`,
        ...(task.session ? [`session:${task.session.sessionId}`, `connection:${task.session.connectionId ?? "local"}`] : []),
      ],
      details: {
        taskId: task.id,
        ...(kind === "workspace.create" ? { worktree: task.worktree }
          : kind === "agent.start" ? { options: this.createOptions(task) }
          : { session: task.session, ...(kind === "agent.send" ? { prompt: workerPrompt(task) } : {}) }),
      },
      expiresAt: new Date(Date.parse(this.now()) + 15 * 60_000).toISOString(),
    };
  }

  private reserve(tx: StateTransaction, task: Task): void {
    // Capacity follows durable reservations, not the latest "working" report.
    // A blocked or uncertain worker may still be active and must retain its slot.
    if (!task.slotReserved && tx.listTasks().filter((candidate) => candidate.slotReserved).length >= this.options.maxWorkingDelegates) {
      throw new CapacityError("Working-delegate limit reached; blocked and uncertain tasks also reserve slots.");
    }
  }

  async dispatch(taskId: string): Promise<void> {
    const initial = await this.task(taskId);
    this.adapter(initial); // Enforce the current allowlist even on previously saved work.
    await this.store.transaction((tx) => {
      const task = this.require(tx, taskId);
      if (task.operation) return;
      if (task.status !== "queued" || task.promptDelivered) throw new CoordinatorError("Task is not queued for dispatch.");
      this.reserve(tx, task);
      const kind = task.worktree?.phase === "planned" ? "workspace.create" : task.session ? "agent.send" : "agent.start";
      // Reserve capacity in the same transaction that creates the operation.
      // Competing dispatchers must see the reservation before either makes I/O.
      tx.saveTask({
        ...task, status: "waiting-for-user", slotReserved: true, updatedAt: this.now(),
        operation: { action: this.action(task, kind), phase: "approval" },
      });
    });
    await this.drive(taskId);
    await this.viewers.openDefault(taskId);
  }

  /** Authorizes each mutation separately. At most worktree creation + session creation + initial send. */
  private async drive(taskId: string): Promise<void> {
    // A fresh task needs at most three separately authorized mutations:
    // prepare its worktree, create its session, then send its initial brief.
    // Stop at a pending decision instead of holding a transaction while waiting.
    for (let step = 0; step < 3; step++) {
      const snapshot = await this.task(taskId);
      const operation = snapshot.operation;
      if (!operation || operation.phase !== "approval") return;
      const adapter = this.adapter(snapshot);
      const action = operation.action;
      const decision = action.expiresAt && Date.parse(action.expiresAt) <= Date.parse(this.now())
        ? { approved: false as const, requestId: action.id, reason: "Approval expired." }
        : await this.gate.request(action);
      if (decision.requestId !== action.id) throw new CoordinatorError("Approval response did not match the exact request.");
      if (!decision.approved) {
        await this.store.transaction((tx) => {
          const task = this.require(tx, taskId);
          if (task.operation?.action.id !== action.id || task.operation.phase !== "approval") return;
          if (decision.pending) {
            tx.saveTask({ ...task, issue: "Awaiting human approval.", updatedAt: this.now() });
          } else {
            const { operation: _operation, ...rest } = task;
            const previous = action.kind === "task.reconcile"
              ? action.details?.previousOperation as TaskOperation | undefined : undefined;
            // Denying recovery must restore the unresolved operation that
            // preceded it; denial is not evidence that native work stopped.
            tx.saveTask({
              ...rest,
              ...(previous === undefined ? {} : { operation: previous }),
              status: action.kind === "task.reconcile" ? action.details?.previousStatus as Task["status"] : "parked",
              slotReserved: action.kind === "task.reconcile" ? Boolean(action.details?.previousSlotReserved) : Boolean(task.session),
              issue: "Approval denied or expired. No mutation was performed.", updatedAt: this.now(),
            });
          }
        });
        return;
      }
      // Approval may outlive the snapshot above or be observed by several
      // processes. Recheck its exact inputs and claim execution atomically;
      // only the process that changes approval -> executing may perform I/O.
      const claimed = await this.store.transaction((tx) => {
        const task = this.require(tx, taskId);
        if (task.operation?.action.id !== action.id || task.operation.phase !== "approval") return undefined;
        if (JSON.stringify(task.operation.action) !== JSON.stringify(action)) {
          throw new CoordinatorError("Approved action inputs changed before execution.");
        }
        this.assertApprovedInputs(task, action);
        if (action.expiresAt && Date.parse(action.expiresAt) <= Date.parse(this.now())) {
          throw new CoordinatorError("Approval expired before execution; request dispatch again to record expiry.");
        }
        this.reserve(tx, task);
        const updated: Task = {
          ...task, status: "working", slotReserved: true, updatedAt: this.now(),
          operation: { action, phase: "executing", ownerPid: process.pid },
        };
        tx.saveTask(updated);
        return updated;
      });
      if (!claimed) return; // Another process claimed this exact operation.
      let session = claimed.session;
      try {
        let recovered: Task | undefined;
        let receipt: PromptReceipt | void = undefined;
        switch (action.kind) {
          case "workspace.create":
            if (!claimed.worktree) throw new Error("No planned worktree.");
            await this.workspaces.create(claimed.worktree);
            break;
          case "agent.start": {
            const created = await adapter.createSession(this.createOptions(claimed));
            this.validateHandle(claimed, created);
            session = created;
            break;
          }
          case "agent.send":
            if (!session) throw new Error("No session.");
            receipt = await adapter.sendPrompt(session, workerPrompt(claimed));
            break;
          case "agent.interrupt":
            if (!session) throw new Error("No session.");
            await adapter.interrupt(session);
            break;
          case "agent.resume":
            if (!session) throw new Error("No session.");
            await adapter.resumeSession(session);
            break;
          case "task.reconcile":
            recovered = await this.recovered(claimed, action);
            break;
          default: throw new Error("Unsupported agent operation.");
        }
        await this.store.transaction((tx) => {
          const task = this.require(tx, taskId);
          if (task.operation?.action.id !== action.id || task.operation.phase !== "executing") {
            throw new CoordinatorError("Operation ownership changed; inspect native state.");
          }
          const { operation: _operation, issue: _issue, agentStatus: _status, ...rest } = task;
          if (recovered) {
            tx.saveTask({
              ...recovered, ...(task.viewer ? { viewer: task.viewer } : {}),
              ...(task.terminalId ? { terminalId: task.terminalId } : {}),
            });
          } else if (action.kind === "workspace.create") {
            const prepared: Task = { ...rest, worktree: { ...task.worktree!, phase: "ready" }, updatedAt: this.now() };
            tx.saveTask({ ...prepared, operation: { action: this.action(prepared, "agent.start"), phase: "approval" } });
          } else if (action.kind === "agent.start") {
            // Session creation does not authorize prompt delivery. Persist the
            // new handle and request a distinct approval for the initial send.
            const created: Task = { ...rest, session: session!, updatedAt: this.now(), status: "waiting-for-user" };
            tx.saveTask({ ...created, operation: { action: this.action(created, "agent.send"), phase: "approval" } });
          } else {
            tx.saveTask({
              ...rest, status: action.kind === "agent.send" ? "working" : "waiting-for-user", updatedAt: this.now(),
              ...(action.kind === "agent.send" ? { promptDelivered: true, observedWorking: false } : {}),
              ...(action.kind === "agent.send" && receipt ? { promptReceipt: receipt } : {}),
              ...(action.kind === "agent.interrupt" ? { interruptRequested: true } : {}),
            });
          }
        });
      } catch (error) {
        // Failure may mean the external mutation succeeded but its response
        // was lost. Preserve the claim/slot as uncertain instead of requeuing:
        // retrying could duplicate a session, prompt, or workspace operation.
        await this.store.transaction((tx) => {
          const task = this.require(tx, taskId);
          if (task.operation?.action.id !== action.id) return;
          let retainedSession = session ?? task.session;
          // Setup errors may retain an already-created handle. Preserve it, never roll back the native session.
          if (action.kind === "agent.start" && error && typeof error === "object" && "session" in error) {
            try {
              this.validateHandle(task, error.session as AgentSession);
              retainedSession = error.session as AgentSession;
            } catch { /* Invalid handles are not adopted. */ }
          }
          tx.saveTask({
            ...task, ...(retainedSession ? { session: retainedSession } : {}), status: "waiting-for-user", slotReserved: true,
             operation: { action, phase: "uncertain" }, updatedAt: this.now(),
            ...(action.kind === "workspace.create" && task.worktree ? { worktree: { ...task.worktree, phase: "uncertain" } } : {}),
            issue: "Agent operation failed or its acknowledgement was lost. Inspect native state and reconcile; do not retry blindly.",
          });
        });
        return;
      }
    }
  }

  private validateHandle(task: Task, session: AgentSession): void {
    if (!session || session.adapterId !== task.adapterId || typeof session.sessionId !== "string" || !session.sessionId
      || typeof session.directory !== "string" || normalize(session.directory) !== task.directory) {
      throw new CoordinatorError("Agent returned a different session identity or directory.");
    }
  }

  private assertApprovedInputs(task: Task, action: ActionRequest): void {
    const expected = this.action(task, action.kind);
    const targets = action.kind === "task.reconcile"
      ? [...expected.targets, `adopt-session:${action.details?.nativeSessionId}`] : expected.targets;
    const changed = action.summary !== expected.summary
      || JSON.stringify(action.targets) !== JSON.stringify(targets)
      || action.details?.taskId !== task.id
      || (action.kind === "workspace.create"
        ? JSON.stringify(action.details?.worktree) !== JSON.stringify(task.worktree)
        : action.kind === "agent.start"
        ? JSON.stringify(action.details?.options) !== JSON.stringify(this.createOptions(task))
        : JSON.stringify(action.details?.session) !== JSON.stringify(task.session))
      || (action.kind === "agent.send" && action.details?.prompt !== workerPrompt(task));
    if (changed) throw new CoordinatorError("Task inputs no longer match the exact authorized action.");
  }

  async refresh(taskId: string): Promise<Task> {
    const snapshot = await this.task(taskId);
    if (!snapshot.session || snapshot.operation || snapshot.status === "done") return snapshot;
    let status;
    try { status = await this.adapter(snapshot).getStatus(snapshot.session); }
    catch { status = { state: "unknown" as const, message: "Could not verify native session status. No work was replayed." }; }
    let outcome: PromptOutcome = "unknown";
    const adapter = this.adapter(snapshot);
    if ((status.state === "idle" || status.state === "error") && snapshot.promptReceipt && adapter.getPromptOutcome) {
      try { outcome = await adapter.getPromptOutcome(snapshot.session, snapshot.promptReceipt); }
      catch { /* Missing proof never becomes completion. */ }
    }
    // Native reads happen outside the transaction. Apply their result only if
    // this is still the same session, turn, and task revision; a concurrent
    // follow-up or operation must not inherit stale completion evidence.
    return this.store.transaction((tx) => {
      const task = this.require(tx, taskId);
      if (task.operation || JSON.stringify(task.session) !== JSON.stringify(snapshot.session)
        || task.turn !== snapshot.turn || task.updatedAt !== snapshot.updatedAt || task.status === "done") return task;
      const { issue: _issue, ...rest } = task;
      let updated: Task = { ...rest, agentStatus: status, updatedAt: this.now() };
      if (status.state === "working") {
        updated = { ...updated, status: "working", slotReserved: true, observedWorking: true };
      } else if ((status.state === "idle" || status.state === "error")
        && (outcome === "succeeded" || outcome === "interrupted" || outcome === "failed")) {
        // "Review" means execution has ended, not that the user's goal passed.
        // Failed/interrupted runs also release capacity but retain a review issue.
        updated = { ...updated, status: "review", slotReserved: false,
          ...(outcome !== "succeeded" ? { issue: `Native execution ${outcome}; review the result before continuing.` } : {}) };
      } else if (status.state === "idle" && task.promptDelivered
        && !task.promptReceipt && (task.observedWorking || task.interruptRequested)) {
        // Older adapters without receipts need an observed work/interrupt
        // transition. Receipt-capable adapters must use correlated proof above.
        updated = { ...updated, status: "review", slotReserved: false };
      } else if (status.state === "idle" && task.status === "review") {
        updated = { ...updated, slotReserved: false };
      } else {
        // Idle without evidence of this turn's execution can be a queue race.
        // Keep the reservation until completion can be verified or reconciled.
        updated = {
          ...updated, status: "waiting-for-user", slotReserved: true,
          issue: status.state === "idle"
            ? "No execution was observed after prompt acknowledgement. Inspect results and reconcile before releasing the slot."
            : "Native execution is blocked, failed, unloaded, or unverified. Inspect the session.",
        };
      }
      tx.saveTask(updated);
      return updated;
    });
  }

  private async requestOperation(taskId: string, kind: "agent.interrupt" | "agent.resume"): Promise<Task> {
    const snapshot = await this.task(taskId);
    const adapter = this.adapter(snapshot);
    if (!adapter.capabilities()[kind === "agent.interrupt" ? "interrupt" : "resumeSession"]) {
      throw new CoordinatorError("Adapter does not support this operation.");
    }
    await this.store.transaction((tx) => {
      const task = this.require(tx, taskId);
      if (!task.session || task.status === "done" || task.operation) {
        throw new CoordinatorError("Task must have a session and no pending operation.");
      }
      this.reserve(tx, task);
      tx.saveTask({
        ...task, slotReserved: true, status: "waiting-for-user", updatedAt: this.now(),
        operation: { action: this.action(task, kind), phase: "approval" },
      });
    });
    await this.drive(taskId);
    return this.task(taskId);
  }

  interrupt(taskId: string): Promise<Task> { return this.requestOperation(taskId, "agent.interrupt"); }
  resume(taskId: string): Promise<Task> { return this.requestOperation(taskId, "agent.resume"); }

  /** Stop queued work without creating a worker; running work uses the normal interrupt policy. */
  async stop(taskId: string): Promise<Task> {
    const snapshot = await this.task(taskId);
    if (snapshot.session && !snapshot.operation) return this.interrupt(taskId);
    return this.store.transaction((tx) => {
      const task = this.require(tx, taskId);
      if (task.session || task.operation || task.status !== "queued") {
        throw new CoordinatorError("Only untouched queued work can be cancelled. Inspect pending/uncertain operations before stopping.");
      }
      const updated: Task = {
        ...task, status: "parked", slotReserved: false, updatedAt: this.now(),
        issue: "Queued task stopped before launch; no session or worktree was created.",
      };
      tx.saveTask(updated);
      return updated;
    });
  }

  /** Reuse an inactive worker for a new explicit turn; never replay an old brief or overlap execution. */
  async send(taskId: string, brief: string): Promise<Task> {
    nonempty(brief, "Brief");
    const snapshot = await this.refresh(taskId);
    if (snapshot.agentStatus?.state !== "idle") throw new CoordinatorError("Follow-up requires verified native idle.");
    await this.store.transaction((tx) => {
      const task = this.require(tx, taskId);
      if (task.status !== "review" || task.slotReserved || task.operation || !task.session
        || JSON.stringify(task) !== JSON.stringify(snapshot) || (task.worktree && task.worktree.phase !== "ready")) {
        throw new CoordinatorError("Follow-up requires an inactive task in review and an intact workspace.");
      }
      const { promptReceipt: _receipt, interruptRequested: _interrupt, issue: _issue, ...rest } = task;
      // A new turn reuses the native session but not its old completion evidence.
      // Retain prior briefs for review while dispatch handles the new send.
      tx.saveTask({
        ...rest, brief, previousBriefs: [...(task.previousBriefs ?? []), task.brief],
        turn: (task.turn ?? 1) + 1, promptDelivered: false, observedWorking: false, reportRequested: true,
        status: "queued", updatedAt: this.now(),
      });
    });
    try { await this.dispatch(taskId); }
    catch (error) { if (!(error instanceof CapacityError)) throw error; }
    return this.task(taskId);
  }

  async retry(taskId: string): Promise<Task> {
    return this.store.transaction((tx) => {
      const task = this.require(tx, taskId);
      if (task.operation || task.promptDelivered || task.status !== "parked") {
        throw new CoordinatorError("Only denied/expired, undelivered tasks can be requeued.");
      }
      const { issue: _issue, ...rest } = task;
      const updated: Task = { ...rest, status: "queued", updatedAt: this.now() };
      tx.saveTask(updated);
      return updated;
    });
  }

  async complete(taskId: string): Promise<Task> {
    return this.store.transaction((tx) => {
      const task = this.require(tx, taskId);
      if (task.status !== "review" || task.operation || task.slotReserved) throw new CoordinatorError("Only reviewed, inactive tasks can be marked done.");
      const updated: Task = { ...task, status: "done", updatedAt: this.now() };
      tx.saveTask(updated);
      return updated;
    });
  }

  async getMessages(taskId: string, query?: MessageQuery): Promise<MessagePage> {
    const task = await this.task(taskId);
    if (!task.session) throw new CoordinatorError("Task has no known session.");
    return this.adapter(task).getMessages(task.session, query);
  }

  /** Explicit optional presentation; never dispatches/resumes/sends work. */
  openViewer(taskId: string, location?: ViewerLocation): Promise<Task> {
    return this.viewers.open(taskId, location);
  }

  refreshViewer(taskId: string): Promise<Task> { return this.viewers.refresh(taskId); }

  rebindViewer(taskId: string, adoptUnowned = false): Promise<Task> {
    return this.viewers.rebind(taskId, adoptUnowned);
  }

  async tick(): Promise<readonly Task[]> {
    for (const task of await this.listTasks()) {
      if (task.session && !task.operation && task.slotReserved && task.status !== "done") await this.refresh(task.id);
    }
    for (const task of await this.listTasks()) {
      if (task.status === "queued" || task.operation?.phase === "approval") {
        try { await this.dispatch(task.id); }
        catch (error) {
          if (!(error instanceof CapacityError)) throw error;
          // A full queue is normal. Other tasks can still be inspected/approved independently.
        }
      }
    }
    return this.listTasks();
  }

  /** Request a human-approved rebind/outcome reconciliation. Never automatically replays work. */
  async requestReconciliation(taskId: string, nativeSessionId?: string): Promise<Task> {
    const snapshot = await this.task(taskId);
    if (snapshot.status === "done") throw new CoordinatorError("Completed tasks cannot be rebound.");
    if (snapshot.operation?.action.kind === "task.reconcile" && snapshot.operation.phase === "approval") {
      await this.drive(taskId);
      return this.task(taskId);
    }
    if (snapshot.operation?.phase === "approval") throw new CoordinatorError("Resolve the pending approval before reconciliation.");
    this.assertOwnerStopped(snapshot.operation);
    const id = nativeSessionId ?? snapshot.session?.sessionId;
    if (!id) throw new CoordinatorError("Provide the native session ID found through manual inspection.");
    nonempty(id, "Native session ID");
    this.adapter(snapshot);
    await this.store.transaction((tx) => {
      const task = this.require(tx, taskId);
      if (JSON.stringify(task) !== JSON.stringify(snapshot)) throw new CoordinatorError("Task changed; inspect again.");
      this.reserve(tx, task);
      const base = this.action(task, "task.reconcile");
      const action: ActionRequest = {
        ...base, targets: [...base.targets, `adopt-session:${id}`],
        details: {
          ...base.details, nativeSessionId: id,
          previousStatus: task.status, previousSlotReserved: Boolean(task.slotReserved),
          ...(task.operation === undefined ? {} : { previousOperation: task.operation }),
          warning: "Inspect native identity/outcome and ensure the previous owner has stopped. Reconciliation can release a slot and will never resend the brief.",
        },
      };
      tx.saveTask({
        ...task, status: "waiting-for-user", slotReserved: true, updatedAt: this.now(),
        operation: { action, phase: "approval" },
      });
    });
    await this.drive(taskId);
    return this.task(taskId);
  }

  private assertOwnerStopped(operation: TaskOperation | undefined): void {
    if (operation?.phase === "executing" && operation.ownerPid) {
      let alive = true;
      try { process.kill(operation.ownerPid, 0); }
      catch (error) { alive = (error as NodeJS.ErrnoException).code !== "ESRCH"; }
      if (alive) throw new CoordinatorError("The operation owner may still be running; reconciliation was refused.");
    }
  }

  private async recovered(task: Task, action: ActionRequest): Promise<Task> {
    let previous = action.details?.previousOperation as TaskOperation | undefined;
    // A recovery request can itself lose its acknowledgement. Unwrap nested
    // recovery attempts to inspect the original operation and its owner.
    while (previous?.action.kind === "task.reconcile") {
      previous = previous.action.details?.previousOperation as TaskOperation | undefined;
    }
    this.assertOwnerStopped(previous);
    const id = action.details?.nativeSessionId;
    if (typeof id !== "string") throw new CoordinatorError("No recovery identity was approved.");
    const adapter = this.adapter(task);
    const session = adapter.attachSession
      ? await adapter.attachSession(id, task.directory)
      : { adapterId: task.adapterId, sessionId: id, directory: task.directory };
    this.validateHandle(task, session);
    const status = await adapter.getStatus(session);
    const { operation: _operation, issue: _issue, ...rest } = task;
    // An uncertain send is treated as potentially delivered after human-approved
    // reconciliation. This deliberately favors inspection over replaying a brief
    // that the native agent may already have executed.
    const delivered = task.promptDelivered || previous?.action.kind === "agent.send" || status.state === "working";
    return {
      ...rest, session, agentStatus: status, promptDelivered: Boolean(delivered), updatedAt: this.now(),
      status: status.state === "idle" && delivered ? "review" : status.state === "working" ? "working" : "waiting-for-user",
      slotReserved: !(status.state === "idle" && delivered),
      ...(status.state === "working" ? { observedWorking: true } : {}),
      ...(status.state === "idle" && !delivered ? {
        status: "parked" as const, slotReserved: false,
        issue: "Session rebound without resending the brief. Explicitly requeue to request a new send approval.",
      } : {}),
    };
  }
}
