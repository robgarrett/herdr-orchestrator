import { parseArgs } from "node:util";
import { runDummyTerminal } from "./terminal.ts";

const { values, positionals } = parseArgs({
  options: { session: { type: "string" }, directory: { type: "string" }, connection: { type: "string" } },
});
if (positionals.length || !values.session || !values.directory || !values.connection) throw new Error("Dummy viewer requires session, directory, and connection.");
await runDummyTerminal({ sessionId: values.session, directory: values.directory, connectionId: values.connection });
