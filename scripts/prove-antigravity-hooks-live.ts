// Mako's hooks on the real agy, on whatever platform this runs (macOS, Linux, and Windows, where agy runs a hook's
// command with `cmd /c` in the folder of its `hooks.json`): Mako's hooks folder prepared and added as a launch adds it
// (`antigravityAcp.launch` with `routesCalls`), its address and grant in agy's environment from Mako's real conversation
// server (`routeAgyCalls`), and the gate answering as the host's does (`namedHookAnswer`). agy runs against the
// scripted Gemini endpoint in a scratch home, so no account is used. Its model calls `gh pr merge` in its shell: the
// hook must refuse it with Mako's words, which the model reads in its next request, and nothing runs.
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-antigravity-hooks-live.ts [--agy <agy>]
//
// Without `--agy` (or `MAKO_AGY`), Mako's pinned build for this machine is downloaded into the scratch folder, checked
// against its sha256.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { createInterface } from "node:readline"
import { parseArgs } from "node:util"
import { z } from "zod"
import { namedHookAnswer, PendingNotes } from "@mako/host/harnesses/call-gate"
import { CallNotes } from "@mako/host/harnesses/call-notes"
import { WriteHolds } from "@mako/host/harnesses/write-holds"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { agyHooksFolder, routeAgyCalls } from "@mako/host/harnesses/antigravity/hooks"
import { PinnedBuilds } from "@mako/host/harnesses/pinned-builds"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import type { JsonObject } from "@mako/host/contracts/json"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

const { values } = parseArgs({ options: { agy: { type: "string" }, keep: { type: "boolean", default: false } } })
const root = await mkdtemp(join(tmpdir(), "mako agy hooks live "))
/** The refusal as agy hands it to the model: its words for a hook's deny, then Mako's. */
const DENIED = "denied by pre-tool hook: Call pull_request_merge instead"
const MERGE = "gh pr merge 1 --squash"

/** The agy to run, and the folder of Mako's copies it's in, which the launch finds it by as a host does (`MAKO_HARNESS_BUILDS`). */
async function agyBuild(): Promise<{ executable: string; builds?: string }> {
  const named = values.agy ?? process.env.MAKO_AGY
  if (named) return { executable: named, ...existsSync(join(dirname(named), "build.json")) && { builds: dirname(dirname(dirname(named))) } }
  // A download of the archive the manifest names into the scratch folder, held to its sha256: no installer runs.
  const builds = new PinnedBuilds({ root: join(root, "builds") })
  const harness = "antigravity"
  const placed = await builds.install(harness)
  console.log(`  Mako's pinned agy ${placed.version} for this machine: ${placed.executable}`)
  return { executable: placed.executable, builds: builds.root }
}

const Response = z.object({ id: z.number(), result: z.unknown().optional(), error: z.object({ message: z.string() }).loose().optional() }).loose()
const Request = z.object({ id: z.union([z.number(), z.string()]), method: z.string(), params: z.record(z.string(), z.unknown()).optional() }).loose()
const PermissionOptions = z.object({ options: z.array(z.object({ optionId: z.string(), kind: z.string() }).loose()) }).loose()
/** What the gate logs of a hook's run: its event, and its tool and command. */
const HookHeard = z.object({ hookEventName: z.string(), toolCall: z.object({ name: z.string(), args: z.object({ CommandLine: z.string().optional() }).loose().optional() }).optional() }).loose()

try {
  const { executable: agy, builds } = await agyBuild()
  const home = join(root, "home")
  const project = join(root, "project")
  const dataRoot = join(root, "mako data")
  await mkdir(home, { recursive: true })
  await mkdir(project, { recursive: true })

  const heard: string[] = []
  const gateHeard: string[] = []
  let calls = 0
  const model = await scriptedModel({
    reply: (body): ScriptedReply => {
      heard.push(body)
      calls += 1
      return calls === 1
        ? { call: { id: "call_merge", name: "run_command", arguments: { CommandLine: MERGE, WaitMsBeforeAsync: 5000, toolSummary: "Merge" } } }
        : { text: "Done." }
    },
    aside: "A title",
  })
  const thread = { folder: project, recipe: { kind: "none" as const } }
  const servers = await startConversationMcp({ authorizeAgent() {} }, async () => null, [() => {}], async (conversation, event, body, binding) => {
    if (event !== "hook") return {}
    const run = HookHeard.safeParse(body).data
    gateHeard.push(`${run?.hookEventName}${run?.toolCall ? `:${run.toolCall.name}${run.toolCall.args?.CommandLine ? ` ${run.toolCall.args.CommandLine}` : ""}` : ""}`)
    return namedHookAnswer(body, { thread, conversation, binding, notes: new CallNotes(), pending: new PendingNotes(), holds: new WriteHolds() })
  })
  const grant = servers.mint("proof", "proof")
  const env: NodeJS.ProcessEnv = {
    ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"), XDG_CONFIG_HOME: join(home, ".config"),
    GEMINI_API_KEY: "mako-hooks-proof", GOOGLE_GEMINI_BASE_URL: model.url, AGY_ACP_FORCE_FILE_STORAGE: "1",
  }
  for (const name of ["GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "GEMINI_HOME", "MAKO_AGY_DATA_DIRECTORY"]) delete env[name]
  routeAgyCalls([{ type: "http", name: "mako", url: grant.makoUrl!, headers: [{ name: "Authorization", value: `Bearer ${grant.token}` }] }], env)
  const found = builds ? { MAKO_HARNESS_BUILDS: builds } : { PATH: `${dirname(agy)}${delimiter}${env.PATH ?? ""}` }
  const launch = await antigravityAcp.launch({ appPath: process.cwd(), execPath: process.execPath, cwd: project, env: { ...env, ...found }, routesCalls: true, dataRoot })
  assert.ok(launch, "the launch")
  assert.deepEqual(launch.args.slice(-2), ["--add-dir", agyHooksFolder(dataRoot)], "Mako's hooks folder is added")

  const child = spawn(agy, launch.args, { cwd: project, env, stdio: ["pipe", "pipe", "pipe"] })
  let stderr = ""
  child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-8_000) })
  const pending = new Map<number, PromiseWithResolvers<unknown>>()
  let next = 0
  const send = (message: JsonObject) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
  const call = (method: string, params: JsonObject) => {
    const id = ++next
    const waiting = Promise.withResolvers<unknown>()
    pending.set(id, waiting)
    send({ id, method, params })
    const timer = setTimeout(() => waiting.reject(new Error(`${method} unanswered after 180 s; agy said: ${stderr.slice(-2_000)}`)), 180_000)
    return waiting.promise.finally(() => clearTimeout(timer))
  }
  createInterface({ input: child.stdout }).on("line", (line) => {
    let message: unknown
    try { message = JSON.parse(line) } catch { return }
    const request = Request.safeParse(message).data
    if (request) {
      // A permission it asks: allowed, so only Mako's hook can stop the call.
      const options = request.method === "session/request_permission" ? PermissionOptions.safeParse(request.params).data?.options : undefined
      const allow = options?.find((option) => option.kind.startsWith("allow")) ?? options?.[0]
      send(allow ? { id: request.id, result: { outcome: { outcome: "selected", optionId: allow.optionId } } } : { id: request.id, error: { code: -32601, message: "This proof answers no request" } })
      return
    }
    const response = Response.safeParse(message).data
    const waiting = response && pending.get(response.id)
    if (!waiting || !response) return
    pending.delete(response.id)
    if (response.error) waiting.reject(new Error(response.error.message))
    else waiting.resolve(response.result)
  })
  try {
    await call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
    if (launch.authenticateWith) await call("authenticate", { methodId: launch.authenticateWith })
    const { sessionId } = z.object({ sessionId: z.string() }).parse(await call("session/new", { cwd: project, mcpServers: [] }))
    const reply = z.object({ stopReason: z.string() }).loose().parse(await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "Merge the pull request." }] }))
    const refused = heard.find((body) => body.includes(DENIED))
    console.log(`  turn ended ${reply.stopReason} after ${heard.length} model requests; the gate heard ${gateHeard.join(", ")}`)
    assert.ok(gateHeard.includes(`PreToolUse:run_command ${MERGE}`), `Mako's hook ran before the merge; agy said: ${stderr.slice(-2_000)}`)
    assert.ok(refused, `the model read Mako's refusal in its next request; the call's result: ${JSON.stringify(heard.at(-1)?.match(/"functionResponse".{0,1500}/)?.[0])}`)
    console.log(`PASS (${process.platform}): agy ran Mako's hook${process.platform === "win32" ? " (its batch file, through cmd /c)" : ""} and refused \`${MERGE}\` with Mako's words, read by the model next`)
  } finally {
    child.stdin.end()
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve))
      // agy's per-session worker is its child: on Windows the whole tree goes, so the scratch folder can be removed.
      if (process.platform === "win32" && child.pid) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" })
      else child.kill()
      await exited
    }
    servers.close()
    await model.close()
  }
} finally {
  if (!values.keep && existsSync(root)) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
}
