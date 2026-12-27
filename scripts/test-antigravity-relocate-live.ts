import "./lib/scratch-git.mjs"
// An Antigravity session goes on in another folder, as a Thread's move into its worktree needs: the real agy through
// Mako's live driver, in a sealed home against the scripted Gemini endpoint (no account; nothing leaves this machine).
// A session with a subagent is made in one folder and reopened in another, then back in the first. Each time the model
// must hear what came before, be told the folder it's in now and not the one it left, and have its command run there;
// and so must the subagent it messages. agy itself goes on listing the first folder as a workspace to write files in
// (1.6.4), or runs commands there too (up to 1.5.32), so this fails without `moveAgyConversation`.
//
//   MAKO_HARNESS_BUILDS=<Mako's own copies> npx tsx scripts/test-antigravity-relocate-live.ts
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, readdirSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { JsonObject } from "@mako/host/contracts/json"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import { agySubagentsFolder } from "@mako/sessions"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed } from "./harness-sandbox.ts"
import { pointAt, shellCall } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

type Session = { nativeId: string; nativePath: string }
/** Something of the conversation's and of its subagent's. */
type Both<T> = { main: T; helper: T }
const driver = sealedDrivers().get("antigravity")!
const call = (name: string, args: JsonObject): ScriptedReply => ({ call: { id: `call_${randomUUID().slice(0, 8)}`, name, arguments: args } })

if (!driver.available(process.cwd())) console.log("Antigravity relocate: skipped, agy is not installed")
else await sandboxed("mako-agy-relocate", "antigravity", async ({ root, home, project, env, scrub }) => {
  /** What the conversation's model and its subagent's heard this turn, and what each does with it. */
  let heard: Both<string[]> = { main: [], helper: [] }
  let does: Both<ScriptedReply[]> = { main: [], helper: [] }
  const model = await scriptedModel({ reply: (request) => {
    const whose = request.includes("Remember the word amber.") ? "main" : "helper"
    heard[whose].push(request)
    return does[whose].shift() ?? { text: "The word is amber." }
  } })
  await pointAt("antigravity", { root, home, project, env, scrub }, model.url, env, "relocate")

  /** One turn in `cwd`, in the session it resumes if any. */
  const turn = async (cwd: string, prompt: string, steps: Both<ScriptedReply[]>, resume?: Session): Promise<Session> => {
    heard = { main: [], helper: [] }
    does = steps
    const id = randomUUID()
    const events: LiveDriverEvent[] = []
    const session = () => events.findLast((event) => event.type === "live-session")?.session
    const emit = (event: LiveDriverEvent) => {
      events.push(event)
      if (event.type !== "live-permission") return
      const option = event.request.options?.find((each) => /allow/i.test(`${each.kind} ${each.optionId}`))
      if (option) void Promise.resolve(driver.permission(id, event.request.id, { kind: "choice", optionId: option.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
    }
    try {
      await driver.start(cwd, admitted("antigravity", {
        conversationId: id, emit, ...resume && { resume: resume.nativeId, threadPath: resume.nativePath },
        mcpSnapshot: async () => ({ cwd, generatedAt: Date.now(), servers: [], providers: [] }),
      }, { env }))
      const from = events.length
      await driver.prompt(id, prompt, [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
      const until = Date.now() + 20_000
      const done = () => !does.main.length && !does.helper.length && session()?.status === "ready"
        && events.slice(from).some((event) => event.type === "live-session" && event.session.status === "running")
      while (!done() && session()?.status !== "failed" && Date.now() < until) await delay(50)
      assert.ok(done(), `the turn in ${basename(cwd)} ended with every step taken: ${session()?.error ?? session()?.lastStop ?? "still running"}`)
      const { nativeId, nativePath } = session()!
      assert.ok(nativeId && nativePath, "the session is on disk")
      return { nativeId, nativePath }
    } finally {
      await Promise.resolve(driver.close(id)).catch(() => {})
    }
  }

  /** The folders a request names as its workspaces, and the one it says commands run in. */
  const told = (request: string) => {
    const [, listed = "", commands = ""] = /Workspaces:\\n(.*?)\\nCommand Working Directory: (.*?)\\n/.exec(request) ?? []
    return { workspaces: listed.split("\\n").map((line) => line.replace(/^- /, "")), commands }
  }

  const first = join(root, "first app"), moved = join(root, "moved app")
  for (const folder of [first, moved]) mkdirSync(folder)
  try {
    const made = await turn(first, "Remember the word amber.", {
      main: [call("invoke_subagent", { TypeName: "self", Role: "Helper", Prompt: "Say ready." })], helper: [{ text: "Ready." }] })
    assert.deepEqual(told(heard.main[0]!), { workspaces: [first], commands: first })
    const [helper] = readdirSync(agySubagentsFolder(dirname(dirname(made.nativePath)), made.nativeId))
    assert.ok(helper, "its subagent has a record")

    for (const [cwd, left] of [[moved, first], [first, moved]] as const) {
      const now = await turn(cwd, "Which word did I ask you to remember, and where are you?", {
        main: [{ call: shellCall("antigravity", "pwd") }, call("send_message", { Recipient: basename(helper, ".json"), Message: "Say where you are." })],
        helper: [{ call: shellCall("antigravity", "pwd") }] }, made)
      assert.equal(now.nativeId, made.nativeId, "the same session goes on")
      assert.ok(heard.main[0]!.includes("The word is amber."), "with its turns")
      for (const [who, requests] of Object.entries(heard)) {
        assert.deepEqual(told(requests[0]!), { workspaces: [cwd], commands: cwd }, `${who}'s request names ${basename(cwd)} alone, not ${basename(left)}`)
        assert.ok(requests[1]!.split(cwd).length > requests[0]!.split(cwd).length, `${who}'s command ran in ${basename(cwd)}`)
      }
    }
    console.log("PASS: an Antigravity session and its subagent go on in another folder and back, told that folder alone")
  } finally {
    await model.close()
  }
})
