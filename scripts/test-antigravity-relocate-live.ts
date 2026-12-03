// Whether an agy session goes on in another folder, as a Thread's move into its worktree would need: the real `agy`
// first on PATH, in a sealed home against the scripted Gemini endpoint (no account; nothing leaves this machine). A
// session made in one folder is reopened with ACP `session/load` in another, by a new `agy acp` launched there, as
// Mako's driver launches it (`agyArgs`), and its next turn runs a command.
//
// On agy 1.5.15, 1.5.19 and 1.5.22 the session loads with its turns, but agy keeps the folder it was made in: its next request
// lists both folders as workspaces and names the first as the "Command Working Directory", and its command runs in the
// first folder (or fails once that folder is gone). So the session doesn't move, `resume.elsewhere` stays undeclared and
// a move forks the conversation with its history. This passes while that holds, and fails, saying so, once agy runs
// the command in the new folder, when `elsewhere` can be declared naming this script.
//
//   PATH=<folder with agy>:$PATH npx tsx scripts/test-antigravity-relocate-live.ts
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import type { JsonObject } from "@mako/host/contracts/json"
import { agyArgs } from "@mako/host/harnesses/antigravity/acp"
import { agyExecutable } from "@mako/host/harnesses/antigravity/executable"
import { scriptedModel } from "./scripted-model.ts"

const agy = agyExecutable()
const Version = z.string().regex(/^\d+\.\d+\.\d+/)
/** One line agy writes: a reply to this client's request, a request of its own, or a notification. */
const Message = z.looseObject({ id: z.union([z.number(), z.string()]).optional(), method: z.string().optional(), params: z.unknown().optional(), result: z.unknown().optional(), error: z.unknown().optional() })
const PermissionAsked = z.object({ options: z.array(z.object({ optionId: z.string(), kind: z.string() })) })
const Updated = z.object({ update: z.looseObject({ sessionUpdate: z.string() }) })
const Initialized = z.object({ result: z.object({ agentInfo: z.object({ version: Version }).loose() }).loose() })
const Session = z.object({ result: z.object({ sessionId: z.string() }).loose() })
const Turn = z.object({ result: z.object({ stopReason: z.string() }).loose() })

if (!agy) console.log("Antigravity relocate: skipped, agy is not installed")
else {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agy-relocate-")))
  try {
    const home = join(root, "home")
    const first = join(root, "first")
    const moved = join(root, "moved")
    for (const folder of [home, first, moved]) mkdirSync(folder, { recursive: true })
    const heard: string[] = []
    const model = await scriptedModel({
      reply: (body) => {
        heard.push(body)
        if (heard.length === 1) return { text: "The word is amber." }
        if (heard.length === 2) return { call: { id: "call_where", name: "run_command", arguments: { CommandLine: "pwd > where.txt", WaitMsBeforeAsync: 5000, toolSummary: "Where" } } }
        return { text: "You told me amber." }
      },
    })
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH, HOME: home, TMPDIR: home, GEMINI_API_KEY: "relocate", GOOGLE_GEMINI_BASE_URL: model.url,
      AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    }
    /** `agy acp` in `cwd`, as Mako launches it, spoken to over newline-delimited JSON-RPC; it asks nothing it isn't answered. */
    const launch = (cwd: string) => {
      const child = spawn(agy, agyArgs(env), { cwd, env, stdio: ["pipe", "pipe", "ignore"] })
      const pending = new Map<number, (message: { result?: unknown; error?: unknown }) => void>()
      const updates: string[] = []
      let next = 0
      let buffer = ""
      child.stdout.on("data", (chunk: Buffer) => {
        buffer += chunk.toString()
        for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
          const line = buffer.slice(0, at)
          buffer = buffer.slice(at + 1)
          if (!line.trim()) continue
          const message = Message.parse(JSON.parse(line))
          if (message.id !== undefined && !message.method) {
            // A reply to one of this client's own requests, which it numbers.
            pending.get(Number(message.id))?.(message)
            pending.delete(Number(message.id))
          } else if (message.method === "session/request_permission") {
            const options = PermissionAsked.parse(message.params).options
            child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { outcome: { outcome: "selected", optionId: (options.find((option) => option.kind.startsWith("allow")) ?? options[0]!).optionId } } }) + "\n")
          } else if (message.id !== undefined) {
            child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Not offered" } }) + "\n")
          } else if (message.method === "session/update") {
            const update = Updated.safeParse(message.params).data?.update
            if (update) updates.push(update.sessionUpdate)
          }
        }
      })
      const call = (method: string, params: JsonObject) => new Promise<{ result?: unknown; error?: unknown }>((resolve) => {
        const id = ++next
        pending.set(id, resolve)
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
      })
      const open = async () => {
        const initialized = Initialized.parse(await call("initialize", { protocolVersion: 1, clientCapabilities: {} }))
        await call("authenticate", { methodId: "gemini-api-key" })
        return initialized.result.agentInfo.version
      }
      const close = () => new Promise<void>((resolve) => {
        child.once("exit", () => resolve())
        child.stdin.end()
        setTimeout(() => child.kill("SIGTERM"), 5_000).unref()
      })
      return { call, open, close, updates }
    }

    const one = launch(first)
    const version = await one.open()
    const { sessionId } = Session.parse(await one.call("session/new", { cwd: first, mcpServers: [] })).result
    assert.equal(Turn.parse(await one.call("session/prompt", { sessionId, prompt: [{ type: "text", text: "Remember the word amber." }] })).result.stopReason, "end_turn")
    await one.close()

    const two = launch(moved)
    await two.open()
    assert.ok(Session.safeParse(await two.call("session/load", { sessionId, cwd: moved, mcpServers: [] })).success, "the session loads in the new folder")
    assert.ok(two.updates.includes("user_message_chunk") && two.updates.includes("agent_message_chunk"), "with its turns replayed")
    assert.equal(Turn.parse(await two.call("session/prompt", { sessionId, prompt: [{ type: "text", text: "Which word did I ask you to remember? Then note where you are." }] })).result.stopReason, "end_turn")
    await two.close()
    await model.close()

    const request = heard[1] ?? ""
    assert.ok(request.includes("Remember the word amber.") && request.includes("The word is amber."), "the next turn's request carries the first turn")
    const commandFolder = /Command Working Directory: ([^\\\n]+)/.exec(request)?.[1]?.trim()
    const ran = [first, moved].find((folder) => existsSync(join(folder, "where.txt")))
    const ranIn = ran && realpathSync(readFileSync(join(ran, "where.txt"), "utf8").trim())
    console.log(`agy ${version}: loaded in ${moved} with its turns; the request names ${commandFolder} as its command folder, and its command ran in ${ranIn ?? "neither"}`)
    assert.ok(ranIn === moved || ranIn === first, "the turn's command ran")
    assert.notEqual(ranIn, moved, `agy ${version} ran the command in the new folder: declare \`resume.elsewhere\` in antigravity/resume.ts, naming this script`)
    assert.equal(commandFolder && realpathSync(commandFolder), first, "agy keeps the folder the session was made in as its command folder")

    console.log(`PASS: agy ${version} keeps a loaded session in the folder it was made in, so a move forks the conversation`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
