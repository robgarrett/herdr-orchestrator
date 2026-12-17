# Coordinator guide

The coordinator provides a durable task queue, worker-slot limits, automatic
routine lifecycle policy, conservative recovery, and local MCP tools.
The **[fleet guide](../fleet/README.md)** covers continuous dispatch, wakeups to
the existing main session, isolated worktrees, and human-confirmed cleanup.
It never bypasses native OpenCode permissions, merges/pushes branches, answers
permission dialogs, or automatically deletes resources.

## Connect your main OpenCode agent

After `npm install`, merge this entry into the appropriate project's
`opencode.json`/`opencode.jsonc`, preserving existing settings. Replace both
`/absolute/path/herdr-orchestrator` paths with this repository's actual path:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "orchestrator": {
        "type": "local",
        "command": [
          "node",
          "/absolute/path/herdr-orchestrator/src/mcp/index.ts",
          "--config",
          "/absolute/path/herdr-orchestrator/orchestrator.json"
        ],
        "cwd": "/absolute/path/herdr-orchestrator",
        "protocol": "legacy"
      }
    }
  }
}
```

Use Node 24+; use its absolute executable path if OpenCode has a different PATH.
Run Node directly (or `npm run --silent mcp`), not an unsilenced npm command whose
banner would corrupt MCP stdout. The SDK currently speaks classic MCP, hence
`protocol: "legacy"` in the V2 configuration.

OpenCode watches its config; check the connection through `/mcps` or
`opencode mcp list`. No OpenCode configuration was installed/changed by this
implementation. Other MCP clients can start the same Node command over stdio.
There is no HTTP listener or remote authentication endpoint.

Reference: [OpenCode V2 MCP configuration](https://opencode.ai/docs/mcp-servers).

The main agent's product/model is independent of the workers. Workers default
to OpenCode only through `orchestrator.json`. Other integrations require an
explicitly registered implementation and configuration allowlist entry.

## First task

### Commented configuration

New installations use `orchestrator.jsonc`, based on
[`examples/orchestrator.jsonc`](../../examples/orchestrator.jsonc). Its OpenCode
entry includes commented-out `model.modelId` and optional `model.variant`.
Leave the model block commented to use the native default; replace placeholders
before enabling it. JSONC accepts line/block comments and trailing commas.

Project discovery checks `orchestrator.jsonc` first, then `orchestrator.json`.
An invalid JSONC file is an error, never a reason to silently use the JSON file.
An explicit `--config PATH` selects only that file. Existing `.json` configs
remain strict JSON; an explicit `.json` installer destination gets the plain
JSON example instead. No installed configuration is migrated automatically.

In the default **automatic mode**, ask the main agent to submit and dispatch a
task: no separate operator approval is needed for worktree creation, worker
start, or the initial prompt. MCP defaults to an isolated worktree; supply
`worktree:false` for a read-only/non-Git task. Read all results and review before
marking it done. For long-running work, register the existing main session with
`coordinator_fleet_register`; its watcher continues the queue and wakes the main
agent on meaningful changes. See the fleet guide before enabling it.
For nested viewers, register the main terminal's verified `parentAddress` and
pass that main native `coordinatorSessionId` on submissions. Tasks snapshot their
owner; viewer requests inherit the correct parent and space.

### Optional manual-mode walkthrough

Set `coordinator.approvalMode` to `"manual"` for the following separate approvals.
Use `worktree:false` for the simple walkthrough below; isolated worktrees add a
separate `workspace.create` request in manual mode.

1. Ask the main agent to call `coordinator_submit` with an existing canonical
   absolute directory, title, and brief. Optional fields: adapter ID, native
   model/variant, and instructions. Submission only saves a queued task.
2. Have it call `coordinator_dispatch` with the returned task ID, or
   `coordinator_tick` for a queue pass. The task reserves a worker slot and
   returns a pending **agent.start** approval. No agent has started yet.
3. In a separate human terminal, from this repository:

   ```sh
    node src/cli/coordinator.ts approvals
    node src/cli/coordinator.ts approve REQUEST_ID
   ```

   Inspect the exact directory, adapter, model, instructions, and other inputs.
   Type the displayed `approve:REQUEST_ID` phrase yourself. To refuse, use
   `deny REQUEST_ID` instead. These commands record a decision but do not execute
   the action.
4. Ask the main agent to dispatch/tick again. It creates the session, saves its
   native handle, and requests a **separate agent.send approval** containing the
   exact prompt and session target. New turns append a request for a final report.
5. Approve that request in the human terminal. Dispatch/tick again to send it.
   Acknowledgement means accepted/queued, **not completed**.
6. Use `coordinator_refresh` or `coordinator_tick` to observe progress, and
   `coordinator_results` for cursor-paginated conversational text.
7. After observed execution becomes idle, the task enters `review`. Inspect
   all result pages, the final report, and any changed code/tests before calling
   `coordinator_complete`. If the report is missing or incomplete, keep the task
   in review and request an explicit follow-up when appropriate. A model may not
   produce a complete report, so the coordinator must check it.
   Completion marks metadata only; it performs no merge, push, or cleanup.

Tools may have an MCP-server prefix in your client; discover their actual names.
The MCP server also supplies workflow instructions during initialization.

Use the same `--config /absolute/path/orchestrator.json` on operator commands
when the host uses a non-default config. `--state` is available to both entrypoints;
it resolves relative to the config directory. Host and operator must point to
the same database. Otherwise you will see different tasks and approval requests.

### Tools

| Tool | Purpose |
| --- | --- |
| `coordinator_submit` | Queue a task without agent execution. |
| `coordinator_list` / `coordinator_get` | Inspect task state and pending actions. |
| `coordinator_dispatch` | Execute under lifecycle policy; request approvals in manual mode. |
| `coordinator_tick` | Refresh reserved work, then process eligible queued/approved actions once. |
| `coordinator_refresh` | Read native status and update lifecycle metadata. |
| `coordinator_results` | Read text history; follow `nextCursor` when present. |
| `coordinator_interrupt` / `coordinator_stop` | Interrupt, or stop untouched queued work; never deletes history. |
| `coordinator_resume` / `coordinator_send` | Verify a saved session / send a new explicit turn to an idle worker. |
| `coordinator_reconcile` | Request separately approved identity/outcome recovery, optionally with `nativeSessionId`. |
| `coordinator_retry` | Requeue a denied/expired task whose brief was not delivered; needs new approvals. |
| `coordinator_complete` | Mark an inactive task in review as done. |
| `coordinator_viewer_open` | Open under lifecycle policy; manual mode needs `terminal.open` approval. |
| `coordinator_viewer_refresh` | Inspect the viewer terminal without changing agent execution or retrying uncertain opens. |
| `coordinator_viewer_rebind` | Explicitly bind closed/deferred viewers to the same coordinator's current parent; legacy adoption is opt-in. |
| `coordinator_fleet_register` / `_status` / `_pause` / `_tick` | Bind/inspect/pause/run the continuous fleet workflow. |
| `coordinator_sweep_preview` | Inspect exact owned cleanup targets and safety blockers; never deletes. |

There is **no approve/deny MCP tool** or approval boolean in tool arguments.
Automatic authorization is an allowlisted runtime policy, not an agent-supplied
approval. For manual/recovery decisions the operator CLI requires an interactive
terminal and exact confirmation; piped input and `--yes` are rejected. The agent
must not run approval commands or edit SQLite to make decisions on your behalf.

These are local workflow boundaries, not protection against a malicious process
with your OS account or unrestricted filesystem/shell access. Do not expose this
MCP server/database to untrusted users. Domains scope queries, not authentication.

## Optional Herdr presentation

See the [viewer guide](../herdr/README.md). Register the main session and verified
parent before submission; `coordinator_viewer_open({taskId})` inherits that owned
context. Missing/stale ownership defers presentation, never execution.
Automatic mode opens available presentations after dispatch; in manual mode,
approve the separate `terminal.open` request and repeat the **viewer tool**.
Do not dispatch/resend the task to view it.
OpenCode presentation attaches a native interactive client to the existing
session. The human can interact with it and make native permission decisions.
Its approval/state lives in `task.viewer`, independently of execution status,
agent operations, and worker-slot accounting. Other adapters can provide
read-only presentation.

## State, slots, and approval lifetime

Configuration supports:

```json
{
  "coordinator": {
    "domain": "default",
    "maxWorkingDelegates": 3,
    "approvalMode": "automatic",
    "watchIntervalMs": 2000
  }
}
```

The cap covers **reserved** tasks, including pending approvals, blocked workers,
and uncertain dispatches—not just workers currently emitting text. Reservations
are counted across domains in the same state database. All hosts sharing a
database must use consistent limits/policy; configuration loads at process
startup, so coordinate restarts after policy changes.

SQLite stores task inputs, resolved model snapshots, session handles, operation
claims, exact approval requests, and decisions in
`.orchestrator/state.sqlite` beside the loaded configuration. Without a config
file, it uses the working directory. New state files use mode `0600`, and newly
created state directories use `0700`. Existing directories/files are not
re-permissioned. Keep them private.

State contains private prompts/instructions/history identifiers. It is ignored
by Git, but is **not encrypted**. Native credentials are not stored here.
When backing up active SQLite state, use SQLite-aware tooling rather than copying
only the main file and omitting its WAL. No task-history delete/reset command is
provided. Worktree sweeping is separately human-confirmed.

Transactions atomically reserve slots and claim each mutation **before** calling
an adapter. Claims prevent concurrent processes from launching the same action.
The external API call cannot participate in a SQLite transaction: a crash between
the API accepting work and the acknowledgement being saved is necessarily
ambiguous. There is no exactly-once promise and no automatic mutation retry.

Approvals expire **15 minutes after request creation**, including decisions not
consumed before expiry. Each approval binds the complete input snapshot and
native session/connection target. Changed task inputs cannot reuse it. A denial
or expiry parks the action without executing it; a task with an existing native
session conservatively retains its slot until inspection/reconciliation.

SQLite schema version 2 adds fleet state/outbox records to schema 1 without
dropping tasks or approvals. Back up existing state before upgrading. Unsupported
versions, unrelated databases, and symlink files are refused. No destructive
migration is performed. The in-memory store remains available for tests.

## Restarts and uncertain work

Restarting the host **never replays an executing/uncertain operation**. A
registered enabled fleet resumes watching and dispatches eligible queued work;
unregistered hosts stay on demand. Pending wake delivery is durable.

- Queued tasks can request dispatch normally.
- Unexpired approved actions that were never claimed can be consumed once.
- `executing` or `uncertain` operations retain their slot and cannot be retried.
  This applies even if an operation may have failed before it reached the agent.
- A known running session can be refreshed/read; lost or changed connection
  affinity is reported as unverified, not idle.

For recovery:

1. Inspect the native session and its history manually. If creation lost its
   response, locate the correct native session ID; do not guess or create another.
2. Ensure any former operation owner has stopped. The coordinator refuses to
   steal an executing claim from a live local PID; PID reuse may conservatively
   block recovery too.
3. Request `coordinator_reconcile`, optionally providing the native ID. Inspect
   and approve the separate **task.reconcile** request in the operator terminal.
4. Dispatch/tick again. Recovery explicitly rebinds the session and reads status;
   it never submits a prompt, forks, unarchives, interrupts, or resumes work.

For an uncertain send, reconciliation treats the brief as already attempted:
idle goes to review, active work stays reserved, and unknown/blocked state stays
reserved for further inspection. It does **not** retry that brief.

For creation recovery where no send was attempted, an idle adopted session is
parked without resending. `coordinator_retry` can requeue it and request a fresh
send approval. If no native session can be reliably identified, leave the task
reserved for manual investigation; there is no force-release shortcut.

### Fast turns and product-specific limits

OpenCode returns durable prompt receipts. The engine can verify a fast turn
through exact delivered message identity, an empty native inbox, and matching
server execution timestamps/outcome. An acknowledgement or stale old outcome is
not completion. Adapters without receipts still require observed working→idle;
missing/unknown evidence needs history inspection and human reconciliation.

OpenCode server sessions can outlive the coordinator. After host restart, use
approved reconciliation if a handle needs rebinding. Pending work is never
replayed automatically. Future adapters must document their own connection
ownership and shutdown behavior without conflating execution with a viewer.

Task-stage approvals do **not** answer an agent's native permission/question
dialogs or grant blanket authorization for destructive tools. Resolve those
through the native UI where supported; no native response bridge is implemented.

Use one owner for each managed native session. External clients moving, sending
to, or repurposing the same session can invalidate status snapshots and identity
assumptions. This is a local coordinator, not a distributed lock on native agents.

## Verification

Run `npm run build && npm run test`. Tests use fake adapters, injected transports, temporary
SQLite databases, and MCP in-memory/stdio clients. They cover separate
approvals, denied/pending/expired actions, exact input matching, slot limits,
duplicate dispatches, crash recovery, persisted decisions, private-file creation,
tool input validation, self-approval rejection, and operator non-TTY rejection.
No real agent prompts or live model work are submitted.

Live adapter mutations, a real human terminal approval flow, and the complete
OpenCode-to-MCP-to-worker workflow still need an explicitly authorized smoke test.
