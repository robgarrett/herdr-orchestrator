# Set up Herdr Orchestrator

The npm package includes the layout, its custom mods, the Node.js
orchestrator, and an agent skill. **Installing a gallery layout alone does not
install the backend.** Offer the person either visual-only setup or the full
workflow; ask before a global npm installation or any configuration changes.

## Preview

![Orchestration layout showing a main OpenCode agent and three subagent viewers](herdr/preview.png)

Like the original [Coordinator layout](https://github.com/petekp/coordinator/tree/f4557f16ffeea7bec5a3ae2f79dc2f1dc77696df/herdr),
this layout nests helpers beneath their parent in the sidebar. This project adds
an OpenCode-backed orchestrator and interactive worker tabs; it does not
install the original project's Claude Code skill or inbox plugin.

The screenshot's three viewers are idle staging sessions. Installing the layout
does not create them or launch workers. The recipe/gallery image is included in
the npm package at `herdr/preview.png`; the visual installer installs the layout
and mods, not this documentation image.

## For an agent helping someone install

1. Read this file and `herdr/RECIPE.md`. Explain the npm installation,
   installer preview, file targets, and network behavior before proposing changes.
2. With permission, install a reviewed version of
   `@robgarrett/herdr-orchestrator` from npm. Do not execute an unreviewed
   remote script or silently install dependencies.
3. Preview the chosen components. Show exact targets and every conflict.
4. Let the human apply the installer themselves. Never pipe approval text,
   use a pseudo-terminal to impersonate the human, or bypass the prompt.
5. Separately propose the MCP configuration merge, Herdr validation, and layout
   selection. Preserve unrelated config and ask before changing the window.
6. Run the read-only smoke test only after the human authorizes real worker work.

## Requirements

- Node.js **24+** and npm.
- An OpenCode V2 installation, running shared service, and authenticated/configured
  model provider for worker execution. Discovery uses the installed service without
  an exact-version filter. Version 2.4.4 was used for validation; newer versions
  still need compatibility verification. Capability listing does not prove readiness.
- Herdr app/core for the layout or viewers. The layout was cloned from `main`
  0.1.20; viewers were developed with core 0.1.23. Verify custom mods against the
  consumer's installed runtime. Shipped `sheet-side`, `sheet-tabs`, `sheet-pane`,
  `files`, `changes`, and `workspace-chrome` mods/assets are required.
No installer installs system tools, authenticates a provider, starts services,
or changes native agent permission defaults.

## 1. Install the reviewed npm package

Ask before installing the npm package and its runtime dependencies globally.
Review the package and pin the version you intend to install:

```sh
npm install -g @robgarrett/herdr-orchestrator@VERSION
herdr-orchestrator-setup --help
```

Replace `VERSION` with the reviewed published version. This command reaches
the configured npm registry.

The npm package includes the backend, layout, mods, skill, and installer; npm
installs runtime dependencies. The package must remain installed while the
MCP server references it. The generated MCP command points into this installed
package; do not remove or move it without reviewing that configuration.

## 2. Preview the install

Run `herdr-orchestrator-setup` to preview. Default selection is **all three
components**:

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
herdr-orchestrator-setup --layout
herdr-orchestrator-setup --orchestrator --skill
herdr-orchestrator-setup --help
```

Available paths: `--herdr-home`, `--skill-root`, `--config-path`, `--state-path`,
and `--mcp-output`. Use absolute paths; symlink destination ancestors are refused.
Do not invent a new Herdr home merely to bypass a conflict in the person's
actual app configuration.

All existing destination files/mod directories are conflicts, even when they
match. **Nothing is overwritten.** If the visual names are taken, follow the
agent-guided rename procedure in Herdr's installed guide, including every
internal reference. This installer deliberately does not guess a partial rename.
If the gallery already installed the layout and mods, preview only
`--orchestrator --skill` instead of reinstalling the visuals.

## 3. Human applies the exact plan

Run `herdr-orchestrator-setup --apply` with the same component/path flags as
the preview.

Inspect the listed paths and type the exact `install:...` confirmation in your
own interactive terminal. `--apply` is not a noninteractive approval; there is no
`--yes`. Piped input is refused. Source/destination checks run again before any
writes. Files are created exclusively with private modes; existing work is not
discarded. On a race/failure, partial files remain for inspection—not automatic
deletion or rollback. Do not run concurrent installers.

The installer does **not** copy the backend into another hidden location:
the npm installation already contains it. It installs its config and connection
instructions, and verifies that its pinned runtime dependencies are available.

### Upgrade an existing installation

There are two separate steps: update the npm package for new MCP/backend code,
then upgrade the files setup previously installed:

```sh
npm install -g @robgarrett/herdr-orchestrator@VERSION
herdr-orchestrator-setup --upgrade
herdr-orchestrator-setup --upgrade --apply
```

Replace `VERSION` with the reviewed release. `--upgrade` alone only previews;
`--apply` requires a human to type the displayed `upgrade:...` confirmation.
Use the same component and path flags as the original installation, especially
for custom config, state, or Herdr locations. Omitted component flags select all
three components. Missing targets are installed, so a layout-only installation
should use `--upgrade --layout` to upgrade just its visuals.

Upgrade backs up each existing file it replaces next to that file, using
`.herdr-backup`, `.herdr-backup.1`, and so on without overwriting earlier backups.
The preview lists replacement and backup paths. All backups are written before
any replacements. Listed layout/mod files, skill files, installation metadata,
and the generated MCP fragment are refreshed, including locally edited copies.
Unlisted files are retained; obsolete files are not automatically deleted.

To overwrite those listed files without preserving their originals, explicitly
preview and apply with `--no-backup`:

```sh
herdr-orchestrator-setup --upgrade --no-backup
herdr-orchestrator-setup --upgrade --no-backup --apply
```

This still requires interactive confirmation. Replaced contents cannot be
restored by setup; existing backup files are left untouched. `--no-backup`
requires `--upgrade` and does not change the default backup behavior.

**Existing orchestrator config and the state database are never overwritten.**
New default settings are not automatically merged into your config. If no config
exists, setup creates the default one. Review/merge the regenerated MCP fragment
yourself, validate the Herdr mods, and restart/reconnect the MCP host to load the
updated backend. Setup does not install npm packages, merge OpenCode settings,
start services, or switch layouts.

**The setup script's location determines the source, not your working directory.**
Running the globally installed `herdr-orchestrator-setup` uses that npm package.
Running `node scripts/install.ts --upgrade --apply` from a dev checkout copies
development assets and points the + menu, skill metadata, and generated MCP
fragment at the checkout. It does not update the global npm package; keep that
checkout in place if you deliberately choose this workflow.

Do not run installers concurrently. A failure can leave partial changes and
backups for manual inspection; there is no automatic rollback. To restore a
file, stop the relevant host/app activity, inspect its listed backup, and copy
it back manually. Review the preview again before retrying after a failure.

### Remove deployed files

First stop all orchestrator/MCP processes and select another Herdr layout.
Then preview removal and confirm it separately:

```sh
herdr-orchestrator-uninstall
herdr-orchestrator-uninstall --apply
```

From a source checkout, use `node scripts/uninstall.ts` instead. Reuse your
original `--herdr-home`, `--config-path`, `--state-path`, `--mcp-output`, and
`--client` flags if you customized them during setup. `--layout` removes only
the visuals; `--orchestrator` removes only the runtime files. With neither flag,
both are selected.

The preview lists exact deletion targets. `--apply` requires you to type the
displayed `uninstall:...` phrase in a real terminal; there is no `--yes`.
The command permanently removes:

- This project's five `orchestration-*` mod directories, **including all local
  files and backups inside them**, and the `orchestration.json` layout.
- The selected orchestrator config and SQLite database, including its
  `-wal`, `-shm`, and `-journal` sidecars.
- The generated MCP fragment and setup receipt, when the receipt matches the
  selected config, state, and fragment paths. Without a receipt the fragment
  is retained for manual inspection/removal.

Herdr's built-in mods, unrelated files, skills, and adjacent layout/config
backups remain. Symlink targets/ancestors and symlinks inside removed directories
are refused. Changed targets require another preview. There is no automatic
rollback; inspect remaining files if a deletion fails.

**The global npm package and agent config files are not changed.** The script
reminds you to remove MCP entries referencing this package from each agent
configuration yourself (normally `mcp.servers.orchestrator` in OpenCode).
Remove unwanted skills and skill-source references manually too. If you also
want to remove the npm package, do that separately after cleaning up references:

```sh
npm uninstall -g @robgarrett/herdr-orchestrator
```

## 4. Connect OpenCode

Inspect the generated `opencode.mcp.json` fragment. It contains **your** absolute
Node/package/config/state paths, not the publisher's machine paths.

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
herdr-orchestrator approvals --config /installed/orchestrator.json --state /installed/state.sqlite
```

The actual absolute paths are in the generated installation receipt/skill
metadata. Model defaults belong in the installed `orchestrator.jsonc` (or an
existing `orchestrator.json`);
credentials stay in OpenCode's native authentication setup.

## 5. Validate and select the layout separately

If installing the visuals, run `herdr-app check` for each installed
`orchestration-*` mod (using its actual Herdr app home), then inspect the
results. With the person's permission, select:

```sh
herdr-app do layout.switch '{"name":"orchestration"}'
herdr-app status
```

Confirm the rendered window too. The existing layout remains available. There
is no backend launch hidden in the mods, no new key bindings, and no update poller.
Opening the agent chooser does run the short-lived, read-only `agent-menu` CLI
to read the installed config; it does not start an MCP host, create a state
database or launch an agent until you choose one.

### Configure the + menu

Only entries under `adapters` populate the layout's tab-bar and Agents + menus:

```jsonc
"adapters": {
  "opencode": {}
}
```

Herdr supplies the icons and launch commands for recognized agents. The local
`dummy` adapter uses the installed Node/operator CLI instead. Unavailable configured agents show
“not installed” and cannot be selected. Missing/unreadable configuration or an
empty `adapters` object leaves only Terminal, New space and worktree actions;
there is no detected-agent fallback. Menu membership does not use
`allowedAdapters` or `defaultAdapter`, and it does not change worker policy.

The layout installer creates
`mods/orchestration-new-menu/installation.json` with the explicit config, Node
and operator CLI paths. A layout-only installation can point at an existing
config using `--config-path`; without a readable config it shows no agents.
Shipped Herdr mods and existing configuration are not overwritten.
To try Dummy, add `"dummy": {}` under `adapters` and `"dummy"` to
`allowedAdapters`; see [Try the dummy agent](README.md#try-the-dummy-agent).
Existing installations also need a reviewed update of the installed
`orchestration-new-menu` mod; changing the package or config alone does not
replace it.

## 6. Read-only smoke test

Follow the installed `herdr-orchestrator` skill. Submit a README summary,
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

Verify the main agent's actual Herdr terminal and register it as the parent.
Worker tabs open beneath the main agent after dispatch. Use OpenCode's native
controls or close the tab when finished; `q` is not a viewer shortcut in an
interactive session. Review project names, machine names, paths, and conversation
text before sharing a screenshot.

## 7. Enable long-running coordination

Have the main agent follow the installed skill's continuous-workflow guidance
and register its **actual existing native session ID**, with an explicit verified
Herdr `parentAddress` when viewers are wanted. Submit tasks with the matching
`coordinatorSessionId`; viewer requests then inherit that task's parent and space.
Registration activates the domain's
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

On reconnect, register the same main native session with its current verified
parent, then explicitly `coordinator_viewer_rebind` tasks whose old viewers are
closed/resolved. Legacy tasks without ownership require inspected,
intentional `adoptUnowned:true`; owned tasks cannot transfer between coordinators.
Missing/ambiguous session reports defer only presentation, not worker execution.
Update the installed skill separately with consent; repository edits do not
overwrite an existing skill installation.

## MCP client selection

The installer accepts `--client ID` (default: `opencode`). This selects the
main agent's MCP configuration format and skill location, not the worker adapter.
Only OpenCode is currently shipped; unknown clients are rejected. The OpenCode
definition is implemented in `src/adapters/opencode/installation.ts`; the generic
installer delegates to the registered client profile. See
[integration architecture](src/integrations/README.md) before adding a client.

## Updating or uninstalling

There is no automatic updater, destructive uninstall, or force-overwrite option.
Before upgrading the global npm package, reconcile in-flight work and record
its current version; npm may replace the installed files. Back up and preserve
the existing config, task database, and approvals. Preview any layout/skill
changes separately; the installer refuses existing destinations. Reconnect
the MCP server after switching its reviewed package version. Do not stop the
shared OpenCode/Herdr services as an update shortcut.

Use the install plan/receipts to identify exact owned paths before considering
removal, and obtain explicit approval for each destructive scope. Removing a
visual layout or skill does not authorize deleting native sessions or state.
