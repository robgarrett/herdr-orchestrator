/**
 * Defines subprocess results and a bounded argument-array command runner for
 * Herdr integrations, avoiding shell interpolation and private argument logging.
 */

import { execFile } from "node:child_process";

export interface CommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CommandRunner {
  run(executable: string, args: readonly string[]): Promise<CommandResult>;
}

/** Argument arrays only: prompts, paths, and titles are never shell source. */
export class NodeCommandRunner implements CommandRunner {
  run(executable: string, args: readonly string[]): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
      execFile(executable, [...args], {
        encoding: "utf8",
        timeout: 120_000,
        maxBuffer: 8 * 1024 * 1024,
        shell: false,
      }, (error, stdout, stderr) => {
        if (error && (typeof error.code !== "number" || error.killed)) {
          // Do not include arguments or output: they can contain private prompts.
          reject(new Error(`Could not complete ${executable}; inspect the terminal before retrying.`));
          return;
        }
        resolve({ exitCode: error && typeof error.code === "number" ? error.code : 0, stdout, stderr });
      });
    });
  }
}
