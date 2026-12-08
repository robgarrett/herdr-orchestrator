/**
 * Tests correlation of queued prompt receipts with native execution evidence,
 * preventing stale outcomes or pending work from being mistaken for completion.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { harness, json, SESSION_ID } from "../helpers/opencode.ts";

test("prompt acknowledgement returns native receipt without granting any permissions", async () => {
  const h = harness();
  const session = await h.attach();
  const receipt = await h.adapter.sendPrompt(session, "Read-only task");
  assert.deepEqual(receipt, { id: "msg_inbox", createdAt: 3000 });
  assert.ok(h.calls.filter((call) => call.method !== "GET").every((call) => call.url.pathname.endsWith("/prompt")));
});

test("fast completion requires exact delivery plus server timestamps; stale outcomes and pending queues never count", async () => {
  const h = harness();
  const session = await h.attach();
  const receipt = { id: "msg_inbox", createdAt: 3000 };
  let pending = false;
  let wrongMessage = false;
  h.state.override = (request) => {
    if (request.url.pathname.endsWith("/inbox")) return json({ data: pending ? [{
      id: receipt.id, sessionID: SESSION_ID, type: "user", time: { created: 3000 }, payload: { text: "Task" }, delivery: "queue",
    }] : [] });
    if (request.url.pathname.endsWith(`/message/${receipt.id}`)) return json({ data: {
      id: wrongMessage ? "msg_wrong" : receipt.id, type: "user", time: { created: 3000 }, text: "Task",
    } });
    return undefined;
  };
  h.state.info.outcome = "succeeded";
  h.state.info.time.busy = 1000;
  h.state.info.time.idle = 2000;
  assert.equal(await h.adapter.getPromptOutcome(session, receipt), "unknown");
  h.state.info.time.busy = 3100;
  h.state.info.time.idle = 3200;
  pending = true;
  assert.equal(await h.adapter.getPromptOutcome(session, receipt), "pending");
  pending = false;
  wrongMessage = true;
  assert.equal(await h.adapter.getPromptOutcome(session, receipt), "unknown");
  wrongMessage = false;
  assert.equal(await h.adapter.getPromptOutcome(session, receipt), "succeeded");
  h.state.permission = true;
  assert.equal(await h.adapter.getPromptOutcome(session, receipt), "pending");
  h.state.permission = false;
  h.state.info.outcome = "failed";
  assert.equal(await h.adapter.getPromptOutcome(session, receipt), "failed");
  assert.ok(h.calls.every((call) => call.method === "GET"));
});
