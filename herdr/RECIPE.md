# Orchestration

A Herdr layout for keeping spaces, agents, and their helpers in one sidebar.
Pinned agents stay at the top, helpers sit beneath their parent, and a search
button opens an agent jumper. The work area keeps Herdr's sheet-style tabs,
terminal panes, and optional Files and Changes panel. Colors follow the active
theme, and OpenCode keeps its standard program icon.

This recipe describes the visual layout/mods in this project's `herdr/` folder.
The `@robgarrett/herdr-orchestrator` npm package also includes the Node.js
orchestrator, installer, and agent skill; see [the full setup guide](../SETUP.md).
A gallery import does not automatically install that backend.

![Orchestration with three subagent viewers nested beneath the main OpenCode agent](preview.png)

The screenshot shows Release Reviewer, Runtime Engineer, and Layout Designer as
read-only viewers nested beneath their main agent, with matching tabs across
the top. The three sessions are idle for screenshot staging; they are not
actively developing the project. Each viewer stays open until **q** disconnects
it, without interrupting or deleting the native session.

## What you see

### Window and work area

- The window has two columns: a sidebar and the work area, on `chrome`.
- The system title bar is hidden. macOS traffic lights sit at `[12, 16]`.
- The sidebar starts at 268px wide, with a 44px minimum and 480px maximum.
- The work column starts with `orchestration-tabs` in a 46px row, a clone of
  Herdr's shipped `sheet-tabs` with a config-backed + menu.
  The tab bar stays available even when the shown agent is pinned.
- The active tab fills the sheet below it. Each terminal pane has a 32px
  `sheet-pane` header, a 1px frame, and an accent focus line. A lone pane keeps
  its frame but does not get the accent focus line. Other panes have a 15% veil.
- Terminal padding is 6px vertically and 18px horizontally. The sheet has
  11px outside corners, an 8px right margin, and an 8px bottom margin.
- A hidden right-hand panel is 368px wide, with limits of 280–900px. Its stack
  contains the shipped Files and Changes mods with `bare: true`.
- There is no separate status bar. The shipped sidebar footer is 32px high
  and provides machine selection and Settings.

### Sidebar top row

- A 46px row has two 26px buttons aligned to the right: agent search and the
  sidebar toggle. Their 15px icons use theme colors; there is no logo or name.
- On macOS outside fullscreen, the expanded row leaves 76px on the left for
  window buttons.
- There is no upstream version indicator or update checker.

### Spaces

- A 31px header shows “Spaces”, a fold chevron, and a + button.
- A normal space occupies a 30px row with 8px corners and an 18px letter tile.
  The selected space uses `selected`; other rows use the hover background.
- Tiles use theme ANSI colors, a subtle vertical gradient, and a contrasting
  uppercase initial. Tile colors are balanced across spaces.
- A Git summary follows the name in smaller, dimmed text. It omits matching
  names and ordinary `main`/`master` branches, and colors ahead/behind counts.
- Worktrees appear beneath their main checkout, in 28px rows indented 22px,
  with a branch icon instead of a letter tile.
- When another machine is known, spaces group under machine headers with
  connection indicators, fold controls, and new-space actions. Login and
  rebuilt-machine states show the appropriate guidance or connection action.

### Agents

- A border separates Agents from Spaces. The 41px heading contains a + button
  and a sort menu. The default sort is Grouped by space; Priority is available.
- Pinned agents come first, in their saved drag order. Other agents group by
  space, or by Needs you, Done, Working, and Idle in Priority mode.
- Main rows are 32px high, with 8px corners and 14px text. Names come from a
  named tab or the agent's live title, with disambiguation where necessary.
- Grouped, unpinned agents use their program icon. Pinned and Priority rows
  use colored letter tiles. The OpenCode program icon is not overridden.
- Working is a fading 7px dot with a 1.7-second cycle. Done is a steady dot;
  idle leaves matching empty space. Blocked shows a “Needs you” pill, or a
  compact exclamation mark where the Priority heading already says it.
- Helpers appear in 26px rows with tree lines, program icons, and smaller
  names. A blocked helper gets a small dot rather than a “Needs you” pill.
  An idle parent still shows activity while a descendant works.
- Non-agent tabs appear under the first pinned agent for their space, or in
  a folded “Other tabs” group when that space has no pinned agent.
- If another integration supplies `inbox.*` terminal labels, their stop
  reason, asks, findings, and PR counts appear after the name. This project
  does not supply that integration.

### Agent jumper

- Search opens a 560px-wide popup near the top of the window, limited to 80%
  of window height. It has a “Go to an agent” heading, an Esc control, and
  a search field.
- Results are 30px rows with tiles, names, optional inbox counts, and status.
  The result list scrolls above 360px. It lists top-level agents in sidebar
  order, not helpers already nested beneath them.

## How it behaves

- Click a space to select it; right-click for Herdr's space menu. Drag spaces
  within a machine to reorder them. Worktree grouping can also reorder spaces
  automatically to keep worktrees beneath their checkout.
- Click “Spaces” to reduce the section to its 31px header. Click again to
  restore its saved weight and give it room alongside Agents.
- Click an agent to focus its pane. Click a helper to focus it when it has a
  pane, or peek at it when it does not.
- Right-click an agent for Pin/Unpin, Rename, and twelve color swatches.
  Rename changes its tab name. Pins and color labels live on the terminal.
- Drag pinned rows to reorder them. Hover a parent to reveal its helper-fold
  chevron; Option-click that chevron to fold or unfold all helper trees.
- Group headings fold their groups. The sort menu switches between Grouped
  by space and Priority; Herdr's next/previous agent order follows the list.
- The Agents + opens a program chooser with an optional tab name and up to
  eight local spaces. Choosing an installed agent starts it in a new tab.
  This menu does not start agents on remote machines.
- The tab-bar + and Agents + use the same config-backed agent list. Only keys
  explicitly listed under `adapters` appear, in config order. `allowedAdapters`
  and `defaultAdapter` do not populate this menu.
- Herdr supplies names, icons, launch commands and installation checks for those
  keys, except the local `dummy` integration, which uses the installed operator
  CLI. Configured agents that are unavailable are disabled as “not installed”;
  detected agents absent from the config are not added.
- Missing/unreadable config or an empty `adapters` object produces no agent
  section. Terminal, New space, New worktree and Open worktree remain available.
- The installer writes `mods/orchestration-new-menu/installation.json` pointing
  to the chosen config and read-only `agent-menu` CLI. The chooser rereads it on
  every opening, never discovers config from terminal focus or falls back to
  cached agents. A gallery-only import without that installation record shows
  only non-agent actions.
- Starting an agent also asks the installed `agent-rename` CLI to title the
  agent's own session after its space, through that product's adapter (for
  OpenCode, a native title update — nothing is typed into the terminal). The
  `~` space, unnamed spaces, and remote machines pass no name; an ambiguous
  launch window is refused rather than guessed, and failures are silent.
- In the jumper, typing filters by agent or space name. Up/Down moves the
  selection, Enter or a click opens the agent, and Escape closes the popup.
- The sidebar toggle folds to a 76px rail on macOS and 44px elsewhere. A
  width below 160px is treated as a rail. Spaces and agents become numbered
  entries. The Agents footer's » button restores the previous width.
- On the macOS rail, the top toggle hides to leave room for traffic lights.
- No keyboard bindings are installed. In particular, this project does not
  add the upstream layout's Cmd-K shortcut; use the search button.

## Built from

### Files and layout tree

```text
herdr/
  preview.png                  # Project screenshot for the recipe/gallery
  layouts/orchestration.json
  mods/
    orchestration-topbar/   # Search and sidebar toggle
    orchestration-spaces/   # Spaces, Git summaries, machine groups
    orchestration-agents/   # Agents, helper trees, menus, jumper
    orchestration-tabs/     # Sheet tabs with the config-backed + menu
    orchestration-new-menu/ # Configured interactive agents and non-agent actions
```

The layout was cloned from Herdr `main` version 0.1.20. Preserve its sheet
work area and replace only the sidebar's top, Spaces, and Agents content:

```text
root (row)
  sidebar (column, 268px)
    sidebar-top (46px, orchestration-topbar)
    sidebar-lists (column, resizable divider)
      spaces (weight 1, min 31, orchestration-spaces)
      agents (weight 1, min 90, orchestration-agents)
    sidebar-footer (32px, sheet-side, part: foot)
  work (column)
    tabs (46px, orchestration-tabs)
    work-body (row)
      sheet-left-margin (8px, hidden)
      sheet (row, outside corners)
        main (active tab, sheet-pane headers)
        panel (hidden, 368px)
          panel-body (stack: files / changes)
      sheet-right-margin (8px)
    work-bottom (8px)
```

The sidebar mods are adapted from
[petekp/coordinator](https://github.com/petekp/coordinator/tree/f4557f16ffeea7bec5a3ae2f79dc2f1dc77696df/herdr),
commit `f4557f16ffeea7bec5a3ae2f79dc2f1dc77696df`, Coordinator layout version 2.
Each mod folder retains the upstream MIT license. Keep those notices with copies.

The agents mod splits out palette generation, letter tiles, program icons,
tab naming, the new-agent menu, non-agent tabs, and waiting-status handling
into sibling JavaScript modules. It draws its menus and jumper through
self-opening `orchestration-agents` overlays. The layout deliberately omits
the optional `tabBarBlock` prop, disabling its tab-bar-hiding behavior.

These are native Herdr JavaScript mods using `gpui-kit`, `gpui-base`, and
`herdr`, not browser or Node.js applications. They require the shipped
`sheet-side`, `sheet-tabs`, `sheet-pane`, `files`, `changes`, and
`workspace-chrome` assets, plus Herdr's menus and dialogs. Those dependencies
are referenced rather than vendored here.

`orchestration-tabs` retains the shipped sheet-tabs/sidebar behavior and references
its original assets; it does not replace the installed `sheet-tabs` mod. The new
chooser launches interactive agent tabs, not orchestrator worker tasks. It does
not register coordinator ownership, send a task brief, or apply worker-model
settings to the interactive CLI.

### Commands, processes, and files

- Agent colors are assigned with `hc label <terminal> herdr.color=<slot>`.
  Existing valid slots are respected. Pinning uses `terminal.pin`.
- Spaces runs read-only Git commands through Herdr's `exec`: `rev-parse`
  for the checkout and common Git directory, `symbolic-ref` for the branch,
  and `rev-list --left-right --count HEAD...@{upstream}` for divergence.
  Commands run on the space's machine, in its live folder.
- Git reads have a concurrency limit of six. Folder changes, finished turns,
  repo watches, and machine recovery trigger refreshes. The fallback is
  60 seconds while the window is active; machine status refreshes every
  15 seconds. Timer callbacks skip work while the window is hidden.
- Local Git directories are watched outside the mod folders. Closing the
  Spaces view cancels its registered watches.
- Machine status comes from `hc machine ls --json`. A user-invoked rebuilt
  machine reconnect removes and re-adds its saved machine registration;
  it is not just a read-only refresh.
- Starting an agent uses Herdr's `knownAgents` and `tab.new`. Selection,
  resizing, menus, and peeks use Herdr app commands.
- No custom mod fetches upstream updates or sends telemetry. Remote-machine
  commands can communicate with machines already configured in Herdr.

### Saved state

| Storage | Purpose |
| --- | --- |
| `orchestration.agents.sort` | Agent sort choice |
| `orchestration.agents.pinned.order` | Drag order of pinned agents |
| `orchestration.spaces.folded` / `.weight` | Spaces fold and restored weight |
| `sidebar.width` / `sidebar.collapsed` | Rail state shared with shipped UI |
| `space.colors` | Space palette assignments shared with shipped UI |
| Terminal `herdr.pinned` / `herdr.color` | Pins and agent palette slots |
| Mod-local storage | Agent state-change times, legacy pins, machine folds and reconnect state |

Colors, pins, and machine-wide model data can be shared with other layouts;
this is not an isolated copy of the user's sessions. Layout click state and
Settings choices remain in Herdr's own configuration and are not exported
in this project's source snapshot.

## Watch out

- The visual layout does not itself execute a coordinator. The npm package's
  separate backend supplies automatic routine lifecycle policy, persistent
  task/fleet state, registered-main-session wakeups, isolated worktrees, optional
  viewers, and human-confirmed safe sweep. Native permission-response bridges,
  automatic destructive cleanup and system-service installation are not provided.
- The UI displays agents using Herdr's reported facts. `waiting.js` selects
  reported status without inferring idle state from message text or labels;
  it is not an execution adapter.
- The layout retains inherited Look options. `pane_gaps` is implemented by
  layout patches. The custom sidebar mods do not read `sidebar_button`,
  `space_marks`, or `helpers`: their inherited controls do not configure
  those custom views. The custom toggle always folds to a rail.
- Keep node IDs such as `sidebar` and `spaces`: the mods target them for
  resizing. The Spaces minimum must remain 31px or less to allow folding.
- Preserve the shipped program icons. `workflow.svg` is an unused asset
  from an icon experiment; it is not referenced by the current renderer.
- Renaming a mod requires updating the layout, self-opening overlays, and
  asset paths. The topbar's search also names `orchestration-agents`.
- The layout's existing preview points to the shipped
  `mods/sheet-tabs/preview.svg`, not a screenshot of this customization.
  The recipe/gallery screenshot is the separate `preview.png` shown above;
  it does not replace the installed Settings thumbnail.
- These personal copies do not automatically receive upstream or shipped-mod
  fixes. Compare changes before updating; never overwrite local edits blindly.
- Install the layout and custom mod folders under the Herdr app home,
  normally `~/.config/herdr-app`, preserving their relative paths. Do not
  replace an existing destination without reviewing it and getting approval.
  Do not copy user settings, shared state, or generated editor definitions.
- Updating the npm package does not update an already installed Herdr layout
  or mods. The app loads its own configuration folder; review changes before
  replacing any installed visual files.

## Offer the complete workflow

When a person asks to install this layout, offer **visual-only** or **full
workflow** setup. The full workflow includes these mods, the Node.js
orchestrator, and the agent skill from a reviewed version of the
`@robgarrett/herdr-orchestrator` npm package. Follow [SETUP.md](../SETUP.md);
if the gallery already installed the visuals, preview
`herdr-orchestrator-setup --orchestrator --skill` so the installer does not
conflict with the existing layout and mods.

Explain each component and ask before installing the npm package or changing
configuration. The installer previews exact paths, refuses existing destinations,
and generates a consumer-local MCP fragment rather than overwriting OpenCode
config. Do not run unreviewed remote scripts, install a background service, merge
configuration, switch the user's layout, or launch model work silently.

The mods do not start the backend. Once explicitly enabled, the backend connects
to OpenCode. Routine starts/prompts/viewers run automatically by default;
manual mode is optional. Each worker retains native OpenCode permissions.
Recovery and destructive cleanup remain human-controlled. Native provider work
can cost money. Keep dependency/model
credentials and task state local; they are not part of this visual package.

For gallery publication, [PUBLISHING.md](../PUBLISHING.md) describes the public
repository topic, included preview image, and pre-publication privacy review.

## Done when

- Each custom mod passes its check against the installed Herdr runtime
  (substitute the actual Herdr app home if different):

  ```sh
  herdr-app check ~/.config/herdr-app/mods/orchestration-topbar
  herdr-app check ~/.config/herdr-app/mods/orchestration-spaces
  herdr-app check ~/.config/herdr-app/mods/orchestration-agents
  ```

- After installing the files and selecting
  `herdr-app do layout.switch '{"name":"orchestration"}'`, `herdr-app status`
  reports the `orchestration` layout and no errors. Also check the rendered
  window; a passing initial render does not test every callback or menu.
- Search opens the agent jumper; filtering and keyboard selection reach the
  intended agent. No new keyboard binding is required.
- Spaces folds to its header and unfolds again. The rail restores to its
  previous width, including through the macOS » control.
- An agent can be pinned, reordered among pins, renamed, and recolored.
  Pinning does not hide the tab bar. Grouped, unpinned OpenCode rows use the
  standard OpenCode program icon.
- Helpers nest beneath their parent; blocked helpers use dots and working
  descendants keep a resting parent's activity visible.
- Non-agent tabs remain reachable, and worktrees group beneath their main
  checkout when Git metadata is available.
- The original `main` layout, shipped mods, global program icons, and key
  bindings remain unchanged. No coordinator backend or cleanup runs merely
  from loading this layout.
