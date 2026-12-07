import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

/** Stage npm's reviewed file inventory with an npm-specific root README. */
export async function stageNpmPackage(root) {
  const { stdout } = await exec("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root });
  const [packed] = JSON.parse(stdout);
  if (!packed?.files?.some((file) => file.path === "README.md")) {
    throw new Error("npm package inventory is missing its root README.");
  }
  const stage = await mkdtemp(join(tmpdir(), "herdr-npm-stage-"));
  for (const { path } of packed.files) {
    if (path.startsWith("/") || path.split("/").some((part) => part === ".." || !part)) {
      throw new Error(`Unsafe npm package path: ${path}`);
    }
    const source = join(root, path === "README.md" ? "npm/README.md" : path);
    const stat = await lstat(source);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Invalid package file: ${source}`);
    const destination = join(stage, path);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(source, destination, constants.COPYFILE_EXCL);
  }
  return stage;
}
