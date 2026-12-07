// Both + entry points share the config-backed chooser.

import { div, svg } from "gpui-kit";
import { openOverlay } from "herdr";

export const headerButton = t => div().id("ag-new").text_color(t.dim)
  .hover((s) => s.text_color(t.foreground))
  .on_click(() => openOverlay({
    mod: "orchestration-new-menu", kind: "popup", at: "pointer",
    width: 270, height: 512, props: { chooseSpace: true },
  }))
  .tooltip("New agent")
  .child(svg("mods/workspace-chrome/plus.svg").size(14).flex_none());
