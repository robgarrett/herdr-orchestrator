/**
 * Exposes operator commands for task lifecycle, fleet management, presentation,
 * and agent-menu integration. Human-only decisions use terminal confirmation;
 * commands delegate execution and persistence to the appropriate services.
 */

import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { readAgentMenu } from "../herdr/agent-menu.ts";
import { runFleet } from "../fleet/runner.ts";

async function confirm(phrase: string): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Human decisions require an interactive terminal; piped input and command-line approval flags are not accepted.");
  }
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await terminal.question(`Type ${JSON.stringify(phrase)} exactly to confirm: `);
    if (answer !== phrase) throw new Error("Confirmation did not match. No decision was recorded.");
  } finally { terminal.close(); }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      config: { type: "string" }, state: { type: "string" },
      directory: { type: "string" }, title: { type: "string" }, brief: { type: "string" },
      adapter: { type: "string" }, model: { type: "string" }, variant: { type: "string" },
      instructions: { type: "string" }, session: { type: "string" },
      space: { type: "string" }, parent: { type: "string" },
      since: { type: "string" }, program: { type: "string" }, timeout: { type: "string" },
      worktree: { type: "boolean" }, apply: { type: "boolean" },
      "coordinator-session": { type: "string" }, "adopt-unowned": { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(`Usage: npm run coordinator -- COMMAND [ID] [--config PATH] [--state PATH]
Commands:
  dummy (interactive local echo agent)
  agent-menu (read only; lists only explicit adapters; no config means no agents)
  agent-rename --space SPACE_ID --title TEXT --since MS [--program NAME] [--timeout MS]
    (titles the one agent session just launched in that space; ambiguity is refused)
  list | get ID | approvals | results ID
  submit --directory ABSOLUTE --title TEXT --brief TEXT [--adapter ID] [--model ID] [--variant VALUE] [--instructions TEXT]
  dispatch ID | tick | refresh ID | interrupt ID | stop ID | resume ID | retry ID | complete ID
  send ID --brief TEXT | sweep ID [--apply]
  fleet-register NATIVE_SESSION_ID --directory ABSOLUTE [--adapter ID] [--parent TERMINAL_ID] [--space SPACE_ID]
  fleet-status | fleet-pause | fleet-tick | fleet-watch
  fleet-ack WAKE_ID (human confirmation after inspecting an uncertain wake)
  approve REQUEST_ID | deny REQUEST_ID    (human terminal confirmation required)
  reconcile TASK_ID [--session NATIVE_ID] (request human-approved recovery; never resends work)
  viewer TASK_ID [--space SPACE_ID] [--parent TERMINAL_ID] | viewer-status TASK_ID
  viewer-rebind TASK_ID [--adopt-unowned]
    (request/consume separate terminal.open approval; repeat viewer after approval)
Use --worktree on submit for an isolated managed worktree.
For registered domains, submit also requires --coordinator-session YOUR_MAIN_NATIVE_ID.
Viewers inherit verified task ownership; explicit overrides must match. Rebind never changes worker execution.
Routine lifecycle actions are automatic by default; approvalMode:manual restores separate approvals.
Sweep removal and uncertain recovery always require a human terminal.`);
    return;
  }
  const command = positionals[0] ?? "list";
  if (command === "dummy") {
    if (positionals.length !== 1 || Object.keys(values).length) throw new Error("dummy accepts no arguments.");
    const { runDummyTerminal } = await import("../adapters/dummy/terminal.ts");
    await runDummyTerminal();
    return;
  }
  if (command === "agent-menu") {
    if (positionals.length !== 1 || Object.keys(values).some((key) => key !== "config")) {
      throw new Error("agent-menu accepts only --config PATH.");
    }
    console.log(JSON.stringify(await readAgentMenu(values.config)));
    return;
  }
  if (command === "agent-rename") {
    const accepted = ["config", "space", "title", "since", "program", "timeout"];
    if (positionals.length !== 1 || Object.keys(values).some((key) => !accepted.includes(key))) {
      throw new Error("agent-rename accepts only --config, --space, --title, --since, --program, and --timeout.");
    }
    if (!values.space || !values.title || !values.since) throw new Error("agent-rename requires --space, --title, and --since.");
    // Like agent-menu this is a light path: explicit adapters only, no state database.
    const [{ loadOrchestratorConfig }, { createAdapterRegistry }, { HcTerminalTransport }, { renameLaunchedAgent }] = await Promise.all([
      import("../coordinator/config.ts"), import("../adapters/index.ts"),
      import("../herdr/hc-transport.ts"), import("../herdr/agent-rename.ts"),
    ]);
    const loaded = await loadOrchestratorConfig(values.config === undefined ? {} : { path: values.config });
    const registry = createAdapterRegistry();
    const configured = new Set(Object.keys(loaded.config.adapters));
    const outcome = await renameLaunchedAgent({
      spaceId: values.space, title: values.title, sinceMs: Number(values.since),
      ...(values.program === undefined ? {} : { program: values.program }),
      ...(values.timeout === undefined ? {} : { timeoutMs: Number(values.timeout) }),
    }, {
      transport: new HcTerminalTransport(),
      // Menu-only products without a shipped integration are unsupported, not errors.
      resolveAdapter: (id) => {
        if (!configured.has(id)) return undefined;
        try { return registry.get(id); } catch { return undefined; }
      },
    });
    console.log(JSON.stringify(outcome));
    if (outcome.status !== "renamed") process.exitCode = 1;
    return;
  }
  const allowed = ["list", "get", "approvals", "results", "submit", "dispatch", "tick", "refresh", "interrupt", "stop", "resume", "retry", "complete", "approve", "deny", "reconcile", "viewer", "viewer-status", "viewer-rebind", "send", "sweep", "fleet-register", "fleet-status", "fleet-pause", "fleet-tick", "fleet-watch", "fleet-ack"];
  if (!allowed.includes(command)) throw new Error("Unknown coordinator command. Use --help.");
  const requiresId = !["list", "approvals", "submit", "tick", "fleet-status", "fleet-pause", "fleet-tick", "fleet-watch"].includes(command);
  const id = positionals[1];
  if ((requiresId && !id) || positionals.length > (requiresId ? 2 : 1)) throw new Error("Unexpected command arguments. Use --help.");
  if (values.variant !== undefined && values.model === undefined) throw new Error("--variant requires --model.");
  if (values.apply && command !== "sweep") throw new Error("--apply is only valid for sweep.");
  if (values["adopt-unowned"] && command !== "viewer-rebind") throw new Error("--adopt-unowned is only valid for viewer-rebind.");
  const { createCoordinatorRuntime } = await import("../coordinator/runtime.ts");
  const runtime = await createCoordinatorRuntime({
    ...(values.config === undefined ? {} : { configPath: values.config }),
    ...(values.state === undefined ? {} : { statePath: values.state }),
  });
  try {
    let result: unknown;
    switch (command) {
      case "list": result = await runtime.engine.listTasks(); break;
      case "get": result = await runtime.engine.getTask(id!); break;
      case "approvals": result = await runtime.approvals.list(); break;
      case "results": result = await runtime.engine.getMessages(id!); break;
      case "submit":
        if (!values.directory || !values.title || !values.brief) throw new Error("submit requires --directory, --title, and --brief.");
        result = await runtime.engine.submit({
          directory: values.directory, title: values.title, brief: values.brief,
          ...(values.adapter === undefined ? {} : { adapterId: values.adapter }),
          ...(values.instructions === undefined ? {} : { instructions: values.instructions }),
          ...(values.worktree === undefined ? {} : { worktree: values.worktree }),
          ...(values["coordinator-session"] === undefined ? {} : { coordinatorSessionId: values["coordinator-session"] }),
          ...(values.model === undefined ? {} : { model: {
            modelId: values.model, ...(values.variant === undefined ? {} : { variant: values.variant }),
          } }),
        });
        break;
      case "dispatch": await runtime.engine.dispatch(id!); result = await runtime.engine.getTask(id!); break;
      case "tick": result = await runtime.engine.tick(); break;
      case "refresh": result = await runtime.engine.refresh(id!); break;
      case "interrupt": result = await runtime.engine.interrupt(id!); break;
      case "stop": result = await runtime.engine.stop(id!); break;
      case "resume": result = await runtime.engine.resume(id!); break;
      case "retry": result = await runtime.engine.retry(id!); break;
      case "complete": result = await runtime.engine.complete(id!); break;
      case "send":
        if (!values.brief) throw new Error("send requires --brief.");
        result = await runtime.engine.send(id!, values.brief);
        break;
      case "fleet-register":
        if (!values.directory) throw new Error("fleet-register requires --directory.");
        result = await runtime.fleet.register(id!, values.directory, values.adapter,
          values.parent === undefined && values.space === undefined ? undefined : {
            ...(values.parent === undefined ? {} : { parentAddress: values.parent }),
            ...(values.space === undefined ? {} : { spaceId: values.space }),
          });
        break;
      case "fleet-status": result = await runtime.fleet.status(); break;
      case "fleet-pause": result = await runtime.fleet.pause(); break;
      case "fleet-tick": result = await runtime.fleet.tick(); break;
      case "fleet-watch": {
        const controller = new AbortController();
        const stop = () => controller.abort();
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        try {
          await runFleet({
            tick: () => runtime.fleet.tick(), signal: controller.signal,
            intervalMs: runtime.config.coordinator.watchIntervalMs,
            onError: () => console.error("Fleet pass failed; inspect state. No uncertain operation was retried."),
          });
        } finally {
          process.removeListener("SIGINT", stop);
          process.removeListener("SIGTERM", stop);
        }
        result = { stopped: true, workersInterrupted: false };
        break;
      }
      case "fleet-ack": {
        const fleet = await runtime.fleet.status();
        console.log(JSON.stringify(fleet, null, 2));
        console.log("Inspect the target inbox/history first. This acknowledges the exact uncertain wake without resending it.");
        await confirm(`fleet-ack:${id}`);
        result = await runtime.fleet.acknowledgeUncertain(id!);
        break;
      }
      case "sweep": {
        const plan = await runtime.sweep.inspect(id!);
        console.log(JSON.stringify(plan, null, 2));
        if (values.apply) {
          if (plan.blockers.length) throw new Error("Sweep is blocked. Preserve remaining work and preview again.");
          console.log("This removes ONLY the listed owned worktree and local branch. Native history, databases and other terminals are retained.");
          await confirm(`sweep:${plan.fingerprint}`);
          await runtime.sweep.apply(plan);
          result = { removed: plan.inspection.removes };
        } else result = { previewOnly: true };
        break;
      }
      case "viewer":
        result = await runtime.engine.openViewer(id!, {
          ...(values.space === undefined ? {} : { spaceId: values.space }),
          ...(values.parent === undefined ? {} : { parentAddress: values.parent }),
        });
        break;
      case "viewer-status": result = await runtime.engine.refreshViewer(id!); break;
      case "viewer-rebind": result = await runtime.engine.rebindViewer(id!, values["adopt-unowned"] ?? false); break;
      case "approve":
      case "deny": {
        const approval = (await runtime.approvals.list()).find((record) => record.action.id === id);
        if (!approval) throw new Error("Approval not found.");
        console.log(JSON.stringify(approval, null, 2));
        console.log("This decision authorizes only the exact action above. Execution requires a subsequent dispatch/tick.");
        await confirm(`${command}:${id}`);
        result = await runtime.approvals.decide(id!, command === "approve");
        break;
      }
      case "reconcile":
        result = await runtime.engine.requestReconciliation(id!, values.session);
        break;
    }
    console.log(JSON.stringify(result ?? null, null, 2));
  } finally {
    runtime.store.close();
  }
}

try { await main(); }
catch (error) {
  console.error(error instanceof Error ? error.message : "Coordinator command failed.");
  process.exitCode = 1;
}
