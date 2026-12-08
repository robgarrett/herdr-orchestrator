/**
 * Supplies native-shaped OpenCode fixtures and a fake fetch transport around
 * the real client, enabling API contract tests without sockets or model calls.
 */

import type { SessionInfo, SessionMessageInfo } from "@opencode/client";
import { OpenCodeAdapter } from "../../src/adapters/opencode/index.ts";
import { createOpenCodeConnectionProvider } from "../../src/adapters/opencode/connection.ts";

export const SESSION_ID = "ses_example123";

export function sessionInfo(): SessionInfo {
  return {
    id: SESSION_ID, projectID: "project_example", cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    location: { directory: "/example" }, time: { created: 1_000, updated: 2_000 },
  };
}

export function assistantMessage(id = "msg_answer"): SessionMessageInfo {
  return {
    id, type: "assistant", time: { created: 2_000 }, agent: "build",
    model: { id: "model", providerID: "provider" },
    content: [{ type: "text", text: "An example answer" }],
  };
}

export interface MockRequest {
  readonly url: URL;
  readonly method: string;
  readonly body: Record<string, unknown> | undefined;
  readonly headers: Headers;
  readonly signal: AbortSignal;
  readonly redirect: RequestRedirect;
}

export const json = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

/** Uses the real generated Promise client with a fake fetch; no HTTP server or socket. */
export function harness() {
  const calls: MockRequest[] = [];
  const state = {
    info: sessionInfo(), active: false, permission: false, question: false,
    messages: [assistantMessage()] as SessionMessageInfo[], nextCursor: undefined as string | undefined,
    getFailure: undefined as { status: number; tag: string } | undefined,
    override: undefined as ((request: MockRequest) => Response | undefined | Promise<Response | undefined>) | undefined,
    events: [] as unknown[], keepEventStreamOpen: false,
  };
  const fetcher: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const text = await request.text();
    const call: MockRequest = {
      url: new URL(request.url), method: request.method,
      body: text ? JSON.parse(text) as Record<string, unknown> : undefined,
      headers: request.headers, signal: request.signal, redirect: request.redirect,
    };
    calls.push(call);
    const overridden = await state.override?.(call);
    if (overridden) return overridden;
    const path = call.url.pathname;
    if (path === "/api/session" && call.method === "POST") return json({ data: state.info });
    if (path === `/api/session/${SESSION_ID}` && call.method === "PATCH") return new Response(null, { status: 204 });
    if (path === `/api/session/${SESSION_ID}`) {
      if (state.getFailure) return json({ _tag: state.getFailure.tag, message: "private server detail" }, state.getFailure.status);
      return json({ data: state.info });
    }
    if (path === "/api/session/active") return json({ data: state.active ? { [SESSION_ID]: { type: "running" } } : {} });
    if (path.endsWith("/permission")) return json({ data: state.permission ? [{ id: "permit", sessionID: SESSION_ID, action: "shell", resources: ["example"] }] : [] });
    if (path.endsWith("/form")) return json({ data: state.question ? [{ id: "form", sessionID: SESSION_ID, title: "Example question", fields: [] }] : [] });
    if (path.endsWith("/prompt")) return json({ data: {
      id: "msg_inbox", sessionID: SESSION_ID, type: "user", time: { created: 3_000 },
      payload: { text: call.body?.text }, delivery: "queue",
    } });
    if (path.endsWith("/interrupt")) return json({ interrupted: true });
    if (path.endsWith("/message")) return json({ data: state.messages, cursor: { next: state.nextCursor ?? null } });
    if (path.includes("/message/")) return json({ data: assistantMessage(path.split("/").at(-1)) });
    if (path.includes("/instructions/entries/")) return new Response(null, { status: 204 });
    if (path === "/api/event") {
      const encoder = new TextEncoder();
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          for (const event of state.events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          if (state.keepEventStreamOpen) {
            request.signal.addEventListener("abort", () => controller.error(new DOMException("Aborted", "AbortError")), { once: true });
          } else {
            controller.close();
          }
        },
      }), { headers: { "content-type": "text/event-stream" } });
    }
    throw new Error(`Unexpected mocked request: ${call.method} ${path}`);
  };
  const connection = createOpenCodeConnectionProvider({ baseUrl: "http://127.0.0.1:4096", fetch: fetcher });
  const adapter = new OpenCodeAdapter({ connection });
  const attach = () => adapter.attachSession(SESSION_ID, "/example");
  return { adapter, attach, calls, connection, fetcher, state };
}
