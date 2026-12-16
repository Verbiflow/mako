// An ACP agent that plays what agy 1.5.24 does around the turns Mako carries on (`test-acp-turn-recovery.ts`):
// - `FIXTURE_SIGNED_OUT`: every session it's asked to open needs a sign-in (`auth_required`), as agy answers for an
//   account with no sign-in, one Google refused, and one whose refresh never reached Google;
// - a prompt naming FAIL says, as its reply, the failure that ended its turn ("⚠ agent executor error: …"), then ends
//   it `end_turn`, as agy does whatever ended it;
// - a prompt naming SLOW runs until it's cancelled or the process ends;
// - `FIXTURE_SILENT_MODEL`: a model that stops answering, as Gemini did under agy 1.5.22 on 2026-12-07. A prompt naming
//   LONG <ms> first runs a command that says nothing for <ms>, then every prompt hangs without a word until it's
//   cancelled or another prompt comes, which ends it `end_turn` as agy ends the running prompt for a steer.
// Each prompt's text is appended to `FIXTURE_PROMPTS`, one per line, with the process's pid.
import { appendFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { Readable, Writable } from "node:stream"
import { AgentSideConnection, RequestError, ndJsonStream } from "@agentclientprotocol/sdk"

const FAILURE = "\n⚠ agent executor error: generating and executing: UNAUTHENTICATED (code 401): Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential. See https://developers.google.com/identity/sign-in/web/devconsole-project.\n"
let sessionId = randomUUID()
let release = () => {}
/** The prompt the silent model holds, ended by a cancel or by the next prompt. */
let held

// Record only fixture markers from the agent side of the ACP connection.
function opening(method, params) {
  if (!process.env.FIXTURE_OPENINGS) return
  const text = params._meta?.antigravity?.systemPrompt?.append ?? ""
  const mark = text.includes("Project A") ? "A" : text.includes("Project B") ? "B" : "missing"
  appendFileSync(process.env.FIXTURE_OPENINGS, `${method} ${mark} ${text.includes("agents_start") ? "routes" : "no-tools"}\n`)
}

new AgentSideConnection((connection) => ({
  async initialize() {
    return { protocolVersion: 1, agentCapabilities: { loadSession: true, ...process.env.FIXTURE_OPENINGS && { _meta: { antigravity: { systemPrompt: { append: true } } } } }, authMethods: [{ id: "oauth-personal", name: "Log in with Google" }] }
  },
  async newSession(params) {
    opening("new", params)
    if (process.env.FIXTURE_SIGNED_OUT) throw RequestError.authRequired()
    return { sessionId }
  },
  async loadSession(params) {
    opening("load", params)
    if (process.env.FIXTURE_SIGNED_OUT) throw RequestError.authRequired()
    sessionId = params.sessionId
    return {}
  },
  async authenticate() {
    return {}
  },
  async setSessionMode() {
    return {}
  },
  async prompt({ prompt }) {
    const text = prompt.map((block) => block.type === "text" ? block.text : "").join("")
    if (process.env.FIXTURE_PROMPTS) appendFileSync(process.env.FIXTURE_PROMPTS, `${process.pid} ${text.replace(/\s+/g, " ").trim()}\n`)
    if (process.env.FIXTURE_SILENT_MODEL) {
      held?.("end_turn")
      const long = /LONG (\d+)/.exec(text)
      if (long) {
        const toolCallId = randomUUID()
        await connection.sessionUpdate({ sessionId, update: { sessionUpdate: "tool_call", toolCallId, title: "render on Modal", kind: "execute", status: "in_progress" } })
        await new Promise((resolve) => setTimeout(resolve, Number(long[1])))
        await connection.sessionUpdate({ sessionId, update: { sessionUpdate: "tool_call_update", toolCallId, status: "completed" } })
      }
      return { stopReason: await new Promise((resolve) => { held = resolve }) }
    }
    if (text.includes("SLOW")) {
      await new Promise((resolve) => { release = resolve })
      return { stopReason: "cancelled" }
    }
    await connection.sessionUpdate({ sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: text.includes("FAIL") ? FAILURE : "Done." } } })
    return { stopReason: "end_turn" }
  },
  async cancel() {
    release()
    held?.("cancelled")
    held = undefined
  },
}), ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))
