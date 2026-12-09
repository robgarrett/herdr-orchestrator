/**
 * Tests OpenCode adapter lifecycle, renaming, validation, and history behavior
 * through a mocked client transport without launching real agent work.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { OpenCodeAdapter } from "../../src/adapters/opencode/index.ts";
import { OpenCodeAdapterError, OpenCodeSessionSetupError } from "../../src/adapters/opencode/errors.ts";
import { harness, json, SESSION_ID } from "../helpers/opencode.ts";

test("construction and capability inspection do not discover services or make requests", () => {
  const { adapter, calls } = harness();
  assert.equal(adapter.capabilities().events, true);
  assert.equal(calls.length, 0);
});

test("rename verifies the session and converts the generic title to a native update", async () => {
  const { adapter, calls, state } = harness();
  const session = await adapter.renameSession(SESSION_ID, "  Payments  ");
  assert.equal(session.sessionId, SESSION_ID);
  assert.equal(adapter.capabilities().renameSession, true);
  const patch = calls.filter((call) => call.method === "PATCH");
  assert.equal(patch.length, 1);
  assert.ok(patch[0]?.url.pathname.endsWith(`/session/${SESSION_ID}`));
  assert.deepEqual(patch[0]?.body, { title: "Payments" });
  calls.length = 0;
  await assert.rejects(() => adapter.renameSession("../private", "Title"), /session ID/);
  await assert.rejects(() => adapter.renameSession(SESSION_ID, " "), /title/);
  await assert.rejects(() => adapter.renameSession(SESSION_ID, "bad\u0000title"), /title/);
  await assert.rejects(() => adapter.renameSession(SESSION_ID, "t".repeat(121)), /title/);
  assert.equal(calls.length, 0);
  state.info.time.archived = 4_000;
  await assert.rejects(() => adapter.renameSession(SESSION_ID, "Title"), /archived/);
  assert.ok(calls.every((call) => call.method === "GET"));
});

test("creates a server-owned session with native model IDs and durable instructions", async () => {
  const { connection, calls } = harness();
  const adapter = new OpenCodeAdapter({ connection, agentId: "custom-agent" });
  const session = await adapter.createSession({
    directory: "/example", title: "Example task", instructions: "Keep the project rules",
    model: { modelId: "provider/vendor/native-model", variant: "high" },
  });
  assert.equal(session.adapterId, "opencode");
  assert.equal(session.sessionId, SESSION_ID);
  assert.match(session.connectionId ?? "", /^opencode:[0-9a-f]{64}$/);
  assert.deepEqual(calls[0]?.body, {
    title: "Example task", agent: "custom-agent",
    model: { providerID: "provider", id: "vendor/native-model", variant: "high" },
    location: { directory: "/example" }, metadata: { "orchestrator.adapter": "opencode" },
  });
  assert.equal(calls[1]?.method, "PUT");
  assert.deepEqual(calls[1]?.body, { value: "Keep the project rules" });
  assert.ok(calls.every((call) => !call.url.pathname.endsWith("/prompt")));
});

test("validates creation inputs before contacting a server", async () => {
  const { adapter, calls } = harness();
  await assert.rejects(() => adapter.createSession({ directory: "relative" }), /absolute/);
  for (const modelId of ["model", "/model", "provider/", "provider/model with spaces"]) {
    await assert.rejects(() => adapter.createSession({ directory: "/example", model: { modelId } }), /provider\/model/);
  }
  assert.equal(calls.length, 0);
});

test("retains the session handle if instructions fail; no automatic deletion or retry", async () => {
  const { adapter, calls, state } = harness();
  state.override = (request) => request.method === "PUT" ? json({ _tag: "ServiceUnavailableError" }, 503) : undefined;
  await assert.rejects(() => adapter.createSession({ directory: "/example", instructions: "private instructions" }), (error: unknown) => {
    assert.ok(error instanceof OpenCodeSessionSetupError);
    assert.equal(error.session.sessionId, SESSION_ID);
    assert.ok(!error.message.includes("private instructions"));
    return true;
  });
  assert.equal(calls.filter((call) => call.method === "POST").length, 1);
  assert.ok(calls.every((call) => call.method !== "DELETE"));
});

test("resume reuses saved state without starting work, opening a terminal, or unarchiving", async () => {
  const { adapter, attach, calls, state } = harness();
  const session = await attach();
  await adapter.resumeSession(session);
  assert.ok(calls.every((call) => call.method === "GET"));
  state.info.time.archived = 4_000;
  await assert.rejects(() => adapter.resumeSession(session), /archived/);
  assert.ok(calls.every((call) => call.method === "GET"));
});

test("server affinity and moved-directory checks prevent stale handle use", async () => {
  const { adapter, attach, state, calls } = harness();
  const session = await attach();
  calls.length = 0;
  await assert.rejects(() => adapter.sendPrompt({ ...session, connectionId: "another-server" }, "Task"), /different server/);
  assert.equal(calls.length, 0);
  state.info.location.directory = "/moved";
  await assert.rejects(() => adapter.sendPrompt(session, "Task"), /reattach/);
  assert.ok(calls.every((call) => call.method === "GET"));
});

test("unbound, wrong-product, and malformed handles are rejected without I/O", async () => {
  const { adapter, calls } = harness();
  const base = { adapterId: "opencode", sessionId: SESSION_ID, directory: "/example", connectionId: "server" };
  for (const session of [{ ...base, adapterId: "another-agent" }, { ...base, sessionId: "../private" }, { ...base, connectionId: "" }]) {
    await assert.rejects(() => adapter.getStatus(session), /bound to a server/);
    await assert.rejects(() => adapter.resumeSession(session), /bound to a server/);
    await assert.rejects(() => adapter.getMessages(session), /bound to a server/);
    await assert.rejects(() => adapter.interrupt(session), /bound to a server/);
  }
  assert.equal(calls.length, 0);
});

test("sends a queued user prompt without answering a permission or interrupting active work", async () => {
  const { adapter, attach, state, calls } = harness();
  const session = await attach();
  state.active = true;
  await adapter.sendPrompt(session, "Task\nwith another line");
  const posts = calls.filter((call) => call.method === "POST");
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0]?.body, { text: "Task\nwith another line", delivery: "queue", resume: true });
  assert.ok(posts[0]?.url.pathname.endsWith("/prompt"));
  assert.equal(posts[0]?.redirect, "error");
});

test("pending permissions and questions block sends and interruption", async () => {
  const { adapter, attach, state, calls } = harness();
  const session = await attach();
  for (const kind of ["permission", "question"] as const) {
    state.permission = kind === "permission";
    state.question = kind === "question";
    state.active = true;
    assert.equal((await adapter.getStatus(session)).state, "blocked");
    await assert.rejects(() => adapter.sendPrompt(session, "Task"), /blocked/);
    await assert.rejects(() => adapter.interrupt(session), /blocked/);
  }
  assert.ok(calls.every((call) => call.method === "GET"));
});

test("projects native permission and form requests without exposing provider payloads", async () => {
  const { adapter, attach, state, calls } = harness();
  const session = await attach();
  state.override = (request) => request.url.pathname.endsWith("/permission")
    ? json({ data: [{ id: "permit", sessionID: SESSION_ID, action: "shell",
      resources: ["curl https://example.test/?token=secret"], metadata: { token: "secret" }, message: "private prompt" }] })
    : request.url.pathname.endsWith("/form")
    ? json({ data: [{ id: "form", sessionID: SESSION_ID, title: "private question",
      fields: [{ key: "secret", type: "string", default: "password" }] }] })
    : undefined;
  const status = await adapter.getStatus(session);
  assert.equal(status.state, "blocked");
  if (status.state !== "blocked") throw new Error("Expected blocked status.");
  assert.equal(status.reason, "permission");
  assert.deepEqual(status.pendingRequests, [
    { category: "permission", summary: "Run a shell command", action: "shell" },
    { category: "question", summary: "Native question or form requires an answer" },
  ]);
  assert.doesNotMatch(JSON.stringify(status), /secret|password|private|example\.test/);
  assert.ok(calls.every((call) => call.method === "GET"));
});

test("malformed, unknown, and oversized pending details remain bounded and blocked", async () => {
  const { adapter, attach, state } = harness();
  const session = await attach();
  state.override = (request) => request.url.pathname.endsWith("/permission")
    ? json({ data: [null, {}, { sessionID: SESSION_ID, action: "token-" + "x".repeat(10_000) },
      ...Array.from({ length: 20 }, () => ({ sessionID: SESSION_ID, action: "read", resources: ["/private/token"] }))] })
    : undefined;
  const status = await adapter.getStatus(session);
  assert.equal(status.state, "blocked");
  if (status.state !== "blocked") throw new Error("Expected blocked status.");
  assert.equal(status.pendingRequests?.length, 5);
  assert.deepEqual(status.pendingRequests?.[0], { category: "permission", summary: "Native permission requested" });
  assert.doesNotMatch(JSON.stringify(status), /token|private|x{100}/);
  state.override = (request) => request.url.pathname.endsWith("/form")
    ? json({ data: [null, { sessionID: SESSION_ID, title: "secret", fields: "malformed" }] }) : undefined;
  const formStatus = await adapter.getStatus(session);
  assert.equal(formStatus.state, "blocked");
  if (formStatus.state !== "blocked") throw new Error("Expected blocked status.");
  assert.equal(formStatus.reason, "question");
  assert.equal(formStatus.pendingRequests?.length, 2);
  assert.doesNotMatch(JSON.stringify(formStatus), /secret|malformed/);
});

test("status maps active, idle, failed, archived, missing, and authentication states", async () => {
  const { adapter, attach, state } = harness();
  const session = await attach();
  assert.deepEqual(await adapter.getStatus(session), { state: "idle" });
  state.active = true;
  assert.deepEqual(await adapter.getStatus(session), { state: "working" });
  state.permission = true;
  assert.equal((await adapter.getStatus(session)).state, "blocked");
  state.permission = false;
  state.active = false;
  state.info.outcome = "failed";
  assert.equal((await adapter.getStatus(session)).state, "error");
  state.info.time.archived = 4_000;
  assert.equal((await adapter.getStatus(session)).state, "unknown");
  state.getFailure = { status: 404, tag: "SessionNotFoundError" };
  assert.equal((await adapter.getStatus(session)).state, "unknown");
  state.getFailure = { status: 401, tag: "UnauthorizedError" };
  const status = await adapter.getStatus(session);
  assert.ok(status.state === "blocked" && status.reason === "authentication");
});

test("transport failures never become an idle state or leak server error bodies", async () => {
  const { adapter, attach, state } = harness();
  const session = await attach();
  state.getFailure = { status: 503, tag: "ServiceUnavailableError" };
  await assert.rejects(() => adapter.getStatus(session), (error: unknown) => {
    assert.ok(error instanceof OpenCodeAdapterError);
    assert.ok(!error.message.includes("private server detail"));
    assert.equal(error.reason, "request-failed");
    return true;
  });
});

test("malformed activity and foreign pending requests are refused", async () => {
  const { adapter, attach, state } = harness();
  const session = await attach();
  state.override = (request) => request.url.pathname === "/api/session/active" ? json({ data: [] }) : undefined;
  await assert.rejects(() => adapter.getStatus(session), /Invalid OpenCode activity/);
  state.override = (request) => request.url.pathname.endsWith("/permission")
    ? json({ data: [{ sessionID: "ses_another" }] }) : undefined;
  await assert.rejects(() => adapter.getStatus(session), /another session/);
});

test("interrupt targets execution only and never resumes queued work", async () => {
  const { adapter, attach, state, calls } = harness();
  const session = await attach();
  await adapter.interrupt(session);
  assert.ok(calls.every((call) => call.method === "GET"));
  state.active = true;
  state.override = (request) => request.url.pathname.endsWith("/interrupt") ? json({ interrupted: false }) : undefined;
  await adapter.interrupt(session);
  const request = calls.find((call) => call.url.pathname.endsWith("/interrupt"));
  assert.equal(request?.url.searchParams.get("resume"), "false");
  assert.equal(request?.method, "POST");
  assert.ok(calls.every((call) => call.method !== "DELETE"));
});

test("invalid acknowledgements and blank prompts do not silently succeed", async () => {
  const { adapter, attach, state, calls } = harness();
  const session = await attach();
  calls.length = 0;
  await assert.rejects(() => adapter.sendPrompt(session, " "), /non-empty/);
  assert.equal(calls.length, 0);
  state.override = (request) => request.url.pathname.endsWith("/prompt") ? json({ data: { sessionID: "ses_wrong", id: "msg" } }) : undefined;
  await assert.rejects(() => adapter.sendPrompt(session, "Task"), /acknowledgement/);
  assert.equal(calls.filter((call) => call.method === "POST").length, 1);
});

test("history pagination preserves native cursors and binds them to the session/server", async () => {
  const { adapter, attach, state, calls } = harness();
  const session = await attach();
  state.nextCursor = "native-next-page";
  const first = await adapter.getMessages(session, { limit: 1 });
  assert.equal(first.messages[0]?.text, "An example answer");
  assert.ok(first.nextCursor);
  await adapter.getMessages(session, { limit: 1, cursor: first.nextCursor });
  const last = calls.filter((call) => call.url.pathname.endsWith("/message")).at(-1);
  assert.equal(last?.url.searchParams.get("cursor"), "native-next-page");
  assert.equal(last?.url.searchParams.has("order"), false);
  const before = calls.length;
  await assert.rejects(() => adapter.getMessages({ ...session, sessionId: "ses_another" }, { cursor: first.nextCursor! }), /cursor/);
  await assert.rejects(() => adapter.getMessages(session, { limit: 501 }), /limit/);
  assert.equal(calls.length, before);
});

test("request cancellation has a bounded timeout and no automatic retry", async () => {
  const { connection, state, calls, attach } = harness();
  const session = await attach();
  const adapter = new OpenCodeAdapter({ connection, requestTimeoutMs: 5 });
  state.override = (request) => request.url.pathname.endsWith("/prompt") ? new Promise<Response>((_resolve, reject) => {
    if (request.signal.aborted) { reject(new Error("private transport failure")); return; }
    request.signal.addEventListener("abort", () => reject(new Error("private transport failure")), { once: true });
  }) : undefined;
  // Keep the test process alive while the unref'ed AbortSignal timeout fires.
  const keepAlive = setInterval(() => {}, 50);
  try {
    await assert.rejects(() => adapter.sendPrompt(session, "Task"), OpenCodeAdapterError);
    assert.equal(calls.filter((call) => call.method === "POST").length, 1);
  } finally { clearInterval(keepAlive); }
});
