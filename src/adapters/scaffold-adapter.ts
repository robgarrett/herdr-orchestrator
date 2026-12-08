/**
 * Provides an explicitly unavailable adapter base for integrations not yet
 * implemented. Capabilities remain disabled and operations fail rather than
 * simulating successful agent work.
 */

import { AdapterNotImplementedError } from "./errors.ts";
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentSession,
  AgentStatus,
  CreateSessionOptions,
  MessagePage,
  MessageQuery,
} from "./types.ts";

/** Explicitly unavailable until a product-specific integration is implemented. */
export class ScaffoldAdapter implements AgentAdapter {
  readonly id: string;
  readonly displayName: string;

  constructor(id: string, displayName: string) {
    this.id = id;
    this.displayName = displayName;
  }

  capabilities(): AgentCapabilities {
    return {
      createSession: false,
      resumeSession: false,
      sendPrompt: false,
      getStatus: false,
      getMessages: false,
      interrupt: false,
      events: false,
      renameSession: false,
    };
  }

  createSession(_options: CreateSessionOptions): Promise<AgentSession> {
    return this.unavailable("createSession");
  }

  resumeSession(_session: AgentSession): Promise<void> {
    return this.unavailable("resumeSession");
  }

  sendPrompt(_session: AgentSession, _prompt: string): Promise<void> {
    return this.unavailable("sendPrompt");
  }

  getStatus(_session: AgentSession): Promise<AgentStatus> {
    return this.unavailable("getStatus");
  }

  getMessages(_session: AgentSession, _query?: MessageQuery): Promise<MessagePage> {
    return this.unavailable("getMessages");
  }

  interrupt(_session: AgentSession): Promise<void> {
    return this.unavailable("interrupt");
  }

  private unavailable<T>(operation: string): Promise<T> {
    return Promise.reject(new AdapterNotImplementedError(this.id, operation));
  }
}
