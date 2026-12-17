/** Config keys are authoritative. Detection supplies metadata, never extra choices. */
export function configuredChoices(ids, programs) {
  if (!Array.isArray(ids)) return [];
  const seen = new Set();
  return ids.filter(id => typeof id === "string" && id.trim() && !seen.has(id) && seen.add(id))
    .map(id => {
      const program = programs.find(program => program.key === id);
      return {
        key: id, name: program?.name ?? id, icon: program?.icon, tint: program?.tint,
        run: program?.run,
        installed: Boolean(program?.installed && Array.isArray(program.run) && program.run.length
          && program.run.every(arg => typeof arg === "string" && arg.length > 0)),
      };
    });
}

export async function loadConfiguredChoices({ readTextFile, exec, knownAgents, appHome, machine }) {
  try {
    // One explicitly installed config, never focus/cwd-based discovery or a home-directory guess.
    const text = await readTextFile(`${appHome()}/mods/orchestration-new-menu/installation.json`);
    if (!text) return [];
    const installation = JSON.parse(text);
    if (![installation.node, installation.coordinator, installation.config]
      .every(path => typeof path === "string" && path.startsWith("/") && !/[\x00-\x1f]/.test(path))) return [];
    const result = await exec(installation.node, [
      installation.coordinator, "agent-menu", "--config", installation.config,
    ], { on: null, timeout: 5000 });
    if (result.code !== 0) return [];
    const menu = JSON.parse(result.stdout);
    if (menu.status !== "ready" || !Array.isArray(menu.adapters) || !menu.adapters.length) return [];
    let programs = [];
    try { programs = await knownAgents({ on: machine }); } catch {}
    if (!machine && menu.adapters.includes("dummy")) programs = [
      ...programs.filter(program => program.key !== "dummy"),
      { key: "dummy", name: "Dummy", run: [installation.node, installation.coordinator, "dummy"], installed: true },
    ];
    return configuredChoices(menu.adapters, programs);
  } catch { return []; }
}
