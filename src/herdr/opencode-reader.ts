import { OpenCodeAdapter } from "../adapters/opencode/index.ts";
import type { AgentEvent, AgentSession, AgentStatus, MessagePage, MessageQuery } from "../adapters/types.ts";

export interface OpenCodeSessionReader {
  attachSession(id: string, directory: string): Promise<AgentSession>;
  getStatus(session: AgentSession): Promise<AgentStatus>;
  getMessages(session: AgentSession, query?: MessageQuery): Promise<MessagePage>;
  watch(session: AgentSession, signal: AbortSignal): AsyncIterable<AgentEvent>;
}

/** Defense in depth: even an accidental future mutator cannot write through this transport. */
export function getOnlyFetch(fetcher: typeof fetch = globalThis.fetch): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    if (request.method !== "GET") throw new Error("The session viewer permits GET requests only.");
    return fetcher(request);
  };
}

export function createOpenCodeSessionReader(): OpenCodeSessionReader {
  return new OpenCodeAdapter({ fetch: getOnlyFetch() });
}
