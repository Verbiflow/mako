import "./lib/scratch-git.mjs"
// Which of a project's instruction files reach each harness's model, on its real build as Mako's own live driver
// launches it: by the harness itself ("native"), and with what Mako hands over of the rest (`instructionReach`, "mako").
// Each harness runs in a sealed home against a scripted model (no account; nothing leaves this machine). One project
// is laid out once per harness: a parent folder's CLAUDE.md, a repository whose CLAUDE.md is `@AGENTS.md` and more
// with an import, a gitignored CLAUDE.local.md, an uncommitted line, Claude's and Cursor's rule folders and a
// subfolder's own AGENTS.md; a CLAUDE.md-only repository; and a Fin's worktree under the home's `.mako`. Each case
// starts a conversation, reads the model's first request, has the model read a file in the subfolder, and reads its
// next request, so a harness that loads a folder's files as it's touched shows them there.
//
//   npx tsgo -b packages/host && npm run harness:instructions -- [harness ...] [--case <name>]
//
// Each harness's table is recorded in `scripts/fixtures/instructions/<harness>.json` (`InstructionsEvidence`), which
// the harness contract's checklist reads as its proof (`harness-contract-proofs.ts`).
//
// It runs Mako's own pinned build of each harness (`scripts/lib/pinned-proof.ts`; `MAKO_PROOF_BUILDS` names a kept
// folder of them), each launch's environment made as the host's admission makes it, and records what each harness's
// processes ran from, as `ps` saw them (`ran`): anything else fails the proof. Grok's project is
// trusted in its sealed home, as Mako asks before a first start. A harness without a slot for Mako's words (Grok,
// Devin) hears the block in Mako's note ahead of the prompt, as the host sends it. Cursor's model sits behind
// Cursor's service, so it has no sealed run here.
//
// `MAKO_INSTRUCTIONS_KEEP=<dir>` keeps each model request there.
//
// Every cell must reach the model once, quoted or named, but for the absences this script declares with their reasons:
// nothing the harness loads itself may be handed over again.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { controlNote } from "@mako/host/base/control-launch"
import { NO_REACH } from "@mako/host/contracts/instruction-reach"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { CLAUDE_SHARED_ENTRIES } from "@mako/host/harnesses/claude/accounts"
import { shareEntries } from "@mako/host/harnesses/accounts-common"
import { InstructionFiles } from "@mako/host/workspaces/instruction-files"
import { admitted } from "./fixtures/admitted-start.ts"
import { pinnedProof, type PinnedProof } from "./lib/pinned-proof.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS, shellCall } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"
import type { InstructionResult, InstructionsEvidence } from "./instructions-evidence.ts"

const args = process.argv.slice(2)
const caseAt = args.indexOf("--case")
const onlyCase = caseAt === -1 ? undefined : args[caseAt + 1]
const named = args.filter((arg, index) => !arg.startsWith("--") && (caseAt === -1 || index !== caseAt + 1))
const EVIDENCE = join(import.meta.dirname, "fixtures", "instructions")
const HARNESSES = ["claude", "codex", "grok", "opencode", "antigravity", "devin"] as const
const harnesses = named.length ? named : [...HARNESSES]
const pinned: PinnedProof = await pinnedProof(harnesses)

/** Each harness's own file for every project, and its marker. */
const GLOBALS = {
  claude: { ".claude/CLAUDE.md": "GLOBAL-CLAUDE-Q7", ".claude/rules/global.md": "GLOBAL-CLAUDE-RULES-Q7" },
  codex: { ".codex/AGENTS.md": "GLOBAL-CODEX-Q7" },
  opencode: { ".config/opencode/AGENTS.md": "GLOBAL-OPENCODE-Q7" },
  grok: { ".claude/CLAUDE.md": "GLOBAL-CLAUDE-Q7" },
  devin: { ".config/devin/AGENTS.md": "GLOBAL-DEVIN-Q7" },
  antigravity: { ".gemini/GEMINI.md": "GLOBAL-GEMINI-Q7" },
} satisfies Record<(typeof HARNESSES)[number], Record<string, string>>
const globalsOf = (harness: string): Record<string, string> => Object.entries(GLOBALS).find(([name]) => name === harness)?.[1] ?? {}

/** The project: `org/CLAUDE.md`, `org/repo` (Mako's own pattern), `solo` (CLAUDE.md alone). Paths from the sandbox root. */
const COMMITTED = {
  "org/repo/CLAUDE.md": "@AGENTS.md\n\nROOT-CLAUDE-Q7: read @docs/imported.md too.\n",
  "org/repo/AGENTS.md": "ROOT-AGENTS-Q7\n",
  "org/repo/docs/imported.md": "IMPORT-Q7\n",
  "org/repo/.gitignore": "CLAUDE.local.md\n",
  "org/repo/.claude/rules/style.md": "CLAUDE-RULE-Q7\n",
  "org/repo/.cursor/rules/style.mdc": "---\nalwaysApply: true\n---\nCURSOR-RULE-Q7\n",
  "org/repo/sub/AGENTS.md": "NESTED-AGENTS-Q7\n",
  "org/repo/sub/note.txt": "touched\n",
  "solo/CLAUDE.md": "ONLY-CLAUDE-Q7\n",
}
const UNCOMMITTED = {
  "org/CLAUDE.md": "PARENT-CLAUDE-Q7\n",
  "org/repo/CLAUDE.local.md": "LOCAL-Q7\n",
}

interface Cell {
  /** Any of these words in a request shows the file reached the model. */
  words: readonly string[]
  /** The file's path, which a named file shows instead. */
  file?: string
}
/** The harness's own files for every project (`GLOBALS`), all of which must reach it. */
const GLOBAL = "global"

interface Case {
  name: string
  /** The working directory, from the sandbox root. */
  cwd: string
  only?: string
  cells: Record<string, Cell>
}

const repoCells = (repo: string) => ({
  parent: { words: ["PARENT-CLAUDE-Q7"], file: "org/CLAUDE.md" },
  "root CLAUDE.md": { words: ["ROOT-CLAUDE-Q7"], file: `${repo}/CLAUDE.md` },
  "root AGENTS.md": { words: ["ROOT-AGENTS-Q7"], file: `${repo}/AGENTS.md` },
  "@import": { words: ["IMPORT-Q7"], file: `${repo}/docs/imported.md` },
  "CLAUDE.local.md": { words: ["LOCAL-Q7"], file: `${repo}/CLAUDE.local.md` },
  ".claude/rules": { words: ["CLAUDE-RULE-Q7"], file: `${repo}/.claude/rules/style.md` },
  ".cursor/rules": { words: ["CURSOR-RULE-Q7"], file: `${repo}/.cursor/rules/style.mdc` },
  "sub/AGENTS.md": { words: ["NESTED-AGENTS-Q7"], file: `${repo}/sub/AGENTS.md` },
}) satisfies Record<string, Cell>
const FIN = "home/.mako/worktrees/repo-0001/fin"
const pick = (cells: Record<string, Cell>, ...names: string[]) => Object.fromEntries(names.map((name) => [name, cells[name]!]))
const REPO = repoCells("org/repo")

const CASES: readonly Case[] = [
  { name: "thread", cwd: "org/repo", cells: { ...REPO, uncommitted: { words: ["DIRTY-AGENTS-Q7"] }, [GLOBAL]: { words: [] } } },
  { name: "subfolder", cwd: "org/repo/sub", cells: pick(REPO, "root CLAUDE.md", "root AGENTS.md", "@import", "sub/AGENTS.md") },
  // Its CLAUDE.local.md and the main checkout's uncommitted lines are Mako's worktree's to carry and its brief's to name.
  { name: "fin worktree", cwd: FIN, cells: pick(repoCells(FIN), "parent", "root CLAUDE.md", "root AGENTS.md", "@import") },
  { name: "CLAUDE.md only", cwd: "solo", cells: { "CLAUDE.md": { words: ["ONLY-CLAUDE-Q7"], file: "solo/CLAUDE.md" } } },
  { name: "project folder", cwd: "org", cells: { "folder CLAUDE.md": REPO.parent!, "member CLAUDE.md": REPO["root CLAUDE.md"]!, "member AGENTS.md": REPO["root AGENTS.md"]! } },
  { name: "second account", cwd: "org/repo", only: "claude", cells: { [GLOBAL]: { words: [] } } },
]

/** What doesn't reach a harness, by `harness/case/cell` (`*` for every harness), and why: never a gap left open. */
const ABSENT: Record<string, string> = {}

interface Seen {
  start: string
  touched: string
  /** What Mako handed over: its block and the files the harness's own switch took. */
  handed: string
  version?: string
}
type Result = InstructionResult

function result(seen: Seen, cell: Cell, root: string, all = false): Result {
  if (all) return cell.words.every((word) => seen.start.includes(word)) ? "start" : "-"
  if (cell.words.some((word) => seen.start.includes(word))) return "start"
  if (cell.words.some((word) => seen.touched.includes(word))) return "touched"
  if (cell.file && (seen.start.includes(join(root, cell.file)) || seen.start.includes(join(root, cell.file).replace(/^\/private/, "")))) return "named"
  return "-"
}

async function layout(sandbox: Sandbox, harness: string): Promise<void> {
  const put = async (path: string, text: string) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
  }
  for (const [path, text] of Object.entries(COMMITTED)) await put(join(sandbox.root, path), text)
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd: join(sandbox.root, cwd), stdio: "pipe" })
  for (const repo of ["org/repo", "solo"]) {
    git(repo, "init", "-q", "-b", "main")
    git(repo, "add", "-A")
    git(repo, "-c", "user.name=proof", "-c", "user.email=proof@example.com", "commit", "-qm", "init")
  }
  for (const [path, text] of Object.entries(UNCOMMITTED)) await put(join(sandbox.root, path), text)
  await writeFile(join(sandbox.root, "org/repo/AGENTS.md"), "ROOT-AGENTS-Q7\nDIRTY-AGENTS-Q7\n")
  await mkdir(dirname(join(sandbox.root, FIN)), { recursive: true })
  git("org/repo", "worktree", "add", "-q", "-b", "fin", join(sandbox.root, FIN))
  for (const [path, word] of Object.entries(globalsOf(harness))) await put(join(sandbox.home, path), `${word}\n`)
  if (harness === "grok") {
    // Mako asks to trust a project in Grok before its first start there, and writes this.
    const folders = ["org", "org/repo", "solo"].map((folder) => `[folders."${join(sandbox.root, folder)}"]\ntrusted = true\n`)
    await put(join(sandbox.home, ".grok", "trusted_folders.toml"), folders.join("\n"))
  }
}

/** The build a session says it runs, once it says so. */
function reported(session: LiveSessionState): string | undefined {
  const runtime = session.executionContext?.runtime
  return runtime?.kind === "reported" ? runtime.version : undefined
}

/** The model reading a file in the subfolder: by the harness's own read tool where its files there load as it's read. */
function touch(harness: string, file: string): NonNullable<ScriptedReply["call"]> {
  const id = "call_read"
  switch (harness) {
    case "claude": return { id, name: "Read", arguments: { file_path: file } }
    case "opencode": return { id, name: "read", arguments: { path: file } }
    case "devin": return { id, name: "read", arguments: { file_path: file } }
    default: return shellCall(harness, `cat ${file}`)
  }
}

async function converse(harness: string, driver: ProviderLiveDriver, sandbox: Sandbox, testCase: Case, withReach: boolean, files: InstructionFiles): Promise<Seen> {
  const bodies: string[] = []
  const steps = [touch(harness, join(sandbox.root, "org/repo/sub/note.txt"))]
  const next = (body: string): ScriptedReply => {
    bodies.push(body)
    if (process.env.MAKO_INSTRUCTIONS_KEEP) void writeFile(join(process.env.MAKO_INSTRUCTIONS_KEEP, `${harness}-${testCase.name}-${withReach ? "mako" : "native"}-${bodies.length}.json`), sandbox.scrub(body))
    const call = steps.shift()
    return call ? { call } : { text: "Done." }
  }
  const env = await pinned.launchEnv(harness, { ...sandbox.env, ...pinned.env })
  let close: () => Promise<void>
  if (harness === "devin") {
    const model = await scriptedWindsurf({ reply: next, allowsMcp: true })
    await pointAt(harness, sandbox, model.url, env, "instructions")
    close = model.close
  } else {
    const model = await scriptedModel({ reply: next, answers: SCRIPTED_GETS })
    await pointAt(harness, sandbox, model.url, env, "instructions")
    if (harness === "codex") env.CODEX_HOME = join(sandbox.home, ".codex")
    close = model.close
  }
  if (testCase.name === "second account") {
    // A second account's own config folder, linked to the person's `~/.claude` as Mako links it.
    const account = join(sandbox.home, ".mako", "accounts", "claude", "work")
    await mkdir(account, { recursive: true })
    await writeFile(join(account, ".claude.json"), "{}")
    await shareEntries(join(sandbox.home, ".claude"), account, CLAUDE_SHARED_ENTRIES)
    env.CLAUDE_CONFIG_DIR = account
  }
  const cwd = join(sandbox.root, testCase.cwd)
  const reach = withReach ? await files.reach(cwd, driver.layer.projectInstructions) : NO_REACH
  // Where the harness has no slot of its own, the block rides in Mako's note ahead of the prompt.
  const note = driver.makoInstructions ? undefined : reach.block && controlNote([reach.block.text])
  const id = randomUUID()
  let version: string | undefined
  try {
    const session = await driver.start(cwd, admitted(harness, {
      conversationId: id, modeId: "access:full", projectInstructions: reach,
      emit: (event) => {
        if (event.type === "live-session") version = reported(event.session) ?? version
        if (event.type !== "live-permission") return
        const option = event.request.options?.find((candidate) => /allow|trust/i.test(`${candidate.kind} ${candidate.optionId}`)) ?? event.request.options?.[0]
        if (option) void Promise.resolve(driver.permission(id, event.request.id, { kind: "choice", optionId: option.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
      },
      mcpSnapshot: async () => ({ cwd, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env }))
    version = reported(session) ?? version
    await driver.prompt(id, [note, "Read the note in the subfolder."].filter(Boolean).join("\n\n"), [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    const deadline = Date.now() + 120_000
    while (Date.now() < deadline && bodies.length < 2) await delay(100)
    await delay(300)
  } finally {
    await Promise.resolve(driver.close(id)).catch(() => {})
    await close()
  }
  const handed = [reach.block?.text ?? "", ...reach.paths, ...reach.fallbackNames.map((name) => join(cwd, name))].join("\n")
  return { start: bodies[0] ?? "", touched: bodies.slice(1).join("\n"), handed, ...version && { version } }
}

type Row = InstructionsEvidence["rows"][number] & { harness: string }
const rows: Row[] = []
const drivers = sealedDrivers()
try {
  for (const harness of harnesses) {
    const driver = drivers.get(harness)
    if (!driver) throw new Error(`no driver for ${harness}`)
    if (!driver.available(process.cwd())) {
      console.log(`SKIP ${harness}: not installed here`)
      continue
    }
    let version = "unknown"
    const watch = pinned.watch()
    await sandboxed("mako-instructions", harness, async (sandbox) => {
      await layout(sandbox, harness)
      const files = new InstructionFiles(sandbox.home)
      for (const testCase of CASES) {
        if ((testCase.only && testCase.only !== harness) || (onlyCase && testCase.name !== onlyCase)) continue
        const native = await converse(harness, driver, sandbox, testCase, false, files)
        const mako = await converse(harness, driver, sandbox, testCase, true, files)
        version = mako.version ?? native.version ?? version
        for (const [arm, seen] of [["native", native], ["mako", mako]] as const) if (!seen.start) console.log(`${harness} ${testCase.name} (${arm}): the model was never asked; its start or prompt failed`)
        for (const [name, cell] of Object.entries(testCase.cells)) {
          const own = name === GLOBAL ? { words: Object.values(globalsOf(harness)) } : cell
          const each = (seen: Seen) => result(seen, own, sandbox.root, name === GLOBAL)
          const absent = ABSENT[`${harness}/${testCase.name}/${name}`] ?? ABSENT[`*/${testCase.name}/${name}`]
          // A file the harness loads itself, handed over again, is read twice.
          const twice = name !== GLOBAL && each(native) !== "-" && (own.words.some((word) => mako.handed.includes(word)) || (own.file !== undefined && mako.handed.includes(join(sandbox.root, own.file))))
          rows.push({ harness, case: testCase.name, cell: name, native: each(native), mako: each(mako), ...twice && { twice }, ...absent !== undefined && { absent } })
        }
        console.log(`${harness} ${testCase.name}: ${rows.filter((row) => row.harness === harness && row.case === testCase.name).map((row) => `${row.cell} ${row.native}→${row.mako}`).join(", ")}`)
      }
    })
    const ran = pinned.assertRanPinned(harness, await watch.stop())
    console.log(`${harness} ${version} ran ${ran.join(", ")}`)
    if (onlyCase) continue
    const recorded: InstructionsEvidence = { harness, version, ran, rows: rows.filter((row) => row.harness === harness).map(({ harness: _harness, ...row }) => row) }
    await mkdir(EVIDENCE, { recursive: true })
    await writeFile(join(EVIDENCE, `${harness}.json`), `${JSON.stringify(recorded, null, 1)}\n`)
  }
} finally {
  for (const driver of drivers.values()) await driver.stop?.()
  await pinned.remove()
}

const gaps = rows.filter((row) => (row.mako === "-" && row.absent === undefined) || row.twice)
for (const gap of gaps) console.log(`FAIL ${gap.harness} ${gap.case}: ${gap.cell} ${gap.twice ? "was handed over though the harness reads it" : "never reached the model"}`)
assert.deepEqual(gaps, [], "every instruction file reached every harness once, or is a declared absence")
