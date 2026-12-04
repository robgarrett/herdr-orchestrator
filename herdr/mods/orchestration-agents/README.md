# Orchestration sidebar

Adapted from [petekp/coordinator](https://github.com/petekp/coordinator/tree/main/herdr),
commit `f4557f16ffeea7bec5a3ae2f79dc2f1dc77696df` (Coordinator layout version 2).
The upstream MIT license is included in each adapted mod folder.

The `orchestration` layout uses `orchestration-topbar`, `orchestration-spaces`,
and `orchestration-agents`. The existing work area, tab bar, footer, and shipped
mods are unchanged. The agent mod's optional `tabBarBlock` prop is intentionally
omitted so pinning an agent does not hide the tab bar.

- Search opens the agent jumper; no keyboard bindings are installed.
- Right-click an agent to pin/unpin, rename its tab, or choose its tile color.
- Drag pinned agents to reorder them; click Spaces to fold that section.
- Agent sort, pin order, and Spaces folding use `orchestration.*` shared keys.
- Existing `herdr.color` labels are respected; unlabeled agents receive one.
- Program icons use Herdr's program table, including the standard OpenCode icon.
- Git metadata reads and local Git-folder watches supply branches/worktrees.
- There is no upstream update checker, network fetch, or installed inbox plugin.
  Existing `inbox.*` terminal labels, if supplied separately, are displayed.

Validate with `herdr-app check` for each of the three mod directories, then
`herdr-app status`. Personal mods do not receive shipped-mod updates.
