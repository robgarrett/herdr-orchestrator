/**
 * Tests OpenCode event filtering and projection into generic status, message,
 * and compaction events, including lazy subscription and cancellation behavior.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentEvent } from "../../src/adapters/types.ts";
import { harness, SESSION_ID } from "../helpers/opencode.ts";

const event = (type: string, data: unknown) => ({
  id: `evt_${type}`, type, created: 3_000, data,
  durable: { aggregateID: SESSION_ID, seq: 1, version: 1 },
});

test("watching is lazy and filters other sessions while projecting status, text, and compaction", async () => {
  const { adapter, attach, state, calls } = harness();
  const session = await attach();
  state.events = [
    { id: "evt_connected", type: "server.connected", data: {} },
    event("session.execution.started", { sessionID: "ses_other" }),
    event("session.execution.succeeded", { sessionID: SESSION_ID }),
    event("session.text.ended", { sessionID: SESSION_ID, assistantMessageID: "msg_answer", ordinal: 0, text: "Answer" }),
    event("session.compaction.ended", { sessionID: SESSION_ID, reason: "auto", text: "Summary" }),
  ];
  const before = calls.length;
  const stream = adapter.watch(session, new AbortController().signal);
  assert.equal(calls.length, before);
  const received: AgentEvent[] = [];
  for await (const item of stream) received.push(item);
  assert.deepEqual(received.map((item) => item.type), ["status", "status", "message", "compacted"]);
  const compacted = received.find((item) => item.type === "compacted");
  assert.equal(compacted?.occurredAt, "1970-01-01T00:00:03.000Z");
});

test("deletion or movement invalidates the binding and ends the watcher", async () => {
  const { adapter, attach, state } = harness();
  const session = await attach();
  state.events = [event("session.moved", { sessionID: SESSION_ID, location: { directory: "/moved" } }),
    event("session.text.ended", { sessionID: SESSION_ID, assistantMessageID: "ignored", ordinal: 0, text: "Ignored" })];
  const received: AgentEvent[] = [];
  for await (const item of adapter.watch(session, new AbortController().signal)) received.push(item);
  assert.equal(received.length, 1);
  assert.ok(received[0]?.type === "status" && received[0].status.state === "unknown");
});

test("an already-aborted watcher makes no request", async () => {
  const { adapter, attach, calls } = harness();
  const session = await attach();
  calls.length = 0;
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => adapter.watch(session, controller.signal)[Symbol.asyncIterator]().next());
  assert.deepEqual(calls, []);
});

test("leaving an event iterator cancels only its subscription", async () => {
  const { adapter, attach, state, calls } = harness();
  const session = await attach();
  state.events = [{ id: "evt_connected", type: "server.connected", data: {} }];
  state.keepEventStreamOpen = true;
  for await (const item of adapter.watch(session, new AbortController().signal)) {
    assert.equal(item.type, "status");
    break;
  }
  const subscription = calls.find((call) => call.url.pathname === "/api/event");
  assert.equal(subscription?.signal.aborted, true);
  assert.ok(calls.every((call) => call.method === "GET"));
});
