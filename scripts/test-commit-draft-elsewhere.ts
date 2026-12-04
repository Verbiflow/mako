import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { Git } from "@mako/git"
import { encodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import type { CommitDraftKept, CommitEvidenceRequest } from "@mako/host/contracts/utility-models"
import { GitDrafting, type DraftingElsewhere } from "@mako/host/git/drafting"
import { languageUtilityModel } from "@mako/host/git/utility-work"
import { MockLanguageModelV4 } from "ai/test"

/**
 * A cloud folder's commit draft, written by this Mac's model from what its machine reads of the changes
 * (`GitDrafting.commitMessageFrom`): the machine reads the evidence and keeps the draft, so its Commit commits exactly
 * what the message describes; changes that moved meanwhile refuse the draft; a machine from before this says so.
 */

// The machine's Commit commits as whoever Git names: a runner has no identity of its own.
Object.assign(process.env, { GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.test", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.test" })

const run = promisify(execFile)
const root = await mkdtemp(join(tmpdir(), "mako-commit-elsewhere-"))
const git = (...args: string[]) => run("git", args, { cwd: root })

let seen = ""
const mock = new MockLanguageModelV4({
  doGenerate: async (options) => {
    seen = options.prompt.flatMap((message) => (message.role === "user" ? message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])) : [])).join("\n")
    const reply = { action: "finish", result: { message: "Retry failed charges with backoff" }, requests: [], notes: "" }
    return { content: [{ type: "text", text: JSON.stringify(reply) }], finishReason: { unified: "stop", raw: "stop" }, usage: { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 10, text: 10, reasoning: 0 } }, warnings: [] }
  },
})
const model = languageUtilityModel(mock, { connection: { provider: "openai-compatible", model: "fixture", contextTokens: 32_000 }, via: "Fixture" })
const thisMac = new GitDrafting(new Git(), { resolve: async () => ({ kind: "ready", model }) })
// The machine reads evidence and keeps drafts: it holds no model connection of the person's.
const machine = new GitDrafting(new Git(), { resolve: async () => ({ kind: "unavailable", reason: "A machine holds no model connection." }) })
const caller = "gateway:desktop:device-1"

/** The machine as the conversation's route reaches it; `between` runs after it read the evidence. */
const folderOf = (between?: () => Promise<void>): DraftingElsewhere => ({
  async call(channel, args) {
    if (channel === "mako:git-draft-evidence") {
      // SAFETY: `commitMessageFrom` sends this call its one input, a `CommitEvidenceRequest`.
      const value = encodeRuntimeValue(await machine.evidence(caller, args[0] as CommitEvidenceRequest))
      await between?.()
      return { value }
    }
    if (channel === "mako:git-draft-keep") {
      // SAFETY: `commitMessageFrom` sends this call its one input, a `CommitDraftKept`.
      return { value: encodeRuntimeValue(await machine.keep(caller, args[0] as CommitDraftKept)) }
    }
    throw new Error(`unexpected ${channel}`)
  },
})
const input = (requestId: string) => ({ requestId, cwd: root })

try {
  await git("init", "-q")
  await writeFile(join(root, "charges.ts"), "export const RETRY_CHANGE = [2, 8, 30]\n")
  await git("add", "charges.ts")
  await git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "Initial")

  // 1. Written here from the machine's evidence; the machine's Commit commits exactly what it describes.
  await writeFile(join(root, "charges.ts"), "export const RETRY_CHANGE = [2, 8, 30, 60]\n")
  const drafted = await thisMac.commitMessageFrom("window-1", input("2f0c6a1e-8b4d-4c7a-9e21-5d0b7f9a6c13"), folderOf())
  assert.equal(drafted.message, "Retry failed charges with backoff")
  assert.equal(drafted.scope, "working-tree")
  assert.equal(drafted.files, 1)
  assert.match(seen, /RETRY_CHANGE/, "the model read the machine's changes")
  await writeFile(join(root, "later.ts"), "not described by the draft\n")
  await machine.commit(caller, root, drafted.message)
  const { stdout: files } = await git("show", "--name-only", "--format=%s", "HEAD")
  assert.match(files, /^Retry failed charges with backoff\n\ncharges\.ts\n$/, "the commit holds what the draft described, nothing after")

  // 2. Changes staged on the machine while the message was written: the draft isn't kept.
  await writeFile(join(root, "charges.ts"), "export const RETRY_CHANGE = [1]\n")
  await assert.rejects(thisMac.commitMessageFrom("window-1", input("3f0c6a1e-8b4d-4c7a-9e21-5d0b7f9a6c13"), folderOf(() => git("add", "later.ts").then(() => {}))), /changed since this draft/i)

  // 3. A machine from before drafting here: said, never a raw refusal.
  const older: DraftingElsewhere = { call: async () => { throw new Error("This host has no such call") } }
  await assert.rejects(thisMac.commitMessageFrom("window-1", input("4f0c6a1e-8b4d-4c7a-9e21-5d0b7f9a6c13"), older), /older Mako, which can't hand its changes/)
  console.log("commit draft elsewhere: ok")
} finally {
  await rm(root, { recursive: true, force: true })
}
