// Runs the real agy in scratch homes against a scripted Gemini endpoint and settles its `/compact` as Mako's client
// does (`AcpCompaction` with `antigravityCompaction`, which reads the outcome from agy's store):
//
//   after-turn  a turn, then /compact: its checkpoint step (23) completes it
//   fresh       /compact on a conversation with nothing in it: agy answers it as a message (15), which completes it
//   failing     a turn, then /compact with the model refusing the summary call: its error step (17) fails it, worded
//
// Each also prints when the step that settled it was written, against the prompt's reply.
//
//   MAKO_AGY=/path/to/agy npx tsx scripts/prove-antigravity-compaction-live.ts     (agy 1.5.22; no account is used)
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { AcpCompaction } from "@mako/host/harnesses/acp-compaction"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { antigravityCompaction } from "@mako/host/harnesses/antigravity/compaction"
import type { LiveActionResult } from "@mako/host/contracts/live-actions"
import { rpcPeer, sandboxed, stop } from "./harness-sandbox.ts"
import { scriptedModel } from "./scripted-model.ts"

const agy = process.env.MAKO_AGY ?? ""
if (!agy) {
  console.log("SKIP: set MAKO_AGY to an agy executable (1.5.22 or later)")
  process.exit(0)
}
if (antigravityCompaction.kind !== "supported" || antigravityAcp.compaction !== antigravityCompaction) throw new Error("Antigravity's source doesn't compact through antigravityCompaction")
const spec = antigravityCompaction
const Opened = z.object({ sessionId: z.string() })
const Reply = z.object({ stopReason: z.enum(["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"]) }).loose()

async function compact(scenario: "after-turn" | "fresh" | "failing"): Promise<LiveActionResult> {
  return sandboxed("agy-compaction", "antigravity", async (sandbox) => {
    let failing = false
    const model = await scriptedModel({
      reply: () => failing ? { fail: { status: 500, message: "The scripted model refuses this call." } } : { text: "The release is on Tuesday." },
      aside: "A title",
    })
    const env: NodeJS.ProcessEnv = { ...sandbox.env, GEMINI_API_KEY: "mako-compaction-proof", GOOGLE_GEMINI_BASE_URL: model.url, AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true" }
    const launch = await antigravityAcp.launch({ appPath: process.cwd(), execPath: process.execPath, cwd: sandbox.project, env: { ...env, PATH: `${join(agy, "..")}:${env.PATH ?? ""}` }, access: antigravityAcp.access?.default })
    if (!launch) throw new Error("Antigravity's ACP source declined to launch")
    const child = spawn(agy, launch.args, { cwd: sandbox.project, env, stdio: ["pipe", "pipe", "pipe"] })
    const peer = rpcPeer(child, { jsonrpc: true, timeoutMs: 120_000, refusal: "This proof answers no request", received: () => {}, answer: () => undefined })
    try {
      await peer.call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
      if (launch.authenticateWith) await peer.call("authenticate", { methodId: launch.authenticateWith })
      const { sessionId } = Opened.parse(await peer.call("session/new", { cwd: sandbox.project, mcpServers: [] }))
      if (scenario !== "fresh") {
        Reply.parse(await peer.call("session/prompt", { sessionId, prompt: [{ type: "text", text: "Which day is the release? Don't run commands." }] }))
        await delay(1_000)
      }
      failing = scenario === "failing"
      const locate = () => antigravityAcp.resume.kind === "native" ? antigravityAcp.resume.locate({ nativeId: sessionId, cwd: sandbox.project, env }) : undefined
      let replied = 0
      const started = performance.now()
      const result = await new Promise<LiveActionResult>((resolve) => {
        const operation = new AcpCompaction(spec, (settled) => {
          if (settled.kind === "uncertain") return
          console.log(`  ${scenario}: replied at ${Math.round(replied - started)} ms, settled at ${Math.round(performance.now() - started)} ms`)
          resolve(settled)
        }, locate)
        operation.start(async () => {
          const reply = Reply.parse(await peer.call("session/prompt", { sessionId, prompt: [{ type: "text", text: spec.command }] }))
          replied = performance.now()
          return reply
        })
      })
      return result
    } finally {
      peer.close()
      await stop(child)
      await model.close()
    }
  })
}

const afterTurn = await compact("after-turn")
assert.deepEqual(afterTurn, { kind: "completed" }, "a /compact after a turn completes on its checkpoint step")
const fresh = await compact("fresh")
assert.deepEqual(fresh, { kind: "completed" }, "a /compact with nothing to compact completes on agy's answer")
const failed = await compact("failing")
assert.equal(failed.kind, "failed", "a /compact whose summary call fails fails")
assert.match(failed.kind === "failed" ? failed.reason : "", /500|refuses/i, `the failure says what the model said: ${JSON.stringify(failed)}`)
console.log(`PASS: agy's /compact settles from its store: completed after a turn, completed with nothing to compact, failed with the model's error (${JSON.stringify(failed.kind === "failed" ? failed.reason : "")})`)
