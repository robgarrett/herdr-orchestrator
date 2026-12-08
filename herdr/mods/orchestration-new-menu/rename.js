// The chooser's generic title is converted to each agent's product-specific
// rename by the installed coordinator's adapter layer, never by typing into
// the launched terminal.

/** The session is titled after its space; "~" (the unnamed space) passes no name. */
export function sessionTitle(space) {
  const name = (space?.name ?? "").trim();
  // The local coordinator cannot reach another machine's terminals or agents.
  if (!name || name === "~" || space.machine) return null;
  return name;
}

/** Fire-and-forget: the installed CLI waits for the launched agent's session and renames it. */
export async function requestSessionRename({ readTextFile, exec, appHome, space, agent, sinceMs }) {
  const title = sessionTitle(space);
  if (!title) return;
  try {
    // The same explicitly installed config as the chooser; never focus/cwd discovery.
    const text = await readTextFile(`${appHome()}/mods/orchestration-new-menu/installation.json`);
    if (!text) return;
    const installation = JSON.parse(text);
    if (![installation.node, installation.coordinator, installation.config]
      .every(path => typeof path === "string" && path.startsWith("/") && !/[\x00-\x1f]/.test(path))) return;
    const program = agent?.run?.[0];
    await exec(installation.node, [
      installation.coordinator, "agent-rename", "--config", installation.config,
      "--space", space.id, "--title", title, "--since", String(sinceMs),
      ...(typeof program === "string" && program ? ["--program", program] : []),
    ], { on: null, timeout: 60000 });
  } catch {
    // Renaming is best-effort presentation; the launched agent is never disturbed.
  }
}
