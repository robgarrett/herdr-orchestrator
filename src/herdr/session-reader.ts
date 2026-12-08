/**
 * Defines the read-only session interface consumed by viewers and supplies an
 * HTTP guard that rejects mutations before requests reach an upstream service.
 */

import type { AgentEvent, AgentSession, AgentStatus, MessagePage, MessageQuery } from "../adapters/types.ts";

/** Read-only session projection; no lifecycle methods are exposed to renderers. */
export interface SessionReader {
  attachSession(id: string, directory: string): Promise<AgentSession>;
  getStatus(session: AgentSession): Promise<AgentStatus>;
  getMessages(session: AgentSession, query?: MessageQuery): Promise<MessagePage>;
  watch(session: AgentSession, signal: AbortSignal): AsyncIterable<AgentEvent>;
}

/** Defense in depth for HTTP-backed readers; other products can use different read-only transports. */
export function getOnlyFetch(fetcher: typeof fetch = globalThis.fetch): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    if (request.method !== "GET") throw new Error("The session viewer permits GET requests only.");
    return fetcher(request);
  };
}
