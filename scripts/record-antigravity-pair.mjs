// Records Antigravity's text-reply decode pair (scripts/fixtures/native-decoding/antigravity/pairs/text-reply) on an agy
// build: `agy acp` as Mako launches it with a key, in a home and project under /tmp/mako-pair (the folder every pair
// names), a made-up key, file storage and a scripted Gemini endpoint, so no account, keychain or real model is used.
// The wire is kept as the session's ACP messages; the store with only its recorded message fields.
//
//   node scripts/record-antigravity-pair.mjs <agy> [out folder]
import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

const [agy, out = "scripts/fixtures/native-decoding/antigravity/pairs/text-reply"] = process.argv.slice(2)
if (!agy) throw new Error("usage: record-antigravity-pair.mjs <agy> [out]")
const root = "/tmp/mako-pair"
const project = "/tmp/mako-pair/project"
if (existsSync(root)) throw new Error(`${root} exists; remove it first`)
mkdirSync(join(root, "home"), { recursive: true })
mkdirSync(project, { recursive: true })

const chunk = (parts, finish, usage) => "data: " + JSON.stringify({ candidates: [{ content: { role: "model", parts }, index: 0, ...finish && { finishReason: finish } }], ...usage && { usageMetadata: usage } }) + "\r\n\r\n"
const asked = []
const server = createServer((request, response) => {
  const body = []
  request.on("data", (data) => body.push(data))
  request.on("end", () => {
    asked.push(request.url)
    response.writeHead(200, { "content-type": "text/event-stream" })
    if (/lite/.test(request.url ?? "")) return void response.end(chunk([{ text: "A title" }], "STOP"))
    response.end(chunk([{ text: "amber" }], "STOP", { promptTokenCount: 10, candidatesTokenCount: 1, totalTokenCount: 11 }))
  })
})
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const env = {
  PATH: "/usr/bin:/bin", HOME: join(root, "home"), TMPDIR: join(root, "home"),
  GEMINI_API_KEY: "scripted-key", GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${server.address().port}`,
  AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true",
}
const child = spawn(agy, ["acp", "--process-per-session", "--app-data-dir", "mako-antigravity-key"], { cwd: project, env, stdio: ["pipe", "pipe", "inherit"] })
let next = 0
const pending = new Map()
const lines = []
let buffered = ""
child.stdout.on("data", (data) => {
  buffered += data
  for (let at = buffered.indexOf("\n"); at >= 0; at = buffered.indexOf("\n")) {
    const line = buffered.slice(0, at)
    buffered = buffered.slice(at + 1)
    if (!line.trim()) continue
    const message = JSON.parse(line)
    if (message.id !== undefined && pending.has(message.id)) {
      const { method, resolve } = pending.get(message.id)
      pending.delete(message.id)
      if (method === "session/new" || method === "session/prompt") lines.push({ message: { response: method, result: message.result } })
      resolve(message)
    } else if (message.method === "session/update") lines.push({ message: { method: message.method, params: message.params } })
    else if (message.id !== undefined) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "refused" } }) + "\n")
  }
})
const call = (method, params) => new Promise((resolve) => {
  const id = ++next
  pending.set(id, { method, resolve })
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
})
const version = (await new Promise((resolve) => {
  const probe = spawn(agy, ["--version"], { env })
  let text = ""
  probe.stdout.on("data", (data) => { text += data })
  probe.on("exit", () => resolve(text.trim()))
}))
await call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
await call("authenticate", { methodId: "gemini-api-key" })
const created = await call("session/new", { cwd: project, mcpServers: [] })
const sessionId = created.result.sessionId
const prompt = "Reply with the word amber."
lines.push({ prompted: true, text: prompt })
const answered = await call("session/prompt", { sessionId, prompt: [{ type: "text", text: prompt }] })
await new Promise((resolve) => setTimeout(resolve, 1500))
child.kill("SIGTERM")
server.close()
console.log(`agy ${version}: asked ${asked.join(", ")}; stopped ${answered.result?.stopReason}`)

// The pair: the wire as the 1.5.15 pair keeps it, and the store with only its recorded message fields.
const data = join(env.HOME, ".gemini", "mako-antigravity-key")
const kept = join(out, "home", ".gemini", "mako-antigravity-key")
rmSync(out, { recursive: true, force: true })
mkdirSync(join(kept, "conversations"), { recursive: true })
const header = { capture: 1, harness: "antigravity", session: { settings: { model: null } }, native: { version, origin: "captured" } }
writeFileSync(join(out, "capture.jsonl"), [header, ...lines].map((line) => JSON.stringify(line)).join("\n") + "\n")
const conversation = join(kept, "conversations", `${sessionId}.db`)
cpSync(join(data, "conversations", `${sessionId}.db`), conversation)
cpSync(join(data, "conversation_summaries.db"), join(kept, "conversation_summaries.db"))
for (const file of [conversation, join(kept, "conversation_summaries.db")]) {
  const db = new DatabaseSync(file)
  db.exec("PRAGMA journal_mode=DELETE")
  if (file === conversation) {
    db.exec("UPDATE steps SET metadata = NULL, error_details = NULL, permissions = NULL, task_details = NULL, render_info = NULL")
    for (const table of ["gen_metadata", "executor_metadata", "parent_references", "trajectory_metadata_blob", "battle_mode_infos"]) db.exec(`DELETE FROM ${table}`)
  } else {
    db.exec("UPDATE conversation_summaries SET title = '', status = '', source = '', project_id = '', agent_name = '', app_data_dir = '', raw_summary = NULL, group_id = ''")
  }
  db.exec("PRAGMA page_size=4096"); db.exec("VACUUM")
  db.close()
}
writeFileSync(join(out, "pair.json"), JSON.stringify({
  harness: "antigravity", native: { version },
  about: "The official ACP worker answers through a local Gemini-compatible fixture. The native database retains only the recorded message fields.",
  stores: [{ reader: "antigravity", path: `.gemini/mako-antigravity-key/conversations/${sessionId}.db`, known: [] }],
}, null, 2) + "\n")
for (const name of readdirSync(join(kept, "conversations"))) console.log("kept", name)
rmSync(root, { recursive: true, force: true })
