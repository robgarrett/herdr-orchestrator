# Set up Herdr Orchestrator

This repository/release includes the layout, all three custom mods, the Node.js
orchestrator, and an agent skill. **Installing a gallery layout alone does not
install the backend.** Offer the person either visual-only setup or the full
workflow; ask before dependency installation or any configuration changes.

## Preview

![Orchestration layout showing a main OpenCode agent and three subagent viewers](herdr/preview.png)

Like the original [Coordinator layout](https://github.com/petekp/coordinator/tree/f4557f16ffeea7bec5a3ae2f79dc2f1dc77696df/herdr),
this layout nests helpers beneath their parent in the sidebar. This project adds
an OpenCode-backed orchestrator and optional read-only viewers; it does not
install the original project's Claude Code skill or inbox plugin.

The screenshot's three viewers are idle staging sessions. Installing the layout
does not create them or launch workers. The recipe/gallery image stays in the
retained source at `herdr/preview.png`; the visual installer installs the layout
and mods, not this documentation image.

## For an agent helping someone install

1. Read this file, `herdr/RECIPE.md`, the installer, and the selected files.
   Explain the process/file/network behavior before proposing changes.
2. Obtain the **whole repository or source release** at a reviewed tag/commit,
   not just its `herdr/` folder. Keep it in a stable user-chosen directory.
   Do not execute an unreviewed remote script or silently download dependencies.
3. Preview the chosen components. Show exact targets and every conflict.
4. Let the human apply the installer themselves. Never pipe approval text,
   use a pseudo-terminal to impersonate the human, or bypass the prompt.
5. Separately propose the MCP configuration merge, Herdr validation, and layout
   selection. Preserve unrelated config and ask before changing the window.
6. Run the read-only smoke test only after the human authorizes real worker work.

## Requirements

- Node.js **24+** and npm.
- A compatible OpenCode V2 **2.4.4** installation, running shared service, and
  authenticated/configured model provider for worker execution. Other versions
  need compatibility verification; capability listing does not prove readiness.
- Herdr app/core for the layout or viewers. The layout was cloned from `main`
  0.1.20; viewers were developed with core 0.1.23. Verify custom mods against the
  consumer's installed runtime. Shipped `sheet-side`, `sheet-tabs`, `sheet-pane`,
  `files`, `changes`, and `workspace-chrome` mods/assets are required.
- `tar` is required only for building release archives, not for installation
  from an already extracted directory.

No installer installs system tools, authenticates a provider, starts services,
or changes native agent permission defaults.

## 1. Obtain and inspect

Download/extract a reviewed source release, or clone the public repository URL
shown on its GitHub page. Replace placeholders with that actual repository/tag:

```sh
git clone <published-repository-url> ~/src/herdr-orchestrator
cd ~/src/herdr-orchestrator
```

The installed MCP command points into this retained directory. Do not delete or
move it afterward without reviewing/regenerating that configuration.

## 2. Install dependencies with consent

After reviewing `package.json` and the lockfile:

```sh
npm ci --ignore-scripts
npm run check
```

`npm ci` reaches the configured npm registry and replaces this checkout's
dependency tree. Run it only in the retained distribution, not an unrelated
project. Lifecycle scripts are disabled. Runtime-only users can use
`npm ci --omit=dev --ignore-scripts`, but need development dependencies to run
the TypeScript/tests check. No model work is started by either command.

## 3. Preview the install

```sh
npm run setup:preview
```

Default selection is **all three components**:

| Component | New targets |
| --- | --- |
| Layout | `layouts/orchestration.json` and `mods/orchestration-*` under Herdr app home |
| Orchestrator | New private config, installation receipt, and a generated OpenCode MCP **fragment** |
| Skill | `herdr-orchestrator/SKILL.md`, references, and local installation metadata in the OpenCode skill root |

Default roots honor `HERDR_APP_HOME`, `XDG_CONFIG_HOME`, and `XDG_STATE_HOME`.
Otherwise they use `~/.config/herdr-app`, `~/.config/opencode/skills`,
`~/.config/herdr-orchestrator`, and `~/.local/state/herdr-orchestrator`.
No existing settings or state database is copied.

Select components explicitly, or choose alternate empty destinations:

```sh
node scripts/install.ts --layout
node scripts/install.ts --orchestrator --skill
node scripts/install.ts --help
```

Available paths: `--herdr-home`, `--skill-root`, `--config-path`, `--state-path`,
and `--mcp-output`. Use absolute paths; symlink destination ancestors are refused.
Do not invent a new Herdr home merely to bypass a conflict in the person's
actual app configuration.

All existing destination files/mod directories are conflicts, even when they
match. **Nothing is overwritten.** If the visual names are taken, follow the
agent-guided rename procedure in Herdr's installed guide, including every
internal reference. This installer deliberately does not guess a partial rename.

## 4. Human applies the exact plan

Use the same component/path flags as the preview:

```sh
npm run setup:apply
```

Inspect the listed paths and type the exact `install:...` confirmation in your
own interactive terminal. `--apply` is not a noninteractive approval; there is no
`--yes`. Piped input is refused. Source/destination checks run again before any
writes. Files are created exclusively with private modes; existing work is not
discarded. On a race/failure, partial files remain for inspection—not automatic
deletion or rollback. Do not run concurrent installers.

The installer does **not** copy the backend into another hidden location:
the retained checkout/release already contains it. It installs its config and
connection instructions, and verifies that its pinned runtime dependencies are
available. Layout-only installation does not require npm runtime dependencies.

## 5. Connect OpenCode

Inspect the generated `opencode.mcp.json` fragment. It contains **your** absolute
Node/source/config/state paths, not the publisher's machine paths.

Merge its `mcp.servers.orchestrator` entry into the desired project or global
OpenCode config. Preserve other servers/settings and existing JSONC comments.
If that server name already exists, ask before modifying it; a distinct server
name is another option. Merge/deduplicate the generated `skills` source entry
with any existing skill sources. Default global skill placement is also
automatically discoverable.

OpenCode watches config; check `/mcps` or `opencode mcp list`. This is a local,
classic-MCP stdio server (`protocol: "legacy"`); do not put unsilenced npm banners
on its stdout. Loading tools or the skill alone does not start workers. Once the
user requests delegated work, routine lifecycle actions run automatically under
the installed policy; native OpenCode permissions still govern the worker.

Use the generated config/state paths for optional manual-mode, recovery, and
human-confirmed cleanup commands:

```sh
node /retained/source/src/cli/coordinator.ts approvals --config /installed/orchestrator.json --state /installed/state.sqlite
```

The actual absolute paths are in the generated installation receipt/skill
metadata. Model defaults belong in the installed `orchestrator.json`; credentials
stay in OpenCode's native authentication setup.

## 6. Validate and select the layout separately

Run `herdr-app check` for each installed `orchestration-*` mod, then inspect the
results. With the person's permission, select:

```sh
herdr-app do layout.switch '{"name":"orchestration"}'
herdr-app status
```

Confirm the rendered window too. The existing layout remains available. There
is no backend launch hidden in the mods, no new key bindings, and no update poller.

## 7. Read-only smoke test

Follow the installed `herdr-orchestrator` skill or
[`src/coordinator/README.md`](src/coordinator/README.md). Submit a README summary,
use `worktree:false` for the first read-only summary, retrieve all result pages,
and review the response. Default policy starts/sends automatically; optional
`approvalMode:"manual"` instead asks separately for start/send/viewers. This is
real provider work and may cost money. Viewers never recreate/resend the task.

### Optional three-viewer screenshot

After authorizing screenshot staging, ask the main agent to reuse existing idle
staging tasks or submit three read-only tasks named **Release Reviewer**,
**Runtime Engineer**, and **Layout Designer**, using `worktree:false`. Each should
print a short ready message and finish its turn—no file changes, commands,
delegation, or wait loops. Respect the configured worker limit; all three
sessions need not execute at once.

Verify the main agent's actual Herdr terminal, then open one viewer per task
with that explicit parent/space. The viewers appear nested beneath the main
agent and remain open while the workers are idle. Press **q** in each viewer
when finished; that disconnects presentation only, preserving native sessions
and history. Review project names, machine names, paths, and conversation text
before sharing a screenshot.

## 8. Enable long-running coordination

Have the main agent follow [`src/fleet/README.md`](src/fleet/README.md) and register
its **actual existing native session ID**. Registration activates the domain's
queue, so review existing tasks first. The watcher runs while the MCP host is
alive and wakes that same main session when workers need review or help. An
explicit `fleet-watch` CLI process can outlive an MCP connection; no system
service is installed automatically.

The portable defaults enable automatic routine lifecycle actions and three
worker slots. Native permissions stay in `opencode.json(c)`; no allow-all rules
are added. Permission/question requests still need the human's native UI.
MCP submissions use isolated worktrees by default. Ensure `.orchestrator/` is
ignored in the consumer's repository, with consent before editing its ignore
file. Cleanup preview is available to the agent, but destructive removal always
requires exact human-terminal confirmation.

## Updating or uninstalling

There is no automatic updater, destructive uninstall, or force-overwrite option.
Keep the previous source/config/state until work is reconciled. Review diffs and
make a backup before any human-approved replacement; preserve existing task
databases and approvals. Reconnect the MCP server after switching its reviewed
code/version. Do not stop the shared OpenCode/Herdr services as an update shortcut.

Use the install plan/receipts to identify exact owned paths before considering
removal, and obtain explicit approval for each destructive scope. Removing a
visual layout or skill does not authorize deleting native sessions or state.
