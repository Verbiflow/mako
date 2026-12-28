import "./lib/scratch-git.mjs"
// An Antigravity session goes on in another folder, as a Thread's move into its worktree needs: the real agy through
// Mako's live driver, in a sealed home against the scripted Gemini endpoint (no account; nothing leaves this machine).
// A session with a subagent is made in one folder and reopened in another, then back in the first. Each time the model
// must hear what came before, be told the folder it's in now and not the one it left, and have its command run there;
// and so must each subagent it messages, one made after the first move too. The folders have names agy spells in its own
// way. agy itself goes on listing the first folder as a workspace to write files in (1.6.4), or runs commands there too
// (up to 1.5.32), so this fails without `moveAgyConversation`. An added folder is told of only while it's there, and a
// session with a subagent that can't be moved isn't opened at all.
//
//   MAKO_HARNESS_BUILDS=<Mako's own copies> npx tsx scripts/test-antigravity-relocate-live.ts
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"
import type { JsonObject } from "@mako/host/contracts/json"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import { agySubagentsFolder } from "@mako/sessions"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed } from "./harness-sandbox.ts"
import { pointAt, shellCall } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

type Session = { nativeId: string; nativePath: string }
/** Something of the conversation's, of the subagent it began with, and of the one it made after moving. */
type Each<T> = { main: T; helper: T; later: T }
const none = <T>(): Each<T[]> => ({ main: [], helper: [], later: [] })
const driver = sealedDrivers().get("antigravity")!
const call = (name: string, args: JsonObject): ScriptedReply => ({ call: { id: `call_${randomUUID().slice(0, 8)}`, name, arguments: args } })

if (!driver.available(process.cwd())) console.log("Antigravity relocate: skipped, agy is not installed")
else await sandboxed("mako-agy-relocate", "antigravity", async ({ root, home, project, env, scrub }) => {
  /** What the conversation's model and its subagents' heard this turn, and what each does with it. */
  let heard = none<string>()
  let does = none<ScriptedReply>()
  const model = await scriptedModel({ reply: (request) => {
    const whose = request.includes("Remember the word amber.") ? "main" : request.includes("Say ready.") ? "helper" : "later"
    heard[whose].push(request)
    return does[whose].shift() ?? { text: "The word is amber." }
  } })
  await pointAt("antigravity", { root, home, project, env, scrub }, model.url, env, "relocate")

  /** One turn in `cwd`, in the session it resumes if any. */
  const turn = async (cwd: string, prompt: string, steps: Partial<Each<ScriptedReply[]>>, resume?: Session): Promise<Session> => {
    heard = none()
    does = { ...none(), ...steps }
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
      const done = () => Object.values(does).every((steps) => !steps.length) && session()?.status === "ready"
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

  /** The folders a request names as its workspaces, which agy sorts by name, and the one it says commands run in. */
  const told = (request: string) => {
    const [, listed = "", commands = ""] = /Workspaces:\\n(.*?)\\nCommand Working Directory: (.*?)\\n/.exec(request) ?? []
    return { workspaces: listed.split("\\n").map((line) => line.replace(/^- /, "")).sort(), commands }
  }

  const [first, moved, added] = [join(root, "first (app)'s !x"), join(root, "moved [app]*~$ (2)"), join(root, "a folder added to the session, with a long enough name for two bytes of length".padEnd(130, "."))]
  for (const folder of [first, moved, added]) mkdirSync(folder)
  const pwd = () => ({ call: shellCall("antigravity", "pwd") })
  const message = (to: string) => call("send_message", { Recipient: to, Message: "Say where you are." })
  try {
    const made = await turn(first, "Remember the word amber.", {
      main: [call("invoke_subagent", { TypeName: "self", Role: "Helper", Prompt: "Say ready." })], helper: [{ text: "Ready." }] })
    assert.deepEqual(told(heard.main[0]!), { workspaces: [first], commands: first })
    const helpers = () => readdirSync(agySubagentsFolder(dirname(dirname(made.nativePath)), made.nativeId)).map((name) => basename(name, ".json"))
    const [helper] = helpers()
    assert.ok(helper, "its subagent has a record")

    /** Goes on in `cwd` with these steps after a command in it: it and every subagent that ran are told `workspaces`. */
    const goesOn = async (cwd: string, steps: Partial<Each<ScriptedReply[]>>, workspaces = [cwd]) => {
      const now = await turn(cwd, "Which word did I ask you to remember, and where are you?", { ...steps, main: [pwd(), ...steps.main ?? []] }, made)
      assert.equal(now.nativeId, made.nativeId, "the same session goes on")
      assert.ok(heard.main[0]!.includes("The word is amber."), "with its turns")
      for (const [who, requests] of Object.entries(heard)) {
        if (!requests.length) continue
        assert.deepEqual(told(requests[0]!), { workspaces: who === "main" ? workspaces : [cwd], commands: cwd }, `${who}'s request names ${basename(cwd)} and no folder it left`)
        assert.ok(requests[1]!.split(cwd).length > requests[0]!.split(cwd).length, `${who}'s command ran in ${basename(cwd)}`)
      }
    }
    await goesOn(moved, { main: [message(helper), call("invoke_subagent", { TypeName: "self", Role: "Later", Prompt: "Say set." })], helper: [pwd()], later: [pwd()] })
    const later = helpers().find((each) => each !== helper)
    assert.ok(later, "and so has the one made after the move")
    await goesOn(first, { main: [message(helper), message(later)], helper: [pwd()], later: [pwd()] })

    // A folder added to the session, as `--add-dir` does: told of while it's there, and again once it is back.
    const db = new DatabaseSync(made.nativePath)
    const field = (number: number, value: Buffer) => { assert.ok(value.length > 127 && value.length < 16_384); return Buffer.concat([Buffer.from([(number << 3) | 2, (value.length & 127) | 128, value.length >> 7]), value]) }
    const uri = Buffer.from(pathToFileURL(added).href)
    db.prepare("UPDATE trajectory_metadata_blob SET data = CAST(data || ? AS BLOB) WHERE id = 'main'").run(Buffer.concat([field(1, field(1, uri)), field(7, uri)]))
    db.close()
    renameSync(added, `${added} away`)
    await goesOn(moved, {})
    renameSync(`${added} away`, added)
    await goesOn(first, {}, [first, added].sort())

    // One subagent that can't be moved, and the session isn't opened: the Thread forks instead.
    writeFileSync(join(dirname(made.nativePath), `${later}.db`), "")
    await assert.rejects(turn(moved, "Where are you?", {}, made), /couldn't be moved/)
    assert.deepEqual(heard, none(), "and its model hears nothing")
    console.log("PASS: an Antigravity session and its subagents go on in another folder and back, told that folder and no other they left")
  } finally {
    await model.close()
  }
})
