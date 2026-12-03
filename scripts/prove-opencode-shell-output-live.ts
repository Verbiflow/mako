import "./lib/scratch-git.mjs"
// A running OpenCode command's output reaches its call's row before the call returns (`OpenCodeShellOutput`), on the
// real build as Mako's live driver launches it, in a sealed home against the scripted model: the model runs a command
// that prints a line every second for five seconds, and the driver's updates are read for output appended to the
// call while it still ran.
//
//   npx tsgo -b packages/host && OPENCODE_BIN_PATH=<opencode> npx tsx scripts/prove-opencode-shell-output-live.ts
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

const COMMAND = "for i in 1 2 3 4 5; do echo tick$i; sleep 1; done"
const driver = sealedDrivers().get("opencode")
assert.ok(driver, "no OpenCode driver")
if (!driver.available(process.cwd())) {
  console.log("SKIP: OpenCode isn't installed here; set OPENCODE_BIN_PATH")
  process.exit(0)
}

try {
  await sandboxed("mako-shell-output", "opencode", async (sandbox) => {
    const steps: ScriptedReply[] = [{ call: { id: "call_ticks", name: "shell", arguments: { command: COMMAND } } }, { text: "Done." }]
    const model = await scriptedModel({ reply: () => steps.shift() ?? { text: "Done." }, answers: SCRIPTED_GETS })
    const env: NodeJS.ProcessEnv = { ...sandbox.env }
    await pointAt("opencode", sandbox, model.url, env, "shell-output")
    const id = randomUUID()
    /** Each appended piece of the call's output, with whether its row was still running when it came. */
    const appended: { text: string; running: boolean }[] = []
    let ended = false
    try {
      await driver.start(sandbox.project, admitted("opencode", {
        conversationId: id, modeId: "access:full",
        emit: (event: LiveDriverEvent) => {
          const updates = event.type === "live-updates" ? event.updates : event.type === "live-update" ? [event.update] : []
          for (const update of updates) {
            if (update.kind !== "tool-update") continue
            if (update.outputAppend) appended.push({ text: update.outputAppend, running: !ended })
            if (update.status === "completed" || update.status === "failed") ended = true
          }
        },
        mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
      }, { env }))
      await driver.prompt(id, "Run the ticking command.", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
      const deadline = Date.now() + 90_000
      while (Date.now() < deadline && !ended) await delay(100)
    } finally {
      await Promise.resolve(driver.close(id)).catch(() => {})
      await model.close()
    }
    assert.ok(ended, "the call never ended")
    const live = appended.filter((piece) => piece.running).map((piece) => piece.text).join("")
    assert.ok(appended.filter((piece) => piece.running).length >= 2, `the output came in fewer than two pieces while the command ran: ${JSON.stringify(appended)}`)
    assert.match(live, /tick1[\s\S]*tick2/, "the first lines arrived while the command ran")
    console.log(`PASS: opencode's running command streamed ${appended.length} pieces into its row before it returned: ${JSON.stringify(live)}`)
  })
} finally {
  await driver.stop?.()
}
