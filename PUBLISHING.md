# Packaging and publishing

Two local artifacts are available: a combined source release and an installable
npm tarball. Both include the visual layout/mods, orchestrator, consumer
installer, operational skill, and documentation. Neither packaging command
commits, tags, pushes, publishes to npm, or uploads anything.

## Installable npm tarball

```sh
npm run build
npm run test
npx gulp packageCheck     # clean, build, then inspect the inventory; no tarball
npm run package           # creates dist/npm/robgarrett-herdr-orchestrator-VERSION.tgz
```

`build` runs `clean` before compiling; `test` and `package` each run `build`.
`deploy` runs `package` before publishing. Running any of these tasks removes
the existing `build/` and `dist/` first, including previous release artifacts.
`package` and `deploy` do not run tests; run `npm run test` separately before
deploying.

`npm run clean` removes all of `build/` and `dist/`, including npm
tarballs, source-release trees, archives, and checksums. Review anything
retained there before running it; package again before deploying after a clean.

`package.json` has a narrow `files` list. The Gulp package task stages that
inventory with `npm/README.md` as the tarball's root `README.md`; the repository
README stays unchanged. The npm README links its image to GitHub rather than
relying on npm to serve a relative PNG. Inspect the dry-run inventory before
sharing: it includes compiled JavaScript and the installer assets, but excludes
tests, local configuration, state, dependencies, and the source-release
archives. npm installs the pinned runtime dependencies when
installing the tarball; no clone or separate `npm ci` is required. A local
consumer can install the reviewed artifact with
`npm install -g /absolute/path/dist/npm/robgarrett-herdr-orchestrator-VERSION.tgz`, then run
`herdr-orchestrator-setup` to preview the installation. This installer still
requires an interactive human confirmation for `--apply`, never overwrites
existing targets, and generates (but does not merge) the MCP configuration.

The package exposes `herdr-orchestrator-mcp` (stdio server),
`herdr-orchestrator` (operator CLI), `herdr-orchestrator-setup` (installer/upgrader),
and `herdr-orchestrator-uninstall` (deployment removal; retains the npm package).
Its generated MCP fragment points to the installed package's executable file
using an absolute Node command, not to the source checkout. Keep the global
package installed while its MCP connection is configured.

To publish publicly, first check ownership of the chosen npm package name and
review the packed files, version, README and licenses. `npm run deploy` prompts
you in your own terminal to type `@robgarrett/herdr-orchestrator@VERSION` before
it cleans, builds, packages, and publishes the fresh tarball to npmjs. For
intentional noninteractive publication, set
`HERDR_PUBLISH_CONFIRMED=@robgarrett/herdr-orchestrator@VERSION` instead.
This guard is not a substitute for reviewing the package and authenticating
with npm. Deploy removes prior local package artifacts before creating a fresh
one; inspect the package inventory in advance.
Do not embed credentials or put a tarball in Git history. Link new consumers to the
`SETUP.md` at the matching immutable Git tag and pin the npm version. A
versioned GitHub Release can carry release notes and checksums separately.

## Build and inspect

```sh
npx gulp release
```

Outputs under `dist/`:

- `herdr-orchestrator-VERSION/`: inspectable source tree
- `herdr-orchestrator-VERSION.tar.gz`: combined archive
- `herdr-orchestrator-VERSION.tar.gz.sha256`: archive checksum

The tree includes `release-manifest.json` with relative file names and SHA-256
content hashes. Existing outputs are refused. For another build, use a fresh
`--output` directory rather than deleting/overwriting a previous artifact blindly:

```sh
node scripts/package-release.ts --output /absolute/new-output-directory
```

Packaging uses an explicit public-source/assets allowlist. It excludes local
`opencode.json`, local `orchestrator.json`, `.orchestrator`, `.env*`, dependencies,
generated editor definitions, build output, and arbitrary root files. Source
symlinks are refused. Portable defaults come from `examples/orchestrator.json`,
not from the publisher's runtime configuration.

**Also review what you commit to Git.** The ignore file protects the local config
names, but packaging exclusions cannot remove a secret already committed in
repository history. No existing local configuration is rewritten by this work.
Inspect the archive and manifest before distribution.

## GitHub distribution

1. Choose the repository/account and review source, licenses, attribution, and
   remaining limitations.
2. Create/publish the repository only with explicit authorization. Use reviewed
   version tags/commits; do not tell consumers to execute mutable remote scripts.
3. Add the inspected archive/checksum to a versioned GitHub release if desired.
4. Point consumers to the repository's **`SETUP.md`**, not just `herdr/`, for the
   full workflow. They receive backend source and the skill in the same release,
   but consent to installation/configuration separately.

No repository URL/account is hard-coded in the installer or skill. Once the
public URL exists, put that actual URL in the repository description and the
consumer-facing setup prompt.

## Herdr gallery

Herdr's installed sharing guide describes a public GitHub folder with:

- `herdr/layouts/orchestration.json`
- its required custom `herdr/mods/` directories
- `herdr/RECIPE.md`
- **`herdr/preview.png`** and an image link in the recipe

The public repository needs the **`herdr-layout`** topic. The guide says gallery
discovery occurs within about an hour; actual listing is external and must be
verified after publication.

The user-supplied screenshot is included at `herdr/preview.png` and linked from
the recipe, root README, and setup guide, following the original Coordinator
recipe's inline-preview convention. It shows the main OpenCode agent and three
idle staging viewers. Before publishing, review its visible project/session
names, machine names, local path, and conversation text; inclusion in this local
project is not permission to upload it. Then run:

```sh
npx gulp releaseCheck
```

This is a **read-only gallery readiness check** and exits nonzero if the
preview/link is missing. `galleryReady: true` verifies the packaging prerequisites,
not a privacy review, successful installation, or a public gallery listing.

A gallery import normally copies **only layout/mod files**. `herdr/RECIPE.md`
therefore directs the installing agent to offer `SETUP.md` from the same
repository/ref for the full backend + skill workflow. Never silently fetch npm
dependencies, install a service, merge OpenCode config, or launch workers as a
side effect of displaying a layout.

## Release limitations to disclose

- OpenCode is the only shipped adapter; the interfaces remain extensible.
- Routine lifecycle actions default to automatic; manual mode remains optional.
  Native OpenCode permissions are not overridden.
- Registered fleets run while an MCP host or explicit watcher process is alive;
  there is no automatically installed system service or destructive cleanup.
- Owned Git worktrees and human-confirmed non-force sweep are implemented;
  native permission/question response bridges are not.
- Viewers are read-only projections, not the native interactive TUI.
- Exact native receipts support fast completion; missing/ambiguous evidence
  still requires human-approved reconciliation.
- Fleet wakeups, new completion receipts and worktree lifecycle need an
  authorized live integration test; scratch Git/synthetic adapter tests alone
  do not establish end-to-end production behavior.
- Installer/release tests run in scratch destinations; no fresh-machine GUI
  installation or public gallery listing is implied.
- The current native client contract is pinned to OpenCode 2.4.4; test upgrades
  rather than promising compatibility with arbitrary future versions.

Keep `LICENSE`, `NOTICE.md`, and all three upstream mod licenses in every copy.
Referenced shipped Herdr assets and npm dependency trees are not vendored.
