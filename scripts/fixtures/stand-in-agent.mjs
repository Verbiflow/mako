// The stand-in harness's agent (`stand-in-harness.mjs`): an ACP agent with
// a scripted model, so the session flows run against a seventh harness the
// way they run against a real CLI. It keeps each session in
// STAND_IN_STORE/<id>.jsonl, the updates it sent, which `session/load`
// replays, and holds <id>.pid while a process has the session open.
//
// The model reads the flows' own prompts: it remembers a marker and recalls
// it, runs `sleep N` as a terminal tool that Stop cancels, folds a message
// sent into a running turn into its reply, counts the flows' image when the
// bytes arrive intact, opens the files linked to a prompt and reads back the
// code each holds, in Plan proposes a plan it builds once approved,
// works a goal from Mako's loop over two turns, and answers Mako's review
// prompt from the checkout's own diff.
import { execFileSync, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Readable, Writable } from "node:stream"
import { AgentSideConnection, RequestError, ndJsonStream } from "@agentclientprotocol/sdk"
import { imageFixture } from "../provider-e2e-fixtures.mjs"

const store = process.env.STAND_IN_STORE
if (!store) throw new Error("STAND_IN_STORE names the stand-in's session store")
const MODES = { currentModeId: "full", availableModes: [{ id: "full", name: "Full access" }, { id: "plan", name: "Plan" }] }
// Restated whole at every turn, as devin 3000.10.23 restates its 841 models.
const OPTIONS = [{
  id: "model", name: "Model", type: "select", category: "model", currentValue: "stand-in",
  options: [{ value: "stand-in", name: "Stand-in" }, { value: "stand-in-large", name: "Stand-in Large" }],
}]
const IMAGE = imageFixture().toString("base64")
const PLAN_STEP = "1. Write"

const file = (sessionId) => join(store, `${sessionId}.jsonl`)
const lock = (sessionId) => join(store, `${sessionId}.pid`)
const held = new Set()
process.on("exit", () => { for (const sessionId of held) rmSync(lock(sessionId), { force: true }) })

/** What a session said before: each saved update, in order. */
function saved(sessionId) {
  if (!existsSync(file(sessionId))) return []
  return readFileSync(file(sessionId), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line).params.update)
}

function open(sessionId) {
  if (existsSync(lock(sessionId))) {
    const pid = Number(readFileSync(lock(sessionId), "utf8"))
    if (pid !== process.pid && alive(pid)) throw new RequestError(-32000, `Session ${sessionId} is open in process ${pid}`)
  }
  writeFileSync(lock(sessionId), String(process.pid))
  held.add(sessionId)
}

function alive(pid) {
  try { process.kill(pid, 0); return true } catch { return false }
}

new AgentSideConnection((client) => {
  const sessions = new Map()
  const keep = (session, update) =>
    appendFileSync(file(session.id), `${JSON.stringify({ method: "session/update", params: { sessionId: session.id, update } })}\n`)
  const send = async (session, update) => {
    keep(session, update)
    await client.sessionUpdate({ sessionId: session.id, update })
  }
  const say = (session, text) => send(session, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } })
  const session = (sessionId) => {
    const found = sessions.get(sessionId)
    if (!found) throw RequestError.resourceNotFound(sessionId)
    return found
  }

  /** One turn: what the person asked, read outside the notes Mako adds for the model. */
  async function turn(current, prompt) {
    const text = prompt.filter((block) => block.type === "text").map((block) => block.text).join("\n")
    keep(current, { sessionUpdate: "user_message_chunk", content: { type: "text", text } })
    return answer(current, prompt, text.replace(/<mako-local-control>[\s\S]*?<\/mako-local-control>/g, ""))
  }

  async function answer(current, prompt, text) {
    const image = prompt.find((block) => block.type === "image")
    if (image) return say(current, image.data === IMAGE ? "red 4, blue 2" : "The image did not arrive intact.")
    // A file comes as a link to where Mako staged it (its declared `attachments.files`), opened as a model's read tool
    // would; the files flow asks for the code each one holds, in the order they're attached.
    const links = prompt.filter((block) => block.type === "resource_link")
    if (links.length) return say(current, links.map(({ name, uri }) => {
      const path = uri.startsWith("file:") ? fileURLToPath(uri) : undefined
      if (!path || !existsSync(path)) return `${name} did not arrive.`
      return /\b[A-Z]+-[0-9A-F]{4}\b/.exec(readFileSync(path, "latin1"))?.[0] ?? `${name} holds no code.`
    }).join("\n"))
    const sleep = /sleep (\d+)/.exec(text)
    if (sleep) {
      const done = await terminal(current, Number(sleep[1]))
      if (!done) return "cancelled"
      return finish(current, "DONE")
    }
    if (current.mode === "plan") return plan(current, text)
    if (/implement the plan/i.test(text)) return build(current)
    const objective = /<objective>\n([\s\S]*?)\n<\/objective>/.exec(text)
    if (objective) return pursue(current, text, objective[1])
    if (text.includes("```mako-review")) return review(current)
    const remember = /Remember the marker (\S+?)\./.exec(text)
    if (remember) return say(current, "ACK")
    if (/what marker/i.test(text)) return say(current, recall(current, /Remember the marker (\S+?)\./) ?? "I don't know.")
    if (/what word did I ask you/i.test(text)) return say(current, recall(current, /Also put the word (\S+?) in your final reply/) ?? "I don't know.")
    if (/what codename did I give/i.test(text)) return say(current, recall(current, /My codename for this project is (\S+?);/) ?? "I don't know.")
    return say(current, "OK")
  }

  /**
   * The last thing the person asked that `pattern` finds, among the session's own messages and, for a session
   * continued from a transcript, in the transcript its first turn names, which it reads as a model would.
   */
  function recall(current, pattern) {
    const said = saved(current.id).filter((update) => update.sessionUpdate === "user_message_chunk").map((update) => update.content.text)
    const read = said.flatMap((text) => [...text.matchAll(/ is in (\S+\.md)\. /g)].map(([, path]) => (existsSync(path) ? readFileSync(path, "utf8") : "")))
    return [...read, ...said].map((text) => pattern.exec(text)?.[1]).filter(Boolean).at(-1)
  }

  const steered = (text) => /Also put the word (\S+?) in your final reply/.exec(text)?.[1] ?? ""
  /**
   * A turn's last words, with the word each message sent into it asked for. A message sent after them finds the turn
   * over, as a model's finished reply is: refused, so it goes as the next message rather than taken and never answered.
   */
  const finish = (current, text) => {
    if (current.running) current.running.closing = true
    return say(current, [text, ...(current.running?.steers ?? []).map(steered)].filter(Boolean).join(" "))
  }

  /** A foreground `sleep`, as a terminal tool; false when Stop ended it. */
  async function terminal(current, seconds) {
    const toolCallId = randomUUID()
    const command = `sleep ${seconds}`
    await send(current, { sessionUpdate: "tool_call", toolCallId, title: command, kind: "execute", status: "in_progress", rawInput: { command } })
    const child = spawn("sleep", [String(seconds)], { stdio: "ignore" })
    const ended = await new Promise((resolve) => {
      child.once("exit", () => resolve(true))
      current.running.cancel = () => { child.kill(); resolve(false) }
    })
    await send(current, { sessionUpdate: "tool_call_update", toolCallId, status: ended ? "completed" : "failed" })
    return ended
  }

  /** Plan mode: propose, ask to build, and build what was approved. */
  async function plan(current, text) {
    const asked = /named (\S+) in the current folder containing exactly (\S+?)\./.exec(text)
    if (!asked) return say(current, "What should the plan do?")
    const [, name, content] = asked
    const toolCallId = randomUUID()
    const proposal = `${PLAN_STEP} ${content} to ${name}.`
    await send(current, { sessionUpdate: "tool_call", toolCallId, title: "write_plan", kind: "think", status: "completed", rawInput: { plan: proposal } })
    // While it waits on the answer it takes no other prompt, as agy 1.5.22 doesn't (`steer-waiting`).
    if (current.running) current.running.asking = true
    const chosen = await client.requestPermission({
      sessionId: current.id,
      toolCall: { toolCallId, title: "Build the plan?", kind: "switch_mode", rawInput: { plan: proposal } },
      options: [{ optionId: "build", name: "Build it", kind: "allow_once" }, { optionId: "keep-planning", name: "Keep planning", kind: "reject_once" }],
    }).finally(() => { if (current.running) current.running.asking = false })
    if (chosen.outcome.outcome !== "selected" || chosen.outcome.optionId !== "build") return say(current, "Kept planning.")
    current.mode = "full"
    await send(current, { sessionUpdate: "current_mode_update", currentModeId: "full" })
    return build(current)
  }

  /** Mako's review: each guard the uncommitted diff removes is a finding where it stood. */
  function review(current) {
    const diff = execFileSync("git", ["diff", "--unified=0", "HEAD"], { cwd: current.cwd, encoding: "utf8" })
    const findings = []
    let path
    let line = 0
    for (const row of diff.split("\n")) {
      path = /^\+\+\+ b\/(.+)$/.exec(row)?.[1] ?? path
      const hunk = /^@@ -(\d+)/.exec(row)
      if (hunk) line = Number(hunk[1])
      if (path && /^-\s*if \(.*\) return/.test(row))
        findings.push({ title: "The change removes a guard", body: `\`${row.slice(1).trim()}\` is gone, so an empty list now divides by zero.`, path, line, priority: 1 })
    }
    const block = JSON.stringify({ summary: findings.length ? "The change drops a guard." : "The diff is sound.", findings }, null, 2)
    return say(current, `I read the diff.\n\n\`\`\`mako-review\n${block}\n\`\`\``)
  }

  /** Mako's goal loop: the first turn looks around, the next writes the file and reports the goal met. */
  function pursue(current, text, objective) {
    const asked = /named (\S+) in the current folder containing exactly (\S+?)\./.exec(objective)
    if (!asked) return say(current, "The objective names no file to write.\nGoal: blocked — what file should I write?")
    const [, name, content] = asked
    if (text.startsWith("Mako set a goal")) return say(current, `${name} isn't there yet.\nGoal: working`)
    writeFileSync(join(current.cwd, name), content)
    return say(current, `Wrote ${name}.\nGoal: complete — ${name} contains ${content}`)
  }

  /** Builds the session's last plan, as a model reading its history would. */
  function build(current) {
    const proposals = saved(current.id).filter((update) => update.sessionUpdate === "tool_call" && update.title === "write_plan")
    const step = new RegExp(`${PLAN_STEP} (\\S+) to (\\S+)\\.`).exec(proposals.at(-1)?.rawInput.plan ?? "")
    if (!step) return say(current, "There is no plan to build.")
    writeFileSync(join(current.cwd, step[2]), step[1])
    return finish(current, `Built ${step[2]}.`)
  }

  return {
    async initialize() {
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
        agentInfo: { name: "stand-in", version: "1.0.0" },
      }
    },
    async authenticate() {
      return {}
    },
    async newSession({ cwd }) {
      const id = randomUUID()
      open(id)
      writeFileSync(file(id), "")
      sessions.set(id, { id, cwd, mode: MODES.currentModeId })
      return { sessionId: id, modes: MODES, configOptions: OPTIONS }
    },
    async loadSession({ sessionId, cwd }) {
      if (!existsSync(file(sessionId))) throw RequestError.resourceNotFound(sessionId)
      open(sessionId)
      const current = { id: sessionId, cwd, mode: MODES.currentModeId }
      sessions.set(sessionId, current)
      for (const update of saved(sessionId)) await client.sessionUpdate({ sessionId, update })
      return { modes: { ...MODES, currentModeId: current.mode }, configOptions: OPTIONS }
    },
    async setSessionMode({ sessionId, modeId }) {
      if (!MODES.availableModes.some((mode) => mode.id === modeId)) throw RequestError.invalidParams({ modeId })
      session(sessionId).mode = modeId
      return {}
    },
    async prompt({ sessionId, prompt }) {
      const current = session(sessionId)
      // A message sent while a turn runs joins it, and is answered when it ends.
      if (current.running?.asking)
        throw RequestError.internalError(undefined, `Can't add this prompt to session ${sessionId}: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again`)
      if (current.running?.closing)
        throw RequestError.internalError(undefined, `Can't add this prompt to session ${sessionId}: the running prompt has already answered; send this prompt again once it ends`)
      if (current.running) {
        const text = prompt.filter((block) => block.type === "text").map((block) => block.text).join("\n")
        keep(current, { sessionUpdate: "user_message_chunk", content: { type: "text", text } })
        current.running.steers.push(text)
        return { stopReason: await current.running.ended }
      }
      let end
      current.running = { steers: [], ended: new Promise((resolve) => { end = resolve }) }
      await client.sessionUpdate({ sessionId, update: { sessionUpdate: "config_option_update", configOptions: OPTIONS } })
      const stopReason = (await turn(current, prompt)) === "cancelled" ? "cancelled" : "end_turn"
      current.running = undefined
      end(stopReason)
      return { stopReason }
    },
    async cancel({ sessionId }) {
      sessions.get(sessionId)?.running?.cancel?.()
    },
    // A side question: answered from the session's messages on a side chain,
    // while a turn runs or not, and never kept in the session.
    async extMethod(method, params) {
      if (method !== "_stand-in/btw" && method !== "stand-in/btw") throw RequestError.methodNotFound(method)
      const current = session(params.sessionId)
      const question = String(params.question)
      const marker = recall(current, /Remember the marker (\S+?)\./)
      const codename = /My side codename is (\S+?)\./.exec(question)?.[1]
      const reply = /what side codename/i.test(question) ? `Your side codename is ${codename ?? "unknown"}.`
        : /marker/i.test(question) ? `The marker is ${marker ?? "unknown"}.`
        : `Side answer to: ${question.split("\n").at(-1)}`
      const words = reply.split(/(?<= )/)
      for (const word of words) {
        await client.sessionUpdate({ sessionId: current.id, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: word } }, _meta: { "stand-in/chain": "side" } })
        if (/slowly/i.test(question)) await new Promise((resolve) => setTimeout(resolve, 400))
      }
      return { answer: reply }
    },
  }
}, ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))
