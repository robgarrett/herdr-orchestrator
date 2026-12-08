/**
 * Provides the source-release CLI for checking gallery readiness or creating
 * versioned archives. Packaging does not publish or overwrite existing output.
 */

import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { buildRelease, inspectRelease } from "../src/distribution/release.ts";

try {
  const { values } = parseArgs({
    options: { help: { type: "boolean", short: "h" }, check: { type: "boolean" }, output: { type: "string" } },
  });
  if (values.help) {
    console.log("Usage: node scripts/package-release.ts [--output DIRECTORY] [--check]\n--check validates gallery readiness without writing. Packaging never publishes or overwrites output.");
  } else {
    const root = fileURLToPath(new URL("../", import.meta.url));
    if (values.check) {
      const release = await inspectRelease(root);
      console.log(JSON.stringify({
        name: release.name, version: release.version, files: release.files.map((file) => file.path),
        galleryReady: release.galleryReady, warnings: release.warnings,
      }, null, 2));
      if (!release.galleryReady) process.exitCode = 1;
    } else {
      console.log(JSON.stringify(await buildRelease(root, resolve(values.output ?? `${root}/dist`)), null, 2));
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Release packaging failed; partial output was retained.");
  process.exitCode = 1;
}
