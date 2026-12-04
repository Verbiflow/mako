import "./lib/scratch-git.mjs"
// Grok's folder trust as Mako's own live driver meets it, on the real build against a scripted model in a sealed
// home (no account; nothing leaves this machine). Grok ignores a project's instruction files in a folder the person
// hasn't trusted, so each case reads the model's requests for the project's AGENTS.md and CLAUDE.md:
//
// - `before`: a first start in an untrusted repository. Mako asks before the session opens, the person trusts it,
//   and the first request already carries the project's files.
// - `mid`: the folder is trusted only once a turn has run, on Grok's own card (the one a start where Mako didn't ask
//   shows, `unattended`). Grok keeps a session's instructions from when it was made, so the driver says the session
//   read none of them (`projectFilesUnread`), and the next prompt carries them all in Mako's note, as the host sends
//   it (`LiveDrivers.projectFiles`). The case fails once a Grok build reads them itself, so Mako stops handing them over.
// - `declined`: the person says Start without them; the session runs without the files and Grok's own request isn't
//   asked again.
// - `trusted`: a folder already trusted starts with no card at all.
//
//   npm run harness:grok-trust [-- before mid declined trusted]
//
// It runs the `grok` first on `PATH`, as a script finds it (`grokExecutable`).
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LivePermissionRequest } from "@mako/host/contracts/providers-acp"
import { GROK_TRUST_TITLE } from "@mako/host/harnesses/grok/folder-trust"
import { controlNote } from "@mako/host/base/control-launch"
import { readingNone } from "@mako/host/contracts/instruction-reach"
import { InstructionFiles } from "@mako/host/workspaces/instruction-files"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pointAt } from "./scripted-harness-env.ts"
import { scriptedModel } from "./scripted-model.ts"

const CASES = ["before", "mid", "declined", "trusted"] as const
type Case = (typeof CASES)[number]
const named = process.argv.slice(2).flatMap((arg) => CASES.filter((name) => name === arg))
const cases: readonly Case[] = named.length ? named : CASES

const AGENTS = "TRUST-PROBE-AGENTS-MD"
const CLAUDE = "TRUST-PROBE-CLAUDE-MD"

interface Outcome {
  name: Case
  /** Whether each model request, in order, carried both project files. */
  requests: boolean[]
  /** The trust cards Mako showed, by when they came: before the first prompt was sent, or after. */
  cards: Array<"start" | "turn">
  /** The driver said the session read none of the project's files though they're trusted now. */
  unread?: boolean
  failures: string[]
}

async function project(sandbox: Sandbox): Promise<void> {
  await rm(join(sandbox.project, ".git"), { recursive: true, force: true })
  execFileSync("git", ["init", "-q"], { cwd: sandbox.project })
  await writeFile(join(sandbox.project, "AGENTS.md"), `${AGENTS}\n`)
  await writeFile(join(sandbox.project, "CLAUDE.md"), `${CLAUDE}\n`)
  execFileSync("git", ["add", "."], { cwd: sandbox.project })
  execFileSync("git", ["-c", "user.name=probe", "-c", "user.email=probe@example.com", "commit", "-qm", "probe"], { cwd: sandbox.project })
}

async function run(name: Case, sandbox: Sandbox): Promise<Outcome> {
  const outcome: Outcome = { name, requests: [], cards: [], failures: [] }
  await project(sandbox)
  const grokHome = join(sandbox.home, ".grok")
  await mkdir(grokHome, { recursive: true })
  if (name === "trusted") await writeFile(join(grokHome, "trusted_folders.toml"), `[folders."${sandbox.project}"]\ntrusted = true\n`)
  const bodies: string[] = []
  const model = await scriptedModel({ reply: (body) => {
    // Grok asks its model for a title too; only the conversation's requests carry the person's words.
    if (body.includes("Say hello")) bodies.push(body)
    return { text: "Hello." }
  } })
  const env: NodeJS.ProcessEnv = { ...sandbox.env }
  await pointAt("grok", sandbox, model.url, env, "trust-probe")
  const driver = sealedDrivers().get("grok")!
  const id = randomUUID()
  const cards: LivePermissionRequest[] = []
  let prompted = false
  /** The answer each case gives a trust card, and when. */
  const answer = (): string | undefined => {
    if (name === "declined") return "reject"
    if (name === "mid") return prompted ? "trust" : undefined
    return "trust"
  }
  const deferred: LivePermissionRequest[] = []
  const respond = (request: LivePermissionRequest, option: string) =>
    void Promise.resolve(driver.permission(id, request.id, { kind: "choice", optionId: option }, { assertCurrent() {}, report() {} })).catch(() => {})
  try {
    await driver.start(sandbox.project, admitted("grok", {
      conversationId: id, modeId: "access:full", ...name === "mid" && { unattended: true },
      emit: (event: LiveDriverEvent) => {
        if (event.type !== "live-permission" || event.request.title !== GROK_TRUST_TITLE) return
        cards.push(event.request)
        outcome.cards.push(prompted ? "turn" : "start")
        const option = answer()
        if (option) respond(event.request, option)
        else deferred.push(event.request)
      },
      mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env }))
    const turn = async (count: number, note?: string) => {
      prompted = true
      await driver.prompt(id, [note, "Say hello."].filter(Boolean).join("\n\n"), [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
      const deadline = Date.now() + 60_000
      while (Date.now() < deadline && bodies.length < count) await delay(100)
      await delay(1_000)
    }
    await turn(1)
    if (name === "mid") {
      // Grok's own card, left until a turn ran without the project's files, is answered now.
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline && !deferred.length) await delay(100)
      for (const request of deferred.splice(0)) respond(request, "trust")
      await delay(1_000)
      outcome.unread = driver.projectFilesUnread?.(id) === true
    }
    // What Mako's note carries of the project's files on the next prompt, as the host reads them for this session.
    const capability = outcome.unread ? readingNone(driver.layer.projectInstructions) : driver.layer.projectInstructions
    const block = (await new InstructionFiles(sandbox.home).reach(sandbox.project, capability)).block
    await turn(2, block && controlNote([block.text]))
  } finally {
    await Promise.resolve(driver.close(id)).catch(() => {})
    await driver.stop?.()
    await model.close()
  }
  outcome.requests = bodies.map((body) => body.includes(AGENTS) && body.includes(CLAUDE))
  const trusted = existsSync(join(grokHome, "trusted_folders.toml")) && readFileSync(join(grokHome, "trusted_folders.toml"), "utf8").includes("trusted = true")
  const expect = (what: boolean, failure: string) => { if (!what) outcome.failures.push(failure) }
  expect(outcome.requests.length === 2, `the model heard ${outcome.requests.length} turns, not 2`)
  switch (name) {
    case "before":
      expect(outcome.cards.join() === "start", `Mako asked ${outcome.cards.join() || "never"}, not once before the first prompt`)
      expect(outcome.requests.every(Boolean), "a request lacked the project's files after trust was granted before the start")
      expect(trusted, "trusted_folders.toml doesn't trust the project")
      break
    case "mid":
      expect(outcome.cards.join() === "turn", `Grok's own card came ${outcome.cards.join() || "never"}, not once a turn was asked for`)
      expect(outcome.requests[0] === false, "the first request had the project's files before trust")
      expect(outcome.unread === true, "the driver didn't say the session opened without the project's files")
      // The folder's own instructions: AGENTS.md, which stands for CLAUDE.md beside it (`instructionReach`).
      expect(bodies[1]?.includes(AGENTS) === true, "the project's files didn't reach the next request after a trust granted mid-conversation")
      expect(bodies[1]?.split(AGENTS).length === 2, "Grok read the project's files itself after a trust granted mid-conversation, so Mako's note handed them over twice: drop `projectFilesUnread` for it")
      expect(trusted, "Grok didn't save the trust granted on its own card")
      break
    case "declined":
      expect(outcome.cards.length === 1, `Mako asked ${outcome.cards.length} times after Not now, not once`)
      expect(!outcome.requests.some(Boolean), "an untrusted project's files reached the model")
      break
    case "trusted":
      expect(!outcome.cards.length, "Mako asked about a project Grok already trusts")
      expect(outcome.requests.every(Boolean), "a request lacked a trusted project's files")
      break
  }
  return outcome
}

const outcomes: Outcome[] = []
for (const name of cases) {
  const outcome = await sandboxed("grok-trust", name, (sandbox) => run(name, sandbox))
  outcomes.push(outcome)
  console.log(`${outcome.failures.length ? "FAIL" : "PASS"} ${name}: cards ${outcome.cards.join(",") || "none"}; files in requests ${outcome.requests.map((has) => has ? "yes" : "no").join(",")}${outcome.failures.map((failure) => `\n  - ${failure}`).join("")}`)
}
assert.deepEqual(outcomes.filter((outcome) => outcome.failures.length).map((outcome) => outcome.name), [], "Grok read the project's files as trust says")
