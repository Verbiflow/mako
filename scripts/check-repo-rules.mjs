#!/usr/bin/env node
/**
 * The rules from AGENTS.md that a script can hold, so they don't have to be read to be kept. Each counts what breaks it
 * per file against `scripts/repo-rules-baseline.json`, which can only shrink: a file past its count fails, and so does
 * a file under it, until the baseline is lowered (`--write`, which never raises a count). A rule's message says what to
 * do instead.
 *
 * AGENTS.md itself is held to `AGENTS_MD_MAX_BYTES`. Every Claude Code session in the repository reads it whole
 * (`CLAUDE.md` imports it) and Codex reads only its first 32 KiB; it reached 735 KB of design notes and incident history
 * by December 2026, and a blinded eval found agents did no worse with a short file. An area's design goes in
 * `docs/<area>.md`.
 *
 *   node scripts/check-repo-rules.mjs            check
 *   node scripts/check-repo-rules.mjs --write    lower the baseline to what's left
 *   node scripts/check-repo-rules.mjs --test     also show each rule flags and passes what it means to
 */
import { execFileSync } from "node:child_process"
import { readFileSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const BASELINE = join(root, "scripts", "repo-rules-baseline.json")

/** AGENTS.md's cap: the rules that hold everywhere and where the docs are, read by every session. */
export const AGENTS_MD_MAX_BYTES = 10_000

const PROVIDER_IDS = ["claude", "codex", "cursor", "grok", "devin", "opencode", "antigravity"]
const SOURCE = /\.(ts|tsx|mts|mjs|js)$/
const TEST = /(^|\/)(test|tests|__tests__)\/|\.test\.[cm]?[jt]sx?$/
/** Code that ships: the renderer, Electron's side and the packages' sources, not tests, scripts or the dev fixtures. */
const shipped = (path) => SOURCE.test(path) && /^(src|electron|packages\/[^/]+\/src)\//.test(path) && !TEST.test(path) && !path.startsWith("src/dev/")
/** A harness's own folder, where its wire syntax and paths belong. */
const harnessFolder = (path) => /^packages\/(host\/src\/harnesses\/[^/]+\/|sessions\/src\/harnesses\/)/.test(path)

/**
 * The host's walks, measures and reads of folders Mako doesn't own (checkouts, scratch, caches, artifacts, the person's
 * home), which read through `base/physical-files.ts`: Electron's `node:fs` opens every `.asar` they meet and keeps it open.
 */
const DISK_READERS = new Set([
  "packages/host/src/base/checkout-since.ts",
  "packages/host/src/control/device-transfer.ts",
  "packages/host/src/conversations/cloud-checkpoints.ts",
  "packages/host/src/conversations/worktree-snapshot.ts",
  "packages/host/src/media/artifact-files.ts",
  "packages/host/src/media/machine-artifacts.ts",
  "packages/host/src/media/run-artifacts.ts",
  "packages/host/src/usage/storage-measure-worker.ts",
  "packages/host/src/usage/storage.ts",
  "packages/host/src/workspaces/app-data-retention.ts",
  "packages/host/src/workspaces/build-caches.ts",
  "packages/host/src/workspaces/checkout-borrowing.ts",
  "packages/host/src/workspaces/cloud-carry-read.ts",
  "packages/host/src/workspaces/cold-removal.ts",
  "packages/host/src/workspaces/cold-worktree-checkpoint.ts",
  "packages/host/src/workspaces/file-index.ts",
  "packages/host/src/workspaces/move-carry.ts",
  "packages/host/src/workspaces/move-checkpoint.ts",
  "packages/host/src/workspaces/project-folders.ts",
  "packages/host/src/workspaces/thread-scratch.ts",
  "packages/host/src/workspaces/tree-poll.ts",
  "packages/host/src/workspaces/tree-walk-worker.ts",
  "packages/host/src/workspaces/tree-watcher.ts",
  "packages/host/src/workspaces/worktree-carry.ts",
  "packages/host/src/workspaces/worktree-reattach.ts",
  "packages/host/src/workspaces/worktree-retention.ts",
])

export const RULES = [
  {
    id: "no-provider-id-branches",
    files: (path) => shipped(path) && !harnessFolder(path),
    pattern: new RegExp(`(?:[!=]==?\\s*|\\bcase\\s+)["'](?:${PROVIDER_IDS.join("|")})["']`, "g"),
    message: "Shared code doesn't branch on a provider's id: no harness gets a privileged path. Declare the capability in the harness contract (HARNESS_CONTRACT, harnesses/harness-contract.ts) and the harness's definition, and read it from there; provider-specific code goes in the harness's own folder.",
  },
  {
    id: "git-only-through-mako-git",
    files: (path) => shipped(path) && !path.startsWith("packages/git/"),
    pattern: /\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync|execa)\(\s*["'`]git["'`\s]/g,
    message: "Every Git process goes through @mako/git: its Git class is the one spawner (timeouts, byte caps, stripped repository variables). Add the operation to packages/git and call it through the host's Git.",
  },
  {
    id: "no-app-path-as-cwd",
    files: shipped,
    pattern: /\bcwd\s*:\s*app\.getAppPath\(\)/g,
    message: "app.getAppPath() is an app.asar file in a packaged app, not a folder: never a subprocess's cwd. Keep the real process cwd.",
  },
  {
    id: "no-hosted-imports",
    // This file spells the pattern out in its own test.
    files: (path) => SOURCE.test(path) && path !== "scripts/check-repo-rules.mjs",
    pattern: /(?:from\s+|import\(\s*|require\(\s*)["'][^"']*mako-backend[^"']*["']/g,
    message: "Nothing here imports from the hosted service's repository (../mako-backend), even behind a flag: it consumes this one's packages, and reaches clients only over the network through the open protocol packages.",
  },
  {
    id: "no-pi-provider",
    files: shipped,
    pattern: /["']mako:pi[:"'-]|\bPi(?:Provider|Bridge|Runtime|Session|Harness)\b|\b(?:provider|harness)\s*(?:===?|:)\s*["']pi["']/g,
    message: "Mako has no embedded runtime: never expose Pi as a provider, bridge, IPC namespace, message type, UI label or native path.",
  },
  {
    id: "walks-read-the-disk",
    files: (path) => DISK_READERS.has(path),
    pattern: /^import\s+(?!type\b)[^\n]*\bfrom\s+["']node:fs(?:\/promises)?["']/g,
    message: "This module walks or measures folders Mako doesn't own: read them through disk or diskFiles (base/physical-files.ts). Under Electron's Node, node:fs opens every .asar a read meets and keeps it open, so the host held checkouts in use itself.",
  },
]

export function trackedFiles(at = root) {
  return execFileSync("git", ["ls-files", "-z"], { cwd: at, encoding: "utf8", maxBuffer: 64 << 20 }).split("\0").filter(Boolean)
}

/** Each rule's count per file, and every hit with its line. */
export function scan(files, read, rules = RULES) {
  const counts = {}
  const hits = []
  for (const rule of rules) {
    counts[rule.id] = {}
    for (const path of files) {
      if (!rule.files(path)) continue
      const text = read(path)
      if (text === undefined) continue
      let count = 0
      text.split("\n").forEach((line, index) => {
        for (const match of line.matchAll(rule.pattern)) {
          count++
          hits.push({ rule: rule.id, path, line: index + 1, match: match[0] })
        }
      })
      if (count) counts[rule.id][path] = count
    }
  }
  return { counts, hits }
}

/** What differs from the baseline: a file past its count (`new`), or under it (`stale`, the baseline to lower). */
export function compare(counts, baseline, rules = RULES) {
  const problems = []
  for (const rule of rules) {
    const now = counts[rule.id] ?? {}
    const allowed = baseline[rule.id] ?? {}
    for (const [path, count] of Object.entries(now)) {
      if (count > (allowed[path] ?? 0)) problems.push({ kind: "new", rule: rule.id, path, text: `${path}: ${count - (allowed[path] ?? 0)} new ${rule.id}. ${rule.message}` })
    }
    for (const [path, count] of Object.entries(allowed)) {
      if ((now[path] ?? 0) < count) problems.push({ kind: "stale", rule: rule.id, path, text: `${path}: ${rule.id} is down to ${now[path] ?? 0} from ${count}; run node scripts/check-repo-rules.mjs --write to lower the baseline.` })
    }
  }
  return problems
}

/** The baseline lowered to what's left, never raised. */
export function lowered(counts, baseline, rules = RULES) {
  const next = {}
  for (const rule of rules) {
    const kept = Object.entries(baseline[rule.id] ?? {}).map(([path, count]) => [path, Math.min(count, counts[rule.id]?.[path] ?? 0)]).filter(([, count]) => count > 0)
    if (kept.length) next[rule.id] = Object.fromEntries(kept.sort(([a], [b]) => a.localeCompare(b)))
  }
  return next
}

function selfTest() {
  const assert = (ok, what) => {
    if (!ok) throw new Error(`check-repo-rules --test: ${what}`)
  }
  const files = {
    "src/state/model.ts": `if (harness === "claude") start()\nswitch (id) { case "codex": break }`,
    "packages/host/src/harnesses/claude/launch.ts": `if (model === "claude") start()`,
    "scripts/test-x.ts": `if (harness === "codex") ok()`,
    "packages/host/src/workspaces/run.ts": `execFileSync("git", ["status"])\nconst launch = { cwd: app.getAppPath() }`,
    "packages/git/src/git.ts": `spawn("git", args)`,
    "src/lib/hosted.ts": `import { plan } from "../../mako-backend/plans"`,
    "electron/channels.ts": `const channel = "mako:pi-prompt"\nif (provider === "pi") legacy()`,
    "src/state/clean.ts": `const label = harnessLabel(harness)\nconst api = "mako:pick-folder"`,
    "packages/host/src/workspaces/tree-walk-worker.ts": `import { lstat } from "node:fs/promises"\nimport type { Stats } from "node:fs"\nimport { disk } from "../base/physical-files.js"`,
  }
  const { counts } = scan(Object.keys(files), (path) => files[path])
  assert(counts["no-provider-id-branches"]["src/state/model.ts"] === 2, "a shared file's comparison and case label are flagged")
  assert(!counts["no-provider-id-branches"]["packages/host/src/harnesses/claude/launch.ts"], "a harness's own folder may name its id")
  assert(!counts["no-provider-id-branches"]["scripts/test-x.ts"], "scripts and tests may")
  assert(counts["git-only-through-mako-git"]["packages/host/src/workspaces/run.ts"] === 1, "git spawned outside @mako/git is flagged")
  assert(!counts["git-only-through-mako-git"]["packages/git/src/git.ts"], "@mako/git spawns it")
  assert(counts["no-app-path-as-cwd"]["packages/host/src/workspaces/run.ts"] === 1, "app.getAppPath() as a cwd is flagged")
  assert(counts["no-hosted-imports"]["src/lib/hosted.ts"] === 1, "an import from mako-backend is flagged")
  assert(counts["no-pi-provider"]["electron/channels.ts"] === 2, "a Pi channel and a Pi provider id are flagged")
  assert(Object.values(counts).every((byFile) => !byFile["src/state/clean.ts"]), "clean code passes, mako:pick-folder included")
  assert(counts["walks-read-the-disk"]["packages/host/src/workspaces/tree-walk-worker.ts"] === 1, "a walker's node:fs import is flagged; its type import isn't")
  const problems = compare({ "no-provider-id-branches": { "a.ts": 2, "b.ts": 1 } }, { "no-provider-id-branches": { "a.ts": 1, "b.ts": 3 } }, [RULES[0]])
  assert(problems.some((problem) => problem.kind === "new" && problem.path === "a.ts"), "a file past its baseline fails")
  assert(problems.some((problem) => problem.kind === "stale" && problem.path === "b.ts"), "a file under its baseline asks for it lowered")
  const next = lowered({ "no-provider-id-branches": { "a.ts": 5, "b.ts": 1 } }, { "no-provider-id-branches": { "a.ts": 1, "b.ts": 3, "c.ts": 2 } }, [RULES[0]])
  assert(JSON.stringify(next) === JSON.stringify({ "no-provider-id-branches": { "a.ts": 1, "b.ts": 1 } }), "--write lowers, drops what's gone, and never raises")
  console.log("check-repo-rules --test: each rule flags what it means to, the baseline fails both ways, and --write only lowers")
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes("--test")) selfTest()
  const failures = []
  const agentsBytes = statSync(join(root, "AGENTS.md")).size
  if (agentsBytes > AGENTS_MD_MAX_BYTES) {
    failures.push(`AGENTS.md is ${agentsBytes} bytes, past its ${AGENTS_MD_MAX_BYTES}: it holds only the rules that hold everywhere and where the docs are, read whole by every session. Put an area's design and history in docs/<area>.md and link it from AGENTS.md's list if it's new.`)
  }
  const read = (path) => {
    try {
      return readFileSync(join(root, path), "utf8")
    } catch {
      return undefined
    }
  }
  const { counts } = scan(trackedFiles(), read)
  const baseline = JSON.parse(readFileSync(BASELINE, "utf8"))
  if (process.argv.includes("--write")) {
    writeFileSync(BASELINE, `${JSON.stringify(lowered(counts, baseline), null, 2)}\n`)
    console.log("check-repo-rules: baseline lowered to what's left")
  } else {
    failures.push(...compare(counts, baseline).map((problem) => problem.text))
  }
  if (failures.length) {
    console.error(`check-repo-rules: ${failures.length} problem(s)\n${failures.map((text) => `  ${text}`).join("\n")}`)
    process.exit(1)
  }
  const kept = Object.values(baseline).reduce((sum, byFile) => sum + Object.values(byFile).reduce((a, b) => a + b, 0), 0)
  console.log(`check-repo-rules: ${RULES.length} rules hold (${kept} old exception(s) in the baseline), AGENTS.md ${agentsBytes} of ${AGENTS_MD_MAX_BYTES} bytes`)
}
