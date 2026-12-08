/**
 * Tests conversational message projection and exclusion of native reasoning or
 * control records so generic consumers receive only supported message content.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionMessageInfo } from "@opencode/client";
import { decodeCursor, encodeCursor, projectMessage } from "../../src/adapters/opencode/messages.ts";
import { assistantMessage } from "../helpers/opencode.ts";

test("projects user, assistant, and system text while excluding reasoning and control records", () => {
  const messages: SessionMessageInfo[] = [
    { id: "msg_user", type: "user", text: "Question", time: { created: 1_000 } },
    assistantMessage(),
    { id: "msg_system", type: "synthetic", text: "Notification", time: { created: 1_000 } },
    { id: "msg_idle", type: "idle", outcome: "succeeded", time: { created: 1_000 } },
  ];
  assert.deepEqual(messages.map(projectMessage).filter(Boolean).map((message) => message?.role), ["user", "assistant", "system"]);
  const assistant = assistantMessage();
  assert.equal(assistant.type, "assistant");
  if (assistant.type === "assistant") {
    assistant.content = [{ type: "reasoning", text: "Private reasoning" }, { type: "text", text: "Public answer" }];
    assert.equal(projectMessage(assistant)?.text, "Public answer");
    assistant.content = [{ type: "reasoning", text: "Private reasoning" }];
    assert.equal(projectMessage(assistant), undefined);
  }
});

test("rejects text messages with invalid identity or timestamps", () => {
  assert.throws(() => projectMessage({ id: "", type: "user", text: "Text", time: { created: 1_000 } }), /identity/);
  assert.throws(() => projectMessage({ id: "msg", type: "user", text: "Text", time: { created: NaN } }), /timestamp/);
});

test("native cursor wrappers are scoped to both session and authority", () => {
  const session = { adapterId: "opencode", sessionId: "ses_example", directory: "/example", connectionId: "server-a" };
  const cursor = encodeCursor("native-token", session);
  assert.equal(decodeCursor(cursor, session), "native-token");
  assert.throws(() => decodeCursor(cursor, { ...session, connectionId: "server-b" }), /server/);
  assert.throws(() => decodeCursor(cursor, { ...session, sessionId: "ses_other" }), /session/);
  assert.throws(() => decodeCursor("private-invalid-data", session), /Invalid message cursor/);
});
