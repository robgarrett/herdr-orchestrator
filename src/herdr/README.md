# Optional Herdr session presentation

The standard integration opens an **interactive native OpenCode terminal** for
an existing worker session. The human can interact with the worker and decide
native permission requests there. Other adapters may provide read-only viewers.
Presentation does not create another worker or resend its brief.

## Request a viewer

First inspect `herdr-app ls` and `hc get --json -- TERMINAL_ID` for the main
agent's actual terminal. Register its known native session and explicit parent,
then submit tasks with that same `coordinatorSessionId`. Never guess from focus
or the MCP server's inherited environment.

Through MCP:

```text
coordinator_fleet_register({
  sessionId: "<your actual main native session ID>",
  directory: "<main session's canonical directory>",
  parentAddress: "<main agent's verified local t... address>"
})

// Pass coordinatorSessionId matching the registered main on coordinator_submit.
// Once the native worker exists:
coordinator_viewer_open({ taskId: "<owned task ID>" })
```

Tasks snapshot their coordinator session, parent address, space and process
fingerprint. Viewer requests inherit that context. Overrides must match it:
there is no space-only orphan-tab fallback. The provider verifies the main
session through native read-only attachment and the parent's keyed session
record, root status, foreground process and terminal creation identity.

Herdr's root status has no session ID. Multiple OpenCode records that make the
active session ambiguous are refused, not guessed. A session switch within the
same process is not proof of the old session. Normal title/status changes for
the same session are allowed; process/space/creation changes require rebinding.

In default **automatic mode**, dispatch opens the available presentation without
an extra human approval. In `approvalMode:"manual"` it instead saves an independent
`terminal.open` approval under `task.viewer`, including the exact session,
connection fingerprint, Node command, labels, space, and parent. It does not
change task execution status or reserve a worker slot.

For **manual mode only**, in your human terminal, from the repository:

```sh
node src/cli/coordinator.ts approvals --state .orchestrator/e2e.sqlite
node src/cli/coordinator.ts approve REQUEST_ID --state .orchestrator/e2e.sqlite
```

Use the host's actual `--state`/`--config` values; the example above uses the
smoke-test database. Then repeat `coordinator_viewer_open({ taskId })` to consume
that exact approval and open the terminal. **Do not dispatch the task or resend
its prompt to open a viewer.** Dispatch/tick handles execution, not this separate
presentation operation.

Equivalent operator commands:

```sh
node src/cli/coordinator.ts viewer TASK_ID --state .orchestrator/e2e.sqlite
# Inspect and approve REQUEST_ID, then:
node src/cli/coordinator.ts viewer TASK_ID --state .orchestrator/e2e.sqlite
node src/cli/coordinator.ts viewer-status TASK_ID --state .orchestrator/e2e.sqlite
```

Presentation opens after dispatch, not submission or resume.
Programmatic engines without an injected `SessionViewer` do not have
presentation enabled. The standard runtime supplies the OpenCode implementation.

## Missing ownership and reconnects

`task.viewerIssue` explains missing/stale ownership. A saved plan whose parent
fails verification before launch can be `deferred`, proving no launch occurred.
That differs from `uncertain`, where a real terminal might exist. Neither stops
native work or changes slot reservations.

Explicitly register the same main session with its new verified parent, then
call `coordinator_viewer_rebind({taskId})`. First close/refresh any existing viewer
and resolve pending/uncertain opens. Closed, denied or deferred plans can be
rebound. Prior owner/viewer snapshots are retained; the next open creates a new
plan and, in manual mode, a new approval.

Legacy tasks without ownership are never adopted automatically. After inspecting
their provenance, use
`coordinator_viewer_rebind({taskId,adoptUnowned:true})` to bind one intentionally.
Owned tasks cannot transfer to a different coordinator. CLI:
`viewer-rebind TASK_ID [--adopt-unowned]`.

Parent identity is rechecked immediately before launch, but Herdr and native
session state are not an atomic transaction. A later user-driven session switch
cannot move a terminal's fixed parent relationship. Refresh reports stale
ownership; it never kills, moves or duplicates a viewer.

After changing the MCP server's source, reconnect **this MCP server** through
`/mcps` to load its new tool catalog. Do not restart the shared OpenCode service.

## Native interaction

The launcher verifies the session ID, directory and server fingerprint using
read-only API calls, then runs the native OpenCode client with `--server` and
`-s`. It sends no prompt or permission response. Credentials are discovered in
memory and passed through the process environment, not terminal arguments,
labels, approval records or generic error messages. This currently requires a
locally discoverable OpenCode service and Node `process.execve` support.

OpenCode's `-s` can also create a missing session. If the expected session
disappears between verification and attachment, OpenCode may show its home
screen; do not submit a prompt there. Inspect the worker identity first. Existing
read-only viewer plans remain supported, but cannot accept native decisions.

## Closing, duplicates, and recovery

Use OpenCode's native controls in an interactive tab. The human's input goes to
that session, including permission decisions. Closing the terminal does not
itself mark the task complete; refresh native state before drawing conclusions.
In an existing read-only viewer, **q** disconnects the projection only.

Use `coordinator_viewer_refresh` / `viewer-status` to update presentation state.
The saved viewer terminal is distinct from the native session handle.
After a confirmed close, a new explicit request is checked under the current
lifecycle policy (fresh human approval in manual mode).
The task can also be `review` or `done`; viewing does not restart it.

Viewer claims are persisted before `hc run`. Simultaneous requests claim one
launch. Existing viewers are checked by UUID labels, exact argv, session/server
identity, space, parent, and foreground process before reuse.

If launching loses its acknowledgement, the viewer becomes `uncertain`. Refresh
can recover a matching live terminal without another launch. If no matching
terminal is verified, inspect `hc ls --all`; the coordinator will not blindly
retry or delete anything. There is no force-reset command for uncertain opens.

Rebinding a task never silently retargets an existing viewer. Inspect/disconnect
the previous viewer first, then request a new approved viewer for the new binding.
An unverified or changed terminal identity is not treated as permission to start
a duplicate.

## Tests and remaining verification

`npm run build && npm run test` uses synthetic adapters/readers, fake Herdr transports, temporary
SQLite state, and MCP clients. It covers independent approvals, exact targets,
GET-only access, close/cancellation isolation, duplicate requests, uncertain
launches, parent/session changes, and terminal-control sanitization.

Automated tests use synthetic sessions. An isolated OpenCode server and Herdr
terminal were also used to verify that a native permission prompt appears,
accepts a decision in the terminal, and clears in native status. This did not
send model work or change the user's OpenCode permission settings.

References: `hc run --help`, `hc --skill`, `herdr-app --skill`,
[OpenCode CLI](https://opencode.ai/docs/cli), and
[OSC 7501](https://www.superlogical.com/rex/docs/build/program-status).
