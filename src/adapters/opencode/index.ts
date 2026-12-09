/**
 * Implements the generic agent contract using OpenCode's server-owned sessions.
 * Translates lifecycle, title, history, and event operations while checking
 * native identity, server affinity, and evidence of prompt execution.
 */

import { isAbsolute, normalize } from "node:path";
import { isSessionNotFoundError, isUnauthorizedError } from "@opencode/client";
import type { OpenCodeClient, SessionInfo, SessionMessageInfo, OpenCodeEvent } from "@opencode/client";
import type {
  AgentAdapter, AgentCapabilities, AgentEvent, AgentSession, AgentStatus,
  CreateSessionOptions, MessagePage, MessageQuery, ModelSelection, PendingNativeRequest, PromptReceipt, PromptOutcome,
} from "../types.ts";
import { createOpenCodeConnectionProvider } from "./connection.ts";
import type { OpenCodeConnection, OpenCodeConnectionOptions } from "./connection.ts";
import { OpenCodeAdapterError, OpenCodeSessionSetupError } from "./errors.ts";
import { decodeCursor, encodeCursor, projectMessage } from "./messages.ts";

const WATCH_TYPES = [
  "session.execution.started", "session.execution.succeeded", "session.execution.failed",
  "session.execution.interrupted", "session.status", "session.idle", "session.text.ended",
  "session.compaction.ended", "session.deleted", "session.moved", "session.archived",
  "permission.asked", "permission.replied", "form.created", "form.replied", "form.cancelled",
] as const;

type RequestOptions = NonNullable<Parameters<OpenCodeClient["session"]["get"]>[1]>;

export interface OpenCodeAdapterOptions extends OpenCodeConnectionOptions {
  readonly connection?: () => Promise<OpenCodeConnection>;
  readonly agentId?: string;
  readonly requestTimeoutMs?: number;
}

const validSessionId = (id: string): boolean => /^ses_[a-zA-Z0-9]+$/.test(id);

// Native action/resources, form titles, metadata and fields can contain secrets
// or prompts. Only known action labels are safe to project verbatim.
const permissionActions: Readonly<Record<string, string>> = {
  shell: "Run a shell command",
  bash: "Run a shell command",
  read: "Read a file",
  edit: "Modify a file",
  write: "Write a file",
  "tool.use": "Use a tool",
  "provider.use": "Use a provider",
  "integration.connect": "Connect an integration",
  "integration.use": "Use an integration",
  "mcp.use": "Use an MCP service",
  "skill.use": "Use a skill",
  "plugin.use": "Use a plugin",
  "websearch.use": "Use web search",
};

function pendingRequests(permissions: readonly unknown[], forms: readonly unknown[]): PendingNativeRequest[] {
  const requests: PendingNativeRequest[] = [];
  for (const request of permissions.slice(0, 5)) {
    const action = request && typeof request === "object" && "action" in request
      ? request.action : undefined;
    const summary = typeof action === "string" && Object.hasOwn(permissionActions, action)
      ? permissionActions[action] : undefined;
    requests.push(summary && typeof action === "string"
      ? { category: "permission", summary, action }
      : { category: "permission", summary: "Native permission requested" });
  }
  for (const _form of forms.slice(0, Math.max(0, 5 - requests.length))) {
    requests.push({ category: "question", summary: "Native question or form requires an answer" });
  }
  return requests;
}

function modelRef(model: ModelSelection) {
  const separator = model.modelId.indexOf("/");
  if (separator < 1 || separator === model.modelId.length - 1 || /\s/.test(model.modelId)) {
    throw new Error("OpenCode model IDs must use provider/model form.");
  }
  return {
    providerID: model.modelId.slice(0, separator),
    id: model.modelId.slice(separator + 1),
    ...(model.variant !== undefined ? { variant: model.variant } : {}),
  };
}

function eventSessionId(event: OpenCodeEvent): string | undefined {
  const data = event.data;
  if ("sessionID" in data && typeof data.sessionID === "string") return data.sessionID;
  if (event.type === "form.created") return event.data.form.sessionID;
  return undefined;
}

/** V2 server-owned sessions; no CLI/TUI lifecycle or private database access. */
export class OpenCodeAdapter implements AgentAdapter {
  readonly id = "opencode";
  readonly displayName = "OpenCode";
  private readonly connect: () => Promise<OpenCodeConnection>;
  private readonly agentId: string | undefined;
  private readonly timeoutMs: number;

  constructor(options: OpenCodeAdapterOptions = {}) {
    this.connect = options.connection ?? createOpenCodeConnectionProvider(options);
    this.agentId = options.agentId;
    this.timeoutMs = options.requestTimeoutMs ?? 10_000;
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs < 1) throw new Error("Request timeout must be a positive integer.");
  }

  capabilities(): AgentCapabilities {
    return {
      createSession: true, resumeSession: true, sendPrompt: true,
      getStatus: true, getMessages: true, interrupt: true, events: true,
      renameSession: true,
    };
  }

  async createSession(options: CreateSessionOptions): Promise<AgentSession> {
    if (!isAbsolute(options.directory)) throw new Error("OpenCode requires an absolute working directory.");
    const model = options.model ? modelRef(options.model) : undefined;
    const connection = await this.call("connect", this.connect);
    const info = await this.call("createSession", () => connection.client.session.create({
      location: { directory: options.directory },
      metadata: { "orchestrator.adapter": this.id },
      ...(options.title !== undefined ? { title: options.title } : {}),
      ...(this.agentId !== undefined ? { agent: this.agentId } : {}),
      ...(model ? { model } : {}),
      // Preserve server/agent permission defaults: do not insert allow rules.
    }, this.requestOptions()));
    const session = this.handle(info, connection);
    const instructions = options.instructions;
    if (instructions !== undefined) {
      try {
        await this.call("setInstructions", () => connection.client.experimental.session.instructions.entry.put({
          sessionID: session.sessionId, key: "herdr-orchestrator", value: instructions,
        }, this.requestOptions()));
      } catch {
        throw new OpenCodeSessionSetupError(session);
      }
    }
    return session;
  }

  /** Bind an existing session through read-only API calls; no prompt or TUI starts. */
  async attachSession(sessionId: string, directory: string): Promise<AgentSession> {
    if (!validSessionId(sessionId) || !isAbsolute(directory)) throw new Error("Invalid OpenCode session ID or directory.");
    const connection = await this.call("connect", this.connect);
    const info = await this.call("attachSession", () => connection.client.session.get({ sessionID: sessionId }, this.requestOptions()));
    const session = this.handle(info, connection);
    if (session.sessionId !== sessionId || normalize(session.directory) !== normalize(directory)) {
      throw new Error("OpenCode session identity or directory does not match the requested attachment.");
    }
    return session;
  }

  /** Generic rename converted to OpenCode's native title update; never prompts or resumes. */
  async renameSession(sessionId: string, title: string): Promise<AgentSession> {
    if (!validSessionId(sessionId)) throw new Error("Invalid OpenCode session ID.");
    const clean = title.trim();
    if (!clean || clean.length > 120 || /[\x00-\x1f\x7f]/.test(clean)) {
      throw new Error("An OpenCode session title must be 1-120 printable characters.");
    }
    // Presentation discovered a native ID, not a previously bound AgentSession.
    // Read it from the current authority first and validate the returned identity
    // before issuing a mutation against that same connection.
    const connection = await this.call("connect", this.connect);
    const info = await this.call("renameSession", () => connection.client.session.get({ sessionID: sessionId }, this.requestOptions()));
    const session = this.handle(info, connection);
    if (session.sessionId !== sessionId) throw new Error("OpenCode returned a different session.");
    if (info.time.archived !== undefined) throw new Error("Cannot rename an archived OpenCode session.");
    // Updating only title leaves permissions, metadata, and archival state intact.
    // Sending a "/rename" prompt instead would enqueue conversational work rather
    // than reliably invoke this native session-management operation.
    await this.call("renameSession", () => connection.client.session.update({
      sessionID: sessionId, title: clean,
    }, this.requestOptions()));
    return session;
  }

  async resumeSession(session: AgentSession): Promise<void> {
    const { info } = await this.readSession(session);
    if (info.time.archived !== undefined) throw new Error("OpenCode session is archived; unarchive it explicitly before resuming.");
    // The saved server session already exists; the next send starts work when idle.
    // Resume does not replay queued prompts, fork history, or launch another TUI.
  }

  async sendPrompt(session: AgentSession, prompt: string): Promise<PromptReceipt> {
    this.validateSession(session);
    if (!prompt.trim() || prompt.includes("\0")) throw new Error("A non-empty OpenCode prompt without NUL characters is required.");
    const status = await this.getStatus(session);
    if (status.state === "blocked" || status.state === "unknown") {
      throw new Error("OpenCode session is blocked or unverified; no prompt was sent.");
    }
    const { connection, info } = await this.readSession(session);
    if (info.time.archived !== undefined) throw new Error("Cannot send to an archived OpenCode session.");
    const acknowledgement = await this.call("sendPrompt", () => connection.client.session.prompt({
      sessionID: session.sessionId, text: prompt, delivery: "queue", resume: true,
    }, this.requestOptions()));
    if (!acknowledgement || acknowledgement.sessionID !== session.sessionId || !acknowledgement.id
      || !Number.isFinite(acknowledgement.time?.created)) {
      throw new Error("Invalid OpenCode prompt acknowledgement; inspect the inbox before retrying.");
    }
    // Acknowledgement means queued, not that the model completed its task.
    return { id: acknowledgement.id, createdAt: acknowledgement.time.created };
  }

  /** Read exact delivered message + server execution timestamps; old outcomes cannot finish new queued work. */
  async getPromptOutcome(session: AgentSession, receipt: PromptReceipt): Promise<PromptOutcome> {
    if (!receipt.id || !Number.isFinite(receipt.createdAt)) throw new Error("Invalid prompt receipt.");
    const { connection, info } = await this.readSession(session);
    const inbox = await this.call("inbox", () => connection.client.session.inbox.list({
      sessionID: session.sessionId,
    }, this.requestOptions()));
    if (!Array.isArray(inbox) || inbox.some((item) => item.sessionID !== session.sessionId)) throw new Error("Invalid session inbox.");
    // An idle snapshot can arrive before a queued prompt begins. Pending inbox
    // entries therefore take precedence over the session's last recorded outcome.
    if (inbox.length) return "pending";
    // The session retains outcomes across turns. Require an execution interval
    // starting no earlier than this receipt, or an old success could complete
    // newly queued work that has not actually run.
    if (!["succeeded", "failed", "interrupted"].includes(info.outcome ?? "")
      || info.time.busy === undefined || info.time.idle === undefined
      || !Number.isFinite(info.time.busy) || !Number.isFinite(info.time.idle)
      || info.time.busy < receipt.createdAt || info.time.idle < info.time.busy) return "unknown";
    // Timestamp evidence is not enough by itself: confirm this exact queued
    // message is present as a delivered user message in native history.
    const message = await this.call("deliveredPrompt", () => connection.client.session.message.get({
      sessionID: session.sessionId, messageID: receipt.id,
    }, this.requestOptions()));
    if (message.id !== receipt.id || message.type !== "user") return "unknown";
    // Recheck execution/permissions after reading history. Never release a running or blocked session.
    const status = await this.getStatus(session);
    if (status.state !== "idle" && status.state !== "error") return "pending";
    return info.outcome ?? "unknown";
  }

  getStatus(session: AgentSession): Promise<AgentStatus> {
    return this.status(session);
  }

  async getMessages(session: AgentSession, query: MessageQuery = {}): Promise<MessagePage> {
    this.validateSession(session);
    const limit = query.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("Message limit must be between 1 and 500.");
    const cursor = query.cursor === undefined ? undefined : decodeCursor(query.cursor, session);
    const { connection } = await this.readSession(session);
    const response = await this.call("getMessages", () => connection.client.message.list({
      sessionID: session.sessionId, limit,
      ...(cursor ? { cursor } : { order: "asc" }),
    }, this.requestOptions()));
    if (!response || !Array.isArray(response.data) || !response.cursor || typeof response.cursor !== "object") {
      throw new Error("Invalid OpenCode message page.");
    }
    return {
      messages: response.data.flatMap((message) => {
        const projected = projectMessage(message);
        return projected ? [projected] : [];
      }),
      ...(response.cursor.next ? { nextCursor: encodeCursor(response.cursor.next, session) } : {}),
    };
  }

  async interrupt(session: AgentSession): Promise<void> {
    const status = await this.getStatus(session);
    if (status.state === "blocked" || status.state === "unknown") throw new Error("Refusing to interrupt a blocked or unverified OpenCode session.");
    if (status.state !== "working") return;
    const { connection } = await this.readSession(session);
    const result = await this.call("interrupt", () => connection.client.session.interrupt({
      sessionID: session.sessionId, resume: false,
    }, this.requestOptions()));
    if (!result || typeof result.interrupted !== "boolean") throw new Error("Invalid OpenCode interrupt acknowledgement.");
    // interrupted:false is a normal race with an already-idle session. No deletion.
  }

  async *watch(session: AgentSession, signal: AbortSignal): AsyncIterable<AgentEvent> {
    signal.throwIfAborted();
    const { connection } = await this.readSession(session, signal);
    try {
      for await (const event of connection.client.event.subscribe({ types: WATCH_TYPES, signal })) {
        if (signal.aborted) return;
        if (event.type === "server.connected") {
          yield { type: "status", status: await this.status(session, signal) };
          continue;
        }
        if (eventSessionId(event) !== session.sessionId) continue;
        switch (event.type) {
          case "session.deleted":
          case "session.moved":
          case "session.archived":
            yield { type: "status", status: { state: "unknown", message: "Session was deleted, moved, or archived; reattach explicitly." } };
            return;
          case "session.text.ended": {
            const message: SessionMessageInfo = await this.call("watchMessage", () => connection.client.session.message.get({
              sessionID: session.sessionId, messageID: event.data.assistantMessageID,
            }, this.requestOptions(signal)));
            if (message.id !== event.data.assistantMessageID) throw new Error("OpenCode returned a different event message.");
            const projected = projectMessage(message);
            if (projected) yield { type: "message", message: projected };
            break;
          }
          case "session.compaction.ended":
            yield { type: "compacted", occurredAt: new Date(event.created).toISOString() };
            break;
          default:
            yield { type: "status", status: await this.status(session, signal) };
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      throw this.error("watch", error);
    }
  }

  private async status(session: AgentSession, signal?: AbortSignal): Promise<AgentStatus> {
    this.validateSession(session);
    try {
      const { connection, info } = await this.readSession(session, signal);
      if (info.time.archived !== undefined) return { state: "unknown", message: "OpenCode session is archived." };
      const [permissions, forms, active] = await Promise.all([
        this.call("permissions", () => connection.client.permission.list({ sessionID: session.sessionId }, this.requestOptions(signal))),
        this.call("forms", () => connection.client.session.form.list({ sessionID: session.sessionId }, this.requestOptions(signal))),
        this.call("active", () => connection.client.session.active(this.requestOptions(signal))),
      ]);
      if (!Array.isArray(permissions) || !Array.isArray(forms) ||
          !active || typeof active !== "object" || Array.isArray(active)) {
        throw new Error("Invalid OpenCode activity or pending-request response.");
      }
      const foreign = (request: unknown): boolean => Boolean(request && typeof request === "object"
        && "sessionID" in request && typeof request.sessionID === "string"
        && request.sessionID !== session.sessionId);
      if (permissions.some(foreign) || forms.some(foreign)) throw new Error("OpenCode returned another session's pending requests.");
      if (permissions.length || forms.length) return {
        state: "blocked",
        reason: permissions.length ? "permission" : "question",
        message: "OpenCode is waiting for a native decision in its own UI.",
        pendingRequests: pendingRequests(permissions, forms),
      };
      if (active[session.sessionId]) {
        if (active[session.sessionId]?.type !== "running") throw new Error("Invalid OpenCode activity state.");
        return { state: "working" };
      }
      if (info.outcome === "failed") return { state: "error", message: "The latest OpenCode execution failed." };
      return { state: "idle" };
    } catch (error) {
      if (error instanceof OpenCodeAdapterError && error.reason === "not-found") {
        return { state: "unknown", message: "OpenCode session was not found on this server." };
      }
      if (error instanceof OpenCodeAdapterError && error.reason === "authentication") {
        return { state: "blocked", reason: "authentication", message: "OpenCode server authentication is required." };
      }
      throw error;
    }
  }

  private validateSession(session: AgentSession): void {
    if (session.adapterId !== this.id || !validSessionId(session.sessionId) || !isAbsolute(session.directory) || !session.connectionId) {
      throw new Error("Expected an OpenCode session bound to a server and an absolute directory.");
    }
  }

  private handle(info: SessionInfo, connection: OpenCodeConnection): AgentSession {
    if (!info || !validSessionId(info.id) || !info.location || typeof info.location.directory !== "string" ||
        !isAbsolute(info.location.directory) || !info.time ||
        !Number.isFinite(info.time.created) || !Number.isFinite(info.time.updated)) {
      throw new Error("Invalid OpenCode session response.");
    }
    return { adapterId: this.id, sessionId: info.id, directory: info.location.directory, connectionId: connection.id };
  }

  private async readSession(session: AgentSession, signal?: AbortSignal) {
    this.validateSession(session);
    const connection = await this.call("connect", this.connect);
    // Service discovery can change between calls. A saved handle must not drift
    // to whichever server is currently available, even if its native ID resolves.
    if (connection.id !== session.connectionId) throw new Error("OpenCode session belongs to a different server connection.");
    const info = await this.call("getSession", () => connection.client.session.get({ sessionID: session.sessionId }, this.requestOptions(signal)));
    const verified = this.handle(info, connection);
    // Directory is part of the task binding as well as a session attribute.
    // A native move requires explicit reattachment, not a silent task retarget.
    if (verified.sessionId !== session.sessionId || normalize(verified.directory) !== normalize(session.directory)) {
      throw new Error("OpenCode session identity or directory changed; reattach explicitly.");
    }
    return { connection, info };
  }

  private requestOptions(signal?: AbortSignal): RequestOptions {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    // Give each request a fresh timeout while preserving cancellation from a
    // longer-lived caller, such as a viewer's event subscription.
    return { signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
  }

  private error(operation: string, error: unknown): OpenCodeAdapterError {
    if (error instanceof OpenCodeAdapterError) return error;
    return new OpenCodeAdapterError(operation,
      isSessionNotFoundError(error) ? "not-found" : isUnauthorizedError(error) ? "authentication" : "request-failed");
  }

  private async call<T>(operation: string, action: () => Promise<T>): Promise<T> {
    try { return await action(); } catch (error) { throw this.error(operation, error); }
  }
}
