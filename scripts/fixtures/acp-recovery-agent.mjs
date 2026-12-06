// An ACP agent that plays what agy 1.5.24 does around the turns Mako carries on (`test-acp-turn-recovery.ts`):
// - `FIXTURE_SIGNED_OUT`: every session it's asked to open needs a sign-in (`auth_required`), as agy answers for an
//   account with no sign-in, one Google refused, and one whose refresh never reached Google;
// - a prompt naming FAIL says, as its reply, the failure that ended its turn ("⚠ agent executor error: …"), then ends
//   it `end_turn`, as agy does whatever ended it;
// - a prompt naming SLOW runs until it's cancelled or the process ends.
// Each prompt's text is appended to `FIXTURE_PROMPTS`, one per line, with the process's pid.
import { appendFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { Readable, Writable } from "node:stream"
import { AgentSideConnection, RequestError, ndJsonStream } from "@agentclientprotocol/sdk"

const FAILURE = "\n⚠ agent executor error: generating and executing: UNAUTHENTICATED (code 401): Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential. See https://developers.google.com/identity/sign-in/web/devconsole-project.\n"
let sessionId = randomUUID()
let release = () => {}

new AgentSideConnection((connection) => ({
  async initialize() {
    return { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [{ id: "oauth-personal", name: "Log in with Google" }] }
  },
  async newSession() {
    if (process.env.FIXTURE_SIGNED_OUT) throw RequestError.authRequired()
    return { sessionId }
  },
  async loadSession(params) {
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
    if (text.includes("SLOW")) {
      await new Promise((resolve) => { release = resolve })
      return { stopReason: "cancelled" }
    }
    await connection.sessionUpdate({ sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: text.includes("FAIL") ? FAILURE : "Done." } } })
    return { stopReason: "end_turn" }
  },
  async cancel() {
    release()
  },
}), ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))
