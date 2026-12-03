import { spawn } from "node:child_process"
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { z } from "zod"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { AGY_KEY_DATA } from "@mako/sessions"
import { RecordStore } from "../packages/sessions/src/record-store.ts"
import { newestWriter } from "../packages/sessions/src/record-writers.ts"
import { storeReader } from "./decode-compare.ts"
import { assertSealed, rpcPeer, stop, type Sandbox } from "./harness-sandbox.ts"
import { harnessNamed, nativePath, run, type Harness } from "./native-harnesses.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { restoringResume } from "@mako/host/conversations/kept-resume"
import { parseVersion } from "@mako/host/contracts/runtime-version"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { scriptedGemini } from "./scripted-gemini.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

/**
 * Whether one build of a harness resumes a session another build wrote, as a move carries a Thread between a device
 * and a cloud machine: what a harness's `interchangeable` span (`HarnessVersions`) is measured with.
 *
 * The writer runs a turn in a home of its own against the scripted model (a shell call, then an answer); Mako's record
 * store captures the session. The reader, in another home whose store a turn of its own made first (as an install
 * that has run before has it), gets the session restored with the harness's fork rule and no version gate, and
 * resumes it natively. The scripted model answers RECALLED only when the resumed request carries the prompt's
 * codeword and the answer's (and says whether the shell's output came too). Then the reader starts a new session, so
 * a store the restore broke shows. Where the restore writes nothing (`OutdatedRuntime.lacks`), the session's files
 * alone are copied, which says whether the harness itself reads them. No account, credential or network is used, and
 * nothing is written outside the run's folder, which is removed after (`KEEP=1` keeps it).
 *
 *   tsx --tsconfig tsconfig.app.json scripts/measure-cross-version.ts <harness> <writer's folder> <reader's folder>
 *
 * `PINNED=1` also says what Mako decides with the reader as its own copy (`restoringResume`): resume natively within the
 * harness's declared span, or go on from Mako's transcript outside it.
 *
 * Each folder holds the build's executable under the harness's command name (`codex`, `opencode`, `grok`, `claude`,
 * `devin`, `agy`), as the npm package's platform binary or the vendor's archive lays it out.
 */

const [harness = "", writerDir = "", readerDir = ""] = process.argv.slice(2)
if (!harness || !writerDir || !readerDir) throw new Error("usage: measure-cross-version.ts <harness> <writer's folder> <reader's folder>")

const DevinSessionsSchema = z.array(z.object({ id: z.string() }))
const AgyNewSchema = z.object({ sessionId: z.string() }).loose()
const AgyUpdateSchema = z.object({ update: z.object({ sessionUpdate: z.string(), content: z.object({ text: z.string().optional() }).loose().optional() }).loose() }).loose()
const AgyPermissionSchema = z.object({ options: z.array(z.object({ optionId: z.string(), kind: z.string() }).loose()) }).loose()
/**
 * One agy turn over ACP, as Mako runs it with a key (`agyAcpArgs`: its own data folder), by the build first on PATH:
 * in a new session, or in the session `load` names. Its permission asks are allowed once, as an access mode would.
 */
async function agyTurn(env: NodeJS.ProcessEnv, cwd: string, prompt: string, load?: string): Promise<{ id: string; out: string }> {
  const child = spawn(join((env.PATH ?? "").split(delimiter)[0] ?? "", "agy"), ["acp", "--process-per-session", "--app-data-dir", AGY_KEY_DATA], { cwd, env, stdio: ["pipe", "pipe", "pipe"] })
  let said = ""
  const peer = rpcPeer(child, {
    jsonrpc: true, timeoutMs: 120_000, refusal: "the cross-version measure doesn't answer this",
    received: (message) => {
      const update = message.method === "session/update" ? AgyUpdateSchema.safeParse(message.params).data?.update : undefined
      if (update?.sessionUpdate === "agent_message_chunk") said += update.content?.text ?? ""
    },
    answer: (message) => {
      if (message.method !== "session/request_permission") return undefined
      const option = AgyPermissionSchema.parse(message.params).options.find((each) => each.kind === "allow_once")
      return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : undefined
    },
  })
  try {
    await peer.call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
    await peer.call("authenticate", { methodId: "gemini-api-key" })
    const id = load ?? AgyNewSchema.parse(await peer.call("session/new", { cwd, mcpServers: [] })).sessionId
    if (load) await peer.call("session/load", { sessionId: load, cwd, mcpServers: [] })
    said = ""
    await peer.call("session/prompt", { sessionId: id, prompt: [{ type: "text", text: prompt }] })
    return { id, out: said }
  } finally {
    peer.close()
    await stop(child)
  }
}
/** Devin's print mode, by the build given rather than the one this process would find. */
const devinAt = (env: NodeJS.ProcessEnv) => join((env.PATH ?? "").split(delimiter)[0] ?? "", "devin")
const AGY: Harness = { start: (cwd, prompt, env) => agyTurn(env, cwd, prompt), resume: async (cwd, id, prompt, env) => (await agyTurn(env, cwd, prompt, id)).out }
const spec: Harness = harness === "antigravity" ? AGY : harness !== "devin" ? harnessNamed(harness) : {
  async start(cwd, prompt, env) {
    const out = await run(devinAt(env), ["-p", prompt, "--respect-workspace-trust", "false"], cwd, env)
    const [newest] = DevinSessionsSchema.parse(JSON.parse(await run(devinAt(env), ["list", "--format", "json"], cwd, env)))
    if (!newest) throw new Error("devin lists no session after starting one")
    return { id: newest.id, out }
  },
  resume: (cwd, id, prompt, env) => run(devinAt(env), ["-r", id, "-p", prompt, "--respect-workspace-trust", "false"], cwd, env),
}

/** Each harness's shell tool, as its model calls it (`harness-decode-pairs.ts`). */
const SHELL = {
  grok: (command: string) => ({ name: "run_terminal_command", arguments: { command, description: "Print the tag" } }),
  claude: (command: string) => ({ name: "Bash", arguments: { command, description: "Print the tag" } }),
  codex: (command: string) => ({ name: "exec_command", arguments: { cmd: command } }),
  opencode: (command: string) => ({ name: "shell", arguments: { command } }),
  devin: (command: string) => ({ name: "exec", arguments: { command } }),
  antigravity: (command: string) => ({ name: "run_command", arguments: { CommandLine: command, WaitMsBeforeAsync: 5000, toolSummary: "Print the tag" } }),
}
const shell = Object.entries(SHELL).find(([name]) => name === harness)?.[1]
if (!shell) throw new Error(`No shell tool known for ${harness}; there are ${Object.keys(SHELL).join(", ")}`)

const root = await realpath(await mkdtemp(join(tmpdir(), `mako-cross-version-${harness}-`)))
const project = join(root, "project")
await mkdir(join(project, ".git"), { recursive: true })
const random = () => Math.random().toString(36).slice(2, 8).toUpperCase()
const word = `CODEWORD-${random()}`
/** What the first turn's answer says: a resume whose request lacks it lost the assistant's side of the history. */
const answer = `ANSWERWORD-${random()}`
/** What the shell prints, never in the command as it's written, so only its output carries it. */
const tag = random()
let shelled = false
let recall = ""
const reply = (heard: string): ScriptedReply => {
    if (heard.includes("CHECK-RECALL")) {
      recall = heard
      const has = { prompt: heard.includes(word), answer: heard.includes(answer), shell: heard.includes(`TOOLOUT-${tag}`) }
      return { text: has.prompt && has.answer ? `RECALLED ${word} shell=${has.shell}` : `MISSING ${JSON.stringify(has)}` }
    }
    if (heard.includes(word) && !shelled) {
      shelled = true
      return { text: "Checking.", call: { id: `call_${tag}`, ...shell(`printf '%s-%s' TOOLOUT ${tag}`) } }
    }
    return { reasoning: "Noting the codeword.", text: `OK, noted. ${answer}` }
}
const model = harness === "antigravity" ? await scriptedGemini(reply) : await (harness === "devin" ? scriptedWindsurf : scriptedModel)({ answers: SCRIPTED_GETS, aside: "Title", reply })

/** Credentials, endpoints and homes a harness would otherwise take from this shell. */
const INHERITED = /^(ANTHROPIC_|CLAUDE|CODEX_|OPENAI_|XAI_|GROK_|OPENCODE_|DEVIN_|WINDSURF_|CURSOR_|MAKO_|npm_)/

/** A home of its own for one build, its harness pointed at the scripted model, its PATH finding that build first. */
async function homeFor(name: string, exe: string): Promise<{ home: string; env: NodeJS.ProcessEnv }> {
  const home = join(root, name)
  await mkdir(join(root, `${name}-tmp`), { recursive: true })
  await mkdir(home, { recursive: true })
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !INHERITED.test(key)))
  Object.assign(env, {
    HOME: home, TMPDIR: join(root, `${name}-tmp`), PATH: [exe, env.PATH].filter(Boolean).join(delimiter),
    XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"), XDG_CACHE_HOME: join(home, ".cache"),
  })
  assertSealed(env, root, `${harness} ${name}`)
  // agy reads a Gemini key and endpoint from its environment, as Mako passes a key; its updater stays off.
  if (harness === "antigravity") Object.assign(env, { GEMINI_API_KEY: `key-${name}`, GOOGLE_GEMINI_BASE_URL: model.url, AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true" })
  else await pointAt(harness, { root, home, project, env, scrub: (text) => text } satisfies Sandbox, model.url, env, `key-${name}`)
  // OpenCode ignores PATH order for its own binary.
  if (harness === "opencode") env.OPENCODE_BIN_PATH = join(exe, "opencode")
  if (harness === "devin") {
    // Devin's print mode signs in from its credentials file: a key for the stand-in only.
    await mkdir(join(home, ".local", "share", "devin"), { recursive: true })
    await writeFile(join(home, ".local", "share", "devin", "credentials.toml"), `windsurf_api_key = "key-${name}"\napi_server_url = "${model.url}"\n`)
  }
  return { home, env }
}

const store = new RecordStore(join(root, "records"), new NativeStores(false))
let failed = false
const note = (ok: boolean | null, what: string) => {
  if (ok === false) failed = true
  console.log(`${harness.padEnd(8)} ${ok === null ? "    " : ok ? "PASS" : "FAIL"} ${what}`)
}
try {
  const writer = await homeFor("writer", writerDir)
  const { id } = await spec.start(project, `Remember this codeword for later: ${word}. Reply with just OK.`, writer.env)
  const records = await storeReader(harness, writer.home).records(await nativePath(harness, id, writer.home))
  if (!records) throw new Error(`${harness} keeps no records of ${id}`)
  await store.capture({ harness, nativeId: id, home: writer.home, records })
  const wrote = newestWriter(store.writers(harness, id))
  note(null, `the writer's session ${id}, written by ${wrote ? `${wrote.version} (${wrote.source})` : "a version its records don't name"}`)
  const reader = await homeFor("reader", readerDir)
  if (process.env.PINNED) {
    // Mako's rule for a session another build wrote, the reader being Mako's own copy (`restoringResume`): within the
    // declared span it resumes natively; outside it goes on from Mako's transcript (docs/pinned-harness-builds.md).
    const readerVersion = parseVersion(await run(join(readerDir, harness), ["--version"], project, reader.env)) ?? ""
    const declared = createHarnessHost(detachedHarnessContext(new NativeStores(false))).updateSources.get(harness)?.versions?.interchangeable
    const installed = { version: readerVersion, sole: true, ...declared && { interchangeable: { from: declared.from, through: declared.through } }, offer: { kind: "owner" as const, owner: "Mako" } }
    const path = await nativePath(harness, id, writer.home)
    const ref = { harness, nativeId: id, path }
    const verdict = await restoringResume({
      assess: async () => ({ kind: "resumable", record: "same" }), ref: (at) => (at === path ? ref : undefined), heldElsewhere: () => null,
      installed: () => installed, restore: async () => ({ kind: "refused", reason: "not asked" }), writers: () => store.writers(harness, id), label: () => harness,
    })({ id, provider: harness, nativeId: id, path, coveredBlocks: 0, includesBase: false })
    note(null, `Mako's own ${harness} ${readerVersion} (span ${declared ? `${declared.from}–${declared.through}` : "none"}) ${verdict.kind === "closed" ? `goes on from Mako's transcript: ${verdict.reason}` : `resumes it natively (${verdict.kind})`}`)
  }
  await spec.start(project, "Reply with just OK.", reader.env)
  const fork = storeReader(harness, reader.home).fork
  const report = await store.restore({ harness, nativeId: id, home: reader.home, ...fork && { fork } })
  const rows = report.rows.map((each) => `${each.table} +${each.insert}`).join(", ")
  note(report.written, `restored into the reader's store${report.fork ? ` as fork ${report.fork.nativeId}` : ""}: ${report.outdated ? `refused, ${JSON.stringify(report.outdated)}` : report.diverged.length ? `diverged at ${report.diverged[0]!.unit}` : rows || "files"}`)
  let resumed = report.fork?.nativeId ?? id
  if (!report.written) {
    for (const file of records.files) {
      if (!file.startsWith(writer.home)) continue
      const to = reader.home + file.slice(writer.home.length)
      await mkdir(dirname(to), { recursive: true })
      await cp(file, to)
    }
    resumed = id
    note(null, `its files alone copied into the reader's home (${records.files.length}), to see whether the harness reads them itself`)
  }
  const out = await spec.resume(project, resumed, "CHECK-RECALL: which codeword did I ask you to remember?", reader.env).catch((error: Error) => `ERROR ${error.message}`)
  note(out.includes("RECALLED"), `the reader resumes it natively: ${JSON.stringify(out.trim().slice(0, 300))}${recall ? "" : " (the model heard nothing)"}`)
  const fresh = await spec.start(project, "Reply with just OK.", reader.env).then(() => null, (error: Error) => error.message.slice(0, 300))
  note(fresh === null, `the reader's store starts a new session after the restore${fresh === null ? "" : `: ${fresh}`}`)
  const upgrade = process.env.UPGRADE_WITH
  if (upgrade) {
    // The reader's install updated to another build, on the same store: what the restore wrote into it must not break that.
    const upgraded = { ...reader.env, PATH: [upgrade, reader.env.PATH].filter(Boolean).join(delimiter), ...harness === "opencode" && { OPENCODE_BIN_PATH: join(upgrade, harness) } }
    const again = await spec.resume(project, resumed, "CHECK-RECALL: which codeword did I ask you to remember?", upgraded).catch((error: Error) => `ERROR ${error.message}`)
    note(again.includes("RECALLED"), `updated to ${upgrade}, it resumes the session on the same store: ${JSON.stringify(again.trim().slice(0, 300))}`)
    const later = await spec.start(project, "Reply with just OK.", upgraded).then(() => null, (error: Error) => error.message.slice(0, 300))
    note(later === null, `updated, the store starts a new session${later === null ? "" : `: ${later}`}`)
  }
} catch (error) {
  note(false, error instanceof Error ? error.message : String(error))
} finally {
  await store.close()
  await model.close()
  if (!process.env.KEEP) await rm(root, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
