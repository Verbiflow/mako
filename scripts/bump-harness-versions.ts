import { spawnSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { compareVersions } from "@mako/host/contracts/runtime-version"
import type { HarnessUpdateCommand } from "@mako/host/contracts/harness-updates"
import type { HarnessVersions } from "@mako/host/contracts/harness-versions"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { DiscoveryProcesses } from "@mako/host/harnesses/discovery-process"
import { RuntimeUpdates } from "@mako/host/harnesses/runtime-updates"
import { pinnedArtifact } from "@mako/host/harnesses/pinned-builds"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { unpublished } from "./lib/pinned-builds.ts"

/**
 * The daily harness bump. Each harness declares its versions on its updates
 * source (`packages/host/src/harnesses/<harness>/versions.ts`), including the
 * feed its vendor publishes to; this reads every feed and, for a harness
 * whose newest release is newer than its tested version (or, for a runtime
 * Mako bundles, newer than the bundled package), moves the declaration and
 * reruns the drift tools that need no account, so the pull request's diff
 * shows what the release changed and its checks say whether Mako still
 * works on it. Nothing here spends model usage: the session flows run
 * against `scripts/scripted-model.ts`, and a harness whose flows need its
 * own model cannot verify a bump with `--sealed --expect-version`.
 *
 *   npx tsx scripts/bump-harness-versions.ts --dry-run       what would move; changes nothing
 *   npx tsx scripts/bump-harness-versions.ts --json          the same, as JSON (the workflow's matrix)
 *   npx tsx scripts/bump-harness-versions.ts --json --gate   an automation's gate: exits 1 when nothing would bump, else
 *                                                            prints { key, bumps, readings }, `key` naming each bump's
 *                                                            harness and version, so one set of releases runs once
 *   npx tsx scripts/bump-harness-versions.ts --published     fails when a pinned tested build is no longer published
 *                                                            and its feed names nothing to move to
 *   npx tsx scripts/bump-harness-versions.ts codex --write   move one harness, pin Mako's own build of
 *                                                            it (`pin-harness-builds.ts`), check the
 *                                                            build it replaces still reads a home it
 *                                                            ran in (`measure-shared-home.ts`), install
 *                                                            it through Mako's install plan, rerun its
 *                                                            drift tools and tests (CI, on a fresh runner)
 *   npx tsx scripts/bump-harness-versions.ts grok --write --again   the same at the version it's at (the workflow's proof
 *                                                            run, which lands nothing on main): every step but the move
 *   npx tsx scripts/bump-harness-versions.ts codex --verify  install tested through Mako's plan and
 *                                                            run the sealed flows (the macOS leg)
 *   npx tsx scripts/bump-harness-versions.ts codex --install install tested through Mako's plan only
 *   npx tsx scripts/bump-harness-versions.ts devin --keep    pin tested's archives (`HarnessVersions.kept`) while
 *                                                            the vendor's feed still names it
 *
 * `--summary <file>` writes what each step did, for the pull request's body.
 * Pushing, committing and opening the pull request are the workflow's
 * (`.github/workflows/harness-versions.yml`), never this script's.
 */

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "dry-run": { type: "boolean", default: false },
    json: { type: "boolean", default: false },
    gate: { type: "boolean", default: false },
    published: { type: "boolean", default: false },
    write: { type: "boolean", default: false },
    verify: { type: "boolean", default: false },
    install: { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
    again: { type: "boolean", default: false },
    summary: { type: "string" },
  },
})

const REPO = join(import.meta.dirname, "..")
const FEED_TIMEOUT_MS = 10_000

interface Declared {
  provider: string
  versions: HarnessVersions
  file: string
  /** Where Mako installs it from, which says whether its tested build is still published. */
  install: readonly HarnessUpdateCommand[]
  /** Whether Mako ships its own build of it (`updates.pinned`); Cursor runs on the SDK Mako bundles, so it has none. */
  pinned: boolean
}

interface Reading extends Declared {
  /** What the feed is compared with: the bundled package's version, or tested. */
  current: string
  newest?: string
  /** When npm published `newest`, for a bundled runtime that declares its release date. */
  released?: string
  /** Why the pinned tested build is no longer published (`unpublished`): a bump moves off it even to the same release line. */
  withdrawn?: string
  error?: string
  bump: boolean
}

function declarations(): Declared[] {
  const host = createHarnessHost(detachedHarnessContext(new NativeStores(false)))
  return host.updateSources.list().flatMap((source) => {
    if (!source.versions) return []
    const file = join(REPO, "packages/host/src/harnesses", source.provider, "versions.ts")
    if (!existsSync(file)) throw new Error(`${source.provider} declares its versions outside ${file}, where the bump can't move them`)
    return [{ provider: source.provider, versions: source.versions, file, install: source.install, pinned: source.pinned !== undefined }]
  })
}

const NpmLatest = z.object({ version: z.string() })
const Manifest = z.object({ version: z.string() })

async function newestRelease(feed: HarnessVersions["feed"]): Promise<string> {
  const url = "npm" in feed
    ? `https://registry.npmjs.org/${feed.npm.replace("/", "%2F")}/latest`
    : feed.manifest
  const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(FEED_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  const body: unknown = await response.json()
  return ("npm" in feed ? NpmLatest : Manifest).parse(body).version
}

const NpmTimes = z.object({ time: z.record(z.string(), z.string()) })

const KeptManifest = z.object({ version: z.string(), platforms: z.record(z.string(), z.object({ url: z.string(), sha256: z.string() })) })
const KeptBuild = z.object({ harness: z.string() }).loose()
const KeptBuilds = z.object({ builds: z.array(KeptBuild) })
const KEPT_FILE = join(REPO, "vendor/harness-builds/sources.json")

/**
 * Pins the archives of `version` a harness keeps (`HarnessVersions.kept`)
 * by the sha256 its feed's manifest gives them, while that version is the
 * vendor's current one: CI keeps those bytes, so its image never needs the
 * vendor to still serve them (`scripts/lib/harness-builds.mjs`).
 */
async function keepBuilds(provider: string, versions: HarnessVersions, version: string, steps: Step[]): Promise<void> {
  const kept = versions.kept
  if (!kept) return
  if (!("manifest" in versions.feed)) throw new Error(`${provider} keeps builds but its feed is no manifest`)
  const feed = versions.feed.manifest
  const response = await fetch(feed, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(FEED_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`${feed} answered ${response.status}`)
  const manifest = KeptManifest.parse(await response.json())
  if (manifest.version !== version) throw new Error(`${feed} names ${manifest.version}, not ${version}: its archives can't be pinned`)
  const named = (text: string) => text.replaceAll("{version}", version)
  const builds = kept.targets.map((target) => {
    const platform = manifest.platforms[target]
    if (!platform) throw new Error(`${feed} has no ${target} build`)
    return {
      harness: provider, version, target, archive: platform.url.slice(platform.url.lastIndexOf("/") + 1), url: platform.url, sha256: platform.sha256,
      unpack: named(kept.unpack),
      links: Object.fromEntries(Object.entries(kept.links).map(([path, to]) => [named(path), named(to)])),
      ...kept.files && { files: Object.fromEntries(Object.entries(kept.files).map(([path, content]) => [named(path), content])) },
    }
  })
  const others = existsSync(KEPT_FILE) ? KeptBuilds.parse(JSON.parse(readFileSync(KEPT_FILE, "utf8"))).builds.filter((build) => build.harness !== provider) : []
  writeFileSync(KEPT_FILE, `${JSON.stringify({ builds: [...others, ...builds] }, null, 2)}\n`)
  steps.push({ name: `${provider} ${version}'s archives pinned`, ok: true, detail: kept.targets.join(", ") })
}

const DigestManifest = z.object({ version: z.string(), url: z.url(), sha512: z.string().regex(/^[a-f0-9]{128}$/) })

/**
 * Writes the vendor's file and SHA-512 of `version` for each target a pinned install checks (`HarnessVersions.digests`),
 * read from each target's own manifest, which must name `version`: the install then downloads exactly the files it
 * checks, and an install of a `tested` with no files can't happen.
 */
async function writeDigests(provider: string, versions: HarnessVersions, version: string, steps: Step[]): Promise<void> {
  const digests = versions.digests
  if (!digests) return
  const builds: Record<string, { url: string; sha512: string }> = {}
  for (const target of digests.targets) {
    const url = digests.manifests.replaceAll("{target}", target)
    const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(FEED_TIMEOUT_MS) })
    if (!response.ok) throw new Error(`${url} answered ${response.status}`)
    const manifest = DigestManifest.parse(await response.json())
    if (manifest.version !== version) throw new Error(`${url} names ${manifest.version}, not ${version}: its files can't be pinned`)
    builds[target] = { url: manifest.url, sha512: manifest.sha512 }
  }
  const file = join(REPO, "packages/host/src/harnesses", provider, digests.file)
  writeFileSync(file, [
    `// Release files and SHA-512 digests from the vendor's platform manifests for ${provider} ${version}, written by scripts/bump-harness-versions.ts.`,
    "/** The version every file below is: what Mako installs, and so what it declares tested. */",
    `export const version = ${JSON.stringify(version)}`,
    `export const builds = ${JSON.stringify(builds, null, 2)} as const`,
    "",
  ].join("\n"))
  steps.push({ name: `${provider} ${version}'s files and digests written`, ok: true, detail: digests.targets.join(", ") })
}

/** When npm published `version` of the feed's package. */
async function published(feed: HarnessVersions["feed"], version: string): Promise<string> {
  if (!("npm" in feed)) throw new Error(`${feed.manifest} dates no release`)
  const url = `https://registry.npmjs.org/${feed.npm.replace("/", "%2F")}`
  const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(FEED_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  const at = NpmTimes.parse(await response.json()).time[version]
  if (!at) throw new Error(`${url} dates no ${version}`)
  return at
}

async function readings(only: string[]): Promise<Reading[]> {
  const declared = declarations().filter((entry) => !only.length || only.includes(entry.provider))
  return Promise.all(declared.map(async (entry): Promise<Reading> => {
    const current = entry.versions.bundled?.version ?? entry.versions.tested
    try {
      const newest = await newestRelease(entry.versions.feed)
      // A bundled runtime is Mako's own package; a pinned one is fetched from its vendor, which can withdraw it.
      const withdrawn = entry.versions.bundled ? undefined : await unpublished(entry.install, entry.versions.tested)
      const bump = compareVersions(newest, current) > 0 || (withdrawn !== undefined && newest !== current)
      const released = bump && entry.versions.bundled?.released !== undefined ? await published(entry.versions.feed, newest) : undefined
      return { ...entry, current, newest, bump, ...released && { released }, ...withdrawn && { withdrawn } }
    } catch (error) {
      return { ...entry, current, error: error instanceof Error ? error.message : String(error), bump: false }
    }
  }))
}

function feedName(feed: HarnessVersions["feed"]): string {
  return "npm" in feed ? `npm ${feed.npm}` : feed.manifest
}

function describe(reading: Reading): string {
  const { provider, versions, newest, error, bump } = reading
  const declared = versions.bundled
    ? `tested ${versions.tested} (bundled ${versions.bundled.package} ${versions.bundled.version})`
    : `oldest ${versions.oldest ?? "none"} · tested ${versions.tested}`
  const verdict = error
    ? `couldn't read ${feedName(versions.feed)}: ${error}`
    : reading.withdrawn && !bump
      ? `tested ${versions.tested} is no longer published (${reading.withdrawn}), and ${feedName(versions.feed)} names nothing else to move to`
    : bump
      ? `would bump to ${newest} (${feedName(versions.feed)})`
      : `current: ${feedName(versions.feed)} says ${newest}`
  return `${provider.padEnd(9)} ${declared.padEnd(58)} ${verdict}`
}

/* ------------------------------------------------------------------ write */

interface Step {
  name: string
  ok: boolean
  detail?: string
}

function run(name: string, command: string, args: string[], steps: Step[], env: NodeJS.ProcessEnv = process.env): boolean {
  console.log(`\n$ ${[command, ...args].join(" ")}`)
  const result = spawnSync(command, args, { cwd: REPO, env, stdio: ["ignore", "inherit", "pipe"], encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  process.stderr.write(result.stderr ?? "")
  const skipped = skippedOf(result.stderr ?? "")
  const ok = result.status === 0 && !skipped
  const step: Step = { name, ok }
  if (!ok) step.detail = skipped ? `Skipped: ${skipped}` : failureOf(result.stderr ?? "") || `exited with ${result.status ?? result.signal}`
  steps.push(step)
  return ok
}

/**
 * What a failed step says went wrong, for its row: every line that names a failure (an assertion's or error's
 * message, a `✗` line), each once and in order, never the stack under it; the last line only when none names one.
 */
export function failureOf(stderr: string): string {
  const lines = stderr.split("\n").map((line) => line.trim()).filter(Boolean)
  const named = lines.filter((line) => /^(?:\w*Error\b.*?:|AssertionError|✗ )/.test(line) && !/^\s*at /.test(line))
  const said = [...new Set(named.map((line) => line.replace(/^AssertionError \[ERR_ASSERTION\]: /, "").replace(/^Error: /, "")))]
  return (said.length ? said.slice(0, 4).join(" · ") : (lines.at(-1) ?? "")).slice(0, 600)
}

/** What a step that passed skipped whole (`harness-decode-pairs.ts` says so on stderr: `<harness>: skipped; <why>`). */
export function skippedOf(stderr: string): string | undefined {
  const said = stderr.split("\n").map((line) => line.trim().match(/^[\w-]+: skipped; (.+)$/)?.[1]).filter((why) => why !== undefined)
  return said.length ? [...new Set(said)].join(" · ").slice(0, 600) : undefined
}

/** A step's result as its row or line says it. */
function outcome(step: Step): string {
  if (!step.ok) return `**failed**${step.detail ? `: ${step.detail}` : ""}`
  return "passed"
}

/** Move the candidate and its package. The checked date stays with the review it describes. */
function moveDeclaration(reading: Reading, tested: string): void {
  let text = readFileSync(reading.file, "utf8")
  const replace = (pattern: RegExp, value: string, what: string) => {
    if (!pattern.test(text)) throw new Error(`${reading.file} has no ${what} the bump can move`)
    text = text.replace(pattern, value)
  }
  replace(/tested: "[^"]+"/, `tested: "${tested}"`, "tested version")
  if (reading.versions.bundled && reading.newest)
    replace(/(bundled: \{ package: "[^"]+", version: )"[^"]+"/, `$1"${reading.newest}"`, "bundled version")
  // Where the bundled build stands among the builds of a program it imports: the day npm published it.
  if (reading.versions.bundled?.released !== undefined && reading.released)
    replace(/(bundled: \{[^}]*released: )"[^"]+"/, `$1"${reading.released}"`, "bundled release date")
  writeFileSync(reading.file, text)
}

const PackageJson = z.object({ version: z.string(), claudeCodeVersion: z.string().optional(), scripts: z.record(z.string(), z.string()).optional() })
const Dependencies = z.record(z.string(), z.string()).optional()
const WorkspacePackage = z.object({ workspaces: z.array(z.string()).optional(), dependencies: Dependencies, devDependencies: Dependencies, optionalDependencies: Dependencies })

/** The root and every package of its workspace, as folders under it. */
function workspaceFolders(): string[] {
  const root = WorkspacePackage.parse(JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")))
  return [".", ...(root.workspaces ?? []).flatMap((pattern) => {
    if (!pattern.endsWith("/*")) return [pattern]
    const parent = pattern.slice(0, -2)
    return readdirSync(join(REPO, parent)).map((folder) => `${parent}/${folder}`)
  })]
}

/**
 * Every package of the workspace that names `name` at one exact version. Each moves with the bump: one left on the old
 * version keeps that build nested in its own node_modules, so the code it holds (the host runs every harness) would run
 * the old build while the declaration names the new one. A range (`^0.3.283`) is left to npm, which resolves it to the
 * hoisted build when that satisfies it.
 */
function exactPins(name: string): string[] {
  return workspaceFolders().filter((folder) => {
    const file = join(REPO, folder, "package.json")
    if (!existsSync(file)) return false
    const manifest = WorkspacePackage.parse(JSON.parse(readFileSync(file, "utf8")))
    const spec = manifest.dependencies?.[name] ?? manifest.devDependencies?.[name] ?? manifest.optionalDependencies?.[name]
    return spec !== undefined && /^\d/.test(spec)
  })
}

/** The build of `name` code in `folder` loads: its own nested copy, else the hoisted one. */
function resolvedVersion(folder: string, name: string): string | undefined {
  for (const base of [join(REPO, folder), REPO]) {
    const file = join(base, "node_modules", name, "package.json")
    if (existsSync(file)) return PackageJson.parse(JSON.parse(readFileSync(file, "utf8"))).version
  }
  return undefined
}

/** Moves a bundled package in every package that pins it, and checks they all load the one build. */
function moveBundled(name: string, version: string, steps: Step[]): void {
  const pins = exactPins(name)
  const workspaces = pins.filter((folder) => folder !== ".").flatMap((folder) => ["--workspace", folder])
  // With no workspace named npm installs at the root; with any, only where told.
  const root = workspaces.length && pins.includes(".") ? ["--include-workspace-root"] : []
  run(`npm install ${name}@${version}`, "npm", ["install", "--save-exact", `${name}@${version}`, ...workspaces, ...root], steps)
  const step: Step = { name: `every package loads ${name} ${version}`, ok: pins.every((folder) => resolvedVersion(folder, name) === version) }
  if (!step.ok) step.detail = pins.map((folder) => `${folder === "." ? "the root" : folder} loads ${resolvedVersion(folder, name) ?? "nothing"}`).join(", ")
  steps.push(step)
}

/**
 * Installs the harness's declared tested version through the same plan
 * Settings and a cloud machine use, into this runner's home, and checks the
 * binary reports it. A runtime Mako bundles needs no install.
 */
async function installTested(provider: string, steps: Step[]): Promise<void> {
  const host = createHarnessHost(detachedHarnessContext(new NativeStores(false)))
  const source = host.updateSources.get(provider)
  if (!source?.versions || source.versions.bundled) return
  const scratch = await mkdtemp(join(tmpdir(), "mako-bump-"))
  try {
    const runtimes = new RuntimeUpdates({ sources: () => [source], processes: new DiscoveryProcesses(), path: join(scratch, "runtime-updates.json"), emit: () => {} })
    const reading = await runtimes.check(provider, { force: true })
    if (reading.binary) {
      const tested = reading.installed === source.versions.tested
      steps.push({ name: `${provider} installed`, ok: tested, detail: `${reading.installed ?? "no version"} at ${reading.binary}${tested ? "" : `, not the tested ${source.versions.tested}: run the bump on a runner without it`}` })
      return
    }
    const after = await runtimes.install(provider)
    const ok = after.result?.outcome === "installed" && after.versions?.standing === "tested"
    steps.push({ name: `install ${provider} through Mako's plan`, ok, detail: ok ? `${after.installed} at ${after.binary}` : after.result?.message ?? `installed ${after.installed ?? "nothing"}` })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

function sessionFlows(provider: string, tested: string, steps: Step[]): void {
  const args = ["run", "harness:decode-pairs", "--", provider, "--sealed", "--expect-version", tested]
  if (options.write) args.push("--write")
  run("session flows against the scripted model", "npm", args, steps)
}

function driftTools(provider: string, tested: string, steps: Step[]): void {
  const scripts = PackageJson.parse(JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"))).scripts ?? {}
  // A harness whose protocol types are generated from its CLI regenerates them.
  if (scripts[`generate:${provider}-inputs`]) run(`generate:${provider}-inputs`, "npm", ["run", `generate:${provider}-inputs`], steps)
  run("harness:native-tools", "npm", ["run", "harness:native-tools", "--", provider], steps)
  // docs/adding-a-harness.md names each harness's tested version, generated from the declarations.
  run("harness:checklist", "npm", ["run", "harness:checklist"], steps)
  run("harness:self-report", "npm", ["run", "harness:self-report", "--", provider], steps)
  // docs/harness-concepts.md names each harness's self-report and recorded tools, generated from them.
  run("harness:concepts", "npm", ["run", "harness:concepts"], steps)
  sessionFlows(provider, tested, steps)
  // The run events each recorded pair projects to (scripts/fixtures/run-events/<harness>/) follow the pairs just recorded:
  // left behind, test:run-events failed every bump, one at the same version too, on new session ids alone.
  run("run events from the recorded pairs", "npx", ["tsx", "--tsconfig", "tsconfig.app.json", "scripts/test-run-events.ts", "--update"], steps)
}

function checks(steps: Step[]): void {
  run("version records agree with tested", "npx", ["tsx", "scripts/test-harness-definitions.ts"], steps)
  run("decoders and pairs", "npm", ["run", "test:decoders"], steps)
}

function summary(reading: Reading, steps: Step[]): string {
  const lines = [
    ...options.again ? [`A proof run of the bump at ${reading.provider}'s current version: it changes no version, and its pull request's base is a scratch branch, never main.`, ""] : [],
    `Moves ${reading.provider}'s tested version from ${reading.versions.tested} to the vendor's newest release, ${reading.newest} (${feedName(reading.versions.feed)}).`,
    ...reading.withdrawn ? ["", `${reading.versions.tested} is no longer published (${reading.withdrawn}), so every install of it fails until this lands.`] : [],
    "",
    "Opened by the daily harness bump (`scripts/bump-harness-versions.ts`). The session checks require fresh flows against a scripted model. Review the recorded tools and concepts before updating the vocabulary and checked evidence. A green bump lands by itself (`.github/workflows/harness-bump-land.yml`); a red one stays open, labelled `bump-red`, and out of Mako's Update until what broke is fixed, and people who update outside Mako already run it, because a newer version always runs.",
    "",
    "| Step | Result |",
    "| --- | --- |",
    ...steps.map((step) => `| ${step.name} | ${outcome(step).replaceAll("|", "\\|").replaceAll("\n", " ")} |`),
  ]
  return `${lines.join("\n")}\n`
}

/* -------------------------------------------------------------------- run */

const only = positionals

if (options.keep) {
  if (only.length !== 1) throw new Error("--keep takes one harness: name it")
  const [declared] = declarations().filter((entry) => entry.provider === only[0])
  if (!declared) throw new Error(`${only[0]} declares no versions`)
  const steps: Step[] = []
  await keepBuilds(declared.provider, declared.versions, declared.versions.tested, steps)
  for (const step of steps) console.log(`ok     ${step.name} · ${step.detail ?? ""}`)
} else if (options.write || options.verify || options.install) {
  if (only.length !== 1) throw new Error("--write, --verify and --install take one harness: name it")
  const provider = only[0]!
  // Discovery also searches ~/.local/bin. The guard launches by PATH, and the sealed runner has its own home.
  process.env.PATH = [process.env.PATH, join(homedir(), ".local", "bin")].filter(Boolean).join(delimiter)
  const steps: Step[] = []
  if (options.write) {
    const [read] = await readings(only)
    if (!read) throw new Error(`${provider} declares no versions`)
    // A proof of the workflow's path to landing: the bump's every step, at the version the harness is already at.
    const reading = options.again ? { ...read, newest: read.current, bump: true } : read
    if (!reading.bump || !reading.newest) {
      console.log(describe(reading))
      console.log("Nothing to bump.")
      process.exit(0)
    }
    let tested = reading.newest
    if (reading.versions.bundled) {
      // A bundled runtime moves with Mako's lockfile; its tested version is the build the package ships.
      moveBundled(reading.versions.bundled.package, reading.newest, steps)
      const shipped = PackageJson.parse(JSON.parse(readFileSync(join(REPO, "node_modules", reading.versions.bundled.package, "package.json"), "utf8")))
      tested = shipped.claudeCodeVersion ?? shipped.version
    }
    moveDeclaration(reading, tested)
    steps.push({ name: `declaration moved to ${tested}`, ok: true })
    await keepBuilds(provider, reading.versions, tested, steps)
    await writeDigests(provider, reading.versions, tested, steps)
    // The package Mako speaks it with is published with each release, and moves with it.
    if (reading.versions.client) moveBundled(reading.versions.client.package, tested, steps)
    // Mako's own copy moves with tested (docs/pinned-harness-builds.md): its manifest entry, read in a fresh process
    // that reads the new declaration. This one loaded the manifest before the move, so it still names the build replaced.
    const replaced = pinnedArtifact(provider)
    if (reading.pinned && run(`${provider} ${tested}'s builds pinned`, "npx", ["tsx", "scripts/pin-harness-builds.ts", provider], steps) && replaced && replaced.version !== tested) {
      // Mako's copy shares the person's home folders: the build it replaces, as an older install of theirs, must still
      // read them once the new one has run there.
      run(`${replaced.version} still reads a home ${tested} ran in`, "npx", ["tsx", "scripts/measure-shared-home.ts", provider, replaced.version, tested], steps, { ...process.env, OLDER_ARTIFACT: JSON.stringify(replaced.artifact) })
    }
    // The declaration this process loaded is the old one: install through a fresh process that reads the new one.
    run(`install ${provider} ${tested}`, "npx", ["tsx", "scripts/bump-harness-versions.ts", provider, "--install"], steps)
    driftTools(provider, tested, steps)
    checks(steps)
    if (options.summary) writeFileSync(options.summary, summary({ ...reading, newest: reading.newest }, steps))
  } else {
    await installTested(provider, steps)
    if (options.verify) {
      const declared = declarations().find((entry) => entry.provider === provider)
      if (!declared) throw new Error(`${provider} declares no versions`)
      sessionFlows(provider, declared.versions.tested, steps)
    }
    if (options.summary) writeFileSync(options.summary, steps.map((step) => `- ${step.name}: ${outcome(step).replaceAll("**", "")}`).join("\n") + "\n")
  }
  for (const step of steps) {
    const said = step.detail
    console.log(`${step.ok ? "ok    " : "FAILED"} ${step.name}${said ? ` · ${said}` : ""}`)
  }
  process.exitCode = steps.every((step) => step.ok) ? 0 : 1
} else {
  const found = await readings(only)
  const readingsJson = found.map(({ provider, current, newest, withdrawn, error, bump, versions }) =>
    ({ provider, tested: versions.tested, oldest: versions.oldest ?? null, bundled: versions.bundled ?? null, current, newest: newest ?? null, withdrawn: withdrawn ?? null, error: error ?? null, bump }))
  if (options.gate) {
    // An automation's gate (`.mako/automations.json`): exit 1 skips the run; the key dedupes it.
    const bumps = found.filter((reading) => reading.bump && reading.newest).map((reading) => ({ provider: reading.provider, from: reading.current, to: reading.newest! }))
    if (!bumps.length) process.exitCode = 1
    else console.log(JSON.stringify({ key: bumps.map((bump) => `${bump.provider}@${bump.to}`).sort().join(","), bumps, readings: readingsJson }))
  } else if (options.json) {
    console.log(JSON.stringify(readingsJson))
  } else if (options.published) {
    // A withdrawn build a bump can't move off: every install of it fails, and nothing will open a pull request.
    const stuck = found.filter((reading) => reading.withdrawn && !reading.bump)
    for (const reading of found) if (reading.withdrawn) console.log(describe(reading))
    if (stuck.length) process.exitCode = 1
    else console.log("Every pinned tested build is still published, or a bump moves off it.")
  } else {
    if (!options["dry-run"]) console.log("Reading only; pass a harness with --write to move it.\n")
    for (const reading of found) console.log(describe(reading))
    const due = found.filter((reading) => reading.bump)
    console.log(due.length
      ? `\n${due.length} would bump: ${due.map((reading) => `${reading.provider} ${reading.current} → ${reading.newest}`).join(", ")}`
      : "\nEvery harness is at its vendor's newest release.")
  }
}
