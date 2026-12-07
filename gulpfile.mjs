import { spawn } from "node:child_process";
import { access, lstat, mkdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { series } from "gulp";
import { stageNpmPackage } from "./scripts/stage-npm.mjs";

const root = import.meta.dirname;
const output = join(root, "dist/npm");
const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const archive = join(output, `${manifest.name.replace(/^@/, "").replace("/", "-")}-${manifest.version}.tgz`);

function run(program, args, capture = false) {
  return new Promise((resolveCommand, reject) => {
    const child = spawn(program, args, {
      cwd: root,
      stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
      shell: false,
    });
    let stdout = "";
    if (capture) child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.once("error", reject);
    child.once("close", (code) => code === 0
      ? resolveCommand(stdout)
      : reject(new Error(`${program} ${args[0]} exited with status ${code}`)));
  });
}

async function compile() {
  await run("tsc", ["--noEmit"]);
  await run("tsc", ["--project", "tsconfig.npm.json"]);
}

async function runTests() {
  await run(process.execPath, ["--test", "tests/**/*.test.ts"]);
}

export async function clean() {
  for (const directory of [join(root, "build"), join(root, "dist")]) {
    let stat;
    try {
      stat = await lstat(directory);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error(`Clean target must be a regular directory: ${directory}`);
    }
    await rm(directory, { recursive: true });
  }
}

export const build = series(clean, compile);
export const test = series(build, runTests);

export async function setupPreview() {
  await run(process.execPath, ["scripts/install.ts"]);
}

export async function setupApply() {
  await run(process.execPath, ["scripts/install.ts", "--apply"]);
}

export async function releaseCheck() {
  await run(process.execPath, ["scripts/package-release.ts", "--check"]);
}

export const release = series(test, async function sourceRelease() {
  await run(process.execPath, ["scripts/package-release.ts"]);
});

export const packageCheck = series(build, async function inspectPackage() {
  const stage = await stageNpmPackage(root);
  console.log(await run("npm", ["pack", stage, "--dry-run", "--json", "--ignore-scripts"], true));
});

async function pack() {
  try {
    await access(archive);
    throw new Error(`Package already exists; choose a new version before packaging: ${archive}`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await mkdir(output, { recursive: true });
  const stage = await stageNpmPackage(root);
  const result = await run("npm", ["pack", stage, "--ignore-scripts", "--json", "--pack-destination", output], true);
  const [packed] = JSON.parse(result);
  if (resolve(output, packed.filename) !== archive) throw new Error("Unexpected npm package filename; inspect the output before publishing.");
  console.log(`Review package before deployment: ${archive}`);
}

async function confirmDeploy() {
  const expected = `${manifest.name}@${manifest.version}`;
  const configured = process.env.HERDR_PUBLISH_CONFIRMED;
  if (configured !== undefined) {
    if (configured !== expected) throw new Error(`HERDR_PUBLISH_CONFIRMED must equal ${expected}.`);
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(`Publishing requires an interactive terminal or HERDR_PUBLISH_CONFIRMED=${expected}.`);
  }
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await terminal.question(`Clean, package, and publish to npmjs? Type ${expected} exactly: `);
    if (answer !== expected) throw new Error("Confirmation did not match; nothing was published.");
  } finally {
    terminal.close();
  }
}

async function publish() {
  try {
    await access(archive);
  } catch (error) {
    if (error.code === "ENOENT") throw new Error(`Expected freshly packaged archive is missing: ${archive}`);
    throw error;
  }
  await run("npm", ["publish", archive, "--access", "public", "--ignore-scripts"]);
}

const packageTask = series(build, pack);
const deployTask = series(confirmDeploy, packageTask, publish);
export { packageTask as package, deployTask as deploy };
