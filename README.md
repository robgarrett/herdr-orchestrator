# Herdr Orchestrator

A minimal Node.js/TypeScript coordinator with OpenCode and a local dummy
integration, plus product-independent adapter interfaces.

Product-specific runtime and presentation live under `src/adapters/`. See
[integration architecture](src/integrations/README.md)
for adding another product without coupling it to the coordinator.

The commented [configuration example](examples/orchestrator.jsonc) includes
optional worker model settings. New installs use `orchestrator.jsonc`; existing
strict-JSON configs remain supported. Project discovery prefers
`orchestrator.jsonc` over `orchestrator.json`.

The Herdr layout and custom mods are in [`herdr/`](herdr/RECIPE.md).
The runtime does not edit installed layouts; the separate opt-in installer
packages visual files, runtime configuration, and an operational skill together.

![Herdr Orchestrator with three subagent viewers nested beneath the main agent](herdr/preview.png)

The screenshot shows the Orchestration layout with **Release Reviewer**,
**Runtime Engineer**, and **Layout Designer** viewers beneath the main OpenCode
agent. These are idle screenshot-staging sessions, not three running development
tasks. The screenshot shows the earlier read-only viewer; current OpenCode
workers open interactive native tabs after dispatch.

The sidebar mods are adapted from
[petekp/coordinator](https://github.com/petekp/coordinator). See
[`herdr/RECIPE.md`](herdr/RECIPE.md) for attribution, layout behavior, and the
differences from that project.

## Install from npm

Requires Node.js 24+, a running OpenCode V2 installation for the worker integration, and Herdr
if you want the layout or viewers. Review the package before installing
globally; append `@VERSION` to the package name to pin a reviewed release:

```sh
npm install -g @robgarrett/herdr-orchestrator
herdr-orchestrator-setup
```

The setup command **previews** the layout, orchestrator, and skill installation;
it does not change your configuration or start workers. Review its targets and
blockers. To install only the backend and skill, use
`herdr-orchestrator-setup --orchestrator --skill`. When ready, rerun your chosen
command with `--apply` and type the confirmation in your own terminal. Normal
installation never overwrites existing destinations. Then review the generated
`opencode.mcp.json` fragment and merge its server entry into your project or
global OpenCode config. See [`SETUP.md`](SETUP.md) for the complete workflow,
including Herdr validation and existing-installation considerations.

To upgrade, first install the reviewed newer npm package, then preview with
`herdr-orchestrator-setup --upgrade`. Add `--apply` to confirm the upgrade:
listed existing assets and the MCP fragment are backed up and replaced, while
orchestrator settings and state are preserved. Reuse your original component/path
flags and manually review/merge the regenerated MCP fragment. Running setup
from a dev checkout instead of the global package points generated commands at
that checkout. See the [upgrade workflow](SETUP.md#upgrade-an-existing-installation).

To remove deployed files without uninstalling the npm package, preview with
`herdr-orchestrator-uninstall`, then add `--apply` to confirm deletion. Stop
MCP/orchestrator processes and switch away from the layout first. Agent config
references and skills require manual cleanup; see the
[removal workflow](SETUP.md#remove-deployed-files).

## Install or distribute

- **Consumers:** follow [`SETUP.md`](SETUP.md) from a retained checkout/source
  release, or from an installed npm package. `node scripts/install.ts` previews
  the source workflow without writing; `node scripts/install.ts --apply` still
  requires human terminal confirmation and refuses
  existing destinations.
- **Publishers:** [`PUBLISHING.md`](PUBLISHING.md) covers source archives,
  npm tarballs, checksums, privacy exclusions, and Herdr gallery submission.
  `npm run package` builds a local npm tarball but never uploads it.
- **Agents:** the included
  [`skills/herdr-orchestrator/SKILL.md`](skills/herdr-orchestrator/SKILL.md)
  explains operation, approval boundaries, results, recovery, and viewers.

The gallery installs visual files only; full backend/skill installation is a
separate explicit choice. The supplied screenshot is included as
[`herdr/preview.png`](herdr/preview.png); review visible project/session names
before publishing it. Nothing captures or uploads screenshots automatically.

## Development

Use Node.js 24 or newer and npm. Source uses native Node.js TypeScript stripping;
`npm run build` also compiles JavaScript for the distributable package. Runtime
integrations use the official OpenCode client, MCP SDK, and Node's built-in SQLite.

```sh
npm install
npm run build
npm run test
node src/cli/index.ts
node src/cli/index.ts --json
```

`node src/cli/index.ts` inspects coordinator configuration and adapter capabilities. It does not
connect to an agent service, launch a terminal, send prompts, or run Git commands.

## Using the coordinator

See **[the coordinator guide](src/coordinator/README.md)** for setup, the
OpenCode MCP configuration, lifecycle policy, and restart/recovery procedures.
For the continuous workflow see **[the fleet guide](src/fleet/README.md)**.

- Agent tools: `src/mcp/index.ts` (local stdio MCP; use a direct Node command).
- Operator CLI: `node src/cli/coordinator.ts --help` (or `herdr-orchestrator --help` after npm installation).
- Durable state: `.orchestrator/state.sqlite`, ignored by Git.
- Routine lifecycle actions are **automatic by default**; workers retain their
  native OpenCode permissions. Set `coordinator.approvalMode` to `"manual"` for
  separate operator approvals.
- Register the existing main session to enable persistent dispatch and batched
  wakeups while the MCP host or explicit `fleet-watch` process runs.
- MCP tasks get isolated owned worktrees by default. Cleanup is preview-first,
  non-force, and requires separate human terminal confirmation.
- [Optional Herdr presentation](src/herdr/README.md) opens existing OpenCode
  sessions interactively under the configured lifecycle policy, without resending work.
- For reliable nesting, register your main native session and verified
  `parentAddress`, then submit with that `coordinatorSessionId`. Viewers inherit
  the task's snapshotted parent/space—not window focus. Reconnects use explicit
  `coordinator_viewer_rebind`; stale/missing ownership defers presentation only.
  Existing unowned tasks are never silently adopted.

## Coordinator configuration

Edit the installed configuration named by the generated MCP fragment, or use a
local `orchestrator.json` during development. The portable
[`examples/orchestrator.json`](examples/orchestrator.json) allows only OpenCode and leaves model selection to its
native default. To set a default model, add an adapter entry:

```json
{
  "defaultAdapter": "opencode",
  "allowedAdapters": ["opencode"],
  "allowModelOverrides": true,
  "adapters": {
    "opencode": {
      "model": {
        "modelId": "provider/model-id",
        "variant": "high"
      }
    }
  },
  "coordinator": {
    "domain": "default",
    "maxWorkingDelegates": 3,
    "approvalMode": "automatic",
    "watchIntervalMs": 2000
  }
}
```

Replace `provider/model-id` and `high` with native values supported by your
provider; omit `variant` when unnecessary. This file does not configure the model
of the main agent you are chatting with, only delegated worker session selection.
Keep credentials in the agent product's own authentication setup.

- Model precedence: a complete task model override, then the selected adapter's
  configured model, then the product's native default. Overrides replace the
  whole selection; a missing override variant does not inherit the default variant.
- Set `allowModelOverrides` to `false` to reject task model overrides.
- `coordinator.domain` scopes task queries; `maxWorkingDelegates` defaults to 2.
  Reserved slots across the shared database, including blocked/uncertain work,
  count against the limit. All hosts sharing state must use consistent settings.
- `approvalMode` defaults to `"automatic"`; `"manual"` restores separate routine
  approvals. Existing manual requests/denials are never silently escalated.
- `watchIntervalMs` defaults to 2000 (100–60000 allowed). A fleet must first bind
  a verified existing main session before the background watcher dispatches work.
- `defaultAdapter` must appear in the non-empty `allowedAdapters` list. Requests
  for disabled adapters are rejected, including operations on existing sessions.
  Existing sessions route by their own `adapterId`, not the current default;
  changing defaults does not change their models.
- Unknown settings, unknown adapter IDs, and allowed adapters without session
  creation support fail validation. There is no silent fallback to another
  product or model. Native model availability is checked by the product when
  creating a session, not through live queries during configuration inspection.

Inspect effective settings without launching anything:

```sh
npm start -- --json
npm start -- --config ./another-project.json --json
```

By default the loader reads `orchestrator.json` from the working directory, with
no parent-directory search. If absent, built-in OpenCode-only defaults apply.
An explicit `--config` file must exist. Invalid or unreadable files fail rather
than falling back. Optional settings use the same built-in defaults; changing
the default adapter alone does not implicitly add it to the allowlist.

### Try the dummy agent

The local dummy echoes input and never calls a model or executes delegated work. To enable it
in an existing installation, add `"dummy"` to `allowedAdapters` and add
`"dummy": {}` under `adapters`; keep `"opencode"` as the default. Make the
same changes to your local development config if using one. Reconnect the MCP
host after changing its configuration. To show Dummy in the + menu, the installed
`orchestration-new-menu` mod must also be updated from this version; updating
the package alone does not replace installed mods.

Select **Dummy** from either + menu, or run `node src/cli/coordinator.ts dummy`
from a terminal. Enter text to echo it; `/q` closes the terminal without deleting
the session. `/help` lists controls:

- `/work` stays working; `/block permission` and `/block question` simulate
  native requests. `/done` finishes the pending turn and `/interrupt` cancels it.
- `/fail` simulates failure. The simulation commands may also be the first line
  of a delegated worker brief; the coordinator can interrupt pending work.
- In a Dummy main opened in Herdr, `/spawn <brief>` starts a Dummy worker through
  the real stdio MCP server. For example, `/spawn /work` starts a working
  worker; select its child pane and enter `/done` to finish it. `/workers`
  displays task and viewer state. Up to two workers can occupy fleet slots;
  additional workers wait in the queue, including while workers are blocked.

An echoed reply or `/done` reports a completed turn to Herdr, which can show
the theme's done indicator until the terminal is viewed. The adapter itself
remains idle after successful completion.

Sessions, history, receipts and events persist in
`$XDG_STATE_HOME/herdr-orchestrator/dummy.sqlite` (default
`~/.local/state/herdr-orchestrator/dummy.sqlite`). Herdr, the MCP host and CLI
must use the same `XDG_STATE_HOME`. The database contains conversation text.
Each Dummy main starts its MCP server on demand with isolated persistent fleet
state under `herdr-orchestrator/dummy-fleets/<session-id>`, so it does not
activate another fleet's queue. The watcher stops when the main exits; workers
and their history are not deleted. Worker creation requires a verified Herdr
parent and uses no Git worktree. Dummy accepts model selections but does not use
a model or perform delegated work. Interactive worker viewers and parent
verification use the same ownership checks as other integrations.

[`SessionPolicy`](src/coordinator/session-policy.ts) applies these settings to
session requests:

```ts
const registry = createAdapterRegistry();
const { config } = await loadOrchestratorConfig();
const policy = new SessionPolicy(config, registry);
const { adapter, options } = policy.resolveCreate({ directory: "/absolute/project" });
// Use the coordinator's configured authorization policy before adapter mutations.
// For existing handles: policy.resolveSession(session).
```

The policy resolves requests only—it does not execute them or grant approval.
The coordinator engine applies it and enforces lifecycle policy before agent mutations.
Direct adapter calls remain low-level APIs and do not automatically apply policy.
Model defaults are snapshotted at submission; changing config does not rewrite
queued tasks. Configuration is loaded at host startup, not live-reloaded.

## Structure

```text
src/
  adapters/
    types.ts                # Product-independent session and capability contract
    registry.ts             # Explicit registration, including future products
    scaffold-adapter.ts     # Unavailable operations fail explicitly
    opencode/               # V2 API adapter, lazy connection, history, events
  coordinator/
    types.ts                # Task, configuration, and coordinator contracts
    approval.ts             # Approval contract and safe deny-by-default gate
    durable-approval.ts     # Audited automatic policy or exact human decisions
    engine.ts               # On-demand queue, lifecycle, reservations, recovery
    viewer.ts               # Optional presentation approvals/state, separate from execution
    runtime.ts              # Config + registry + SQLite + engine wiring
    config.ts               # Strict project configuration loader and validation
    session-policy.ts       # Allowed adapters and model-default resolution
  herdr/                    # Transport, optional session presentation, and command runner
  workspace/                # Generic contracts, owned Git worktrees, safe sweep
  fleet/                    # Durable main-session binding, wake outbox, watcher
  state/
    types.ts                # Storage contract
    memory-store.ts         # Volatile implementation for development/tests
    sqlite-store.ts         # Versioned transactional durable task/approval storage
  mcp/                      # Agent-facing tools; no agent-callable approvals
  cli/
    index.ts                # Read-only capability/config inspection
    coordinator.ts          # Operator commands and human approval interface
tests/                      # Tests mirroring the src/ module structure
scripts/                    # Preview/apply installer and local release packager
skills/herdr-orchestrator/   # Distributable operational skill
examples/                   # Portable defaults, not personal runtime settings
```

## Design boundaries

- **Coordinator:** owns tasks, scheduling, briefs, reviews, and approval policy.
  Dispatch/tick enforce worker reservations; acknowledged prompts are not treated
  as completed work. Ambiguous operations require human-approved reconciliation.
- **Adapters:** own native agent session identity and product-specific lifecycle.
  Model IDs and variants stay native; the core does not assume product-specific names,
  UUID session IDs, transcript files, or a particular CLI. Server-backed handles
  can carry a `connectionId` independently of their session and terminal IDs.
- **Capabilities:** declare which operations are implemented, not which products
  are installed or authenticated. OpenCode implements session creation/resume,
  prompts, status, text history, interruption, and live events through its V2 API.
- **Session versus terminal:** these are different identities. Focusing or
  closing a Herdr terminal is not an implicit request to interrupt an agent or
  delete session history. OpenCode can execute in a shared background service.
- **Approval:** policy sits above adapters, Herdr, and workspace operations.
  Destructive requests must identify exact resources and require explicit user
  approval. The default programmatic gate denies requests; the standard runtime
  audits routine automatic actions (or manual decisions when configured).
  Recovery and destructive cleanup remain human-controlled. Agents cannot
  approve through MCP.
  This does not replace native tool permissions or authorize destructive work
  inside an agent session.
- **Workspace management:** owned isolated Git worktree creation, inspection,
  and human-confirmed non-force removal. Dirty/untracked/ignored/unmerged work
  blocks cleanup. No automatic process killing or branch publishing.
- **State:** SQLite persists tasks, session handles, approvals, and operation
  claims. Atomic transactions prevent duplicate claims and reserve capacity
  across local connections. No claim for an ambiguous mutation is retried.
  The memory store remains available for tests. State is private local data,
  not a multi-user service or a distributed scheduler.

## OpenCode adapter

[`src/adapters/opencode/README.md`](src/adapters/opencode/README.md) describes
the V2 server integration, endpoint affinity, permission/question checks,
paginated history, and cancellable event subscriptions. Service discovery is
lazy and never starts or restarts a server. OpenCode execution stays separate
from any Herdr terminal viewer.

A read-only check against the running OpenCode 2.4.4 service verified discovery,
current-session attachment, status reporting, and a paginated history read.
Mutating operations are covered by mocked wire-format tests, not live model work.

## Adding an adapter

OpenCode is the only shipped adapter. Extension points remain product-independent:

1. Implement `AgentAdapter` from `src/adapters/types.ts`, preserving native model
   and session identifiers. Declare only implemented capabilities; unsupported
   operations must fail explicitly. `ScaffoldAdapter` provides that unavailable
   behavior while an integration is under development.
2. Register the implementation with `AdapterRegistry`. The default factory is
   `src/adapters/index.ts`; custom hosts can supply their own registry to
   `SessionPolicy` and their own policy to `CoordinatorEngine`.
3. Explicitly enable the registered ID in `allowedAdapters`, optionally supplying
   its model defaults. Configuration rejects unknown or unavailable adapters.
4. Keep approval enforcement in the coordinator, and native lifecycle/transport
   details in the adapter. Use injected transports and synthetic fixtures in
   tests; routine verification must not launch model work.

Blocked statuses may include `pendingRequests`: bounded, sanitized,
provider-neutral permission/question/other summaries with optional action and
target. Adapters must omit secrets, prompts, arbitrary payloads, and unsafe
details; a generic blocked reason without requests remains supported. Native
requests are untrusted data and only the human can decide them in the harness
UI; adapters must not expose methods to approve, deny, or answer them.

The generic Herdr transport and workspace contracts remain available for future
implementations. Stored tasks belonging to an unregistered adapter are retained,
but cannot be dispatched until a compatible adapter is registered and allowed.

## Next implementation steps

1. Live-test fleet wakeups, host restarts, exact completion receipts, and the
   new isolated-worktree workflow with explicitly authorized test sessions.
2. Add native permission/question presentation bridges without auto-answering.
3. Add optional GitHub issue/PR notifications and platform-specific watcher
   service installation only with consent.
4. Provide inspected recovery procedures for uncertain workspace operations.

The workflow is informed by the review of
[petekp/coordinator](https://github.com/petekp/coordinator), not a line-by-line
Python port. The adapted sidebar retains its own attribution and MIT notices
under `herdr/mods/`.

## License

MIT; see [`LICENSE`](LICENSE) and [`NOTICE.md`](NOTICE.md). Upstream mod notices
are retained in their folders. Referenced shipped Herdr assets and installed npm
dependencies retain their own notices and are not vendored in release archives.
