/**
 * Tests coordinator registration and inherited task ownership so queued work
 * remains bound to its verified main session and presentation context.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { DurableApprovalGate } from "../../src/coordinator/durable-approval.ts";
import { SessionPolicy } from "../../src/coordinator/session-policy.ts";
import { FleetManager } from "../../src/fleet/manager.ts";
import { OpenCodeParentContext } from "../../src/adapters/opencode/herdr/parent-context.ts";
import { ViewerParentUnavailableError } from "../../src/herdr/parent-context.ts";
import { MemoryStateStore } from "../../src/state/memory-store.ts";
import { coordinatorHarness, fixedTime } from "../helpers/coordinator.ts";
import { FakeViewerTransport, fakeViewer } from "../helpers/viewer.ts";
import type { TerminalSnapshot } from "../../src/herdr/types.ts";
import type { Task } from "../../src/coordinator/types.ts";

const mainId = "ses_main";
const connectionId = `opencode:${"a".repeat(64)}`;
const parent = (address = "tparent"): TerminalSnapshot => ({
  address, state: "live", argv: ["shell"], createdAtMs: 1000,
  labels: { "herdr.space": "space-1" }, foreground: { pid: 123, argv: ["opencode"] },
  status: { app: "opencode", state: "idle", title: "Main" },
  records: { [mainId]: { app: "opencode", state: "idle", title: "Main" } },
});

function setup(mode: "manual" | "automatic" = "automatic") {
  const store = new MemoryStateStore();
  const gate = new DurableApprovalGate(store, () => fixedTime, mode);
  const fake = fakeViewer();
  const h = coordinatorHarness({ store, gate, viewer: fake.provider });
  h.state.connection = connectionId;
  const transport = new FakeViewerTransport();
  transport.terminals.push(parent(), parent("tnew"));
  const parents = new OpenCodeParentContext(transport);
  fake.provider.verifyOwner = async (owner) => {
    if (!owner.presentation) throw new ViewerParentUnavailableError();
    const current = await parents.bind(owner.session, owner.presentation);
    if (JSON.stringify(current) !== JSON.stringify(owner.presentation)) throw new ViewerParentUnavailableError();
  };
  const fleet = new FleetManager({
    engine: h.engine, store, approvals: gate, policy: new SessionPolicy(h.config, h.registry), domain: "default", parents,
  });
  const register = (parentAddress = "tparent") => fleet.register(mainId, "/example", "opencode", { parentAddress });
  const submit = () => h.engine.submit({
    directory: "/example", title: "Owned task", brief: "Synthetic; no model calls.", coordinatorSessionId: mainId,
  });
  const inactive = async (task: Task) => {
    const saved: Task = {
      ...task, status: "review", slotReserved: false, promptDelivered: true,
      session: { adapterId: "opencode", sessionId: "ses_worker", directory: "/example", connectionId },
    };
    await store.saveTask(saved);
    return saved;
  };
  return { ...h, gate, fake, fleet, transport, register, submit, inactive };
}

test("task ownership inherits verified registration; wrong or missing main session IDs cannot enter the queue", async () => {
  const h = setup();
  const registered = await h.register();
  const task = await h.submit();
  assert.deepEqual(task.owner, registered.owner);
  for (const coordinatorSessionId of [undefined, "ses_other"]) {
    await assert.rejects(() => h.engine.submit({
      directory: "/example", title: "Wrong owner", brief: "Not queued",
      ...(coordinatorSessionId ? { coordinatorSessionId } : {}),
    }), /registered main coordinatorSessionId/);
  }
  assert.equal((await h.engine.listTasks()).length, 1);
  await h.inactive(task);
  const opened = await h.engine.openViewer(task.id);
  assert.equal(opened.viewer?.phase, "open");
  assert.equal(opened.viewer?.plan.terminal.parentAddress, "tparent");
  assert.deepEqual(opened.viewer?.action.details?.owner, registered.owner);
  await assert.rejects(() => h.engine.openViewer(task.id, { parentAddress: "tnew" }), /explicit rebind/);
  assert.equal(h.fake.state.opened, 1);
  assert.equal(h.calls.filter((call) => call.method === "create" || call.method === "send").length, 0);
});

test("explicit parent registration affects future tasks only; closed viewers rebind without changing worker identity/history", async () => {
  const h = setup();
  await h.register();
  const first = await h.inactive(await h.submit());
  const opened = await h.engine.openViewer(first.id);
  const registered = await h.register("tnew");
  const second = await h.submit();
  assert.equal(second.owner?.presentation?.parentAddress, "tnew");
  assert.equal((await h.engine.getTask(first.id))?.owner?.presentation?.parentAddress, "tparent");
  await assert.rejects(() => h.engine.rebindViewer(first.id), /Close\/refresh/);
  h.fake.state.found = undefined;
  await h.engine.refreshViewer(first.id);
  const rebound = await h.engine.rebindViewer(first.id);
  assert.deepEqual(rebound.owner, registered.owner);
  assert.deepEqual(rebound.session, first.session);
  assert.equal(rebound.status, first.status);
  assert.equal(rebound.slotReserved, false);
  assert.deepEqual(rebound.previousViewers, [{ ...opened.viewer, phase: "closed", issue: "Viewer disconnected; native execution/history was not changed." }]);
  assert.deepEqual(rebound.previousOwners, [first.owner]);
  assert.equal(rebound.viewer, undefined);
  const fresh = await h.engine.openViewer(first.id);
  assert.equal(fresh.viewer?.plan.terminal.parentAddress, "tnew");
  assert.notEqual(fresh.viewer?.plan.id, opened.viewer?.plan.id);
  assert.equal(h.fake.state.opened, 2);
});

test("unowned legacy tasks defer presentation and require intentional adoption before a viewer can open", async () => {
  const h = setup();
  const unowned = await h.inactive(await h.engine.submit({ directory: "/example", title: "Legacy", brief: "Fixture" }));
  await h.register();
  const deferred = await h.engine.openViewer(unowned.id, { spaceId: "space-1", parentAddress: "tparent" });
  assert.match(deferred.viewerIssue ?? "", /Parent needs rebinding/);
  assert.equal(deferred.viewer, undefined);
  assert.equal(h.fake.state.opened, 0);
  await assert.rejects(() => h.engine.rebindViewer(unowned.id), /adoptUnowned/);
  const adopted = await h.engine.rebindViewer(unowned.id, true);
  assert.equal(adopted.owner?.session.sessionId, mainId);
  assert.deepEqual(adopted.session, unowned.session);
  assert.equal((await h.engine.openViewer(unowned.id)).viewer?.phase, "open");
});

test("a different coordinator cannot adopt an owned task even with adoptUnowned", async () => {
  const h = setup();
  await h.register();
  const task = await h.inactive(await h.submit());
  await h.store.transaction((tx) => {
    const record = tx.getFleet("default")!;
    tx.saveFleet({ ...record, owner: { ...record.owner!, id: "another-coordinator" } });
  });
  await assert.rejects(() => h.engine.rebindViewer(task.id, true), /another coordinator/);
  assert.equal(h.fake.state.opened, 0);
});

test("session switches defer only presentation; reviewed worker state is unchanged and no orphan is launched", async () => {
  const h = setup();
  await h.register();
  const task = await h.inactive(await h.submit());
  h.transport.terminals[0] = { ...parent(), records: { ses_other: { app: "opencode", state: "idle", title: "Main" } } };
  const deferred = await h.engine.openViewer(task.id);
  assert.match(deferred.viewerIssue ?? "", /Parent needs rebinding/);
  assert.equal(deferred.status, "review");
  assert.equal(deferred.slotReserved, false);
  assert.equal(h.fake.state.opened, 0);
  assert.equal(h.fake.state.prepared, 1);
});

test("manual approvals bind the exact owner and stale parents require a fresh request after explicit rebind", async () => {
  const h = setup("manual");
  await h.register();
  const task = await h.inactive(await h.submit());
  const pending = await h.engine.openViewer(task.id);
  assert.equal(pending.viewer?.phase, "approval");
  await h.gate.decide(pending.viewer!.action.id, true);
  h.transport.terminals[0] = { ...parent(), foreground: { pid: 999, argv: ["opencode"] } };
  const deferred = await h.engine.openViewer(task.id);
  assert.equal(deferred.viewer?.phase, "deferred");
  assert.equal(h.fake.state.opened, 0);
  await h.register("tnew");
  await h.engine.rebindViewer(task.id);
  const fresh = await h.engine.openViewer(task.id);
  assert.equal(fresh.viewer?.phase, "approval");
  assert.notEqual(fresh.viewer?.action.id, pending.viewer?.action.id);
  assert.equal((await h.gate.list()).length, 2);
  assert.equal(h.fake.state.opened, 0);
});
