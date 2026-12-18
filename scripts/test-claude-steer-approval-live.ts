// A steer never cancels an open approval card. On the real Claude Code CLI through Mako's own driver, in a sealed home
// against the scripted model (no account; nothing leaves this machine): the model asks to run a command, which waits on
// the person's approval; the person steers meanwhile. The card stays open and the turn keeps running; once it's
// allowed, the command runs and the model hears the steer at its next step, with the command's output. Before, a
// person's steer on Claude Code stopped the turn, which cancelled the card.
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/test-claude-steer-approval-live.ts
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LivePermissionRequest } from "@mako/host/contracts/providers-acp"
import { installClaude } from "@mako/host/harnesses/claude/index"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel } from "./scripted-model.ts"

const driver = sealedDrivers([installClaude]).get("claude")
assert.ok(driver)
if (!driver.available(process.cwd())) {
  console.log("SKIP: Claude Code isn't installed here")
  process.exit(0)
}

await sandboxed("mako-claude-steer-approval", "claude", async (sandbox) => {
  const written = join(sandbox.project, "approved.txt")
  const heard: { at: number; text: string }[] = []
  const model = await scriptedModel({
    reply: (text) => {
      heard.push({ at: Date.now(), text })
      if (text.includes("STEER-APPROVAL")) return { text: "Heard you." }
      if (text.includes("call_write")) return { text: "Done." }
      return { text: "Writing it.", call: { id: "call_write", name: "Bash", arguments: { command: `echo approved-ran > ${written} && echo WROTE-IT`, description: "Write it", timeout: 60_000 } } }
    },
    answers: SCRIPTED_GETS,
  })
  const env = { ...sandbox.env }
  await pointAt("claude", sandbox, model.url, env, "claude-steer-approval-test")
  Object.assign(env, { CLAUDE_CONFIG_DIR: join(sandbox.home, ".claude"), ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "claude-steer-approval-test" })
  for (const key of ["HOME", "CLAUDE_CONFIG_DIR"] as const)
    if (!env[key]?.startsWith(sandbox.home)) throw new Error(`Claude's ${key} is outside its sealed home; nothing was started`)

  const id = randomUUID()
  const events: LiveDriverEvent[] = []
  const session = () => events.findLast((event) => event.type === "live-session")?.session
  const until = async (ready: () => boolean, what: string, timeoutMs = 30_000) => {
    for (const deadline = Date.now() + timeoutMs; !ready(); await delay(10))
      if (Date.now() > deadline) throw new Error(`Timed out: ${what} (${session()?.status}/${session()?.connection})`)
  }
  const asked = (): LivePermissionRequest | undefined => events.findLast((event) => event.type === "live-permission")?.request
  const ended = () => events.filter((event) => event.type === "live-permission-ended")
  try {
    await driver.start(sandbox.project, admitted("claude", {
      conversationId: id, emit: (event) => events.push(event), modeId: "default",
      mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env }))
    await driver.prompt(id, "Write the file you are given.", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    await until(() => asked() !== undefined, "the command's approval card")
    const card = asked()!
    assert.equal(session()?.status, "running")

    const steering = driver.steering
    assert.ok(steering.kind === "supported")
    const sent = Date.now()
    const result = await steering.steer(id, { id: randomUUID(), expectedRunId: session()?.nativeRunId ?? "", text: "STEER-APPROVAL also say you heard this", attachments: [] })
    assert.equal(result.kind, "accepted", "Claude took the steer into its queue")
    const taken = Date.now() - sent
    await delay(2_000)
    assert.deepEqual(ended(), [], "the approval card is still open")
    assert.equal(session()?.status, "running", "the turn still runs")
    assert.equal(existsSync(written), false, "and the command still waits on the person")

    const allow = card.options.find((option) => /allow/i.test(`${option.kind} ${option.optionId}`)) ?? card.options[0]
    assert.ok(allow)
    let reported: unknown
    await driver.permission(id, card.id, { kind: "choice", optionId: allow.optionId }, { assertCurrent: () => {}, report: (outcome) => { reported = outcome } })
    assert.ok(reported, "the person's answer reached the card")
    await until(() => heard.some((each) => each.text.includes("STEER-APPROVAL")), "the model to hear the steer")
    await until(() => session()?.status === "ready", "the turn to end")
    assert.equal(existsSync(written), true, "the approved command ran")
    const steered = heard.find((each) => each.text.includes("STEER-APPROVAL"))!
    assert.ok(steered.text.includes("WROTE-IT"), "the model heard the steer at its next step, with the command's output")
    console.log(`PASS: a steer sent while Claude Code waited on an approval was taken in ${taken} ms; the card stayed open, and once allowed the command ran and the model heard the steer at its next step`)
  } finally {
    await Promise.resolve(driver.close(id)).catch(() => {})
    await driver.stop?.()
    await model.close()
  }
})
