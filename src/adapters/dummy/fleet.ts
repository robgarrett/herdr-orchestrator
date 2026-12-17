import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { AgentSession } from "../types.ts";
import { HcTerminalTransport } from "../../herdr/hc-transport.ts";
import { dummyStatePath } from "./index.ts";

const config = JSON.stringify({
  defaultAdapter: "dummy", allowedAdapters: ["dummy"], adapters: { dummy: {} },
  coordinator: { domain: "dummy", maxWorkingDelegates: 2 },
});
const server = fileURLToPath(new URL(import.meta.url.endsWith(".js") ? "../../mcp/index.js" : "../../mcp/index.ts", import.meta.url));

export class DummyFleet {
  private readonly client = new Client({ name: "herdr-dummy", version: "1" });
  private readonly session: AgentSession;
  private closing = false;
  private connected = false;

  constructor(session: AgentSession) { this.session = session; }

  async start(): Promise<void> {
    const address = process.env.HC_TERMINAL_ID;
    if (!address || !/^t[a-z0-9]+$/.test(address)) {
      throw new Error("Dummy workers require a local Herdr terminal with HC_TERMINAL_ID.");
    }
    const parent = await new HcTerminalTransport().getTerminal(address);
    if (!parent || parent.foreground?.pid !== process.pid) {
      throw new Error("Cannot verify this Dummy process as the Herdr terminal's foreground process.");
    }
    const directory = join(dirname(dummyStatePath()), "dummy-fleets", this.session.sessionId);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const configPath = join(directory, "config.json");
    try { await writeFile(configPath, config, { flag: "wx", mode: 0o600 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (await readFile(configPath, "utf8") !== config) throw new Error("Dummy fleet configuration changed; inspect it before continuing.");
    }
    const env = getDefaultEnvironment();
    if (process.env.XDG_STATE_HOME !== undefined) env.XDG_STATE_HOME = process.env.XDG_STATE_HOME;
    const transport = new StdioClientTransport({
      command: process.execPath, args: [server, "--config", configPath, "--state", join(directory, "state.sqlite")], env,
    });
    this.client.onclose = () => {
      this.connected = false;
      if (!this.closing) process.stderr.write("Dummy fleet MCP connection closed; inspect worker state before retrying.\n");
    };
    try {
      await this.client.connect(transport);
      this.connected = true;
      await this.call("coordinator_fleet_register", {
        sessionId: this.session.sessionId, directory: this.session.directory,
        adapterId: "dummy", parentAddress: address,
      });
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.connected) throw new Error("Dummy fleet MCP connection is not running; inspect worker state before retrying.");
    const result = await this.client.callTool({ name, arguments: args });
    const content = result.content;
    if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== "text" || typeof content[0].text !== "string") {
      throw new Error("Unexpected Dummy fleet MCP response; inspect worker state before retrying.");
    }
    if (result.isError) throw new Error(content[0].text);
    try { return JSON.parse(content[0].text) as unknown; }
    catch { throw new Error("Invalid Dummy fleet MCP response; inspect worker state before retrying."); }
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.client.close();
    this.connected = false;
  }
}
