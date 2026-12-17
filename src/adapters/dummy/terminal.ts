/** Interactive terminal for a new or existing dummy session. */
import { createInterface } from "node:readline";
import { DummyAdapter } from "./index.ts";
import type { AgentSession, AgentStatus } from "../types.ts";
import { safeTerminalText } from "../../herdr/viewer-renderer.ts";

function report(session: AgentSession, title: string, status: AgentStatus, done = false): string {
  const state = done && status.state === "idle" ? "done" : status.state === "unknown" ? "blocked" : status.state;
  const kind = status.state === "blocked" && ["permission", "question"].includes(status.reason) ? `:kind=${status.reason}` : "";
  const encoded = Buffer.from(safeTerminalText(title).replace(/\s+/g, " ").slice(0, 60)).toString("base64");
  const fields = `state=${state}:app=dummy:title=${encoded}${kind}`;
  return `\x1b]2;${safeTerminalText(title).replace(/\s+/g, " ")}\x1b\\\x1b]7501;${fields}\x1b\\\x1b]7501;${fields}:id=${session.sessionId}\x1b\\`;
}

export async function runDummyTerminal(options: { sessionId?: string; directory?: string; connectionId?: string } = {}): Promise<void> {
  const adapter = new DummyAdapter();
  const directory = options.directory ?? process.cwd();
  const session = options.sessionId
    ? await adapter.attachSession(options.sessionId, directory)
    : await adapter.createSession({ directory });
  if (options.connectionId !== undefined && options.connectionId !== session.connectionId) throw new Error("Dummy session authority does not match.");
  const seen = new Set<string>();
  let lastReport = "";
  const display = async (initial = false): Promise<void> => {
    let completed = false;
    let cursor: string | undefined;
    do {
      const page = await adapter.getMessages(session, { limit: 500, ...(cursor ? { cursor } : {}) });
      for (const message of page.messages) {
        if (!seen.has(message.id)) {
          seen.add(message.id);
          if (message.role === "user") process.stdout.write(`You: ${safeTerminalText(message.text)}\n`);
          else if (message.role === "assistant") {
            completed = true;
            process.stdout.write(`${safeTerminalText(message.text)}\n`);
          }
        }
      }
      cursor = page.nextCursor;
    } while (cursor);
    const status = await adapter.getStatus(session);
    const title = await adapter.title(session);
    const current = report(session, title, status);
    if (!initial && completed && status.state === "idle") {
      process.stdout.write(report(session, title, status, true));
      lastReport = current;
    } else if (current !== lastReport) {
      process.stdout.write(current);
      lastReport = current;
    }
  };
  await display(true);
  process.stdout.write(`Dummy session ${session.sessionId}\nType /q to exit; /help lists simulation controls.\n`);
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let failure: unknown;
  let updating = false;
  const timer = setInterval(() => {
    if (updating) return;
    updating = true;
    void display().catch(error => { failure = error; input.close(); }).finally(() => { updating = false; });
  }, 200);
  try {
    for await (const line of input) {
      if (line === "/q") break;
      try {
        if (line === "/help") process.stdout.write("/work: stay working; /block permission or /block question: wait; /done: finish; /interrupt: cancel; /fail: fail; /q: exit.\n");
        else if (line === "/done") await adapter.complete(session);
        else if (line === "/interrupt") await adapter.interrupt(session);
        else {
          const receipt = await adapter.sendPrompt(session, line);
          seen.add(receipt.id);
        }
        await display();
      } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
    if (failure) throw failure;
  } finally { clearInterval(timer); input.close(); }
}
