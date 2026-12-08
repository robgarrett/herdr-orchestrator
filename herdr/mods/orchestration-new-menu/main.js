import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { theme, spaces, panes, focused, knownAgents, run, openOverlay, closeOverlay, props, checking, readTextFile, exec, appHome } from "herdr";
import { loadConfiguredChoices } from "./choices.js";
import { sessionTitle, requestSessionRename } from "./rename.js";

/** Config is reread for every popup; stale detected-agent caches never populate it. */
export default class NewMenu extends View {
  init(_props, cx) {
    const candidates = props()?.chooseSpace ? spaces().filter(space => !space.machine).slice(0, 8) : spaces();
    const space = candidates.find(space => space.id === focused()?.space) ?? candidates.find(space => space.active) ?? candidates[0];
    this.spaceId = space?.id;
    this.agents = [];
    this.name = InputState.new({ placeholder: "Name (optional)" });
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (checking()) return;
    this.load(cx, space?.machine);
  }

  load(cx, machine) {
    const request = this.request = {};
    this.agents = [];
    cx.spawn(async cx => {
      const agents = await loadConfiguredChoices({ readTextFile, exec, knownAgents, appHome, machine });
      if (request !== this.request) return;
      this.agents = agents;
      cx.notify();
    });
  }

  start(agent) {
    if (!agent.installed) return;
    const space = spaces().find(space => space.id === this.spaceId);
    const sinceMs = Date.now();
    closeOverlay(props()?.overlay);
    run("tab.new", { space: this.spaceId, argv: agent.run, name: this.name.value().trim() || undefined });
    // The agent's own session is titled after its space; "~" passes no name.
    if (sessionTitle(space)) requestSessionRename({ readTextFile, exec, appHome, space, agent, sinceMs });
  }

  row(id, lead, name, action, hint = "", enabled = true) {
    const t = theme();
    return h_flex().id(id).h(31).px(9).gap(10).rounded(7).items_center().flex_none()
      .text_color(enabled ? t.foreground : t.dim).when(enabled, el => el.hover(s => s.bg(t.selected)))
      .on_click((event, cx) => { if (enabled) action(event, cx); })
      .child(lead).child(div().flex_1().child(name)).child(div().text_size(11).text_color(t.dim).child(hint));
  }

  worktreeFolder(space) {
    if (!space) return undefined;
    const focus = focused();
    if (focus?.space === space.id && focus.cwd) return focus.cwd;
    // PaneInfo has a tab ID, not a space ID. Never borrow another space's cwd.
    const tabs = new Set((space.tabs ?? []).map(tab => tab.id));
    const candidates = panes().filter(pane => tabs.has(pane.tab) && pane.cwd);
    return (candidates.find(pane => pane.focused) ?? candidates[0])?.cwd || space.folder || undefined;
  }

  render() {
    const t = theme();
    const space = spaces().find(space => space.id === this.spaceId);
    const installed = this.agents.filter(agent => agent.installed);
    const height = Math.min(512, 145 + (this.agents.length ? 30 + this.agents.length * 31 : 0)
      + (props()?.chooseSpace ? 37 + Math.min(120, spaces().filter(space => !space.machine).slice(0, 8).length * 31) : 0));
    const finish = action => () => { closeOverlay(props()?.overlay); action(); };
    const shell = svg("icons/shell.svg").size(14);
    const worktree = action => finish(() => openOverlay({
      mod: "worktree", kind: "dialog", width: action === "new" ? 460 : 560,
      height: action === "new" ? 280 : 480,
      props: { space: space?.id, folder: this.worktreeFolder(space), action },
    }));
    return v_flex().min_h(0).w_full().h(height).bg(t.popover).p(5).text_size(12.8)
      .id("orchestration-new-menu").track_focus(this.handle)
      .on_key_down(e => {
        if (e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
        // In the sidebar's name field, digits are text rather than launch shortcuts.
        if (props()?.chooseSpace) return;
        const agent = /^[1-9]$/.test(e.key) ? installed[Number(e.key) - 1] : null;
        if (agent) this.start(agent);
      })
      .when(Boolean(props()?.chooseSpace), el => el
        .child(h_flex().h(32).px(8).mb(5).rounded(6).border_1().border_color(t.border)
          .child(Input.new(this.name).flex_1().h_full().text_size(12.8)))
        .child(v_flex().max_h(120).min_h(0).overflow_y_scrollbar().children(spaces().filter(candidate => !candidate.machine).slice(0, 8).map(candidate => this.row(`space-${candidate.id}`, div().w(14).child(candidate.id === this.spaceId ? "✓" : ""),
          candidate.name, (_e, cx) => {
            this.spaceId = candidate.id;
            this.load(cx, candidate.machine);
            cx.notify();
          })))))
      .child(this.row("terminal", shell, "Terminal", finish(() => run("tab.new", { space: space?.id }))))
      .when(this.agents.length > 0, el => el
        .child(div().px(9).pt(8).pb(4).text_size(11).text_color(t.dim).child("Start an agent"))
        .child(v_flex().max_h(260).min_h(0).overflow_y_scrollbar().children(this.agents.map(agent =>
          this.row(`agent-${agent.key}`, agent.icon
            ? agent.tint ? svg(agent.icon).size(14).text_color(t.foreground) : image(agent.icon).size(14)
            : div().w(14),
          agent.name, () => this.start(agent),
          agent.installed ? String(installed.indexOf(agent) + 1 <= 9 ? installed.indexOf(agent) + 1 : "") : "not installed",
          agent.installed)))))
      .child(div().h(1).mx(4).my(5).bg(t.border))
      .child(this.row("new-space", div().w(14).child("+"), "New space", finish(() => run("space.new"))))
      .child(this.row("new-worktree", svg("mods/workspace-chrome/branch.svg").size(14), "New worktree…", worktree("new"), "", Boolean(space)))
      .child(this.row("open-worktree", svg("mods/workspace-chrome/branch.svg").size(14), "Open worktree…", worktree("open"), "", Boolean(space)));
  }
}
