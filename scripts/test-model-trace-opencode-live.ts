import "./lib/scratch-git.mjs"
// What OpenCode's model saw, on the real OpenCode CLI: Mako's own live driver, in a sealed home, against the scripted
// model (no account; nothing leaves this machine). Mako's plugin records the requests OpenCode's `context` hook passes,
// and the driver's trace reader turns them into the turn: the system blocks OpenCode sent, Mako's among them, its tool
// list, the person's words and the model asked. The stand-in model's own copy of each request is the check.
//
//   OPENCODE_BIN_PATH=<opencode 2.4.4 or newer> npx tsx scripts/test-model-trace-opencode-live.ts
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, readdirSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import { openCodeRequestsFolder } from "@mako/host/harnesses/opencode/call-plugin"
import { installOpenCode } from "@mako/host/harnesses/opencode/index"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel } from "./scripted-model.ts"

const drivers = sealedDrivers([installOpenCode])
const tools = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [() => {}], async () => undefined)
const began = Date.now()
const recordedSince = () => (existsSync(openCodeRequestsFolder()) ? readdirSync(openCodeRequestsFolder()).map((name) => join(openCodeRequestsFolder(), name)).filter((file) => statSync(file).birthtimeMs >= began - 1000) : [])

try {
  const driver = drivers.get("opencode")
  assert.ok(driver, "OpenCode's driver is registered")
  const capability = driver.modelTrace
  assert.equal(capability.kind, "recorded")
  await sandboxed("mako-model-trace", "opencode", async (sandbox) => {
    const heard: string[] = []
    const model = await scriptedModel({ reply: (body) => (heard.push(body), { text: "Hello from the stand-in." }), answers: SCRIPTED_GETS })
    const env = { ...sandbox.env }
    await pointAt("opencode", sandbox, model.url, env, "model-trace")
    const id = randomUUID()
    const events: LiveDriverEvent[] = []
    const status = () => events.findLast((event) => event.type === "live-session")?.session.status
    try {
      await driver.start(sandbox.project, admitted("opencode", {
        conversationId: id,
        emit: (event) => { events.push(event) },
        mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
        nativeCalls: () => ({ folder: sandbox.project, recipe: { kind: "none" } }),
        conversationTools: tools.mint(id, id),
      }, { env }))
      await driver.prompt(id, "Say hello to the trace.", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
      const deadline = Date.now() + 120_000
      while (Date.now() < deadline && !(heard.some((body) => body.includes("Say hello to the trace.")) && status() !== "running" && status() !== "starting")) await delay(100)
      assert.ok(heard.some((body) => body.includes("Say hello to the trace.")), "OpenCode asked the stand-in model")
      const files = recordedSince()
      assert.equal(files.length, 1, "the plugin recorded this session's requests in Mako's folder")
      const file = files[0]!
      assert.equal(statSync(file).mode & 0o777, 0o600, "only the person can read the record")
      const session = file.slice(file.lastIndexOf("/") + 1, -".jsonl".length)
      const read = await capability.read(`${join(sandbox.home, "opencode.db")}#${session}`)
      const turn = read.turns.find((each) => each.words === "Say hello to the trace.")
      assert.ok(turn, `the trace holds the turn (turns: ${read.turns.map((each) => each.words).join(" | ")})`)
      const asked = heard.find((body) => body.includes("Say hello to the trace."))!
      const system = turn.trace.layers.filter((layer) => layer.slot === "system")
      assert.ok(system.length > 0, "OpenCode's system blocks are in the trace")
      for (const layer of system) assert.ok(asked.includes(JSON.stringify(layer.text.slice(0, 200)).slice(1, -1)), `${layer.label} is what the model was sent`)
      const toolList = turn.trace.layers.find((layer) => layer.slot === "tools")
      assert.ok(toolList, "the tool list is in the trace")
      for (const name of toolList.text.split("\n").map((line) => line.split(":")[0]!)) assert.ok(asked.includes(`"${name}"`), `the tool ${name} was in the request`)
      assert.ok(turn.trace.responses.length >= 1 && turn.trace.responses[0]!.model, "the request names its model")
      console.log(`PASS: OpenCode's request recorded and read: ${system.length} system blocks (${system.map((layer) => layer.label).join(", ")}), ${toolList.label}, model ${turn.trace.responses[0]!.model}`)
    } finally {
      await Promise.resolve(driver.close(id)).catch(() => {})
      await model.close()
    }
  })
} finally {
  for (const file of recordedSince()) rmSync(file, { force: true })
  await tools.close?.()
  for (const driver of drivers.values()) await driver.stop?.()
}
