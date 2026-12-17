/**
 * Implements local Herdr terminal operations through the hc CLI, validating
 * response identities and preserving literal arguments across process launches.
 */

import { randomUUID } from "node:crypto";
import { NodeCommandRunner } from "./command-runner.ts";
import type { CommandResult, CommandRunner } from "./command-runner.ts";
import type {
  AgentTerminalTransport,
  OpenTerminalOptions,
  TerminalHandle,
  TerminalSnapshot,
  TerminalStatusReport,
} from "./types.ts";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid hc response: expected an object.");
  }
  return value as Record<string, unknown>;
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error("Invalid hc response: expected an argument array.");
  }
  return value;
}

function parseTerminal(value: unknown): TerminalSnapshot {
  const raw = object(value);
  if (typeof raw.address !== "string" || !raw.address ||
      (raw.state !== "live" && raw.state !== "finished")) {
    throw new Error("Invalid hc terminal identity or state.");
  }
  const labels = object(raw.labels ?? {});
  if (raw.parent != null && typeof raw.parent !== "string") {
    throw new Error("Invalid hc terminal parent.");
  }
  if (!Object.values(labels).every((value) => typeof value === "string")) {
    throw new Error("Invalid hc terminal labels.");
  }
  const status = raw.status == null ? undefined : object(raw.status);
  if (status && typeof status.state !== "string") {
    throw new Error("Invalid hc status report.");
  }
  const foreground = raw.foreground == null ? undefined : object(raw.foreground);
  if (foreground && (!Number.isSafeInteger(foreground.pid) || Number(foreground.pid) <= 0)) {
    throw new Error("Invalid hc foreground process.");
  }
  const parseStatus = (value: unknown): TerminalStatusReport => {
    const record = object(value);
    if (typeof record.state !== "string") throw new Error("Invalid hc status record.");
    return {
      state: record.state,
      ...(typeof record.app === "string" ? { app: record.app } : {}),
      ...(typeof record.title === "string" ? { title: record.title } : {}),
    };
  };
  const records = raw.records === undefined ? undefined
    : Object.fromEntries(Object.entries(object(raw.records)).map(([id, record]) => [id, parseStatus(record)]));
  if (raw.created_ms !== undefined && (!Number.isSafeInteger(raw.created_ms) || Number(raw.created_ms) < 0)) {
    throw new Error("Invalid hc creation timestamp.");
  }
  return {
    address: raw.address,
    ...(typeof raw.parent === "string" ? { parentAddress: raw.parent } : {}),
    state: raw.state,
    argv: strings(raw.argv),
    labels: labels as Record<string, string>,
    ...(records === undefined ? {} : { records }),
    ...(typeof raw.created_ms === "number" ? { createdAtMs: raw.created_ms } : {}),
    ...(status ? {
      status: {
        state: status.state as string,
        ...(typeof status.app === "string" ? { app: status.app } : {}),
        ...(typeof status.kind === "string" ? { kind: status.kind } : {}),
        ...(typeof status.msg === "string" ? { message: status.msg } : {}),
        ...(typeof status.title === "string" ? { title: status.title } : {}),
      },
    } : {}),
    ...(foreground ? {
      foreground: { pid: foreground.pid as number, argv: strings(foreground.argv) },
    } : {}),
  };
}

/** Local-machine transport. No commands execute until a method is called. */
export class HcTerminalTransport implements AgentTerminalTransport {
  private readonly runner: CommandRunner;

  constructor(runner: CommandRunner = new NodeCommandRunner()) {
    this.runner = runner;
  }

  async openTerminal(options: OpenTerminalOptions): Promise<TerminalHandle> {
    if (!/^[a-z0-9_-]{1,32}$/.test(options.name) || !options.argv[0]) {
      throw new Error("A valid terminal name and program are required.");
    }
    // hc interprets a lone string containing shell syntax as a command line,
    // even though our own subprocess uses execFile. Refuse that ambiguous form.
    if (options.argv.length === 1 && !/^[a-zA-Z0-9_./:+-]+$/.test(options.argv[0])) {
      throw new Error("A single hc program argument must be a literal executable without shell syntax.");
    }
    const labels = { ...options.labels };
    if (options.spaceId) {
      labels["herdr.space"] = options.spaceId;
      labels["herdr.tab"] = `tb${randomUUID().replaceAll("-", "")}`;
    }
    const args = ["run", "--bg", "--json", "--name", options.name,
      "--cwd", options.directory, "--no-notify"];
    args.push(...(options.parentAddress
      ? ["--parent", options.parentAddress, "--outlive-parent"]
      : ["--no-parent"]));
    for (const [key, value] of Object.entries(labels)) {
      args.push("--label", `${key}=${value}`);
    }
    args.push("--", ...options.argv);
    const terminal = object(await this.json(args));
    if (typeof terminal.address !== "string" || !/^t[a-z0-9]+$/.test(terminal.address)
      || (terminal.state !== "live" && terminal.state !== "finished")) {
      throw new Error("Invalid hc launch response.");
    }
    if (terminal.state !== "live") {
      throw new Error(`The program did not stay running in ${terminal.address}; inspect it before retrying.`);
    }
    return {
      address: terminal.address,
      ...(labels["herdr.tab"] ? { tabId: labels["herdr.tab"] } : {}),
    };
  }

  async listTerminals(): Promise<readonly TerminalSnapshot[]> {
    const result = object(await this.json(["ls", "--json"]));
    if (!Array.isArray(result.terminals)) {
      throw new Error("Invalid hc terminal listing.");
    }
    // get supplies authoritative foreground information; a failure is not absence.
    const terminals: TerminalSnapshot[] = [];
    for (const item of result.terminals) {
      const { address } = object(item);
      if (typeof address !== "string") throw new Error("Invalid hc terminal address.");
      // Local process identities must never be inferred from remote PIDs.
      if (address.includes("/")) continue;
      const terminal = await this.getTerminal(address);
      if (terminal) terminals.push(terminal);
    }
    return terminals;
  }

  async getTerminal(address: string): Promise<TerminalSnapshot | undefined> {
    this.localAddress(address);
    const result = await this.runner.run("hc", ["get", "--json", "--", address]);
    if (result.exitCode === 3) return undefined;
    this.check(result, "get");
    const terminal = parseTerminal(this.parseResponse(result.stdout));
    if (terminal.address !== address) throw new Error("hc returned a different terminal.");
    return terminal;
  }

  async sendText(address: string, text: string, expectedStatus: "idle" | "working"): Promise<void> {
    this.localAddress(address);
    await this.json(["send", "--json", "--if", expectedStatus, "--", address, text]);
  }

  async interrupt(address: string): Promise<void> {
    this.localAddress(address);
    const result = object(await this.json(["interrupt", "--json", "--", address]));
    if (result.outcome !== "stopped" && result.outcome !== "exited") {
      throw new Error(`Interrupt did not confirm that ${address} stopped; inspect its status.`);
    }
  }

  private localAddress(address: string): void {
    if (!/^t[a-z0-9]+$/.test(address)) {
      throw new Error("This transport requires a local hc terminal address.");
    }
  }

  private async json(args: readonly string[]): Promise<unknown> {
    const result = await this.runner.run("hc", args);
    this.check(result, args[0] ?? "command");
    return this.parseResponse(result.stdout);
  }

  private parseResponse(stdout: string): unknown {
    try {
      return JSON.parse(stdout);
    } catch {
      // JSON.parse can echo its input in the error message.
      throw new Error("Invalid JSON response from hc.");
    }
  }

  private check(result: CommandResult, operation: string): void {
    if (result.exitCode !== 0) {
      // hc errors may echo a prompt. Keep them out of generic CLI/error logs.
      throw new Error(`hc ${operation} failed (exit ${result.exitCode}); inspect the terminal before retrying.`);
    }
  }
}
