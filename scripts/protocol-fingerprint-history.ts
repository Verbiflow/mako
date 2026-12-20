import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { z } from "zod"
import { LiveSurfaceSchema, SURFACE_NAMES, keyChanges, liveSurfaces, versionsMoved, type LiveSurface, type SurfaceName } from "./lib/protocol-fingerprint.ts"

/**
 * Which commits changed a wire surface, and whether each raised the surface's version: the protocol fingerprint
 * (`scripts/lib/protocol-fingerprint.ts`) run over history, each commit's source read from `git archive`.
 *
 *   npx tsx scripts/protocol-fingerprint-history.ts [<rev-range>]     default: the last 100 commits of HEAD
 *
 * A change under the same version is what `test-protocol-fingerprint.ts` refuses today unless it's recorded as
 * compatible. Before the wire's frames were exported for the fingerprint (`daemonWireSurface`, `terminalWireSurface`),
 * each commit's daemon and terminal modules are given that export, made of the schemas they already held.
 */
const repository = fileURLToPath(new URL("..", import.meta.url))
const PATHS = ["packages/protocol/src", "packages/sessions/src", "packages/lazy/src", "packages/host/src/terminals", "packages/host/src/contracts/terminal.ts"]
/** What the daemon's frames are read with, by name, wherever a commit had them. */
const DAEMON_SCHEMAS = [
  "RecordsLinkSchema", "SyncScopeSchema", "HeldQuerySchema", "ReceivingSessionSchema", "ThreadRefSchema", "EntrySchema", "EntryOriginalSchema",
  "ChildTranscriptsSchema", "KeptRestoreSchema", "SentRecordsSchema", "ReceivedRecordsSchema", "StagedRecordsSchema", "CopyPageSchema",
  "CatalogSyncStatusSchema", "HeldVerdictSchema", "ColdOutcomeSchema", "LinkFormSchema", "UnreadRecordSchema", "InstalledReadingSchema",
  "SYNC_SCOPE_MOST", "HELD_QUERY_MOST", "REQUEST_ARGUMENTS", "DAEMON_OPS",
]

const DumpSchema = z.object({ link: LiveSurfaceSchema, "public-api": LiveSurfaceSchema, "run-events": LiveSurfaceSchema, syncd: LiveSurfaceSchema, terminal: LiveSurfaceSchema })
type Dump = Record<SurfaceName, LiveSurface>
/** A commit's surfaces, or why they couldn't be read there. */
type Measured = { read: true; dump: Dump } | { read: false; why: string }

function giveSurfaces(tree: string): void {
  const wire = join(tree, "packages/sessions/src/daemon-wire.ts")
  let text = readFileSync(wire, "utf8")
  if (!text.includes("daemonWireSurface")) {
    const held = DAEMON_SCHEMAS.filter((name) => new RegExp(`\\b${name}\\b`).test(text))
    const value = (name: string) => (name === "REQUEST_ARGUMENTS" ? `${name}: Object.fromEntries(${name})` : name === "DAEMON_OPS" ? `${name}: Object.keys(${name}).sort()` : name)
    text += `\nexport function daemonWireSurface() { return { ${held.map(value).join(", ")} } }\n`
    writeFileSync(wire, text)
  }
  const terminal = join(tree, "packages/host/src/terminals/protocol.ts")
  if (!existsSync(terminal)) return
  let source = readFileSync(terminal, "utf8")
  if (!source.includes("terminalWireSurface") && source.includes("requestFrameSchema")) {
    source += "\nexport function terminalWireSurface() { return { requests: requestFrameSchema, responses: responseSchema, events: daemonEventSchema } }\n"
    writeFileSync(terminal, source)
  }
}

async function dump(tree: string): Promise<void> {
  process.stdout.write(JSON.stringify(await liveSurfaces(tree)))
}

function measure(commit: string, scratch: string): Measured {
  const tree = join(scratch, commit)
  mkdirSync(tree, { recursive: true })
  const present = PATHS.filter((path) => spawnSync("git", ["-C", repository, "cat-file", "-e", `${commit}:${path}`]).status === 0)
  execFileSync("sh", ["-c", `git -C "$0" archive "$1" ${present.map((path) => `'${path}'`).join(" ")} | tar -x -C "$2"`, repository, commit, tree])
  symlinkSync(join(repository, "node_modules"), join(tree, "node_modules"))
  giveSurfaces(tree)
  const run = spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--dump", tree], { cwd: repository, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
  rmSync(tree, { recursive: true, force: true })
  if (run.status !== 0) return { read: false, why: (run.stderr || run.stdout).trim().split("\n").slice(-3).join(" / ") }
  return { read: true, dump: DumpSchema.parse(JSON.parse(run.stdout)) }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args[0] === "--dump") return dump(args[1])
  const range = args[0] ?? "HEAD~100..HEAD"
  const commits = execFileSync("git", ["-C", repository, "rev-list", "--first-parent", "--reverse", range], { encoding: "utf8" }).trim().split("\n")
  const base = execFileSync("git", ["-C", repository, "rev-parse", `${commits[0]}^`], { encoding: "utf8" }).trim()
  const scratch = mkdtempSync(join(tmpdir(), "mako-fingerprint-history-"))
  let previous = measure(base, scratch)
  let unbumped = 0
  try {
    for (const commit of commits) {
      const now = measure(commit, scratch)
      const subject = execFileSync("git", ["-C", repository, "log", "-1", "--format=%h %ad %s", "--date=short", commit], { encoding: "utf8" }).trim()
      if (!now.read || !previous.read) {
        if (!now.read) console.log(`?  ${subject}\n     couldn't read: ${now.why}`)
        previous = now
        continue
      }
      for (const name of SURFACE_NAMES) {
        const before = previous.dump[name]
        const after = now.dump[name]
        const moved = versionsMoved(before.versions, after.versions)
        if (before.sha256 === after.sha256 && moved === "same") continue
        const { added, changed, removed } = keyChanges(before.keys, after.keys)
        // A key only new needs recording; one changed or gone, under the same version, is what the check refuses.
        const verdict = before.sha256 === after.sha256 ? "version only" : moved === "up" ? "bumped" : changed.length || removed.length ? "UNBUMPED" : "added"
        if (verdict === "UNBUMPED") unbumped++
        const named = (label: string, keys: string[]) => keys.length ? ` ${label} ${keys.slice(0, 5).join(", ")}${keys.length > 5 ? ` and ${keys.length - 5} more` : ""};` : ""
        console.log(`${verdict === "UNBUMPED" ? "!" : " "}  ${subject}\n     ${name} ${JSON.stringify(after.versions)}: ${verdict};${named("changed", changed)}${named("gone", removed)}${named("new", added)}`)
      }
      previous = now
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  console.log(`${commits.length} commits, ${unbumped} surfaces whose keys changed or went under an unchanged version`)
}

await main()
