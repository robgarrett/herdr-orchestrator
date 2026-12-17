# OpenCode adapter

This adapter uses the official `@opencode/client` Promise client for OpenCode V2.
The client library is pinned to 2.4.4, but service discovery does not require
that exact OpenCode installation version.
No V1 API, private database, transcript scraping, or automated TUI input is involved.

## Operations

| Operation | Behavior |
| --- | --- |
| Create | Create a server-owned session at the requested directory, optionally selecting a native agent, provider/model, variant, title, and durable instructions. No prompt or model work starts. |
| Attach | `attachSession(id, directory)` verifies an existing session through read-only API calls and returns a server-bound handle. |
| Resume | Verify the existing session and reject archived records. Does not start a TUI, fork history, or replay queued work. The next explicit send starts work when idle. |
| Send | Check pending permissions/questions and current identity, then enqueue a user prompt with `delivery: "queue"` and `resume: true`. Acknowledgement is not task completion. |
| Status | Pending permission or form takes precedence over activity. Running executions are working; failed latest executions are error; missing or archived sessions are unknown. Server authentication failures are blocked/authentication. Other failures remain errors, never idle. |
| Messages | Read native cursor-paginated messages, oldest first, and project conversational text only. |
| Interrupt | Interrupt verified execution with `resume: false`. Never cancel a permission, answer a form, delete a session, or close a terminal. An already-idle execution is a no-op. |
| Watch | Consume a cancellable native event subscription. Resynchronize status on connection and activity/permission/question events; emit text-message updates and compaction notices. |

Pending requests include at most five provider-neutral summaries. Known action
names map to fixed descriptions; unknown actions and forms use generic text.
OpenCode resources may contain commands or secrets and form titles and fields
may contain private prompts, so those values, request IDs, and metadata are not
exposed. The native UI is needed to inspect the exact action and target.

This is a callable adapter. `npm start` only lists configuration/capabilities;
the [coordinator engine and MCP tools](../../coordinator/README.md) invoke it
after enforcing task policy and approvals.

## Connection and configuration

`new OpenCodeAdapter()` creates no connection. At the first operation it uses
`Service.discover()` to find the running local
service and obtain its authentication headers. It never calls `Service.ensure`
or `Service.stop`, starts a server, or restarts one. Discovery uses the installed
service without an exact-version filter; it does not install or upgrade OpenCode.

For another server, provide `baseUrl` and optional `headers`. HTTPS is required,
except for HTTP on localhost, 127.0.0.1, or ::1. Credentials belong in headers,
not URL userinfo or query parameters. Requests reject redirects. Headers and
private response bodies are not copied into generic error messages or persisted
to project files.

Other options:

- `agentId`: a native OpenCode agent ID; omit it to use the server default.
- `requestTimeoutMs`: positive per-request timeout, default 10 seconds.
- `fetch`: injectable transport, used for socket-free wire-format tests.
- `discover`: injectable read-only service discovery.
- `connection`: injectable provider returning a client and authority ID.

Native model selection uses the shared `provider/model` string plus an optional
variant. Splitting occurs at the first slash, preserving provider-specific model
paths such as `provider/vendor/native-model`.

Additional instructions use the experimental session instruction-entry API,
under `herdr-orchestrator`. If that setup fails after creation, an
`OpenCodeSessionSetupError` carries the created handle. The session is retained
for inspection, not silently deleted or recreated.

## Identity and lifecycle boundaries

OpenCode session execution belongs to its server, not the terminal viewer.
This adapter does not depend on Herdr terminal status or open a terminal. The
[optional presentation layer](../../herdr/README.md) opens a native interactive
OpenCode client separately after authorization;
closing it must not implicitly interrupt or delete the server session.

An OpenCode handle contains `adapterId`, `sessionId`, `directory`, and
`connectionId`. The default authority ID is a fingerprint of the normalized
endpoint URL, without credentials. A handle from another endpoint is refused;
directory changes also require explicit reattachment. Use `attachSession` to
bind a known native session rather than constructing an unscoped handle.

The endpoint fingerprint is not a persistent server/database UUID. Reusing an
endpoint for a different data store requires manual identity inspection before
coordinator recovery. URL aliases and changed ports produce different authorities.
The provider caches its successful connection and does not silently rediscover
another server after a request fails.

Authorization belongs above the adapter. Callers use the configured lifecycle
policy (automatic routine actions by default, manual optional). The adapter
preserves native permission defaults and never sends permission replies, form
answers, or allow-all session overrides. Workers use OpenCode's effective
location/agent configuration; this does not grant destructive authorization.

Identity/status preflight reads are advisory snapshots, not a distributed lock.
Do not concurrently move or repurpose a session while another owner sends work.

## Native interactive presentation

The standard Herdr integration opens a native OpenCode terminal after the
server session is created. It verifies the session, directory, and discovered
server fingerprint, then launches `opencode --server URL -s SESSION` without a
prompt. Authentication is obtained from local service discovery and passed in
the child process environment, never terminal arguments or saved plans.
Interactive presentation currently requires the same locally discoverable
service and a platform supporting Node's `process.execve`.

OpenCode 2.5.0 describes `-s` as continuing a session **or creating it if it
does not exist**. Preflight verification cannot eliminate a race if the
session disappears before OpenCode attaches. If it opens the home screen
instead of the expected session, do not submit a prompt there; inspect the
worker identity and reconnect explicitly. This is not an attach-only guarantee.
Existing read-only viewer plans remain inspectable; other adapters may offer
read-only presentation. Never blindly retry an uncertain terminal launch.

## Messages and events

The text projection includes user, assistant, system, and synthetic text.
It excludes reasoning, tool arguments/results, shell output, binary attachments,
and control records. A native page containing only excluded records can project
to an empty page; follow its next cursor when present.

Page size defaults to 50 and is limited to 500 native records. Cursor wrappers
bind the native cursor to both session and authority. They contain no token or
credential. Once a native cursor is supplied, the adapter does not also send an
order parameter. History rewrites can still invalidate native cursors.

`watch(session, signal)` is lazy: merely creating its iterable makes no request.
Consumption opens the subscription. A `server.connected` marker causes a fresh
status read rather than replaying stale events. Native events are live-only:
there is no replay or automatic reconnection after source failure. Resubscribe
and read history after a gap. A moved, deleted, or archived session emits an
unknown state and ends the watcher.

Text events fetch the current full message. The same message ID can be emitted
more than once as text blocks finish; consumers should replace/upsert by ID.
Cancellation or leaving an iterator closes only that subscription, not the
service or other subscriptions on the shared client.

Every API request has a timeout. An interrupted request may already have been
accepted by the server; inspect the inbox/session before retrying a mutation.
No mutation is retried automatically. Creation can likewise leave a session
behind if its response is lost; automatic rollback is intentionally absent.

## Verification

`npm run build && npm run test` covers the generated client's real request construction using
fake fetch responses, lifecycle and approval boundaries, authority checks,
history projection/pagination, and event cancellation. Tests do not connect to
a live server or submit model work.

A separate read-only check against the running OpenCode 2.4.4 service verified
discovery, attachment to the current session, activity reporting, and a paginated
history read. No prompt, instruction update, session creation, or interruption
was performed. Mutating operations and live event behavior still need an
explicitly authorized integration smoke test.

References: [V2 client guide](https://opencode.ai/docs/build/client) and
[V2 API reference](https://opencode.ai/docs/api). The API is experimental;
review the generated client contract and rerun tests when upgrading.
