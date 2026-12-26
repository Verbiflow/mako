import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { z } from "zod"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import { RuntimeThreads, type ClientSessionOverSockets } from "@mako/protocol"
import { Git } from "@mako/git"
import { CloudConversations } from "@mako/host/conversations/cloud-conversations"
import { CloudStartPlans } from "@mako/host/conversations/cloud-start-plan"
import { accessWords, awayWords, staysWords } from "@mako/host/contracts/cloud-start"
import type { CloudRepository } from "@mako/host/contracts/cloud-threads"
import type { RuntimeEvent } from "@mako/host/contracts/runtime-value"
import { MoveStageInputSchema } from "@mako/host/conversations/move-arrival"
import { serveHostThroughGateway } from "@mako/host/transport/gateway"
import type { CloudAccount } from "@mako/host/usage/cloud-account-methods"
import { applyMoveCheckpoint, captureMoveCheckpoint } from "@mako/host/workspaces/move-checkpoint"

/**
 * A cloud start that says what it starts from and what stays here (`CloudStartPlans`), and one that brings the folder's
 * changes (`CloudPlacement.bring`): on real repositories, the folder's checkout captured as a move captures it, sent,
 * and laid over a real clone of its remote by the machine before its harness starts, through the cloud router and a
 * stand-in gateway. The folder keeps its own.
 */
const scratch = await mkdtemp(join(tmpdir(), "mako-start-"))
after(() => rm(scratch, { recursive: true, force: true }))
const git = new Git()
/** What a start asks its machine, as far as the stand-in reads it; and a start step as its window hears it. */
const StartedSchema = z.object({ conversationId: z.string() }).loose()
const StepSchema = z.object({ step: z.string() }).loose()
const REPOSITORY: CloudRepository = { url: "https://github.com/acme/shop", branch: "main" }
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim()

/** A remote with `main` pushed, and a folder of it with 2 commits not pushed and 3 files not committed. */
async function project(name: string) {
  const root = join(scratch, name)
  const remote = join(root, "origin.git")
  const folder = join(root, "shop")
  await mkdir(root, { recursive: true })
  sh(root, "init", "--quiet", "--bare", "--initial-branch=main", remote)
  sh(root, "clone", "--quiet", remote, folder)
  await writeFile(join(folder, "README.md"), "shop\n")
  sh(folder, "add", ".")
  sh(folder, "commit", "--quiet", "-m", "pushed")
  sh(folder, "push", "--quiet", "origin", "main")
  for (const each of ["one", "two"]) {
    await writeFile(join(folder, `${each}.txt`), `${each}\n`)
    sh(folder, "add", ".")
    sh(folder, "commit", "--quiet", "-m", each)
  }
  await writeFile(join(folder, "README.md"), "shop, edited\n")
  await writeFile(join(folder, "staged.txt"), "staged\n")
  sh(folder, "add", "staged.txt")
  await writeFile(join(folder, "untracked.txt"), "new\n")
  await writeFile(join(folder, ".gitignore"), "")
  sh(folder, "add", ".gitignore")
  sh(folder, "commit", "--quiet", "-m", "ignore nothing", "--", ".gitignore")
  return { root, remote, folder }
}

test("a folder's plan says what a cloud start clones and what stays here: its upstream, uncommitted files and unpushed commits", async () => {
  const { folder } = await project("plan")
  sh(folder, "remote", "set-url", "origin", "git@github.com:acme/shop.git")
  const asked: string[] = []
  const plans = new CloudStartPlans({ git, isPublic: async () => false, access: async (url) => (asked.push(url), { state: "not-installed", install: "https://github.com/apps/mako/installations/new" }) })
  const plan = await plans.plan(folder)
  assert.equal(plan.kind, "clones")
  if (plan.kind !== "clones") return
  assert.deepEqual({ repository: plan.repository, base: plan.base, uncommitted: plan.uncommitted, unpushed: plan.unpushed }, { repository: "acme/shop", base: "origin/main", uncommitted: 3, unpushed: 3 })
  assert.equal(staysWords(plan), "3 uncommitted files and 3 commits")
  assert.deepEqual(accessWords(plan.access, plan.repository)?.action, "give-access", "a private repository the App can't read offers its install page before the send")
  assert.deepEqual(accessWords({ kind: "no-github" }, plan.repository), { words: `Mako doesn't know your GitHub account, so a cloud machine can't read ${plan.repository}`, action: "connect-github" }, "an account Mako knows no GitHub user of is offered Connect GitHub, never only Run on this Mac")
  await plans.plan(folder)
  assert.equal(asked.length, 1, "a refusal is kept a few seconds: Git changing doesn't ask the account again")

  sh(folder, "remote", "set-url", "origin", "https://gitlab.com/acme/shop.git")
  const away = await plans.plan(folder)
  assert.deepEqual(away, { kind: "away", why: "other-remote", remote: "gitlab.com" })
  if (away.kind === "away") assert.match(awayWords(away), /gitlab\.com, not GitHub/)
  sh(folder, "remote", "remove", "origin")
  assert.deepEqual(await plans.plan(folder), { kind: "away", why: "no-remote" })
  // A folder with no repository at all: the scratch folder itself holds this file's repositories, so it reads as a
  // project folder of them, which a cloud start can't clone either (`project-folder`).
  const plain = join(scratch, "plain")
  await mkdir(plain)
  assert.deepEqual(await plans.plan(plain), { kind: "away", why: "not-git" })
})

test("a start that brings the folder's changes leaves here what a cloud checkpoint leaves, and brings nothing while an unpushed commit holds a secret", async () => {
  const { root, remote, folder } = await project("safe")
  sh(folder, "remote", "set-url", "origin", "git@github.com:acme/shop.git")
  const plans = new CloudStartPlans({ git, isPublic: async () => true })
  await writeFile(join(folder, ".env.local"), "TOKEN=1\n")
  await writeFile(join(folder, "config.ts"), "export const api_key = 'abcdefghijklmnopqrstuvwxyz012345'\n")
  await mkdir(join(folder, "node_modules", "left-pad"), { recursive: true })
  await writeFile(join(folder, "node_modules", "left-pad", "index.js"), "module.exports = 1\n")
  const plan = await plans.plan(folder)
  assert.equal(plan.kind === "clones" && plan.held, undefined, "no unpushed commit holds a secret")
  const into = await mkdtemp(join(root, "capture-"))
  const { checkpoint, file } = await plans.capture(folder, into)
  const clone = join(root, "machine")
  sh(root, "clone", "--quiet", remote, clone)
  await applyMoveCheckpoint(git, clone, file, checkpoint, { replace: true })
  assert.equal(readFileSync(join(clone, "untracked.txt"), "utf8"), "new\n", "the folder's own files came")
  assert.equal(sh(clone, "rev-parse", "HEAD"), sh(folder, "rev-parse", "HEAD"), "its unpushed commits came")
  for (const stayed of [".env.local", "config.ts", "node_modules"]) assert.ok(!existsSync(join(clone, stayed)), `${stayed} stays on this Mac`)

  await writeFile(join(folder, ".env.production"), "TOKEN=2\n")
  sh(folder, "add", "--force", ".env.production")
  sh(folder, "commit", "--quiet", "-m", "oops", "--", ".env.production")
  const held = await plans.plan(folder)
  assert.equal(held.kind === "clones" && held.held, ".env.production", "the plan says which file holds it")
  await assert.rejects(plans.capture(folder, await mkdtemp(join(root, "capture-"))), /An unpushed commit holds \.env\.production/)
})

test("a cloud start that brings the folder's changes lays them on its machine's clone before the harness starts there, once, and the folder keeps its own", async () => {
  const { root, remote, folder } = await project("bring")
  const clone = join(root, "machine")
  sh(root, "clone", "--quiet", remote, clone)
  const before = sh(folder, "status", "--porcelain")
  const gateway = createFakeGateway({ lingerMs: 0 })
  const runtimeId = "m-0123456789abcdef.g1"
  const calls: string[] = []
  /** The checkpoints the account was sent, by hash, as the machine reads them. */
  const sent = new Map<string, string>()
  const served = await serveHostThroughGateway(await gateway.connectRuntime(), {
    runtimeId,
    build: "test",
    threads: new RuntimeThreads(),
    invoke: async (channel, args) => {
      calls.push(channel)
      if (channel === "mako:boot") return JSON.stringify({ activeTabId: "tab-1", tabs: [{ id: "tab-1", session: { meta: { cwd: clone } } }] })
      if (channel === "mako:move-stage") {
        // What the machine's `stageMove` takes, then lays: the checkpoint as the account holds it, over its clone.
        const input = MoveStageInputSchema.parse(args[0])
        assert.equal(input.folder, clone)
        assert.deepEqual(input.sessions, [], "nothing has started on the machine yet")
        await applyMoveCheckpoint(git, clone, sent.get(input.checkpoint.sha256)!, input.checkpoint, { replace: true })
        return JSON.stringify({ checkpointMs: 1, recordsMs: 0, staged: [] })
      }
      if (channel === "mako:live-start") return JSON.stringify({ session: { id: StartedSchema.parse(args[2]).conversationId, harness: args[0], cwd: args[1], status: "running" }, revision: 1, createdAt: 1, requests: [] })
      return JSON.stringify({ channel })
    },
  })
  after(() => served.close())
  const deviceId = randomUUID()
  const client = await gateway.connectClient({ kind: "client", client: "desktop", deviceId })
  const unused = () => Promise.reject(new Error("not in this test"))
  const account: CloudAccount = {
    token: async () => "token",
    gateway: () => new URL("http://gateway.invalid"),
    id: async () => "account",
    deviceId: async () => deviceId,
    session: (): ClientSessionOverSockets => ({ call: (operation) => client.call(operation), subscribe: (request) => client.subscribe(request), watch: (request) => client.watch(request), ssh: (request) => client.ssh(request), close: () => {}, wake: () => {}, probe: () => {} }),
    createThread: async (threadId) => {
      await gateway.assign(threadId, runtimeId)
      return { ready: false }
    },
    sendCheckpoint: async (_thread, checkpoint, file) => {
      const kept = join(root, `${checkpoint.sha256}.bundle`)
      await copyFile(file, kept)
      sent.set(checkpoint.sha256, kept)
      return { sent: true }
    },
    askBases: unused,
    handOverMove: unused,
    refuseMove: unused,
    moveAnswer: unused,
    threadRecords: unused,
    deviceRecords: unused,
    deviceOriginals: unused,
    readCheckpoint: unused,
    beginReturn: unused,
    releaseReturn: unused,
    cancelReturn: unused,
    giveBackReturn: unused,
    finishReturn: unused,
    archiveReturn: unused,
    returnState: unused,
    wake: () => {},
    stop: () => {},
  }
  const starts: RuntimeEvent[] = []
  const captures: string[] = []
  const router = new CloudConversations({ heardAwake: () => {},
    account: () => account,
    file: join(root, "conversations.json"),
    emit: (event) => void (event.type === "cloud-start-step" && starts.push(event)),
    repositoryOf: async () => REPOSITORY,
    capture: async (path) => {
      const into = await mkdtemp(join(root, "capture-"))
      const captured = await captureMoveCheckpoint(git, path, into)
      captures.push(captured.file)
      return { ...captured, done: () => rm(into, { recursive: true, force: true }) }
    },
  })
  after(() => router.dispose())

  const conversationId = randomUUID()
  const started = await router.route("mako:live-start", ["claude", folder, { conversationId, cloud: { bring: true } }])
  assert.ok(started.handled)
  assert.deepEqual(calls.filter((call) => call !== "mako:boot"), ["mako:move-stage", "mako:live-start"], "the clone takes the folder's changes before the harness starts in it")
  assert.deepEqual(starts.map((event) => StepSchema.parse(JSON.parse(event.payload)).step), ["preparing", "bringing", "starting"])
  assert.equal(sh(clone, "rev-parse", "HEAD"), sh(folder, "rev-parse", "HEAD"), "the unpushed commits came")
  assert.equal(sh(clone, "symbolic-ref", "--short", "HEAD"), "main")
  assert.equal(sh(clone, "status", "--porcelain"), before, "what's staged, changed and untracked reads as it does here")
  assert.equal(readFileSync(join(clone, "README.md"), "utf8"), "shop, edited\n")
  assert.equal(sh(folder, "status", "--porcelain"), before, "the folder keeps its own")
  assert.ok(captures.every((file) => !existsSync(file)), "the capture's file is gone once it's sent")
  assert.match(readFileSync(join(root, "conversations.json"), "utf8"), new RegExp(`"brought":"${[...sent.keys()][0]}"`), "remembered by its hash, so a start asked again after a crash doesn't lay it again")

  // The agent works on the machine; the start is asked again (a window that lost its answer): nothing is laid again.
  await writeFile(join(clone, "agent.txt"), "the agent's\n")
  await router.route("mako:live-start", ["claude", folder, { conversationId, cloud: { bring: true } }])
  assert.equal(calls.filter((call) => call === "mako:move-stage").length, 1)
  assert.equal(readFileSync(join(clone, "agent.txt"), "utf8"), "the agent's\n")

  // Without bring, the clone is as pushed.
  const plain = randomUUID()
  await router.route("mako:live-start", ["claude", folder, { conversationId: plain, cloud: {} }])
  assert.equal(calls.filter((call) => call === "mako:move-stage").length, 1, "a start that doesn't bring them lays nothing")
})
