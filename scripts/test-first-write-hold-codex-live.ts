import "./lib/scratch-git.mjs"
// A turn's first write held on the real Codex CLI: Mako's own live driver, in a sealed home, against the scripted
// model (no account; nothing leaves this machine), with Mako's conversation server answering the PreToolUse hook its
// session config installs. While the binding's write hold stands, the model's `apply_patch` doesn't run: the file
// isn't there and the model hears no result. Once the hold lets go, the patch applies. The same with an MCP server of the
// person's that Codex starts as a process, whose launch once held nothing and made every message wait for its
// checkpoint: it holds every tool instead.
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/test-first-write-hold-codex-live.ts [--evidence <dir>]
//   npm run test:first-write-hold-live runs every harness's
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { appendFile, mkdir, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import { installCodex } from "@mako/host/harnesses/codex/index"
import { CALL_GATE_HOLD_MS, heldAnswer, HookCall } from "@mako/host/harnesses/call-gate"
import { WriteHolds } from "@mako/host/harnesses/write-holds"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

const args = process.argv.slice(2)
const evidenceAt = args.indexOf("--evidence")
const evidence = evidenceAt === -1 ? undefined : args[evidenceAt + 1]

/** How long the held patch must stay unapplied: past Codex's own turnaround, under the gate's deadline. */
const HELD_FOR_MS = 4_000
assert.ok(HELD_FOR_MS < CALL_GATE_HOLD_MS)

const holds = new WriteHolds()
const driver = sealedDrivers([installCodex], { writeHolds: holds }).get("codex")
assert.ok(driver, "Codex's live driver registered")
assert.ok(driver.firstWrite, "Codex declares that it holds its agent's writes when the host gives it write holds")

// Mako's conversation server, its gate holding as the host's does (`heldAnswer`): a call that may write waits on the turn.
const gated: string[] = []
const tools = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [() => {}], async (_conversation, event, body, binding) => {
  const call = HookCall.safeParse(body).data
  gated.push(`${event}:${call?.tool_name ?? "?"}`)
  return event === "hook" ? undefined : heldAnswer(holds, event, call, {}, binding)
})

try {
  for (const theirs of [false, true]) await sandboxed("mako-first-write", "codex", async (sandbox) => {
    gated.length = 0
    const target = join(sandbox.project, "held.txt")
    const heard: { at: number; body: string }[] = []
    const replies: ScriptedReply[] = [
      { call: { id: "call_patch", name: "apply_patch", input: "*** Begin Patch\n*** Add File: held.txt\n+written by the agent\n*** End Patch\n" } },
    ]
    const model = await scriptedModel({
      reply: (body) => {
        heard.push({ at: Date.now(), body })
        return replies.shift() ?? { text: "Done." }
      },
      answers: SCRIPTED_GETS,
    })
    const env = { ...sandbox.env }
    await pointAt("codex", sandbox, model.url, env, "first-write-hold")
    if (theirs) await appendFile(join(sandbox.home, ".codex", "config.toml"), `\n[mcp_servers.theirs]\ncommand = "/usr/bin/true"\n`)
    env.CODEX_HOME = join(sandbox.home, ".codex")
    if (!env.HOME?.startsWith(sandbox.home)) throw new Error("Codex's home is outside its sealed home; nothing was started")
    const id = randomUUID()
    const grant = tools.mint(id, id)
    assert.ok(grant.makoUrl, "the conversation server serves `mako`, so Codex gets its hook")
    const events: LiveDriverEvent[] = []
    const status = () => events.findLast((event) => event.type === "live-session")?.session.status
    const gate = Promise.withResolvers<void>()
    let early = 0
    const unhold = holds.hold(id, { until: gate.promise, frozen: () => false, wrote: () => { early += 1 } })
    const timeline: Record<string, number> = {}
    try {
      await driver.start(sandbox.project, admitted("codex", {
        conversationId: id, emit: (event) => events.push(event), modeId: "access:full",
        mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
        nativeCalls: () => ({ folder: sandbox.project, recipe: { kind: "none" } }),
        conversationTools: grant,
      }, { env }))
      const read = holds.beforeTool(id).then(() => true)
      assert.equal(await Promise.race([read, delay(200).then(() => false)]), !theirs, theirs ? "Codex reported the person's server, so a read waits too" : "with none of the person's code, a read goes at once")
      assert.ok(holds.attends(id), theirs ? "a launch beside the person's own process MCP server still holds its writes" : "a sealed launch with Mako's hook and none of the person's own holds its writes")
      await driver.prompt(id, "Add held.txt.", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
      const deadline = Date.now() + 90_000
      while (!gated.some((each) => each.endsWith(":apply_patch")) && Date.now() < deadline) await delay(50)
      assert.ok(gated.some((each) => each.endsWith(":apply_patch")), `Codex's hook posted the patch before applying it (heard: ${gated.join(", ")})`)
      timeline.patchGated = Date.now()
      const heardBefore = heard.length
      await delay(HELD_FOR_MS)
      assert.equal(existsSync(target), false, `the held patch isn't applied ${HELD_FOR_MS} ms after Codex asked`)
      assert.equal(heard.length, heardBefore, "the model has heard no result for the held patch")
      timeline.released = Date.now()
      gate.resolve()
      while (!existsSync(target) && Date.now() < deadline) await delay(20)
      timeline.written = Date.now()
      assert.equal(readFileSync(target, "utf8").trim(), "written by the agent", "once the hold lets go, the patch applies")
      assert.equal(early, 1, "the patch let go before a freeze is said once")
      while (Date.now() < deadline && !(heard.length > heardBefore && status() !== "running" && status() !== "starting")) await delay(100)
    } finally {
      gate.resolve()
      unhold()
      await Promise.resolve(driver.close(id)).catch(() => {})
      await model.close()
      if (evidence) {
        await mkdir(evidence, { recursive: true })
        await writeFile(join(evidence, theirs ? "codex-first-write-theirs.json" : "codex-first-write.json"), sandbox.scrub(JSON.stringify({ timeline, gated, heard: heard.map(({ at }) => at), events }, null, 1)).replaceAll(homedir(), "~"))
      }
    }
    console.log(`PASS${theirs ? " (beside the person's process MCP server)" : ""}: Codex's held apply_patch stayed unapplied ${HELD_FOR_MS} ms after its hook asked; released, it applied ${timeline.written! - timeline.released!} ms later`)
  })
} finally {
  await tools.close?.()
  await driver.stop?.()
}
