/**
 * Tests isolation between concurrent OpenCode event watchers sharing a client,
 * ensuring one subscription's cancellation does not disconnect another.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { harness } from "../helpers/opencode.ts";

test("closing one watcher leaves another watcher on the shared client connected", async () => {
  const { adapter, attach, state, calls } = harness();
  const session = await attach();
  state.events = [{ id: "evt_connected", type: "server.connected", data: {} }];
  state.keepEventStreamOpen = true;
  const first = adapter.watch(session, new AbortController().signal)[Symbol.asyncIterator]();
  const second = adapter.watch(session, new AbortController().signal)[Symbol.asyncIterator]();
  try {
    const initial = await Promise.all([first.next(), second.next()]);
    assert.ok(initial.every((item) => !item.done && item.value.type === "status"));
    await first.return?.();
    const subscriptions = calls.filter((call) => call.url.pathname === "/api/event");
    assert.equal(subscriptions.length, 1);
    assert.equal(subscriptions[0]?.signal.aborted, false);
    await second.return?.();
    assert.equal(subscriptions[0]?.signal.aborted, true);
  } finally {
    await first.return?.();
    await second.return?.();
  }
});
