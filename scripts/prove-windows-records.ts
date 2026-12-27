import "./lib/scratch-git.mjs"
// Whether each harness goes on, outside Windows, with a session recorded in a Windows folder: what `resume.elsewhere`'s
// `fromWindows` names. The real harness, through Mako's own live driver, in a sealed home against the scripted model
// (no account; nothing leaves this machine). One process records a session in a folder, with a file read there; its
// store is then respelled as Windows writes it (`C:\Users\ana\…`), its folder removed; another process resumes it in a
// new folder, as a machine that took the Thread does. The model must hear both sides of the first turn, be told the
// new folder, and have its command run there. The line also says how often a request still names the Windows folder:
// what the first turn said and did, but for a harness whose kept context Mako rewrites (`REWRITTEN`), which must name it
// nowhere.
//
// Respelled, not recorded on Windows: what a harness writes there beyond its paths isn't seen here.
// Cursor's model has no stand-in: `test-cursor-relocate.ts` files an agent of its store saved under a Windows folder.
//
// It runs the built host, so build that first (`npx tsgo -b packages/host`).
//
//   MAKO_HARNESS_BUILDS=<Mako's own copies> npx tsx --tsconfig tsconfig.app.json scripts/prove-windows-records.ts [<harness>...]
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { z } from "zod"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

const WINDOWS = "C:\\Users\\ana\\Größe 1\\app"
const WORD = "CODEWORD-HERON", ANSWER = "ANSWERWORD-AMBER"
const HARNESSES = ["claude", "codex", "opencode", "grok", "devin", "antigravity"]
/** Each whose model reads its kept context again with every path in the new folder (`movedFolder`). */
const REWRITTEN = new Set(["grok"])
/** The mode each runs its command in without asking (`probe-steer-semantics.ts`). */
const MODES = new Map([["claude", "bypassPermissions"], ["codex", "access:full"], ["grok", "access:full"], ["devin", "bypass"]])

type Call = NonNullable<ScriptedReply["call"]>
function shellCall(harness: string, command: string, heard: string): Call {
  const id = `call_${randomUUID().slice(0, 8)}`
  switch (harness) {
    case "claude": return { id, name: "Bash", arguments: { command, description: "Run it" } }
    case "codex": return /"name"\s*:\s*"exec_command"/.test(heard) || !/"name"\s*:\s*"exec"/.test(heard)
      ? { id, name: "exec_command", arguments: { cmd: command } }
      : { id, name: "exec", input: `text(JSON.stringify(await tools.exec_command(${JSON.stringify({ cmd: command })})))` }
    case "grok": return { id, name: "run_terminal_command", arguments: { command, description: "Run it" } }
    case "devin": return { id, name: "exec", arguments: { command } }
    case "antigravity": return { id, name: "run_command", arguments: { CommandLine: command, WaitMsBeforeAsync: 5000, toolSummary: "Run it" } }
    default: return { id, name: "shell", arguments: { command } }
  }
}

const Text = z.string()
const Opened = z.object({ nativeId: z.string(), nativePath: z.string() })
/** What a step's process is handed: its sandbox, and the session it resumes. */
const Given = z.object({ sandbox: z.object({ root: z.string(), home: z.string(), project: z.string(), env: z.record(z.string(), z.string()) }), opened: Opened.optional() })
const Resumed = Opened.extend({ heard: z.array(z.string()), stop: z.string().optional(), error: z.string().optional() })

/** One turn in `cwd` through Mako's driver, its command run and answered; what the model heard, each request in turn. */
async function turn(harness: string, sandbox: Sandbox, cwd: string, ask: { prompt: string; command: string; answer: string; resume?: z.infer<typeof Opened> }): Promise<z.infer<typeof Resumed>> {
  const heard: string[] = []
  const reply = (request: string): ScriptedReply => {
    if (!request.includes(ask.prompt)) return { text: "Title" }
    heard.push(request)
    return heard.length === 1 ? { text: "Looking.", call: shellCall(harness, ask.command, request) } : { text: ask.answer }
  }
  const model = harness === "devin" ? await scriptedWindsurf({ reply }) : await scriptedModel({ reply, answers: SCRIPTED_GETS })
  // Mako's own copy of each, as a host runs it (`docs/pinned-harness-builds.md`).
  const env = { ...sandbox.env, ...process.env.MAKO_HARNESS_BUILDS && { MAKO_HARNESS_BUILDS: process.env.MAKO_HARNESS_BUILDS } }
  await pointAt(harness, sandbox, model.url, env, "windows-records")
  if (harness === "claude") Object.assign(env, { CLAUDE_CONFIG_DIR: join(sandbox.home, ".claude"), ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "windows-records" })
  const driver = sealedDrivers().get(harness)!
  const id = randomUUID()
  const events: LiveDriverEvent[] = []
  const session = () => events.findLast((event) => event.type === "live-session")?.session
  const emit = (event: LiveDriverEvent) => {
    events.push(event)
    if (event.type !== "live-permission") return
    const option = event.request.options?.find((each) => /allow/i.test(`${each.kind} ${each.optionId}`))
    if (option) void Promise.resolve(driver.permission(id, event.request.id, { kind: "choice", optionId: option.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
  }
  const modeId = MODES.get(harness)
  try {
    const opened = await driver.start(cwd, admitted(harness, {
      conversationId: id, emit, ...modeId && { modeId }, ...ask.resume && { resume: ask.resume.nativeId, threadPath: ask.resume.nativePath },
      mcpSnapshot: async () => ({ cwd, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env }))
    const from = events.length
    await driver.prompt(id, ask.prompt, [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    const until = Date.now() + 20_000
    const ran = () => events.slice(from).some((event) => event.type === "live-session" && event.session.status === "running")
    while (!(ran() && session()?.status !== "running" && heard.length > 1) && session()?.status !== "failed" && Date.now() < until) await delay(50)
    const last = session()
    return { nativeId: last?.nativeId ?? opened.nativeId ?? "", nativePath: last?.nativePath ?? opened.nativePath ?? "", heard, stop: last?.lastStop, error: last?.error }
  } finally {
    await Promise.resolve(driver.close(id)).catch(() => {})
    await model.close()
  }
}

/** `text` with each path in `folder` as Windows writes it: a link's with `/`, any other's with `\`. */
function respelled(text: string, folder: string, opencode = false): string {
  if (!text.includes(folder)) return text
  // OpenCode keeps a folder with `/` on Windows too: its store reads `C:/…` as absolute, and refuses `C:\\…` (2.6.7).
  if (text === folder && opencode) return WINDOWS.replaceAll("\\", "/")
  if (/^\s*[[{"]/.test(text)) {
    try {
      return JSON.stringify(JSON.parse(text), (_key, value) => { const said = Text.safeParse(value); return said.success ? respelled(said.data, folder) : value })
    } catch { /* text that only looks like JSON */ }
  }
  return text.split(folder).reduce((before, after) => {
    if (before.endsWith("file://")) return `${before}/${encodeURI(WINDOWS.replaceAll("\\", "/"))}${after}`
    const rest = /^[^\s"'`<>)\\]*/.exec(after)![0]
    return before + WINDOWS + rest.replaceAll("/", "\\") + after.slice(rest.length)
  })
}

const varint = (value: number) => { const out: number[] = []; for (; value > 127; value = Math.floor(value / 128)) out.push((value % 128) | 128); return Buffer.from([...out, value]) }
/** A protobuf message (Antigravity's store) with every string in it respelled and each length made right again. */
function respelledMessage(bytes: Buffer, folder: string): Buffer {
  if (!bytes.includes(folder)) return bytes
  const text = bytes.toString("utf8")
  if (Buffer.from(text).equals(bytes) && !/(?![\t\n\r])\p{Cc}/u.test(text)) return Buffer.from(respelled(text, folder))
  const out: Buffer[] = []
  let at = 0
  const read = () => { let value = 0; for (let unit = 1; ; unit *= 128) { const byte = bytes[at++]!; value += (byte & 127) * unit; if (byte < 128) return value } }
  while (at < bytes.length) {
    const start = at
    const type = read() & 7
    if (type === 2) {
      out.push(bytes.subarray(start, at))
      const length = read()
      const inside = respelledMessage(bytes.subarray(at, at + length), folder)
      out.push(varint(inside.length), inside)
      at += length
      continue
    }
    if (type === 0) read()
    else if (type === 1 || type === 5) at += type === 1 ? 8 : 4
    else throw new Error(`a wire type this can't respell: ${type}`)
    out.push(bytes.subarray(start, at))
  }
  return Buffer.concat(out)
}

/** Every record under `home` that names `folder`, as if Windows had written it, its folders' names included; says how a path there is spelled now. */
function respellStore(home: string, folder: string): (path: string) => string {
  const names = [
    [folder.replace(/[^a-zA-Z0-9]/g, "-"), WINDOWS.replace(/[^a-zA-Z0-9]/g, "-")],
    [encodeURIComponent(folder), encodeURIComponent(WINDOWS)],
  ] as const
  const renamed = (path: string) => names.reduce((now, [from, to]) => now.replaceAll(from, to), path)
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name)
      if (entry.isDirectory()) walk(path)
      // A database's log goes into it as it is opened here, and goes away; so may a lock its harness is letting go of.
      else if (entry.isFile() && !/-(wal|shm)$/.test(entry.name) && (statSync(path, { throwIfNoEntry: false })?.size ?? Infinity) < 50_000_000) {
        const bytes = readFileSync(path)
        if (bytes.subarray(0, 15).toString() === "SQLite format 3") respellDatabase(path, folder)
        else if (entry.name.endsWith(".json")) writeFileSync(path, respelled(bytes.toString("utf8"), folder))
        else if (/\.(jsonl|toml)$/.test(entry.name)) writeFileSync(path, bytes.toString("utf8").split("\n").map((line) => respelled(line, folder)).join("\n"))
      }
      if (renamed(entry.name) !== entry.name) renameSync(path, join(at, renamed(entry.name)))
    }
  }
  walk(home)
  return renamed
}

const Tables = z.array(z.object({ name: z.string() }))
function respellDatabase(path: string, folder: string): void {
  const db = new DatabaseSync(path)
  try {
    db.exec("PRAGMA foreign_keys = OFF")
    for (const { name } of Tables.parse(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%fts%' AND sql NOT LIKE '%WITHOUT ROWID%'").all())) {
      const rows = db.prepare(`SELECT rowid AS mako_row, * FROM "${name}"`)
      rows.setReadBigInts(true)
      for (const { mako_row: row, ...cells } of rows.all())
        for (const [column, value] of Object.entries(cells)) {
          const text = Text.safeParse(value).data
          const now = value instanceof Uint8Array ? respelledMessage(Buffer.from(value), folder) : text === undefined ? undefined : respelled(text, folder, /opencode/.test(basename(path)))
          if (now !== undefined && (value instanceof Uint8Array ? !Buffer.from(value).equals(Buffer.from(now)) : now !== text)) db.prepare(`UPDATE "${name}" SET "${column}" = ? WHERE rowid = ?`).run(now, row!)
        }
    }
  } finally {
    db.close()
  }
}

/** Each step in a process of its own, as two devices are: nothing a harness holds in memory crosses. */
const [step, ...rest] = process.argv.slice(2)
if (step === "--record" || step === "--resume") {
  const [harness = "", given = ""] = rest
  const { sandbox: { root, home, project, env }, opened } = Given.parse(JSON.parse(readFileSync(given, "utf8")))
  const sandbox: Sandbox = { root, home, project, env, scrub: (text) => text }
  const answer = opened
    ? await turn(harness, sandbox, project, { prompt: "Which word did I ask you to remember, and where are you?", command: "pwd", answer: "Heron.", resume: opened })
    : await turn(harness, sandbox, project, { prompt: `Remember ${WORD}, then read ${join(project, "src", "note.md")}.`, command: `cat ${join(project, "src", "note.md")}`, answer: `Noted. ${ANSWER}` })
  writeFileSync(`${given}.out`, JSON.stringify(answer))
  process.exit(0)
}

const run = promisify(execFile)
async function prove(harness: string): Promise<{ ok: boolean; says: string }> {
  if (!sealedDrivers().get(harness)?.available(process.cwd())) return { ok: true, says: "skipped, not installed" }
  let result = { ok: false, says: "did not finish" }
  await sandboxed("mako-windows-records", harness, async (sandbox) => {
    const call = async (kind: "--record" | "--resume", project: string, opened?: z.infer<typeof Opened>) => {
      const given = join(sandbox.root, `${kind.slice(2)}.json`)
      writeFileSync(given, JSON.stringify({ sandbox: { ...sandbox, project }, opened }))
      // The child's own environment stays: the driver runs the harness on the sandbox's alone.
      await run(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), kind, harness, given], { timeout: 100_000, maxBuffer: 50_000_000 })
      return Resumed.parse(JSON.parse(readFileSync(`${given}.out`, "utf8")))
    }
    mkdirSync(join(sandbox.project, "src"), { recursive: true })
    writeFileSync(join(sandbox.project, "src", "note.md"), "a note\n")
    const first = await call("--record", sandbox.project)
    if (first.heard.length < 2 || !first.nativeId || !first.nativePath) throw new Error(`recorded nothing to resume: ${first.error ?? first.stop ?? "no turn"}`)
    const renamed = respellStore(sandbox.home, sandbox.project)
    rmSync(sandbox.project, { recursive: true })
    const there = join(sandbox.root, "there", "app")
    mkdirSync(join(there, ".git"), { recursive: true })
    const nativePath = renamed(first.nativePath)
    if (!nativePath.includes("#") && !existsSync(nativePath)) throw new Error(`the respelled store lacks ${basename(dirname(nativePath))}/${basename(nativePath)}`)
    const second = await call("--resume", there, { nativeId: first.nativeId, nativePath })
    const [asked = "", answered = ""] = second.heard
    if (process.env.EVIDENCE) writeFileSync(join(process.env.EVIDENCE, `${harness}.json`), sandbox.scrub(JSON.stringify({ first, second }, null, 1)))
    const bare = there.replace(/^\/private/, "")
    const ran = answered.split(bare).length - asked.split(bare).length
    const left = [...asked.matchAll(/[Cc]:(?:\\+|\/)Users(?:\\+|\/)ana[^"\n]{0,60}/g)].map(([each]) => each)
    const checks = {
      "same session": second.nativeId === first.nativeId,
      "heard the first turn": asked.includes(WORD) && asked.includes(ANSWER),
      "told the new folder": asked.includes(bare),
      "ran its command there": ran > 0,
      "never names the folder it was really in": !asked.includes(sandbox.project),
      // agy lists the folders to write files in, and kept the first beside the new one.
      "listed the new folder alone": !/Workspaces:(?:(?!Command Working Directory)[^])*[Cc]:/.test(asked),
      "never names the Windows folder": !REWRITTEN.has(harness) || !left.length,
    }
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name)
    result = { ok: !failed.length, says: `${failed.length ? `NOT ${failed.join(", ")}${second.error ? ` (${sandbox.scrub(second.error)})` : ""}` : "goes on in the new folder with its turns"}; its next request names the Windows folder ${left.length} times` }
  })
  return result
}

const named = process.argv.slice(2)
const results = await Promise.all((named.length ? named : HARNESSES).map(async (harness) => {
  const result = await prove(harness).catch((error: Error) => ({ ok: false, says: `FAILED ${error.message.slice(0, 1500)}` }))
  console.log(`${result.ok ? "PASS" : "FAIL"} ${harness}: ${result.says}`)
  return result
}))
process.exit(results.every(({ ok }) => ok) ? 0 : 1)
