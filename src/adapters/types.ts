/** An adapter identifies an agent product, not its model or terminal. */
export type AdapterId = string;

export interface AgentCapabilities {
  readonly createSession: boolean;
  readonly resumeSession: boolean;
  readonly sendPrompt: boolean;
  readonly getStatus: boolean;
  readonly getMessages: boolean;
  readonly interrupt: boolean;
  readonly events: boolean;
}

/** Native identifiers are retained; session IDs are not assumed to be UUIDs. */
export interface AgentSession {
  readonly adapterId: AdapterId;
  readonly sessionId: string;
  readonly directory: string;
  /** Optional native authority: a session ID may be scoped to one server. */
  readonly connectionId?: string;
}

export interface ModelSelection {
  readonly modelId: string;
  readonly variant?: string;
}

export interface CreateSessionOptions {
  readonly directory: string;
  readonly title?: string;
  readonly model?: ModelSelection;
  readonly instructions?: string;
}

export type AgentStatus =
  | { readonly state: "idle" }
  | { readonly state: "working" }
  | {
      readonly state: "blocked";
      readonly reason: "permission" | "question" | "authentication" | "unknown";
      readonly message?: string;
    }
  | { readonly state: "error"; readonly message: string }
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
  readonly nextCursor?: string;
}

/** An acknowledgement is durable queue identity, not proof of execution. */
export interface PromptReceipt {
  readonly id: string;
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
  getPromptOutcome?(session: AgentSession, receipt: PromptReceipt): Promise<PromptOutcome>;
  getStatus(session: AgentSession): Promise<AgentStatus>;
  getMessages(session: AgentSession, query?: MessageQuery): Promise<MessagePage>;
  /** Interrupt execution; do not delete the session or close its terminal. */
  interrupt(session: AgentSession): Promise<void>;
  watch?(session: AgentSession, signal: AbortSignal): AsyncIterable<AgentEvent>;
}
