/**
 * Tests the programmatic deny-by-default approval gate so callers cannot
 * accidentally authorize external or destructive actions without a policy.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { DenyByDefaultApprovalGate } from "../../src/coordinator/approval.ts";
import type { ActionKind } from "../../src/coordinator/approval.ts";

test("the default gate cannot approve launching, external, or destructive actions", async () => {
  const gate = new DenyByDefaultApprovalGate();
  const kinds: readonly ActionKind[] = [
    "agent.start", "agent.send", "agent.interrupt", "agent.resume", "task.reconcile", "terminal.open", "terminal.close",
    "workspace.create", "workspace.park", "workspace.remove", "branch.push", "branch.delete",
  ];
  for (const kind of kinds) {
    const result = await gate.request({
      id: `request:${kind}`,
      kind,
      summary: "Scaffold test action",
      targets: ["/example/worktree"],
    });
    assert.equal(result.approved, false);
    assert.equal(result.requestId, `request:${kind}`);
    assert.ok(!result.approved && result.reason.length > 0);
  }
});
