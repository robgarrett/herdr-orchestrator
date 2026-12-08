/**
 * Plans, creates, and inspects coordinator-owned Git worktrees and branches.
 * Cleanup checks preserve dirty, ignored, or unmerged work instead of forcing
 * removal or changing the main checkout.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";

export interface ManagedWorktree {
  readonly repository: string;
  readonly path: string;
  readonly branch: string;
  readonly baseRef: string;
  readonly baseCommit: string;
  readonly commonDirectory: string;
  readonly phase: "planned" | "ready" | "removing" | "removed" | "uncertain";
}
export type GitRunner = (cwd: string, args: readonly string[]) => Promise<string>;
const exec = promisify(execFile);
export const runGit: GitRunner = async (cwd, args) => {
  try {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
    for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) {
      delete env[key as keyof typeof env];
    }
    return (await exec("git", ["-c", "core.hooksPath=/dev/null", "-C", cwd, ...args], {
      encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 30_000,
      env,
    })).stdout;
  } catch { throw new Error("Git operation failed; inspect the repository without retrying a mutation blindly."); }
};

async function missing(path: string): Promise<boolean> {
  try { await lstat(path); return false; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

export interface SweepInspection {
  readonly worktree: ManagedWorktree;
  readonly head: string;
  readonly baseTip: string;
  readonly blockers: readonly string[];
  readonly fingerprint: string;
  readonly removes: readonly string[];
}

/** Owned Git/filesystem lifecycle. Never kills sessions/processes or discards files. */
export class GitWorktrees {
  private readonly git: GitRunner;
  constructor(git: GitRunner = runGit) { this.git = git; }

  async plan(repository: string, taskId: string): Promise<ManagedWorktree> {
    if (!/^[a-f0-9-]{36}$/.test(taskId)) throw new Error("Managed worktrees require UUID task IDs.");
    const root = await realpath(repository);
    const top = (await this.git(root, ["rev-parse", "--show-toplevel"])).trim();
    if (await realpath(top) !== root) throw new Error("Worktree creation requires the canonical repository root.");
    const baseRef = (await this.git(root, ["symbolic-ref", "--quiet", "HEAD"])).trim();
    if (!baseRef.startsWith("refs/heads/")) throw new Error("A checked-out base branch is required.");
    const baseCommit = (await this.git(root, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
    const commonDirectory = await realpath(resolve(root, (await this.git(root, ["rev-parse", "--git-common-dir"])).trim()));
    const path = join(root, ".orchestrator", "worktrees", taskId);
    const branch = `orchestrator/${taskId}`;
    const plan: ManagedWorktree = { repository: root, path, branch, baseRef, baseCommit, commonDirectory, phase: "planned" };
    await this.validate(plan);
    return plan;
  }

  private async validate(worktree: ManagedWorktree): Promise<void> {
    const id = worktree.branch.slice("orchestrator/".length);
    if (!/^[a-f0-9-]{36}$/.test(id) || worktree.branch !== `orchestrator/${id}`
      || worktree.path !== join(worktree.repository, ".orchestrator/worktrees", id)
      || !/^refs\/heads\/[^ \x00-\x1f]+$/.test(worktree.baseRef)
      || !/^[a-f0-9]{40,64}$/.test(worktree.baseCommit)) throw new Error("Invalid managed worktree identity.");
    if (await realpath(worktree.repository) !== worktree.repository) throw new Error("Repository identity changed.");
    const common = await realpath(resolve(worktree.repository,
      (await this.git(worktree.repository, ["rev-parse", "--git-common-dir"])).trim()));
    if (common !== worktree.commonDirectory) throw new Error("Repository ownership changed.");
    for (const path of [join(worktree.repository, ".orchestrator"), dirname(worktree.path), worktree.path]) {
      if (!await missing(path)) {
        const stat = await lstat(path);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Managed worktree paths cannot be symlinks/files.");
      }
    }
  }

  async create(worktree: ManagedWorktree): Promise<void> {
    if (worktree.phase !== "planned") throw new Error("Worktree is not planned.");
    await this.validate(worktree);
    if (!await missing(worktree.path)) throw new Error("Worktree destination exists; refusing to adopt or overwrite it.");
    await mkdir(dirname(worktree.path), { recursive: true, mode: 0o700 });
    await this.git(worktree.repository, ["worktree", "add", "--no-track", "-b", worktree.branch, worktree.path, worktree.baseCommit]);
    await this.verifyRegistered(worktree);
  }

  private async verifyRegistered(worktree: ManagedWorktree): Promise<void> {
    await this.validate(worktree);
    const list = await this.git(worktree.repository, ["worktree", "list", "--porcelain", "-z"]);
    const records = list.split("\0\0");
    if (!records.some((record) => {
      const parts = record.split("\0");
      return parts.includes(`worktree ${worktree.path}`) && parts.includes(`branch refs/heads/${worktree.branch}`)
        && !parts.some((part) => part.startsWith("locked") || part.startsWith("prunable"));
    })) throw new Error("Exact owned worktree/branch is not registered or is locked.");
    if ((await this.git(worktree.path, ["symbolic-ref", "--quiet", "HEAD"])).trim() !== `refs/heads/${worktree.branch}`) {
      throw new Error("Worktree branch changed.");
    }
  }

  async inspect(worktree: ManagedWorktree): Promise<SweepInspection> {
    const blockers: string[] = [];
    if (worktree.phase !== "ready") blockers.push("Worktree is not ready for cleanup.");
    await this.verifyRegistered(worktree);
    const head = (await this.git(worktree.path, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
    const baseTip = (await this.git(worktree.repository, ["rev-parse", "--verify", `${worktree.baseRef}^{commit}`])).trim();
    // Include ignored data: .env, build artifacts and caches must not disappear as collateral damage.
    const status = await this.git(worktree.path, ["status", "--porcelain=v1", "--untracked-files=all", "--ignored", "-z"]);
    if (status) blockers.push("Tracked changes, untracked files, or ignored files remain. Preserve them before cleanup.");
    try { await this.git(worktree.repository, ["merge-base", "--is-ancestor", head, baseTip]); }
    catch { blockers.push("Worker commits are not reachable from the original base branch."); }
    const fingerprint = createHash("sha256").update(JSON.stringify({ worktree, head, baseTip, status, blockers })).digest("hex");
    return { worktree, head, baseTip, blockers, fingerprint, removes: [worktree.path, `refs/heads/${worktree.branch}`] };
  }

  /** Trusted human-only application API. CLI confirms exact paths/fingerprint first; never exposed through MCP. */
  async remove(approved: SweepInspection): Promise<void> {
    const fresh = await this.inspect(approved.worktree);
    if (fresh.fingerprint !== approved.fingerprint || fresh.blockers.length) throw new Error("Cleanup inputs changed or are unsafe; preview again.");
    // No --force, branch -D, reset, stash, clean, process kill, or remote operation.
    await this.git(approved.worktree.repository, ["worktree", "remove", "--", approved.worktree.path]);
    await this.git(approved.worktree.repository, ["branch", "-d", "--", approved.worktree.branch]);
  }
}
