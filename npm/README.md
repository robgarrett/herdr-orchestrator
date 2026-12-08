# Herdr Orchestrator

Coordinate OpenCode workers from a Herdr layout with an optional read-only
viewer for each task. The npm package includes the MCP server, operator CLI,
layout, three custom mods, and an agent skill.

![Herdr Orchestrator layout with a main agent and three read-only viewers](https://raw.githubusercontent.com/robgarrett/herdr-orchestrator/main/herdr/preview.png)

## Install

Requires Node.js 24+ and a running OpenCode V2 installation. Herdr
is needed for the layout and viewers, but not for the backend alone.

```sh
npm install -g @robgarrett/herdr-orchestrator
herdr-orchestrator-setup
```

Pin a reviewed release by adding `@VERSION` to the package name. The setup
command **previews** the exact installation targets and conflicts; it does not
change OpenCode configuration or start workers. For an existing gallery layout,
preview only the backend and skill:

```sh
herdr-orchestrator-setup --orchestrator --skill
```

When the preview is acceptable, repeat the chosen command with `--apply` and
type its confirmation in your own terminal. The installer refuses to overwrite
existing files. Review the generated `opencode.mcp.json` fragment and merge
the server entry into your project or global OpenCode config separately.

For requirements, Herdr validation, smoke testing, and updates, follow the
[full setup guide](https://github.com/robgarrett/herdr-orchestrator/blob/main/SETUP.md).
The Herdr gallery installs visuals only; it does not install the backend.

## Upgrade or remove deployed files

After updating to a reviewed npm release, use `herdr-orchestrator-setup --upgrade`
to preview refreshed assets and MCP settings. Add `--apply` to confirm.
Replaced files are backed up; orchestrator config and state are preserved.
Review/merge the regenerated MCP fragment manually.

To remove deployed mods, layout, orchestrator config and database, first stop
MCP/orchestrator processes and switch to another layout. Preview with
`herdr-orchestrator-uninstall`, then add `--apply` to confirm deletion.
The npm package and skills remain installed. Remove MCP/skill references from
agent config files manually; optionally run
`npm uninstall -g @robgarrett/herdr-orchestrator` afterward.
For both commands, reuse your original component/path flags.

## Commands

- `herdr-orchestrator-setup`: preview or confirm installation/upgrades.
- `herdr-orchestrator-uninstall`: preview or confirm removal of deployed files.
- `herdr-orchestrator-mcp`: local stdio MCP server, normally started by OpenCode.
- `herdr-orchestrator`: operator CLI for approvals, recovery, and safe cleanup.

Routine worker actions follow the installed policy and OpenCode's native
permissions. Destructive worktree cleanup requires separate human-terminal
confirmation. The layout and skill alone do not start workers.

The Herdr mods are adapted from
[petekp/coordinator](https://github.com/petekp/coordinator). See the
[recipe](https://github.com/robgarrett/herdr-orchestrator/blob/main/herdr/RECIPE.md)
and shipped license files for attribution.
