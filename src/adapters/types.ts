/**
 * Defines the product-independent agent boundary: capabilities, session handles,
 * prompts, execution evidence, messages, and events. Native API details belong
 * in adapters; authorization and scheduling belong above this contract.
 */

/** An adapter identifies an agent product, not its model or terminal. */
export type AdapterId = string;

export interface AgentCapabilities {
  // These flags describe implemented operations, not permission to execute them.
  // Authorization and task-state checks remain the coordinator's responsibility.
  readonly createSession: boolean;
  readonly resumeSession: boolean;
  readonly sendPrompt: boolean;
  readonly getStatus: boolean;
  readonly getMessages: boolean;
  readonly interrupt: boolean;
  readonly events: boolean;
  readonly renameSession: boolean;
}

/** Native identifiers are retained; session IDs are not assumed to be UUIDs. */
export interface AgentSession {
  readonly adapterId: AdapterId;
  readonly sessionId: string;
  readonly directory: string;
  /**
   * Optional native authority: a session ID may be scoped to one server.
   * Adapters that use this field must reject handles from another authority,
   * even when a session with the same native ID exists there.
   */
  readonly connectionId?: string;
}

export interface ModelSelection {
  /** Opaque to the coordinator; the selected adapter interprets the native format. */
  readonly modelId: string;
  readonly variant?: string;
}

export interface CreateSessionOptions {
  readonly directory: string;
  readonly title?: string;
  readonly model?: ModelSelection;
  readonly instructions?: string;
}

/**
 * Read-only description of a native decision. Adapters must bound and sanitize
 * these fields, omitting secrets, prompts, and arbitrary provider payloads.
 * The native UI alone accepts decisions; details may be unavailable.
 */
export interface PendingNativeRequest {
  readonly category: "permission" | "question" | "other";
  readonly summary: string;
  readonly action?: string;
  readonly target?: string;
}

export type AgentStatus =
  | { readonly state: "idle" }
  | { readonly state: "working" }
  | {
      readonly state: "blocked";
      readonly reason: "permission" | "question" | "authentication" | "unknown";
      readonly message?: string;
      readonly pendingRequests?: readonly PendingNativeRequest[];
    }
  | { readonly state: "error"; readonly message: string }
  // Failure to verify activity is distinct from verified idleness. Treating
  // unknown as idle could permit overlapping work or release capacity too early.
  | { readonly state: "unknown"; readonly message?: string };

export interface AgentMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system" | "tool";
  readonly text: string;
  readonly createdAt: string;
}

export interface MessageQuery {
  readonly cursor?: string;
  readonly limit?: number;
}

export interface MessagePage {
  readonly messages: readonly AgentMessage[];
  /** Pass back unchanged; an adapter may bind this cursor to a session/server. */
  readonly nextCursor?: string;
}

/** An acknowledgement is durable queue identity, not proof of execution. */
export interface PromptReceipt {
  readonly id: string;
  /** Adapter-provided queue time, in milliseconds, used to correlate execution. */
  readonly createdAt: number;
}
export type PromptOutcome = "pending" | "succeeded" | "interrupted" | "failed" | "unknown";

export type AgentEvent =
  | { readonly type: "status"; readonly status: AgentStatus }
  | { readonly type: "message"; readonly message: AgentMessage }
  | { readonly type: "compacted"; readonly occurredAt: string };

/**
 * Product integration only. The coordinator authorizes actions before calling
 * an adapter. No method here deletes history, workspaces, or terminals.
 */
export interface AgentAdapter {
  readonly id: AdapterId;
  readonly displayName: string;
  capabilities(): AgentCapabilities;
  createSession(options: CreateSessionOptions): Promise<AgentSession>;
  /** Optional read-only binding of a native session to this adapter's current authority. */
  attachSession?(sessionId: string, directory: string): Promise<AgentSession>;
  resumeSession(session: AgentSession): Promise<void>;
  sendPrompt(session: AgentSession, prompt: string): Promise<PromptReceipt | void>;
  /**
   * Correlate a particular queued prompt with native execution evidence.
   * Session-wide idle/success alone may describe an earlier turn.
   */
  getPromptOutcome?(session: AgentSession, receipt: PromptReceipt): Promise<PromptOutcome>;
  getStatus(session: AgentSession): Promise<AgentStatus>;
  getMessages(session: AgentSession, query?: MessageQuery): Promise<MessagePage>;
  /**
   * Optional generic rename: verify the native session, then set its human title.
   * Takes a native session ID so presentation surfaces can name a session they
   * observed but did not create. Never creates, resumes, or prompts a session.
   */
  renameSession?(sessionId: string, title: string): Promise<AgentSession>;
  /** Interrupt execution; do not delete the session or close its terminal. */
  interrupt(session: AgentSession): Promise<void>;
  watch?(session: AgentSession, signal: AbortSignal): AsyncIterable<AgentEvent>;
}
