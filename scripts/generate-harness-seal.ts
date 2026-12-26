/**
 * Writes `scripts/lib/harness-seal.json`: what the launch guard's seal reads to keep a test off the person's accounts
 * (`scripts/lib/harness-seal.mjs`), from each harness's own declarations (`runsAs.folders`, `noAccount`,
 * `accountVariables`, and the names, installs and scripts a launch is known by) and the host's runtime variables.
 * Generated, so the seal works before the host is built and a test needs no build; `--check` fails when it's stale, as
 * `generate-host-inputs.mjs --check` does for its files.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { MAKO_RUNTIME_ENV } from "@mako/host/base/child-environment"
import { HARNESSES } from "@mako/host/harnesses/harness-list"
import type { HarnessFolder, NoAccountEntry } from "@mako/host/harnesses/sealed-launch"

export const SEAL_FILE = join(import.meta.dirname, "lib", "harness-seal.json")

/** Each entry once by its variable: two harnesses that declare one must declare it alike. */
function byVariable<Entry extends { variable: string }>(entries: readonly Entry[], what: string): Entry[] {
  const seen = new Map<string, Entry>()
  for (const entry of entries) {
    const earlier = seen.get(entry.variable)
    if (earlier && JSON.stringify(earlier) !== JSON.stringify(entry)) throw new Error(`Two harnesses declare ${what} ${entry.variable} differently: ${JSON.stringify(earlier)} and ${JSON.stringify(entry)}`)
    seen.set(entry.variable, entry)
  }
  return [...seen.values()].sort((a, b) => a.variable.localeCompare(b.variable))
}

const ROOT = join(import.meta.dirname, "..")
const Manifest = z.object({ name: z.string(), scripts: z.record(z.string(), z.string()).default({}) })

/** Programs a build, lint or development script runs that start no test: what makes a script inert. */
const INERT_PROGRAMS = new Set(["tsgo", "tsc", "eslint", "oxlint", "prettier", "vite", "esbuild", "swiftc", "iconutil", "electron-builder", "cp", "rm", "mkdir", "echo", "true", "cd"])
/** Node scripts that build, generate, patch, lint, package, release or start the app for the person, by path. */
const INERT_SCRIPTS = /^(?:scripts\/(?:build-|patch-|generate-|prune-|package-|release|install-local-|lint-rules\.|typecheck-bounded\.|dev-host\.|dev-desk\.)|electron\/(?:start|web-production)\.mjs$|linux-host\/release\.mjs$|build\.mjs$)/
/** A script that starts the person's own app, which must be inert, or it would run in a sealed home. */
export const STARTS_THE_APP = /(?:^|\s)(?:\S*\/)?(?:electron\/start\.mjs|scripts\/dev-host\.mjs|scripts\/dev-desk\.mjs|scripts\/package-[\w-]+\.mjs|scripts\/release[\w-]*\.mjs|scripts\/install-local-[\w-]+\.mjs)(?:\s|$)/

/**
 * Whether one step of a script's command starts no test: an `npm run` of another script (which npm runs under that
 * script's own name, so it is decided by itself), a build or lint program, or Node on a build, development, package or
 * release script. Anything else, a program this doesn't know included, is a test's.
 */
function inertStep(step: string): boolean {
  const words = step.trim().split(/\s+/).filter((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word))
  const [program, ...args] = words
  if (!program) return true
  if (program === "npm") return ["run", "run-script", "test", "start"].some((verb) => args.includes(verb)) && !args.includes("exec")
  if (program === "npx") return INERT_PROGRAMS.has(args.find((arg) => !arg.startsWith("-")) ?? "")
  if (INERT_PROGRAMS.has(program)) return true
  if (program === "node" || program === "tsx") {
    const script = args.find((arg) => !arg.startsWith("-") && /\.[cm]?[jt]s$/.test(arg))
    return script !== undefined && INERT_SCRIPTS.test(script)
  }
  return false
}

/** Whether a script is inert: every step of its command starts no test. */
export const inertScript = (command: string): boolean => command.split(/&&|\|\||;|\|/).every(inertStep)

/** Each package's inert scripts by name, which the guard reads from `npm_package_name` and `npm_lifecycle_event`. */
export function inertScripts() {
  const manifests = [join(ROOT, "package.json"), ...readdirSync(join(ROOT, "packages")).map((folder) => join(ROOT, "packages", folder, "package.json"))]
  const inert = new Map<string, string[]>()
  for (const file of manifests) {
    let manifest
    try { manifest = Manifest.parse(JSON.parse(readFileSync(file, "utf8"))) } catch { continue }
    const names = Object.entries(manifest.scripts).filter(([, command]) => inertScript(command)).map(([name]) => name).sort()
    if (names.length) inert.set(manifest.name, names)
  }
  return Object.fromEntries(inert)
}

export function sealDeclarations() {
  const folders: HarnessFolder[] = byVariable(HARNESSES.flatMap(({ runsAs }) => runsAs.folders), "the folder")
  const noAccount: NoAccountEntry[] = byVariable(HARNESSES.flatMap(({ runsAs }) => runsAs.noAccount ?? []), "the entry")
  const both = folders.map(({ variable }) => variable).filter((variable) => noAccount.some((entry) => entry.variable === variable))
  if (both.length) throw new Error(`${both.join(", ")} is declared both as a folder and as a noAccount entry`)
  return {
    generated: "npm run generate:host-inputs (scripts/generate-harness-seal.ts) writes this from each harness's runs-as.ts",
    folders,
    noAccount,
    accountVariables: HARNESSES.map(({ provider, runsAs }) => ({ harness: provider, source: runsAs.accountVariables.source, flags: runsAs.accountVariables.flags })),
    runtimeVariables: [...MAKO_RUNTIME_ENV],
    inertScripts: inertScripts(),
    // How a launch is known as a harness's, as the host's list knows it (`harness-list.ts`), so the guard tells a
    // harness from anything else without the host's build, and needs the build only to hold a harness's launch.
    harnesses: HARNESSES.map(({ provider, runsAs }) => ({
      harness: provider,
      executables: [...runsAs.executables],
      ...(runsAs.launchers && { launchers: runsAs.launchers.map(({ program, subcommand }) => ({ program, subcommand })) }),
      ...(runsAs.installs && { installs: { source: runsAs.installs.source, flags: runsAs.installs.flags } }),
      ...(runsAs.scripts && { scripts: { source: runsAs.scripts.source, flags: runsAs.scripts.flags } }),
    })),
  }
}

/** docs/development.md's list of inert scripts, between these lines, written from the same classing as the seal's. */
const DOCS_FILE = join(ROOT, "docs", "development.md")
const DOCS_START = "<!-- inert-scripts: npm run generate:host-inputs writes this list (scripts/generate-harness-seal.ts) -->"
const DOCS_END = "<!-- /inert-scripts -->"

/** `docs` with its inert-script list rewritten from `inert`. */
export function withInertScriptsListed(docs: string, inert: Record<string, string[]>): string {
  const start = docs.indexOf(DOCS_START)
  const end = docs.indexOf(DOCS_END)
  if (start === -1 || end < start) throw new Error(`docs/development.md has no ${DOCS_START} ... ${DOCS_END} block`)
  const lines = Object.entries(inert).map(([name, scripts]) => `- \`${name}\`: ${scripts.map((script) => `\`${script}\``).join(", ")}`)
  return `${docs.slice(0, start)}${DOCS_START}\n${lines.join("\n")}\n${docs.slice(end)}`
}

if (import.meta.main) {
  const declarations = sealDeclarations()
  const text = `${JSON.stringify(declarations, null, 2)}\n`
  const docs = readFileSync(DOCS_FILE, "utf8")
  const listed = withInertScriptsListed(docs, declarations.inertScripts)
  if (process.argv.includes("--check")) {
    let written = ""
    try { written = readFileSync(SEAL_FILE, "utf8") } catch { /* missing is stale */ }
    if (written !== text) throw new Error("scripts/lib/harness-seal.json is stale. Run npm run generate:host-inputs.")
    if (docs !== listed) throw new Error("docs/development.md's list of inert scripts is stale. Run npm run generate:host-inputs.")
    console.log("The seal's declarations verified")
  } else {
    writeFileSync(SEAL_FILE, text)
    if (docs !== listed) writeFileSync(DOCS_FILE, listed)
    console.log("The seal's declarations generated")
  }
}
