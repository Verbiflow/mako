// A Codex app-server that runs turns and misbehaves on shutdown as asked, for tests that drive the real Codex engine
// over its stdio. No model: a turn answers "answered <text>" and completes, except one whose text is "hold", which
// streams "holding" and runs until it is interrupted.
//
// Knobs, read from the environment the engine launches it with:
// - MAKO_FAKE_CODEX_INTERRUPT: what `turn/interrupt` does to a held turn. `confirm` (the default) answers it and
//   completes the turn as interrupted; `unconfirmed` answers it and never completes the turn; `exit` exits without
//   answering, so the transport ends mid-close.
// - MAKO_FAKE_CODEX_SIGTERM: `exit` (the default) leaves on SIGTERM as Node does; `ignore` stays until SIGKILL.
// - MAKO_FAKE_CODEX_STDIN: `exit` (the default) leaves when its input closes; `stay` keeps running.
// - MAKO_FAKE_CODEX_LOG: a file that receives a JSON line per request (`{ pid, method }`) and per signal ignored.
// - MAKO_FAKE_CODEX_THREAD: the id `thread/start` opens (`fake-thread` by default); `thread/resume` opens the id asked.
import { appendFileSync } from "node:fs"
import { createInterface } from "node:readline"

const interrupt = process.env.MAKO_FAKE_CODEX_INTERRUPT ?? "confirm"
const sigterm = process.env.MAKO_FAKE_CODEX_SIGTERM ?? "exit"
const stdin = process.env.MAKO_FAKE_CODEX_STDIN ?? "exit"
const log = process.env.MAKO_FAKE_CODEX_LOG
const record = (entry) => { if (log) appendFileSync(log, `${JSON.stringify({ pid: process.pid, ...entry })}\n`) }

let threadId = process.env.MAKO_FAKE_CODEX_THREAD ?? "fake-thread"
let turn = 0
/** The held turn, until it is interrupted. */
let held = null

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
const reply = (id, result) => send({ id, result })
const notify = (method, params) => send({ method, params: { threadId, ...params } })
const completed = (turnId, status) => notify("turn/completed", { turn: { id: turnId, status, items: [], error: null } })
const message = (turnId, text) => {
  const item = { type: "agentMessage", id: `message-${turnId}`, text }
  notify("item/started", { turnId, item: { ...item, text: "" } })
  notify("item/agentMessage/delta", { turnId, itemId: item.id, delta: text })
  notify("item/completed", { turnId, item })
}

function startTurn(id, text) {
  const turnId = `turn-${++turn}`
  reply(id, { turn: { id: turnId, status: "inProgress", items: [], error: null } })
  notify("turn/started", { turn: { id: turnId, status: "inProgress", items: [], error: null } })
  if (text === "hold") {
    held = turnId
    message(turnId, "holding")
    return
  }
  message(turnId, `answered ${text}`)
  completed(turnId, "completed")
}

function interruptTurn(id, params) {
  if (interrupt === "exit") process.exit(0)
  reply(id, {})
  if (interrupt === "unconfirmed" || held !== params.turnId) return
  held = null
  completed(params.turnId, "interrupted")
}

if (sigterm === "ignore") process.on("SIGTERM", () => record({ signal: "SIGTERM", ignored: true }))
// A signal handler alone doesn't keep Node running once its input has closed.
if (sigterm === "ignore" || stdin === "stay") setInterval(() => {}, 60_000)

const lines = createInterface({ input: process.stdin })
lines.on("close", () => { if (stdin === "exit") process.exit(0) })
lines.on("line", (line) => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return
  // Only the two delegation switches. The rest of the session config can contain credentials.
  record({ method, agents: params?.config?.["agents.enabled"], multiAgent: params?.config?.["features.multi_agent_v2"] })
  switch (method) {
    case "initialize": return reply(id, { userAgent: "fake-codex/0.0.0" })
    case "account/read": return reply(id, { account: null })
    case "thread/fork":
    case "thread/start": return reply(id, { thread: { id: threadId, cwd: params.cwd }, model: "fake" })
    case "thread/resume":
      threadId = params.threadId
      return reply(id, { thread: { id: threadId, cwd: params.cwd }, model: "fake" })
    case "turn/start": return startTurn(id, params.input.find((part) => part.type === "text")?.text)
    case "turn/interrupt": return interruptTurn(id, params)
    case "thread/loaded/list": return reply(id, { data: [], nextCursor: null })
    case "thread/backgroundTerminals/list": return reply(id, { data: [], nextCursor: null })
    case "thread/backgroundTerminals/clean": return reply(id, {})
    case "thread/unsubscribe": return reply(id, { status: "unsubscribed" })
    default: return send({ id, error: { code: -32601, message: `Unexpected ${method}` } })
  }
})
