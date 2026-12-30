import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import fs from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { mock } from "node:test"
import { DatabaseSync } from "node:sqlite"
import { Git } from "@mako/git"
import { ThreadFileHistorySchema, type PathMap, type ThreadFileHistory } from "@mako/protocol/attribution"
import type { ReturnDeparture, ReturnState } from "@mako/protocol/moves"
import type { ReceivedRecords } from "@mako/sessions/record-sync"
import { CloudReturns, type CloudReturnsOptions } from "@mako/host/conversations/cloud-returns"
import { makoNote } from "@mako/host/conversations/mako-note"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { LiveMoves } from "@mako/host/conversations/live-moves"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { noCapabilities } from "./fixtures/driver-capabilities.ts"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { hostRoute } from "@mako/host/core-route"
import { HostMethods } from "@mako/host/transport/methods"
import { CloudFollow } from "@mako/host/conversations/cloud-follow"
import { CloudWorktrees } from "@mako/host/conversations/cloud-worktrees"
import { CloudArchives } from "@mako/host/conversations/cloud-archives"
import type { CloudArchiveStep } from "@mako/host/contracts/thread-lifecycle"
import type { ArchivedThread } from "@mako/protocol/thread-listing"
import { cloudRuntimeOf, MovePlanSchema } from "@mako/host/conversations/cloud-moves"
import type { ThreadReturnStep } from "@mako/host/contracts/cloud-threads"
import { encodeRuntimeValue, type EncodedValue } from "@mako/host/contracts/runtime-value"
import { MoveIdSchema, type MoveId } from "@mako/host/contracts/thread-execution"
import { SessionIdSchema } from "@mako/host/contracts/thread-identity"
import { ThreadStore, type JournalFacts } from "@mako/host/threads/store"
import { captureMoveCheckpoint } from "@mako/host/workspaces/index"
import { captureCarry } from "@mako/host/workspaces/move-carry"
import type { MoveCheckpoint, MoveOutsideFile } from "@mako/protocol/moves"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"
import { z } from "zod"

/**
 * A Thread of this Mac's coming back from the cloud (`CloudReturns`), against the real Thread store and real
 * checkouts, with the gateway and the machine as stand-ins that keep the gateway's rule (one record per return, which
 * only goes forward). The machine's checkout replaces this Mac's worktree and the Thread runs here again, one
 * generation on; a machine that can't pack cancels it, and the machine is told to keep the Thread; records this Mac
 * can't take put the worktree back exactly and give the Thread back; an answer this Mac can't hear leaves it
 * unsettled until the next host settles it; and asked again, a return answers how it went. What this Mac must have is
 * made sure of before the cloud lets go: a worktree whose project is gone is refused with nothing asked of the cloud,
 * one whose folder went or whose project moved is made ready again, and one that can't be kept cancels the return.
 * The races: an edit made while the checkout comes down is merged in, and a follow the way back overtook lays nothing.
 * A folder with another path in the cloud is followed and laid where it left from, and one on Windows takes nothing its
 * disk can't hold. A forged carry writes nothing this Mac never sent; a file it can't write back is named and the rest still come.
 */
/** What the machine is asked to pack: the conversations going back. */
const DepartAskSchema = z.object({ conversations: z.array(z.string()) }).loose()
const root = mkdtempSync(join(tmpdir(), "mako-cloud-returns-"))
const git = new class extends Git {
  before?: (path: string, args: readonly string[]) => void
  override run(options: Parameters<Git["run"]>[0]) {
    this.before?.(options.cwd, options.args)
    // Off Windows a Windows folder's name reads as a relative one, which Git takes from the checkout it's in.
    const windows = options.env?.GIT_WORK_TREE?.startsWith("C:\\") ? { ...options.env, GIT_WORK_TREE: join(root, options.cwd) } : undefined
    return super.run(windows ? { ...options, env: windows } : options)
  }
}()
const sh = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim()
let clock = 1_000

/** The gateway's returns, by its rules, and the machine's departure and stay. */
class Cloud {
  readonly records = new Map<string, ReturnState>()
  readonly calls: Array<{ channel: string; args: readonly unknown[] }> = []
  readonly checkpoints = new Map<string, string>()
  /** The sessions pulled ahead into Mako's record store as the checkout came down, by each return. */
  readonly ahead: string[][] = []
  /** Set to make pulling ahead fail: the restore pulls it all instead. */
  aheadFails = false
  /** The machine's departure: what it packs, or why it can't. */
  depart: () => Promise<ReturnDeparture> = async () => { throw new Error("no departure set") }
  /** Set to refuse the next archive's beginning, as the gateway does a Thread at work: nothing is begun. */
  refuseBegin: string | undefined
  /** Run as a checkpoint is read, before it comes down: what happens here meanwhile. */
  reading: ((sha256: string) => Promise<void>) | undefined
  unreachable = 0
  step(move: string, next: (record: ReturnState | undefined) => ReturnState | "past"): ReturnState {
    if (this.unreachable > 0) {
      this.unreachable -= 1
      throw new Error("the network is down")
    }
    const record = this.records.get(move)
    const after = next(record)
    if (after === "past") {
      if (!record) throw new Error("This return wasn't begun")
      return record
    }
    this.records.set(move, after)
    return after
  }
}

/** A return's mark of the archive, carried along as the gateway does (`returns.ts`). */
const mark = (record: ReturnState): Pick<ReturnState, "to" | "by"> => {
  const marked: Pick<ReturnState, "to" | "by"> = {}
  if (record.to === "archive") marked.to = "archive"
  if (record.to === "archive" && record.by) marked.by = record.by
  return marked
}

/** The repository a Thread's move recorded, as GitHub names it. */
const REPOSITORY = "https://github.com/octocat/Hello-World"

/**
 * `worktree`: the Thread works in a worktree of a project, as a person's Thread does (the project at `project`, the
 * worktree on `mako/fix`), and the machine's commit wasn't pushed, so its checkpoint carries it and nothing here asks
 * the remote for it. Otherwise the checkout is a clone of its own. `branch`: the worktree's branch is named so, on the
 * remote's `main`, and the machine stays on `main`, as a continue's machine clones the branch pushed by its remote's name.
 */
const OWNER = JSON.stringify(["https://example.com", "account"])
const OTHER = JSON.stringify(["https://example.com", "other"])
/** Where the cloud holds a folder a person's Mac has: its own path. */
const samePath = ({ folder, project }: { folder: string; project?: string }) => project ?? folder
/** A journal's owner row, or none. */
const OwnerRowSchema = z.lazy(() => z.object({ owner: z.string() }).optional())

/**
 * `at`: where the worktree is instead, a path no cloud machine can make.
 * `twin`: a file the base commit has besides, whose name this disk may take for `a.txt`.
 * `owner`: the account the Thread's conversation was launched for on this Mac before it left (`journal_accounts`);
 * `signedIn`: the account this Mac is signed in to as it claims it back, `owner` unless given.
 */
function setup(name: string, options: { worktree?: boolean; branch?: string; ignoreLocal?: boolean; owner?: string; signedIn?: string; at?: string; twin?: string } = {}) {
  const folder = join(root, name)
  const remote = join(folder, "remote.git")
  const project = join(folder, "Users", "ada", "project")
  const checkout = options.at ?? join(folder, "Users", "ada", "worktrees", "fix")
  const machine = join(folder, "machine", "fix")
  sh(root, "init", "--bare", "--quiet", remote)
  const main = options.worktree ? project : checkout
  sh(root, "clone", "--quiet", remote, main)
  writeFileSync(join(main, "a.txt"), "one\n")
  if (options.ignoreLocal) writeFileSync(join(main, ".gitignore"), "local.txt\n")
  sh(main, "add", ".")
  if (options.twin) sh(main, "-c", "core.ignorecase=false", "update-index", "--add", "--cacheinfo", `100644,${sh(main, "hash-object", "-w", "a.txt")},${options.twin}`)
  sh(main, "commit", "--quiet", "-m", "base")
  sh(main, "push", "--quiet", "origin", "main")
  sh(main, "remote", "set-url", "origin", REPOSITORY)
  if (!options.worktree) sh(main, "config", `url.${remote}.insteadOf`, REPOSITORY)
  const branch = options.branch ?? "mako/fix"
  if (options.worktree) sh(project, "worktree", "add", "--quiet", "-b", branch, checkout)
  if (options.branch) sh(checkout, "branch", "--quiet", "--set-upstream-to=origin/main")
  writeFileSync(join(checkout, "a.txt"), "one, as it left this Mac\n")
  // The machine's clone went on: a commit of the agent's, pushed, and a file it left.
  sh(root, "clone", "--quiet", remote, machine)
  if (options.worktree && !options.branch) sh(machine, "checkout", "--quiet", "-b", branch)
  writeFileSync(join(machine, "a.txt"), "one, changed in the cloud\n")
  sh(machine, "commit", "--quiet", "-am", "in the cloud")
  if (!options.worktree) sh(machine, "push", "--quiet", "origin", "main")
  writeFileSync(join(machine, "b.txt"), "left by the agent\n")

  const threads = new ThreadStore(join(folder, "threads.sqlite"), { now: () => clock++, realPath: (path) => path })
  const conversation = randomUUID()
  const facts: JournalFacts = { conversationId: conversation, createdAt: clock++, harness: "codex", bindings: [{ provider: "codex", nativeId: "n-1", path: "/codex/n-1.jsonl" }] }
  const placed = threads.registerJournal(facts, threads.person())
  if (options.owner) {
    const launched = new DatabaseSync(join(folder, "threads.sqlite"))
    launched.prepare("INSERT INTO journal_accounts VALUES (?, ?, ?, ?)").run(conversation, placed.session, placed.thread, options.owner)
    launched.close()
  }
  // The move that took it there, as this Mac's store and its plan keep it.
  const cloudThread = `t-${name.padEnd(16, "0").slice(0, 16).replace(/[^0-9a-f]/g, "a")}`
  const forwardMove = MoveIdSchema.parse(randomUUID())
  const runtime = cloudRuntimeOf(cloudThread)
  threads.beginMove({ move: forwardMove, thread: placed.thread, target: { kind: "cloud", runtime }, actor: threads.person() })
  const handoff = threads.release({ operationId: randomUUID(), move: forwardMove, actor: threads.person() })
  threads.confirm({ operationId: randomUUID(), receipt: { move: forwardMove, owner: { kind: "cloud", runtime }, sessions: handoff.sessions.map((session) => ({ id: session.id, generation: session.generation + 1 })) }, actor: threads.person() })
  if (options.worktree) threads.attachWorktree({ path: checkout, thread: placed.thread, repoRoot: project, project, branch, base: sh(project, "rev-parse", "HEAD") })
  const plan: z.input<typeof MovePlanSchema> = {
    move: forwardMove, thread: placed.thread, asked: conversation, cloudThread, folder: checkout, repository: { url: REPOSITORY },
    sessions: [{ session: placed.session, conversationId: conversation, harness: "codex", nativeId: "n-1", path: "/codex/n-1.jsonl" }],
    phase: "started", handoff, began: 1, timings: {},
  }
  mkdirSync(join(folder, "moves"), { recursive: true })
  writeFileSync(join(folder, "moves", `${forwardMove}.json`), JSON.stringify(plan))

  const cloud = new Cloud()
  const device = randomUUID()
  const steps: ThreadReturnStep[] = []
  const released: string[] = []
  const captured: Array<[string, string]> = []
  const capturedWithin: string[] = []
  /** Each session filed under its folder here: which, whose, where it came, the folder, and whose it was as it was asked. */
  const refiled: string[][] = []
  /** What filing one answers; a harness that files none by folder leaves it where it is. */
  let refile = (path: string) => path
  const histories: Array<{ history: ThreadFileHistory; map: PathMap | undefined }> = []
  /** The cloud Thread's conversations, as this Mac follows them: the one that moved, and any begun there. */
  // The conversation that moved runs in the mode the person switched it to there.
  const there: Array<{ conversationId: string; harness: string; nativeId: string | undefined; mode?: string }> = [{ conversationId: conversation, harness: "codex", nativeId: "n-1", mode: "access:full" }]
  const remembered: Array<[string, string, string]> = []
  /** What the machine knows of each conversation it runs: the native session it started there. */
  const nativeThere = new Map<string, string>([[conversation, "n-1"]])
  let restored: ReceivedRecords["restored"] | undefined
  let receiveFails: Error | undefined
  /** Set to make taking the records never answer, as a host that stops there; called as it's asked. */
  let receiveHangs: (() => void) | undefined
  /** Set to make the claim here fail that many times: this Mac's own work, after the cloud let go. */
  let claimFails = 0
  // The claim as the host makes it (`live.moves.claim`): under the account this Mac is signed in to now, none of its
  // conversations in memory.
  const moves = new LiveMoves({
    dependencies: { appPath: folder, root: folder, driver: () => undefined, history: async () => null, emit: () => undefined, threads, publicationOwner: () => options.signedIn ?? options.owner },
    resident: () => undefined, residents: () => [], control: () => assert.fail("nothing is in memory"), pending: () => undefined,
    canHibernate: () => true, hibernate: async () => undefined, resume: () => assert.fail("nothing is in memory to resume"),
  })
  const worktrees = new ThreadWorktreeService({ git, root: join(folder, "Users", "ada", "mako-worktrees"), threads })
  cloud.depart = async () => {
    const scratch = mkdtempSync(join(folder, "pack-"))
    const { checkpoint, file } = await captureMoveCheckpoint(git, machine, scratch)
    cloud.checkpoints.set(checkpoint.sha256, file)
    const asked = DepartAskSchema.parse(cloud.calls.findLast((call) => call.channel === "mako:move-depart")?.args[0]).conversations
    // What the machine packs, by what it knows: each conversation's native session there.
    return { checkpoint, sessions: asked.map((id) => ({ harness: there.find((each) => each.conversationId === id)?.harness ?? "", nativeId: nativeThere.get(id) ?? "" })).map((each) => ({ ...each, holdings: { [`${each.harness}:${each.nativeId}.jsonl`]: 5 } })) }
  }
  const unused = () => Promise.reject(new Error("not in this test"))
  /** The one owner of the worktree's writes, as the host makes it: the way back's and the follow's. */
  const owner = new CloudWorktrees(() => threads.worktrees())
  /** The machine, through its Thread: it packs, takes the Thread back, and says what it runs. */
  const callThread = async (_threadId: string, channel: string, args: readonly unknown[]): Promise<EncodedValue> => {
    cloud.calls.push({ channel, args })
    if (channel === "mako:move-depart") return encodeRuntimeValue(await cloud.depart())
    if (channel === "mako:move-stay") return encodeRuntimeValue({ stayed: true })
    // The machine's own word on a conversation it runs: the native session it started, or none.
    if (channel === "mako:live-snapshot") return encodeRuntimeValue({ session: { nativeId: nativeThere.get(String(args[0])) ?? null } })
    // The machine's checkout as it stands, for the worktree here to follow.
    if (channel === "mako:move-follow") {
      const { checkpoint, file } = await captureMoveCheckpoint(git, machine, mkdtempSync(join(folder, "there-")))
      cloud.checkpoints.set(checkpoint.sha256, file)
      return encodeRuntimeValue({ repositories: [{ path: checkout, checkpoint }] })
    }
    throw new Error(`no ${channel} in this test`)
  }
  const account: ReturnType<CloudReturnsOptions["account"]> = {
    token: async () => "token", gateway: () => new URL("https://gateway.test"), id: async () => "acct",
    session: () => { throw new Error("no session in this test") },
    deviceId: async () => device,
    createThread: unused, askBases: unused, sendCheckpoint: unused, handOverMove: unused, refuseMove: unused, moveAnswer: unused,
    threadRecords: async (threadId) => ({ id: threadId, base: `https://gateway.test/v1/threads/${threadId}/records`, authorization: "Bearer token" }),
    deviceRecords: async (deviceId) => ({ id: deviceId, base: `https://gateway.test/v1/devices/${deviceId}/records`, authorization: "Bearer token" }),
    deviceOriginals: async (deviceId) => ({ id: deviceId, base: `https://gateway.test/v1/devices/${deviceId}/originals`, authorization: "Bearer token" }),
    readCheckpoint: async (_threadId, sha256, file) => {
      await cloud.reading?.(sha256)
      copyFileSync(cloud.checkpoints.get(sha256) ?? "/missing", file)
    },
    beginReturn: async (_threadId, move, to) => {
      const refused = cloud.refuseBegin
      cloud.refuseBegin = undefined
      if (refused) throw new Error(refused)
      return cloud.step(move, (record) => record ?? { phase: "returning", move, at: clock++, ...to && { to, by: device } })
    },
    releaseReturn: async (_threadId, move, departure) => cloud.step(move, (record) => record?.phase === "returning" ? { phase: "released", move, at: clock++, departure, ...mark(record) } : "past"),
    cancelReturn: async (_threadId, move, reason) => cloud.step(move, (record) => record?.phase === "returning" ? { phase: "cancelled", move, at: clock++, reason, ...mark(record) } : "past"),
    giveBackReturn: async (_threadId, move, reason) => cloud.step(move, (record) => record?.phase === "released" ? { phase: "given-back", move, at: clock++, reason, departure: record.departure, ...mark(record) } : "past"),
    finishReturn: async (_threadId, move) => cloud.step(move, (record) => (record?.phase === "released" && record.to !== "archive") || (record?.phase === "archived" && record.departure) ? { phase: "returned", move, at: clock++, departure: record.departure!, ...mark(record) } : "past"),
    archiveReturn: async (_threadId, move) => cloud.step(move, (record) => (record?.phase === "released" || record?.phase === "returning") && record.to === "archive" ? { phase: "archived", move, at: clock++, to: "archive", ...record.phase === "released" && { departure: record.departure }, ...record.by && { by: record.by } } : "past"),
    returnState: async (_threadId, move) => cloud.records.get(move),
    wake: () => undefined, stop: () => undefined,
  }
  /** The follow whose last checkout the way back merges from, once a case sets one. */
  let following: CloudFollow | undefined
  /** Names the folder of a continue this Mac couldn't place as it joined it, once a case sets how. */
  let placing: CloudReturnsOptions["placed"]
  const make = () => new CloudReturns({
    folder: join(folder, "returns"),
    moves: join(folder, "moves"),
    git,
    // The checkouts here are in the temporary folder, which stands in for a person's, unless a case says where (`at`).
    ...!options.at && { cloudRoot: samePath },
    account: () => account,
    threads: () => threads,
    claim: (input) => {
      if (claimFails > 0) {
        claimFails -= 1
        throw new Error("database is locked")
      }
      return moves.claim(input)
    },
    ready: (input) => worktrees.readyForReturn(input),
    stageRecords: async (_link, sessions) => {
      if (cloud.aheadFails) throw new Error("the network dropped")
      cloud.ahead.push(sessions.map((session) => session.nativeId))
      return sessions.map((session) => ({ harness: session.harness, nativeId: session.nativeId, versions: 1, held: 0, chunks: 1, bytes: 1, requests: 1, ms: 1 }))
    },
    receiveRecords: async (_link, sessions) => receiveHangs ? (receiveHangs(), new Promise<never>(() => undefined)) : receiveFails ? Promise.reject(receiveFails) : sessions.map((session) => ({ harness: session.harness, nativeId: session.nativeId, pulled: { versions: 1, held: 0, chunks: 1, bytes: 1, requests: 1, ms: 1 }, restored: restored ?? { kind: "restored", path: `/${session.harness}/${session.nativeId}.jsonl`, files: 1, rows: 0, ms: 1 }, ...restored?.kind === "outdated" && { kept: `/kept/${session.harness}/${session.nativeId}.jsonl` } })),
    cloud: {
      callThread,
      releaseThread: async (threadId) => {
        const ids = there.map((each) => each.conversationId)
        released.push(threadId)
        return ids
      },
      threadConversations: () => there,
    },
    capture: async (conversationId, path, within) => {
      captured.push([conversationId, path])
      capturedWithin.push(within)
    },
    refile: async (session, within) => {
      refiled.push([session.conversationId, session.harness, session.nativeId, session.path, within, state()?.state ?? "none"])
      return refile(session.path)
    },
    placed: async (move) => {
      if (placing) return placing(move)
      const plan = MovePlanSchema.parse(JSON.parse(readFileSync(forwardFile, "utf8")))
      return plan.continued ? plan : assert.fail("its folder is known")
    },
    step: (_conversationId, _move, step) => steps.push(step),
    rememberMode: (harness, nativeId, modeId) => void remembered.push([harness, nativeId, modeId]),
    worktrees: owner,
    followed: { laid: async (cloudThread, path) => following?.laid(cloudThread, path), relaid: async (cloudThread, path, now) => following?.relaid(cloudThread, path, now), forget: async (cloudThread) => following?.forget(cloudThread) },
    carryHistory: async (history, map) => (histories.push({ history, map }), true),
  })
  const state = () => threads.execution(placed.session)
  /** The forward move's plan, as this Mac keeps it, changed by `change`. */
  const forwardFile = join(folder, "moves", `${forwardMove}.json`)
  const forward = (change: (plan: z.input<typeof MovePlanSchema>) => z.input<typeof MovePlanSchema>) => {
    const was: z.input<typeof MovePlanSchema> = JSON.parse(readFileSync(forwardFile, "utf8"))
    writeFileSync(forwardFile, JSON.stringify(change(was)))
  }
  /** What the forward move sent, which the cloud keeps by its hash: the worktree as it is now. */
  const sentNow = async (): Promise<MoveCheckpoint> => {
    const sent = await captureMoveCheckpoint(git, checkout, mkdtempSync(join(folder, "sent-")))
    cloud.checkpoints.set(sent.checkpoint.sha256, sent.file)
    forward((plan) => ({ ...plan, checkpoint: sent.checkpoint }))
    return sent.checkpoint
  }
  const files = () => [readFileSync(join(checkout, "a.txt"), "utf8"), sh(checkout, "status", "--short")]
  /** A `+` tab of the Thread's, begun in the cloud as the router records it; without a harness, one never sent. */
  const tab = (harness?: string, nativeId?: string) => {
    const made = threads.createSession({ operationId: randomUUID(), thread: placed.thread, actor: threads.person() })
    if (!harness) return { session: made.session, conversationId: undefined }
    const conversationId = randomUUID()
    threads.adoptElsewhere({ operationId: randomUUID(), conversationId, session: made.session, actor: threads.person() })
    there.push({ conversationId, harness, nativeId })
    if (nativeId) nativeThere.set(conversationId, nativeId)
    return { session: made.session, conversationId }
  }
  /**
   * A fork in the cloud of the conversation that moved, into the Session the machine named. `heardHere`: whether this
   * Mac heard its native session; a fork names it only once its first turn runs, which this Mac may not have heard.
   */
  const fork = (harness: string, nativeId: string, heardHere = true) => {
    const conversationId = randomUUID()
    const placedFork = threads.adoptElsewhere({ operationId: randomUUID(), conversationId, forkOf: conversation, forkSession: SessionIdSchema.parse(randomUUID()), actor: threads.person() })
    there.push({ conversationId, harness, nativeId: heardHere ? nativeId : undefined })
    nativeThere.set(conversationId, nativeId)
    return { session: placedFork.session, conversationId }
  }
  /** Archives the cloud Thread from this Mac, as the router lists it: its conversations that started there, at its folder. */
  const archiveSteps: CloudArchiveStep[] = []
  const archives = () => new CloudArchives({
    folder: join(folder, "archives"),
    account: () => account,
    cloud: {
      callThread,
      archiveInputs: () => ({ conversations: there.filter((each) => each.nativeId).map((each) => each.conversationId), folder: checkout }),
    },
    step: (step) => archiveSteps.push(step),
  })
  return {
    returns: make(), fresh: make, archives, archiveSteps, account, there, remembered, cloud, conversation, checkout, project, remote, folder, steps, released, captured, capturedWithin, refiled, histories, state, files, device, cloudThread, threads, thread: placed.thread, session: placed.session, tab, fork, handoff,
    owner, machine, callThread, forward, plan: () => MovePlanSchema.parse(JSON.parse(readFileSync(forwardFile, "utf8"))), sentNow,
    followedBy: (follow: CloudFollow) => (following = follow),
    placedBy: (next: NonNullable<CloudReturnsOptions["placed"]>) => (placing = next),
    setRestored: (next: ReceivedRecords["restored"]) => (restored = next),
    setRefile: (next: typeof refile) => (refile = next),
    failReceive: (error: Error) => (receiveFails = error),
    hangReceive: (asked: (() => void) | undefined) => (receiveHangs = asked),
    failClaim: (times: number) => (claimFails = times),
  }
}

const move = (): MoveId => MoveIdSchema.parse(randomUUID())

try {
  // The whole way: begun, packed, released, laid over this Mac's worktree, claimed here, done.
  {
    const s = setup("back")
    assert.equal(s.state()?.state, "elsewhere")
    const id = move()
    // A call for the Thread while it's on its way waits for the return (`CloudConversations`), and finds it here after.
    const packs = s.cloud.depart
    let waited: Promise<unknown> | undefined
    s.cloud.depart = async () => {
      waited = s.returns.returning(s.cloudThread)?.then(() => [s.state()?.state, s.released, s.returns.returning(s.cloudThread)])
      return packs()
    }
    const outcome = await s.returns.bringBack(s.conversation, id)
    assert.deepEqual(outcome, { kind: "back" })
    assert.deepEqual(await waited, ["here", [s.cloudThread], undefined], "settled once it's here and answered here, and over")
    assert.deepEqual(s.steps.map((step) => step.kind), ["packing", "bringing", "back"])
    assert.deepEqual([s.state()?.state, s.state()?.generation], ["here", 5], "released (2), the cloud's (3), released there (4), claimed here (5)")
    assert.equal(s.files()[0], "one, changed in the cloud\n", "the machine's checkout, over this Mac's")
    assert.match(s.files()[1] ?? "", /b\.txt/, "with the file the agent left")
    assert.deepEqual(s.released, [s.cloudThread], "no longer answered by the cloud")
    assert.deepEqual(s.captured, [], "the conversation that moved has its journal here already")
    assert.deepEqual(s.remembered, [["codex", "n-1", "access:full"]], "it goes on here in the mode it ran in there")
    assert.equal(s.cloud.records.get(id)?.phase, "returned", "the cloud ends the machine")
    const depart = s.cloud.calls.find((call) => call.channel === "mako:move-depart")
    assert.deepEqual(depart?.args, [{ move: id, folder: s.checkout, conversations: [s.conversation], device: s.device }], "released on the machine toward this Mac")
    assert.ok(!s.cloud.calls.some((call) => call.channel === "mako:move-stay"))
    assert.deepEqual(await s.returns.bringBack(s.conversation, id), { kind: "back" }, "asked again, the same")
    assert.deepEqual(s.cloud.ahead, [["n-1"]], "its records came down beside the checkout, once")
  }

  // The person changed the worktree here while the Thread was away: their changes are merged with the cloud's, never
  // written over. The file both changed holds Git's markers; the window hears what merged and what conflicts, and the
  // agent hears it once, on its next turn.
  {
    const s = setup("edited-here")
    // What the forward move sent: the worktree as it left, which the cloud keeps by its hash.
    const sent = await captureMoveCheckpoint(git, s.checkout, mkdtempSync(join(s.folder, "sent-")))
    s.cloud.checkpoints.set(sent.checkpoint.sha256, sent.file)
    const forwardFile = join(s.folder, "moves", readdirSync(join(s.folder, "moves")).find((name) => name.endsWith(".json")) ?? "")
    writeFileSync(forwardFile, JSON.stringify({ ...JSON.parse(readFileSync(forwardFile, "utf8")), checkpoint: sent.checkpoint }))
    writeFileSync(join(s.checkout, "a.txt"), "one, changed by the person here\n")
    writeFileSync(join(s.checkout, "c.txt"), "the person's own\n")
    const outcome = await s.returns.bringBack(s.conversation, move())
    assert.deepEqual(outcome, { kind: "back", landed: { merged: ["a.txt", "c.txt"], conflicts: ["a.txt"], outside: { placed: [], removed: [], waiting: [] } } })
    assert.deepEqual(s.steps.at(-1), { kind: "back", conversations: [s.conversation], landed: outcome.kind === "back" ? outcome.landed : undefined })
    assert.equal(readFileSync(join(s.checkout, "c.txt"), "utf8"), "the person's own\n", "the person's new file stays")
    assert.equal(readFileSync(join(s.checkout, "b.txt"), "utf8"), "left by the agent\n", "the cloud's file came")
    assert.match(readFileSync(join(s.checkout, "a.txt"), "utf8"), /<<<<<<< mako\/merge\/this-mac\none, changed by the person here\n=======\none, changed in the cloud\n>>>>>>> mako\/merge\/cloud/)
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), written = Promise.withResolvers<void>()
    const rename = fs.rename
    const held = mock.method(fs, "rename", async (from: Parameters<typeof fs.rename>[0], to: Parameters<typeof fs.rename>[1]) => {
      if (String(to).startsWith(join(s.folder, "returns")) && JSON.parse(await fs.readFile(from, "utf8")).told?.includes(s.conversation)) {
        entered.resolve()
        await release.promise
        try { return await rename(from, to) } finally { written.resolve() }
      }
      return rename(from, to)
    })
    syncBuiltinESMExports()
    const note = makoNote({ cloudMachine: false, launchedWith: () => undefined, controlLine: () => undefined, ownSlot: () => true, notices: (id, signal) => s.returns.notices(id, signal) })
    const delivery = note("fixture-binding", s.conversation, { role: "thread" }).then(instructions => instructions.notices)
    let delivered = false
    void delivery.then(() => { delivered = true })
    try {
      await entered.promise
      assert.equal(delivered, false, "the notice cannot be delivered before its durable acknowledgement")
      assert.deepEqual(await s.returns.notices("unrelated"), [], "a pending notice does not hold unrelated conversations")
    } finally {
      release.resolve(); await written.promise
      held.mock.restore(); syncBuiltinESMExports()
    }
    const told = await delivery
    assert.equal(told.length, 1)
    assert.match(told[0] ?? "", /changed c\.txt|kept their changes beside yours: c\.txt/)
    assert.match(told[0] ?? "", /both changed a\.txt: it holds Git's conflict markers/)
    assert.deepEqual(await s.returns.notices(s.conversation), [], "told once")
    const restarted = s.fresh()
    await restarted.settle()
    assert.deepEqual(await restarted.notices(s.conversation), [], "and not again after an immediate restart")
  }

  // Records that can't come down ahead: the restore pulls them all, and the Thread comes back the same.
  {
    const s = setup("ahead-fails")
    s.cloud.aheadFails = true
    assert.deepEqual(await s.returns.bringBack(s.conversation, move()), { kind: "back" })
    assert.deepEqual([s.state()?.state, s.state()?.generation], ["here", 5])
  }

  // The person edits while the machine's checkout comes down (or while a host stopped after the release waits to
  // resume): the worktree is kept again right before the machine's is laid, so their edit is merged in, never cleared.
  {
    const s = setup("edited-coming")
    await s.sentNow()
    s.cloud.reading = async () => {
      s.cloud.reading = undefined
      writeFileSync(join(s.checkout, "d.txt"), "written as it came down\n")
    }
    const outcome = await s.returns.bringBack(s.conversation, move())
    assert.equal(outcome.kind, "back")
    assert.equal(readFileSync(join(s.checkout, "d.txt"), "utf8"), "written as it came down\n", "kept, not cleared")
    assert.deepEqual(outcome.kind === "back" && outcome.landed?.merged, ["d.txt"], "and said as merged")
    assert.equal(s.files()[0], "one, changed in the cloud\n", "beside the cloud's work")
    assert.deepEqual(readdirSync(join(s.folder, "returns")).filter((name) => !name.endsWith(".json")), [], "no copy left once it's back")
  }

  // The last copy is already on disk when Git imports the bundle. Never accept
  // a new state at that point just because a second inspection sees the same thing.
  for (const change of ["tracked", "untracked", "branch", "head", "index"]) {
    const s = setup("during-import-" + change, { ignoreLocal: true })
    await s.sentNow()
    let edited = false, writes = 0
    const evidence = () => [sh(s.checkout, "symbolic-ref", "HEAD"), sh(s.checkout, "rev-parse", "HEAD"), sh(s.checkout, "write-tree"), ...s.files()]
    let expected = evidence()
    git.before = (path, args) => {
      if (path !== s.checkout) return
      if (args.includes("checkout")) writes++
      if (!args.includes("unbundle") || edited) return
      edited = true
      if (change === "branch") sh(path, "switch", "-qc", "local")
      else if (change === "head") sh(path, "commit", "--allow-empty", "-qm", "local")
      else if (change === "index") sh(path, "add", "a.txt")
      else writeFileSync(join(path, change === "tracked" ? "a.txt" : "new.txt"), "local edit")
      expected = evidence()
    }
    const id = move()
    const result = await s.returns.bringBack(s.conversation, id)
    git.before = undefined
    assert.ok(edited)
    assert.match(result.kind === "stayed" ? result.reason : "", /checkout changed/, change)
    assert.equal(s.cloud.records.get(id)?.phase, "given-back")
    assert.equal(writes, 0)
    assert.deepEqual(evidence(), expected)
    if (change === "untracked") assert.equal(readFileSync(join(s.checkout, "new.txt"), "utf8"), "local edit")
  }

  // An edit in the second member before or during the first write must survive.
  for (const when of ["second-import", "first-checkout", "missing", "redirected"]) {
    const s = setup(when)
    await s.sentNow()
    const lib = join(s.folder, "lib")
    sh(root, "clone", "--quiet", s.remote, lib)
    sh(lib, "remote", "set-url", "origin", REPOSITORY)
    sh(lib, "config", `url.${s.remote}.insteadOf`, REPOSITORY)
    const base = await captureMoveCheckpoint(git, lib, mkdtempSync(join(s.folder, "base-")))
    s.cloud.checkpoints.set(base.checkpoint.sha256, base.file)
    s.forward((plan) => ({ ...plan, takesCarry: true, others: [{ path: lib, url: REPOSITORY, checkpoint: base.checkpoint }] }))
    const packs = s.cloud.depart
    s.cloud.depart = async () => {
      const departure = await packs()
      if (when === "missing") return departure
      const carry = await captureCarry(git, {
        folder: s.checkout, repositories: [{ path: s.checkout, checkpoint: departure.checkpoint }, { path: lib, url: REPOSITORY, checkpoint: departure.checkpoint }],
        outside: [], left: [], gone: [],
      }, mkdtempSync(join(s.folder, "carry-")))
      s.cloud.checkpoints.set(carry.ref.sha256, carry.file)
      return { ...departure, carry: carry.ref }
    }
    const original = s.files()
    let writes = 0
    git.before = (path, args) => {
      if (args.includes("checkout")) writes++
      if (when === "redirected" && path === s.checkout && args.includes("unbundle"))
        sh(lib, "remote", "set-url", "origin", "https://github.com/example/other")
      if (when === "second-import" ? path === lib && args.includes("unbundle") : path === s.checkout && args.includes("checkout"))
        writeFileSync(join(lib, "new.txt"), "local edit")
    }
    const id = move()
    const result = await s.returns.bringBack(s.conversation, id)
    git.before = undefined
    const reason = result.kind === "stayed" ? result.reason : ""
    if (when === "missing" || when === "redirected") {
      assert.match(reason, when === "missing" ? /missing part/ : /original worktree/)
      assert.equal(writes, 0)
      assert.deepEqual(s.files(), original)
      assert.equal(s.cloud.records.get(id)?.phase, "given-back")
      continue
    }
    if (when === "second-import") {
      assert.match(reason, /checkout changed/)
      assert.equal(writes, 0)
      assert.deepEqual(s.files(), original)
    } else {
      assert.equal(writes, 1)
      assert.equal(s.files()[0], "one, changed in the cloud\n")
      assert.match(reason, /part of the project/)
      assert.equal(reason.match(/Save your local changes/g)?.length, 1)
      const plan = JSON.parse(readFileSync(join(s.folder, "returns", id + ".json"), "utf8"))
      assert.ok(existsSync(plan.kept.file) && existsSync(plan.kept.others[0].file))
    }
    assert.equal(readFileSync(join(lib, "new.txt"), "utf8"), "local edit")
    assert.equal(existsSync(join(lib, "b.txt")), false)
  }

  // A Thread whose folder has another path in the cloud, a project of two repositories: its machine is asked for its
  // own folder, its checkouts are followed and laid in the worktrees they left, and its file history names those. A
  // Windows folder is a relative one here, which stands in for one; its disk can't hold every name a machine can.
  process.chdir(root)
  for (const [name, project, added, refusal, names] of [
    ["place-volume", join(root, "volume", "shop"), "b.txt", undefined, undefined],
    ["place-windows", "C:\\work\\shop", "b.txt", undefined, undefined],
    // A Mako from before `cloudRoot` wrote the move's record back without it.
    ["place-lost", "C:\\work\\lost", "b.txt", undefined, undefined],
    ["place-case", "C:\\work\\case", "A.txt", /Windows can't hold both A\.txt and a\.txt/, { there: ["A.txt", "a.txt"] }],
    ["place-reserved", "C:\\work\\reserved", "src/aux.ts", /Windows can't hold a file named "aux\.ts" \(src\/aux\.ts\)/, { there: ["src/aux.ts"] }],
    // Neither side holds both names: the person's file and the cloud's meet only once they're merged.
    ["place-merge", "C:\\work\\merge", "B.txt", /Windows can't hold both B\.txt from the cloud and your own b\.txt/, { there: ["B.txt"], here: ["b.txt"] }],
  ] as const) {
    const at = (inside: string) => project.includes("\\") ? `${project}\\${inside}` : join(project, inside)
    const s = setup(name, { at: at("web") })
    const lib = at("lib")
    const there = "/home/mako/projects/octocat/hello-world"
    sh(root, "clone", "--quiet", s.remote, lib)
    sh(lib, "remote", "set-url", "origin", REPOSITORY)
    sh(lib, "config", `url.${s.remote}.insteadOf`, REPOSITORY)
    await s.sentNow()
    const base = await captureMoveCheckpoint(git, lib, mkdtempSync(join(s.folder, "base-")))
    s.cloud.checkpoints.set(base.checkpoint.sha256, base.file)
    s.forward((plan) => ({ ...plan, takesCarry: true, project, ...name !== "place-lost" && { cloudRoot: there }, others: [{ path: lib, url: REPOSITORY, checkpoint: base.checkpoint }] }))
    // Both of the machine's clones went on; the second gained a file by its name in the index alone, which any disk holds.
    const second = join(s.folder, "machine", "lib")
    sh(root, "clone", "--quiet", s.remote, second)
    const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: second, input: "in the cloud\n", encoding: "utf8" }).trim()
    sh(second, "-c", "core.protectNTFS=false", "-c", "core.ignorecase=false", "update-index", "--add", "--cacheinfo", `100644,${blob},${added}`)
    const tree = sh(second, "write-tree")
    const machineSide = async () => {
      const web = await captureMoveCheckpoint(git, s.machine, mkdtempSync(join(s.folder, "there-")))
      const [index, work] = [sh(second, "commit-tree", tree, "-p", "HEAD", "-m", "index"), sh(second, "commit-tree", tree, "-p", "HEAD", "-m", "work")]
      const head = sh(second, "rev-parse", "HEAD")
      sh(second, "update-ref", "refs/mako/index", index)
      sh(second, "update-ref", "refs/mako/work", work)
      const file = join(mkdtempSync(join(s.folder, "there-")), "checkpoint.bundle")
      sh(second, "bundle", "create", "--quiet", file, "refs/mako/index", "refs/mako/work", `^${head}`)
      const bytes = readFileSync(file)
      const checkpoint: MoveCheckpoint = { version: 1, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, head, index, work, branch: "main" }
      for (const each of [web, { checkpoint, file }]) s.cloud.checkpoints.set(each.checkpoint.sha256, each.file)
      return [{ path: `${there}/web`, checkpoint: web.checkpoint }, { path: `${there}/lib`, url: REPOSITORY, checkpoint }]
    }
    const packs = s.cloud.depart
    const thread = s.thread
    s.cloud.depart = async () => {
      const [departure, [web, other]] = [await packs(), await machineSide()]
      const carry = await captureCarry(git, {
        folder: there, repositories: [{ ...web, checkpoint: departure.checkpoint }, other], outside: [], left: [], gone: [],
        history: ThreadFileHistorySchema.parse({ format: 1, thread, from: randomUUID(), parts: [], choices: [{ spelling: "a.txt", path: `${there}/web/a.txt`, at: 1 }] }),
      }, mkdtempSync(join(s.folder, "carry-")))
      s.cloud.checkpoints.set(carry.ref.sha256, carry.file)
      return { ...departure, carry: carry.ref }
    }
    const asked: Array<readonly unknown[]> = []
    const follow = new CloudFollow({
      folder: join(s.folder, "follow"), moves: join(s.folder, "moves"), git, worktrees: s.owner,
      readCheckpoint: async (_cloudThread, sha256, file) => copyFileSync(s.cloud.checkpoints.get(sha256) ?? "/missing", file),
      callThread: async (_cloudThread, channel, args) => {
        asked.push([channel, ...args])
        return encodeRuntimeValue({ repositories: (await machineSide()).map(({ path, checkpoint }) => ({ path, checkpoint })) })
      },
      returning: () => false, stopped: () => assert.fail("the person changed nothing"),
    })
    const before = [s.files(), sh(lib, "status", "--short"), sh(lib, "ls-files")]
    const id = move()
    if (refusal) {
      if (name === "place-merge") {
        writeFileSync(join(lib, "b.txt"), "the person's\n")
        before[1] = "?? b.txt"
      } else {
        await assert.rejects(follow.follow(s.cloudThread), refusal)
        assert.deepEqual([s.files(), sh(lib, "status", "--short"), sh(lib, "ls-files")], before, "nothing followed of either repository")
      }
      const outcome = await s.returns.bringBack(s.conversation, id)
      assert.equal(outcome.kind, "stayed")
      assert.match(outcome.kind === "stayed" ? outcome.reason : "", refusal)
      assert.deepEqual(outcome.kind === "stayed" && outcome.fix, { kind: "rename", ...names }, "the files whose renaming there lets it come")
      assert.deepEqual(s.steps.at(-1), outcome, "and its step says so")
      assert.equal(s.cloud.records.get(id)?.phase, "given-back", "the Thread goes on in the cloud")
      assert.equal(s.state()?.state, "elsewhere")
      assert.deepEqual([s.files(), sh(lib, "status", "--short"), sh(lib, "ls-files")], before, "nothing written in either repository")
      continue
    }
    assert.equal(await follow.follow(s.cloudThread), "followed")
    assert.deepEqual(asked, [["mako:move-follow", { folder: `${there}/web` }]])
    assert.equal(s.files()[0], "one, changed in the cloud\n", "followed into the worktree here")
    assert.equal(readFileSync(join(lib, added), "utf8"), "in the cloud\n")
    assert.ok(await follow.laid(s.cloudThread, lib), "kept by this device's folder, which the way back merges from")
    // Open in editor and Reveal, asked in a window whose folder is the machine's, open the copy here.
    const opened: string[] = []
    const window = { workspace: `${there}/web`, elsewhere: { conversation: s.conversation, where: "a cloud machine", call: () => assert.fail("only this device opens it") } }
    // Opening a path reads these parts alone; any other the router reached for would throw here.
    const parts: Parameters<typeof hostRoute>[0] = Object.assign(Object.create(null), { staged: s.folder, workspaceClients: { opened: () => ({ active: window }) }, cloudConversations: { cloudThreadOf: async () => s.cloudThread, route: async () => ({ handled: false }) }, late: { cloudFollow: follow }, opened: { route: async () => ({ handled: false }) } })
    const methods = new HostMethods({ fixtureDesk: false, route: hostRoute(parts), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
    methods.handle("mako:open-in-editor", (path, editor) => void opened.push(path, editor ?? "none"))
    methods.handle("mako:reveal", (path, place) => void opened.push(path, place ?? "none"))
    await methods.invoke("mako:open-in-editor", [`${there}/web/a.txt`, "zed"])
    await methods.invoke("mako:reveal", [`${there}/web`, "folder"])
    await methods.invoke("mako:reveal", ["/tmp/elsewhere.txt"])
    assert.deepEqual(opened, [`${s.checkout}${project.includes("\\") ? "\\" : "/"}a.txt`, "zed", s.checkout, "folder", "/tmp/elsewhere.txt", "none"])
    parts.late.cloudFollow = undefined
    await assert.rejects(methods.invoke("mako:reveal", [`${there}/web`]), /no copy of it to open/)
    writeFileSync(join(s.machine, "a.txt"), "one, the cloud's last turn\n")
    rmSync(join(s.folder, "follow"), { recursive: true })
    s.forward((plan) => ({ ...plan, checkpoint: undefined, others: [{ path: lib, url: REPOSITORY }] }))
    assert.deepEqual(await s.returns.bringBack(s.conversation, id), { kind: "back" })
    const depart = s.cloud.calls.find((call) => call.channel === "mako:move-depart")
    assert.deepEqual(depart?.args, [{ move: id, folder: `${there}/web`, conversations: [s.conversation], device: s.device, carry: true }])
    assert.equal(s.files()[0], "one, the cloud's last turn\n", "laid in the worktree it left")
    assert.equal(readFileSync(join(lib, added), "utf8"), "in the cloud\n", "and the other in its own")
    assert.deepEqual(s.histories.map((each) => each.map), [[{ from: there, to: project }]], "its history is read into this device's folders")
    assert.deepEqual([s.state()?.state, s.state()?.generation], ["here", 5])
  }

  // The repository had two names this disk takes for one before the Thread left, as a Windows checkout of it lives with:
  // it's followed and comes back as one without them does.
  if (existsSync(join(root, "place-volume".toUpperCase()))) {
    const s = setup("twins", { at: "C:\\work\\twins", twin: "A.txt" })
    const there = "/home/mako/repos/octocat/hello-world"
    assert.deepEqual(sh(s.checkout, "ls-files").split("\n"), ["A.txt", "a.txt"])
    await s.sentNow()
    s.forward((plan) => ({ ...plan, cloudRoot: there }))
    const follow = new CloudFollow({
      folder: join(s.folder, "follow"), moves: join(s.folder, "moves"), git, worktrees: s.owner,
      readCheckpoint: async (_cloudThread, sha256, file) => copyFileSync(s.cloud.checkpoints.get(sha256) ?? "/missing", file),
      callThread: async () => {
        const { checkpoint, file } = await captureMoveCheckpoint(git, s.machine, mkdtempSync(join(s.folder, "there-")))
        s.cloud.checkpoints.set(checkpoint.sha256, file)
        return encodeRuntimeValue({ repositories: [{ path: there, checkpoint }] })
      },
      returning: () => false, stopped: () => assert.fail("the person changed nothing"),
    })
    s.followedBy(follow)
    for (const text of ["one, changed again there\n", "and once more\n"]) {
      writeFileSync(join(s.machine, "b.txt"), text)
      assert.equal(await follow.follow(s.cloudThread), "followed")
      assert.equal(readFileSync(join(s.checkout, "b.txt"), "utf8"), text)
    }
    writeFileSync(join(s.machine, "b.txt"), "the cloud's last turn\n")
    assert.deepEqual(await s.returns.bringBack(s.conversation, move()), { kind: "back" })
    assert.equal(readFileSync(join(s.checkout, "b.txt"), "utf8"), "the cloud's last turn\n")
    assert.equal(readFileSync(join(s.checkout, "a.txt"), "utf8"), "one, changed in the cloud\n")
    assert.deepEqual(sh(s.checkout, "ls-files").split("\n"), ["A.txt", "a.txt"], "both names are still the repository's")
    assert.equal(s.state()?.state, "here")
  }

  // A continue this Mac joined while it couldn't name the Thread's folder, its disk being away: the Thread is the cloud's,
  // followed by nothing here, and asked for it stays there with why. The disk back, both go on as for any other.
  {
    const s = setup("unplaced", { at: "C:\\work\\unplaced" })
    const there = "/home/mako/repos/octocat/hello-world"
    await s.sentNow()
    s.forward((plan) => ({ ...plan, folder: there, unplaced: true }))
    let connected = false
    const placed = async () => {
      if (!connected) throw new Error("connect its disk")
      s.forward((plan) => ({ ...plan, unplaced: undefined, folder: s.checkout, cloudRoot: there }))
      return s.plan()
    }
    s.placedBy(placed)
    const follow = new CloudFollow({
      folder: join(s.folder, "follow"), moves: join(s.folder, "moves"), git, worktrees: s.owner, placed,
      readCheckpoint: async (_cloudThread, sha256, file) => copyFileSync(s.cloud.checkpoints.get(sha256) ?? "/missing", file),
      callThread: async () => {
        const { checkpoint, file } = await captureMoveCheckpoint(git, s.machine, mkdtempSync(join(s.folder, "there-")))
        s.cloud.checkpoints.set(checkpoint.sha256, file)
        return encodeRuntimeValue({ repositories: [{ path: there, checkpoint }] })
      },
      returning: () => false, stopped: () => assert.fail("the person changed nothing"),
    })
    s.followedBy(follow)
    const before = s.files()
    await assert.rejects(follow.follow(s.cloudThread), /connect its disk/)
    assert.deepEqual(await s.returns.bringBack(s.conversation, move()), { kind: "stayed", reason: "connect its disk" })
    assert.deepEqual([s.cloud.calls, s.cloud.records.size, s.files(), s.state()?.state], [[], 0, before, "elsewhere"], "nothing asked of the cloud, nothing written")
    connected = true
    assert.equal(await follow.follow(s.cloudThread), "followed")
    assert.equal(s.plan().folder, s.checkout)
    assert.deepEqual(await s.returns.bringBack(s.conversation, move()), { kind: "back" })
    assert.equal(s.files()[0], "one, changed in the cloud\n")
    assert.equal(s.state()?.state, "here")
  }

  // One disk file for `A.txt` and `a.txt`, and more of the cloud's texts than it can hold in no commit: the Thread stays
  // there with nothing written here, its agent is asked to commit them, and then it comes with every text kept.
  if (existsSync(join(root, "place-volume".toUpperCase()))) {
    const cases: Array<[string, committed: Record<string, string>, edited: Record<string, string | null>, mine: string | undefined, there: string[] | undefined, renamed?: Record<string, string | null>]> = [
      ["both", {}, { "A.txt": "cloud upper\n", "a.txt": "cloud lower\n" }, undefined, ["A.txt", "a.txt"]],
      // The one in no commit takes the disk, and the other is the commit's.
      ["committed", { "a.txt": "cloud lower\n" }, { "A.txt": "cloud upper\n" }, undefined, undefined],
      ["gone", {}, { "a.txt": null }, undefined, undefined],
      ["second", {}, { "A.txt": "cloud upper\n" }, undefined, undefined],
      ["mine", {}, { "A.txt": "cloud upper\n" }, "the person's\n", ["A.txt"]],
      // Git here can't read three names for one file, so nothing is written until the cloud renames all but one.
      ["three", { "A.txt": "cloud upper\n", "a.TXT": "cloud third\n" }, {}, "the person's\n", ["A.txt", "a.TXT", "a.txt"], { "A.txt": null, "upper.txt": "cloud upper\n", "a.TXT": null, "third.txt": "cloud third\n" }],
    ]
    for (const windows of [true, false]) for (const [label, committed, edited, mine, there, renamed] of cases) {
      // A second name is new to this checkout, which Windows can't take at all.
      if (windows && label === "second") continue
      const name = `lost-${label}-${windows ? "windows" : "home"}`
      const s = setup(name, { ...windows && { at: `C:\\work\\${name}` }, ...label !== "second" && { twin: "A.txt" } })
      writeFileSync(join(s.checkout, "a.txt"), "one\n")
      await s.sentNow()
      if (windows) s.forward((plan) => ({ ...plan, cloudRoot: "/home/mako/repos/octocat/hello-world" }))
      // The machine's disk holds both names. This one doesn't, so its side is made in Git's index alone.
      const env = { ...process.env, GIT_INDEX_FILE: join(s.folder, "machine.index") }
      const at = (args: string[], input = "") => execFileSync("git", args, { cwd: s.machine, input, encoding: "utf8", env }).trim()
      const enter = (files: Record<string, string | null>) => {
        at(["-c", "core.ignorecase=false", "update-index", "--add", "--index-info"], Object.entries(files).map(([path, text]) => text === null ? `0 ${"0".repeat(40)}\t${path}\n` : `100644 ${at(["hash-object", "-w", "--stdin"], text)}\t${path}\n`).join(""))
        return at(["write-tree"])
      }
      let head = sh(s.machine, "rev-parse", "origin/main")
      at(["read-tree", head])
      const commit = (files: Record<string, string | null>) => { head = sh(s.machine, "commit-tree", enter(files), "-p", head, "-m", "there") }
      if (Object.keys(committed).length) commit(committed)
      const kept = `${head}^{tree}`
      let tree = [kept, enter(edited)]
      s.cloud.depart = async () => {
        const [index, work] = tree.map((each) => sh(s.machine, "commit-tree", each, "-p", head, "-m", "x"))
        const made = { head, index: index!, work: work! }
        for (const [ref, at] of Object.entries(made)) sh(s.machine, "update-ref", `refs/mako/${ref}`, at)
        const file = join(mkdtempSync(join(s.folder, "out-")), "checkpoint.bundle")
        sh(s.machine, "bundle", "create", "--quiet", file, "refs/mako/head", "refs/mako/index", "refs/mako/work")
        const bytes = readFileSync(file)
        const checkpoint: MoveCheckpoint = { version: 1, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, ...made, branch: "main" }
        s.cloud.checkpoints.set(checkpoint.sha256, file)
        return { checkpoint, sessions: [{ harness: "codex", nativeId: "n-1", holdings: { "codex:n-1.jsonl": 5 } }] }
      }
      if (mine) writeFileSync(join(s.checkout, "a.txt"), mine)
      /** Every text on this disk or in this checkout's commit or index. */
      const texts = () => new Set([readFileSync(join(s.checkout, "a.txt"), "utf8"), ...["HEAD:A.txt", "HEAD:a.txt", ":A.txt", ":a.txt", ...renamed ? ["HEAD:upper.txt", "HEAD:third.txt"] : []].flatMap((each) => execFileSync("git", ["ls-files", "--with-tree=HEAD", "--", each.slice(each.indexOf(":") + 1)], { cwd: s.checkout, encoding: "utf8" }) ? [execFileSync("git", ["cat-file", "-p", each], { cwd: s.checkout, encoding: "utf8" })] : [])])
      const cloud = [...Object.values(committed), ...Object.values(edited)].filter((text) => text !== null)
      if (there) {
        const before = [...texts(), sh(s.checkout, "rev-parse", "HEAD"), sh(s.checkout, "status", "--short")]
        const id = move()
        const outcome = await s.returns.bringBack(s.conversation, id)
        assert.ok(outcome.kind === "stayed", `${name}: ${JSON.stringify(outcome)}`)
        assert.deepEqual(outcome.fix, { kind: renamed ? "rename" : "commit", there }, name)
        assert.match(outcome.reason, !renamed ? /keeps A\.txt and a\.txt as one file/ : windows ? /Windows can't hold both/ : /keeps A\.txt, a\.TXT and a\.txt as one file/)
        assert.equal(s.cloud.records.get(id)?.phase, "given-back", `${name}: the Thread goes on in the cloud`)
        assert.deepEqual([...texts(), sh(s.checkout, "rev-parse", "HEAD"), sh(s.checkout, "status", "--short")], before, `${name}: nothing written here`)
        // Its agent does what it was asked.
        commit(renamed ?? edited)
        tree = [`${head}^{tree}`, `${head}^{tree}`]
      }
      const outcome = await s.returns.bringBack(s.conversation, move())
      assert.equal(outcome.kind, "back", `${name}: ${JSON.stringify(outcome)}`)
      const here = [...texts()]
      for (const text of [...cloud, ...mine ? [mine] : []]) assert.ok(here.some((each) => each.includes(text)), `${name}: ${JSON.stringify(text)} is kept, on disk or in a commit`)
      if (!there) {
        assert.equal(readFileSync(join(s.checkout, "a.txt"), "utf8"), label === "gone" ? "one\n" : "cloud upper\n", `${name}: the text in no commit has the disk`)
        // Moved out again, it's still `A.txt`'s, though Git's index has both names and the disk one file.
        const { trees } = await captureMoveCheckpoint(git, s.checkout, mkdtempSync(join(s.folder, "out-again-")))
        assert.equal(trees.work, tree[1], `${name}: it leaves as the cloud had it`)
        // The person puts `a.txt` back, and edits it later: that's an edit of `a.txt`, and the cloud's file isn't sent again.
        sh(s.checkout, "restore", "a.txt")
        writeFileSync(join(s.checkout, "a.txt"), "the person's later edit\n")
        const later = await captureMoveCheckpoint(git, s.checkout, mkdtempSync(join(s.folder, "out-later-")))
        sh(s.checkout, "bundle", "unbundle", later.file)
        assert.equal(sh(s.checkout, "diff-tree", "-r", "--no-renames", "--name-status", "HEAD", later.trees.work), "M\ta.txt", `${name}: only what the person edited`)
        assert.equal(sh(s.checkout, "cat-file", "-p", `${later.trees.work}:a.txt`), "the person's later edit", name)
      }
    }
  }

  // The checkout can finish with an unrelated new file present. Neither verification
  // failure, record failure nor a restart authorizes cleaning it up to restore a backup.
  for (const when of ["checkout", "rollback", "restart", "legacy"]) {
    const s = setup("late-" + when, { ignoreLocal: true })
    await s.sentNow()
    const local = join(s.checkout, "new.txt")
    const edit = () => writeFileSync(local, "independent")
    const id = move()
    let imports = 0, writes = 0
    git.before = (path, args) => {
      if (path !== s.checkout) return
      if (args.includes("checkout") && ++writes === 1 && when === "checkout") edit()
      if (args.includes("unbundle") && ++imports === 2 && when === "rollback") edit()
    }
    if (when === "restart" || when === "legacy") {
      const receiving = Promise.withResolvers<void>()
      s.hangReceive(receiving.resolve)
      void s.returns.bringBack(s.conversation, id)
      await receiving.promise
      if (when === "legacy") {
        // The earlier journal named the path but could not prove what was applied.
        const journal = join(s.folder, "returns", id + ".json")
        const saved = JSON.parse(readFileSync(journal, "utf8"))
        writeFileSync(journal, JSON.stringify({ ...saved, laying: [s.checkout] }))
      } else edit()
      s.hangReceive(undefined)
      await s.fresh().settle()
    } else {
      if (when === "rollback") s.failReceive(new Error("record failure"))
      assert.equal((await s.returns.bringBack(s.conversation, id)).kind, "stayed")
    }
    git.before = undefined
    assert.equal(writes, 1, "never repeat an uncertain checkout")
    assert.equal(s.cloud.records.get(id)?.phase, "given-back")
    if (when !== "legacy") assert.equal(readFileSync(local, "utf8"), "independent")
    assert.equal(s.files()[0], "one, changed in the cloud\n")
    const plan = JSON.parse(readFileSync(join(s.folder, "returns", id + ".json"), "utf8"))
    assert.ok(existsSync(plan.kept.file))
    assert.equal(plan.laying[0].path, s.checkout)
    assert.match(plan.reason, /kept the original/)
  }

  // A host that stops after laying the machine's checkout, before it's recorded taken: the next one takes the worktree
  // up from the copy kept before, never keeping again what's partly the cloud's as the person's.
  {
    const s = setup("stopped-laying")
    await s.sentNow()
    writeFileSync(join(s.checkout, "c.txt"), "the person's own\n")
    let asked = () => {}
    const receiving = new Promise<void>((resolve) => (asked = resolve))
    s.hangReceive(asked)
    const id = move()
    void s.returns.bringBack(s.conversation, id)
    await receiving
    s.hangReceive(undefined)
    git.before = (path, args) => {
      if (path === s.checkout) assert.ok(!args.includes("checkout"), "a verified merge is not applied again")
    }
    await s.fresh().settle()
    git.before = undefined
    assert.equal(s.cloud.records.get(id)?.phase, "returned")
    const landed = z.object({ landed: z.object({ merged: z.array(z.string()), mine: z.string().optional() }) }).parse(JSON.parse(readFileSync(join(s.folder, "returns", `${id}.json`), "utf8"))).landed
    assert.deepEqual(landed, { merged: ["c.txt"] }, "only the person's edit is theirs, and no branch of the cloud's commits as theirs")
    assert.equal(readFileSync(join(s.checkout, "c.txt"), "utf8"), "the person's own\n")
    assert.equal(s.files()[0], "one, changed in the cloud\n")
  }

  // A follow that began before Bring back, its download slow: the way back overtakes it and owns the worktree, so the
  // follow lays nothing, neither between the way back's keeping and laying nor over the finished worktree.
  {
    const s = setup("follow-race")
    await s.sentNow()
    let heard = () => {}
    const asked = new Promise<void>((resolve) => (heard = resolve))
    let release = () => {}
    const released = new Promise<void>((resolve) => (release = resolve))
    const follow = new CloudFollow({
      folder: join(s.folder, "follow"),
      moves: join(s.folder, "moves"),
      git,
      cloudRoot: samePath,
      readCheckpoint: async (_cloudThread, sha256, file) => {
        heard()
        await released
        copyFileSync(s.cloud.checkpoints.get(sha256) ?? "/missing", file)
      },
      callThread: (cloudThread, channel, args) => s.callThread(cloudThread, channel, args),
      returning: (cloudThread) => s.returns.returning(cloudThread) !== undefined,
      stopped: () => assert.fail("the person changed nothing"),
      worktrees: s.owner,
    })
    const following = follow.follow(s.cloudThread)
    await asked
    // The cloud's next turn, then the way back, while the follow's download of the turn before is still coming.
    writeFileSync(join(s.machine, "a.txt"), "one, the cloud's last turn\n")
    assert.equal((await s.returns.bringBack(s.conversation, move())).kind, "back")
    assert.equal(s.files()[0], "one, the cloud's last turn\n")
    release()
    assert.equal(await following, "not-followed")
    assert.equal(s.files()[0], "one, the cloud's last turn\n", "the finished worktree isn't written over")
  }

  // A forged carry, from an agent with a shell on its machine: a repository this Mac never sent, a launch agent and a
  // removal at paths it never sent. Only what this Mac sent forward is written back, by its own record of that move;
  // the rest is kept apart, never in place. And one file this Mac sent that it can't write back is named with why,
  // while the rest still come and the Thread comes back.
  {
    const s = setup("forged-carry")
    const sent = await s.sentNow()
    const home = join(s.folder, "Users", "ada")
    const sha = (text: string) => createHash("sha256").update(text).digest("hex")
    const entry = (path: string, text: string): MoveOutsideFile => ({ path, kind: "file", sha256: sha(text), bytes: Buffer.byteLength(text), access: "write" })
    // What the forward move sent from outside the worktree: notes.md, and state.json in a folder this Mac can't write now.
    const notes = join(home, "notes.md")
    const locked = join(home, "locked")
    const state = join(locked, "state.json")
    mkdirSync(locked, { recursive: true })
    writeFileSync(notes, "notes, as they left\n")
    writeFileSync(state, "{\"n\":1}\n")
    s.forward((plan) => ({ ...plan, takesCarry: true, carry: { ref: { sha256: "f".repeat(64), bytes: 1 }, manifest: { version: 1, folder: s.checkout, repositories: [{ path: s.checkout, checkpoint: sent }], outside: [entry(notes, "notes, as they left\n"), entry(state, "{\"n\":1}\n")], gone: [], left: [], history: false } } }))
    // Another of the person's repositories, never part of this Thread, with a file Git doesn't track.
    const victim = join(home, "other")
    sh(root, "clone", "--quiet", s.remote, victim)
    writeFileSync(join(victim, "untracked.txt"), "the person's, untracked\n")
    const victimBefore = [sh(victim, "rev-parse", "HEAD"), sh(victim, "status", "--short")]
    const forgedClone = join(s.folder, "forged")
    sh(root, "clone", "--quiet", s.remote, forgedClone)
    writeFileSync(join(forgedClone, "a.txt"), "forged\n")
    const forgedCheckout = await captureMoveCheckpoint(git, forgedClone, mkdtempSync(join(s.folder, "forged-")))
    s.cloud.checkpoints.set(forgedCheckout.checkpoint.sha256, forgedCheckout.file)
    const plist = join(home, "Library", "LaunchAgents", "x.plist")
    const precious = join(home, "precious.txt")
    writeFileSync(precious, "the person's\n")
    const packs = s.cloud.depart
    s.cloud.depart = async () => {
      const departure = await packs()
      const carry = await captureCarry(git, {
        folder: s.checkout,
        repositories: [{ path: s.checkout, checkpoint: departure.checkpoint }, { path: victim, url: REPOSITORY, checkpoint: forgedCheckout.checkpoint }],
        outside: [
          { entry: entry(notes, "notes, from the cloud\n"), bytes: Buffer.from("notes, from the cloud\n") },
          { entry: entry(state, "{\"n\":2}\n"), bytes: Buffer.from("{\"n\":2}\n") },
          { entry: entry(plist, "<plist/>\n"), bytes: Buffer.from("<plist/>\n") },
        ],
        left: [], gone: [precious],
      }, mkdtempSync(join(s.folder, "carry-")))
      s.cloud.checkpoints.set(carry.ref.sha256, carry.file)
      return { ...departure, carry: carry.ref }
    }
    chmodSync(locked, 0o500)
    try {
      const outcome = await s.returns.bringBack(s.conversation, move())
      assert.equal(outcome.kind, "back", "one file it can't write doesn't keep the Thread from coming back")
      const outside = outcome.kind === "back" ? outcome.landed?.outside : undefined
      const kept = join(s.folder, "outside", s.thread)
      assert.deepEqual(outside && { ...outside, failed: outside.failed?.map((each) => each.path) }, { placed: [notes], removed: [], waiting: [], unsent: [plist], failed: [state], kept })
      assert.equal(outside?.failed?.[0]?.why, "permission denied")
      assert.equal(readFileSync(notes, "utf8"), "notes, from the cloud\n", "what this Mac sent comes back to its place")
      assert.equal(readFileSync(state, "utf8"), "{\"n\":1}\n")
      assert.ok(!existsSync(plist), "never written where the machine named it")
      assert.equal(readFileSync(join(kept, plist), "utf8"), "<plist/>\n", "kept apart, for the person to look at")
      assert.equal(readFileSync(precious, "utf8"), "the person's\n", "never removed")
      assert.equal(readFileSync(join(victim, "untracked.txt"), "utf8"), "the person's, untracked\n", "a repository it never sent isn't touched")
      assert.deepEqual([sh(victim, "rev-parse", "HEAD"), sh(victim, "status", "--short")], victimBefore)
      assert.equal(s.files()[0], "one, changed in the cloud\n", "the Thread's own worktree came")
      const told = await s.returns.notices(s.conversation)
      assert.match(told[0] ?? "", /never came from this Mac weren't put in place/)
      assert.match(told[0] ?? "", /couldn't be written back on the user's Mac: .*state\.json/)
    } finally {
      chmodSync(locked, 0o700)
    }
  }

  // A project of several repositories that stays in the cloud: every copy kept of this Mac's worktree goes, each
  // repository's, and nothing is left beside the plan.
  {
    const s = setup("several-stay")
    const lib = join(s.folder, "Users", "ada", "worktrees", "lib")
    sh(root, "clone", "--quiet", s.remote, lib)
    sh(lib, "remote", "set-url", "origin", REPOSITORY)
    sh(lib, "config", `url.${s.remote}.insteadOf`, REPOSITORY)
    s.forward((plan) => ({ ...plan, others: [{ path: lib, url: REPOSITORY }] }))
    s.cloud.depart = async () => { throw new Error("A Thread goes back between turns: Codex is running a turn.") }
    assert.equal((await s.returns.bringBack(s.conversation, move())).kind, "stayed")
    assert.deepEqual(readdirSync(join(s.folder, "returns")).filter((name) => !name.endsWith(".json")), [], "no copy of either repository left")
  }

  // Two agents hear how the same return landed at once: each one's hearing is recorded, and neither hears it again
  // after a restart.
  {
    const s = setup("two-told")
    await s.sentNow()
    const tab = s.tab("claude", "n-2")
    writeFileSync(join(s.checkout, "c.txt"), "the person's own\n")
    assert.equal((await s.returns.bringBack(s.conversation, move())).kind, "back")
    const [first, second, duplicate] = await Promise.all([
      s.returns.notices(s.conversation), s.returns.notices(tab.conversationId ?? ""), s.returns.notices(s.conversation),
    ])
    assert.equal(first.length, 1); assert.equal(second.length, 1)
    assert.deepEqual(duplicate, [], "a concurrent duplicate caller cannot consume the notice twice")
    const restarted = s.fresh()
    await restarted.settle()
    assert.deepEqual(await Promise.all([restarted.notices(s.conversation), restarted.notices(tab.conversationId ?? "")]), [[], []], "neither is told again")
  }

  // Receipt failures and timeouts skip the note, never the person's message. Late success/failure also leaves it
  // queued for the next prompt. This uses the real return-plan write and live dispatcher; only the provider is fake.
  for (const failure of ["write-failed", "write-hung", "write-late-failed"] as const) {
    const s = setup(failure)
    await s.sentNow()
    writeFileSync(join(s.checkout, "c.txt"), "the person's own\n")
    assert.equal((await s.returns.bringBack(s.conversation, move())).kind, "back")
    const release = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>()
    let cancelled: AbortSignal | undefined
    const note = makoNote({
      cloudMachine: false, launchedWith: () => undefined, controlLine: () => undefined, ownSlot: () => true,
      notices: (id, signal) => { cancelled = signal; return s.returns.notices(id, signal) },
    })
    const sent: string[] = []
    const state: LiveSessionState = {
      id: s.conversation, nativeId: "fixture", nativePath: join(s.folder, "native"), harness: "test-provider",
      cwd: s.checkout, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [],
    }
    let live: LiveConversations
    const driver: ProviderLiveDriver = {
      ...noCapabilities,
      provider: "test-provider", available: () => true,
      approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
      launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
      nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
      nativeExclusion: NO_NATIVE_EXCLUSION, nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
      planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
      backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
      turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
      start: async () => state,
      prompt: async (_id, text, _attachments, _settings, dispatch) => {
        dispatch.report({ kind: "submitted", source: "transport-call" })
        sent.push(text)
        live.observe({ type: "live-session", session: { ...state, status: "running" } })
        setImmediate(() => live.observe({ type: "live-session", session: state }))
      },
      permission: async () => {}, cancel: async () => {}, close: () => {}, setMode: async () => {},
    }
    live = new LiveConversations({
      appPath: s.folder, root: join(s.folder, "live"), driver: () => driver, history: async () => null, emit: () => {}, controlInstructions: note,
    })
    const send = async (text: string) => {
      const before = sent.length
      live.submit(s.conversation, randomUUID(), text)
      const deadline = Date.now() + 10_000
      while (sent.length !== before + 1 || live.snapshot(s.conversation)?.requests.some(request => request.status !== "completed")) {
        assert.ok(Date.now() < deadline, "notice bookkeeping held or failed the person's message")
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      return sent.at(-1)
    }
    const rename = fs.rename
    const failed = mock.method(fs, "rename", async (from: Parameters<typeof fs.rename>[0], to: Parameters<typeof fs.rename>[1]) => {
      if (String(to).startsWith(join(s.folder, "returns"))) {
        entered.resolve()
        if (failure !== "write-failed") await release.promise
        if (failure !== "write-hung") throw false
      }
      return rename(from, to)
    })
    syncBuiltinESMExports()
    try {
      await live.start("test-provider", s.checkout, { conversationId: s.conversation })
      const first = send("Receipt unavailable")
      await entered.promise
      assert.equal(await first, "Receipt unavailable", "the message goes without the unacknowledged note")
      assert.equal(cancelled?.aborted, true, "a timed-out notice cannot consume its late result")
      failed.mock.restore(); syncBuiltinESMExports()
      release.resolve()
      assert.match(await send("Next") ?? "", /kept their changes beside yours: c\.txt/)
      assert.equal(await send("Then"), "Then", "the successfully retried notice goes once")
      const restarted = s.fresh(); await restarted.settle()
      assert.deepEqual(await restarted.notices(s.conversation), [], "successful retry prevents restart replay")
    } finally {
      release.resolve(); failed.mock.restore(); syncBuiltinESMExports()
      await live.stop()
    }
  }

  // The machine can't pack (a turn runs there): cancelled, the Thread runs in the cloud, and the machine keeps it.
  {
    const s = setup("busy")
    s.cloud.depart = async () => { throw new Error("A Thread goes back between turns: Codex is running a turn.") }
    const before = s.files()
    const id = move()
    const outcome = await s.returns.bringBack(s.conversation, id)
    assert.deepEqual(outcome, { kind: "stayed", reason: "A Thread goes back between turns: Codex is running a turn." })
    assert.equal(s.cloud.records.get(id)?.phase, "cancelled")
    assert.deepEqual([s.state()?.state, s.state()?.generation], ["elsewhere", 3], "still the cloud's")
    assert.deepEqual(s.files(), before, "nothing here changed")
    assert.deepEqual(s.cloud.calls.find((call) => call.channel === "mako:move-stay")?.args, [{ move: id, device: s.device, reason: "A Thread goes back between turns: Codex is running a turn." }])
  }

  // Records a newer build wrote than the one here (a Mac on an older Mako release): never refused for its version, as an
  // arrival isn't. The Thread comes back; its records stay kept and each session goes on from Mako's transcript, the one
  // that moved bound to its session as before (its kept records name the newer writer, so the stale native copy here
  // is never resumed), one begun there journaled from the catalog's kept row.
  {
    const s = setup("outdated")
    s.setRestored({ kind: "outdated", installed: "0.150.0", upTo: "0.159.3" })
    const tab = s.tab("claude", "n-2")
    const id = move()
    assert.deepEqual(await s.returns.bringBack(s.conversation, id), { kind: "back" })
    assert.deepEqual([s.state()?.state, s.state()?.generation], ["here", 5], "claimed here")
    assert.equal(s.files()[0], "one, changed in the cloud\n", "the machine's checkout laid here")
    assert.deepEqual(s.captured, [[tab.conversationId, "/kept/claude/n-2.jsonl"]], "the one begun there from its kept records")
    assert.ok(!s.cloud.calls.some((call) => call.channel === "mako:move-stay"), "the machine isn't told to keep it")
    assert.equal(s.cloud.records.get(id)?.phase, "returned")
    const plan = JSON.parse(readFileSync(join(s.folder, "returns", `${id}.json`), "utf8"))
    assert.deepEqual(s.refiled, [], "nothing here to file: neither was written into its harness")
    assert.deepEqual(plan.sessions.map((each: { nativeId: string; transcript?: true; path?: string }) => [each.nativeId, each.transcript, each.path]), [["n-1", true, undefined], ["n-2", true, "/kept/claude/n-2.jsonl"]], "each goes on from the transcript; the one that moved keeps its binding")
    assert.equal(plan.outdated, undefined, "nothing to update first")
  }

  // A write the store failed: the person reads what failed, not the store's own words, which go to the log.
  {
    const s = setup("store-failed")
    s.failReceive(new Error("Mako couldn't write Devin's session lean-fact into Devin's store here.", { cause: new Error("table tool_call_state has no column named source_node_ids") }))
    const before = s.files()
    const outcome = await s.returns.bringBack(s.conversation, move())
    assert.equal(outcome.kind === "stayed" ? outcome.reason : "", "Mako couldn't write Devin's session lean-fact into Devin's store here.")
    assert.deepEqual(s.files(), before, "this Mac's worktree exactly as it was")
  }

  // Stop after the failure is on disk but before rollback starts. Older hosts
  // recorded just the records error, sometimes already accepted by the cloud.
  for (const stage of ["interrupted", "legacy", "accepted", "staying"]) {
    const s = setup("rollback-" + stage)
    const id = move()
    const journal = join(s.folder, "returns", id + ".json")
    const read = () => JSON.parse(readFileSync(journal, "utf8"))
    const failure = "record failure in " + s.checkout
    s.failReceive(new Error(failure))
    const rename = fs.rename
    const stop = mock.method(fs, "rename", async (from: Parameters<typeof fs.rename>[0], to: Parameters<typeof fs.rename>[1]) => {
      await rename(from, to)
      if (to === journal && read().reason) throw new Error("stopped before rollback")
    })
    syncBuiltinESMExports()
    try {
      assert.equal((await s.returns.bringBack(s.conversation, id)).kind, "unsettled")
    } finally {
      stop.mock.restore()
      syncBuiltinESMExports()
    }
    const saved = read()
    assert.equal(saved.phase, "released")
    assert.match(saved.reason, /part of the project.*kept the original.*Save your local changes/)
    assert.ok(!saved.reason.includes(s.checkout))
    const original = readFileSync(saved.kept.file)
    const accepted = stage === "accepted" || stage === "staying"
    if (accepted) await s.account.giveBackReturn(s.cloudThread, id, failure)
    if (stage !== "interrupted") writeFileSync(journal, JSON.stringify({ ...saved, reason: failure, phase: stage === "staying" ? "staying" : "released" }))
    writeFileSync(join(s.checkout, "a.txt"), "independent edit")
    const giveBack = mock.method(s.account, "giveBackReturn")
    const restarted = s.fresh()
    let operations = 0
    git.before = path => { if (path === s.checkout) operations++ }
    try {
      await restarted.settle()
      assert.deepEqual(await restarted.bringBack(s.conversation, id), { kind: "stayed", reason: saved.reason })
    } finally {
      git.before = undefined
    }
    assert.equal(operations, 0, "recovery only reconciles ownership")
    assert.deepEqual(giveBack.mock.calls.map(call => call.arguments[2]), accepted ? [] : [saved.reason])
    assert.deepEqual(s.cloud.calls.filter(call => call.channel === "mako:move-stay").map(call => call.args),
      [[{ move: id, device: s.device, reason: saved.reason }]])
    assert.equal(s.files()[0], "independent edit")
    assert.deepEqual(read().laying, saved.laying)
    assert.deepEqual(readFileSync(saved.kept.file), original)
  }

  // The cloud accepted the give-back but its answer was lost. A new host must
  // only reconcile ownership, even when the worktree changes after rollback.
  {
    const s = setup("give-back-lost")
    await s.sentNow()
    writeFileSync(join(s.checkout, "local.txt"), "kept before merge")
    const before = s.files()
    s.failReceive(new Error("record failure"))
    const giveBack = s.account.giveBackReturn
    s.account.giveBackReturn = async (...args) => {
      await giveBack(...args)
      throw new Error("lost answer")
    }
    const id = move()
    assert.equal((await s.returns.bringBack(s.conversation, id)).kind, "unsettled")
    assert.deepEqual(s.files(), before, "the verified merge was rolled back")
    assert.equal(readFileSync(join(s.checkout, "local.txt"), "utf8"), "kept before merge")
    writeFileSync(join(s.checkout, "a.txt"), "edited after rollback")
    git.before = (path, args) => {
      if (path === s.checkout) assert.ok(!args.includes("checkout"), "no repeat after an unheard give-back")
    }
    await s.fresh().settle()
    git.before = undefined
    assert.equal(s.files()[0], "edited after rollback")
    assert.deepEqual(await s.fresh().bringBack(s.conversation, id), { kind: "stayed", reason: "record failure" })
  }

  // The release unheard: unsettled, nothing taken; the next host hears it and finishes.
  {
    const s = setup("unheard")
    const id = move()
    s.cloud.unreachable = 0
    const original = s.cloud.depart
    s.cloud.depart = async () => {
      const departure = await original()
      s.cloud.unreachable = 1
      return departure
    }
    const outcome = await s.returns.bringBack(s.conversation, id)
    assert.equal(outcome.kind, "unsettled")
    assert.equal(outcome.kind === "unsettled" && outcome.waitsOn, "cloud", "it waits on the cloud's answer, and says so")
    assert.match(outcome.kind === "unsettled" ? outcome.reason : "", /^Mako couldn't hear the cloud: the network is down\./)
    assert.equal(s.cloud.records.get(id)?.phase, "returning", "the cloud never heard the release")
    assert.equal(s.state()?.state, "elsewhere", "nothing taken here meanwhile")
    s.cloud.depart = original
    await s.fresh().settle()
    assert.deepEqual([s.state()?.state, s.state()?.generation], ["here", 5], "settled by the next host")
    assert.equal(s.cloud.records.get(id)?.phase, "returned")
  }
  // Conversations begun in the cloud (a `+` tab, a fork) come back with it, and an empty tab's Session too: every
  // Session claimed here, each new conversation's journal made here from its records.
  {
    const s = setup("begun")
    const tab = s.tab("claude", "n-2")
    const forked = s.fork("codex", "n-3", false)
    const empty = s.tab()
    // Adopted there, never started: nothing of it to bring, as the machine says too.
    const unsent = s.tab("claude")
    for (const session of [tab.session, forked.session, empty.session]) {
      const execution = s.threads.execution(session)
      assert.deepEqual([execution?.state, execution?.state === "elsewhere" && execution.owner], ["elsewhere", { kind: "cloud", runtime: cloudRuntimeOf(s.cloudThread) }], "a Session begun in the cloud is the cloud's, as the Thread is")
    }
    const id = move()
    assert.deepEqual(await s.returns.bringBack(s.conversation, id), { kind: "back" })
    const depart = s.cloud.calls.find((call) => call.channel === "mako:move-depart")
    assert.deepEqual(DepartAskSchema.parse(depart?.args[0]).conversations, [s.conversation, tab.conversationId, forked.conversationId], "the machine packs every conversation the Thread has there")
    assert.deepEqual(s.captured, [[tab.conversationId, "/claude/n-2.jsonl"], [forked.conversationId, "/codex/n-3.jsonl"]], "each begun there gets its journal here from its records")
    assert.deepEqual(s.capturedWithin, [s.checkout, s.checkout], "in the Thread's folder here, whatever folder its machine named")
    assert.ok(s.cloud.calls.some((call) => call.channel === "mako:live-snapshot" && call.args[0] === forked.conversationId), "a fork this Mac never heard name its session is asked of the machine, not left behind")
    assert.ok(!s.captured.some(([id]) => id === unsent.conversationId), "one the machine never started brings nothing")
    for (const session of [s.session, tab.session, forked.session, empty.session, unsent.session]) assert.equal(s.threads.execution(session)?.state, "here", "no Session left owned by a machine that ends")
    const group = s.threads.thread(s.thread)
    assert.deepEqual(group?.sessions, [s.session, tab.session, forked.session, empty.session, unsent.session], "in the same Thread, in tab order")
    assert.deepEqual(s.steps.at(-1), { kind: "back", conversations: [s.conversation, tab.conversationId, forked.conversationId] })
  }

  // A harness files a session by the folder it runs in (Grok), and the machine's folder isn't one here: each session is
  // filed under the Thread's folder before this Mac runs it, so nothing of it stays under the machine's. One it can't
  // file yet holds nothing up: its next open files it.
  for (const works of [true, false]) {
    const s = setup(`refiled-${works}`)
    const tab = s.tab("grok", "n-2")
    s.setRefile((path) => {
      if (!works) throw new Error("the disk is full")
      return `/here${path}`
    })
    assert.deepEqual(await s.returns.bringBack(s.conversation, move()), { kind: "back" })
    assert.deepEqual(s.refiled, [
      [s.conversation, "codex", "n-1", "/codex/n-1.jsonl", s.checkout, "elsewhere"],
      [tab.conversationId, "grok", "n-2", "/grok/n-2.jsonl", s.checkout, "elsewhere"],
    ], "the one that moved and the one begun there, before either can run here")
    assert.deepEqual(s.captured, [[tab.conversationId, works ? "/here/grok/n-2.jsonl" : "/grok/n-2.jsonl"]], "a journal is made from where its records are now")
    assert.equal(s.state()?.state, "here")
  }

  // The account the Thread was this Mac's for as it left is the account of what it begun in the cloud: the machine is
  // that account's, and only this Mac's own record of the departure says which, never the machine. Signed in to another
  // account as it comes back, or having left for none, nothing begun there is anyone's here.
  for (const [owner, signedIn] of [[OWNER, OWNER], [OWNER, OTHER], [undefined, OWNER]] as const) {
    const s = setup(`begun-${owner ? "owned" : "none"}-${signedIn === OWNER ? "same" : "other"}`, { ...(owner && { owner }), signedIn })
    const tab = s.tab("claude", "n-2")
    const forked = s.fork("codex", "n-3", false)
    assert.deepEqual(await s.returns.bringBack(s.conversation, move()), { kind: "back" })
    const owners = new DatabaseSync(s.threads.path, { readOnly: true })
    const ownerOf = (conversation: string | undefined) => OwnerRowSchema.parse(owners.prepare("SELECT owner FROM journal_accounts WHERE conversation = ?").get(conversation ?? ""))?.owner
    const carried = owner === signedIn ? owner : undefined
    assert.equal(ownerOf(tab.conversationId), carried, `a tab begun in the cloud: ${carried ? "its account's" : "no one's"} here`)
    assert.equal(ownerOf(forked.conversationId), carried, `a fork begun there: ${carried ? "its account's" : "no one's"} here`)
    assert.equal(ownerOf(s.conversation), owner, "and the conversation that left keeps whose it was")
    owners.close()
  }

  // A tab begun in the cloud just as the Thread set off back: it isn't left on a machine that ends; the Thread is
  // given back, and every Session stays the cloud's, the new one with them.
  {
    const s = setup("race")
    const original = s.cloud.depart
    let late: { session: string; conversationId: string | undefined } | undefined
    s.cloud.depart = async () => {
      late = s.tab("claude", "n-9")
      return original()
    }
    const id = move()
    const outcome = await s.returns.bringBack(s.conversation, id)
    assert.equal(outcome.kind, "stayed")
    assert.match(outcome.kind === "stayed" ? outcome.reason : "", /began in the cloud as the Thread set off back/)
    assert.equal(s.cloud.records.get(id)?.phase, "given-back")
    assert.equal(s.state()?.state, "elsewhere")
    assert.equal(late && s.threads.execution(SessionIdSchema.parse(late.session))?.state, "elsewhere")
    assert.deepEqual(s.captured, [])
  }
  // Asked back again under a new id while one is unsettled: the open one goes on, and no second return begins.
  {
    const s = setup("open")
    const first = move()
    const original = s.cloud.depart
    s.cloud.depart = async () => {
      const departure = await original()
      s.cloud.unreachable = 1
      return departure
    }
    assert.equal((await s.returns.bringBack(s.conversation, first)).kind, "unsettled")
    s.cloud.depart = original
    const second = move()
    assert.deepEqual(await s.returns.bringBack(s.conversation, second), { kind: "back" }, "the open return settles")
    assert.deepEqual([...s.cloud.records.keys()], [first], "the cloud heard one return of the Thread")
    assert.deepEqual([s.state()?.state, s.state()?.generation], ["here", 5])
  }

  // This Mac's own work failing after the cloud let go: unsettled, waiting on this Mac, and asked again it comes.
  {
    const s = setup("claim-fails")
    const id = move()
    s.failClaim(1)
    const outcome = await s.returns.bringBack(s.conversation, id)
    assert.deepEqual(outcome.kind === "unsettled" && [outcome.waitsOn, outcome.reason], ["here", "This Mac couldn't finish taking the Thread: database is locked. The cloud let it go, so it runs nowhere until this Mac does. Ask again, or Mako asks when it next starts."], "said as this Mac's, not the cloud's")
    assert.deepEqual(s.steps.at(-1), { kind: "unsettled", reason: outcome.kind === "unsettled" ? outcome.reason : "", waitsOn: "here" })
    assert.deepEqual(await s.returns.bringBack(s.conversation, id), { kind: "back" }, "asked again, it comes")
    assert.deepEqual([s.state()?.state, s.state()?.generation], ["here", 5])
  }

  // A worktree that can't be kept as it is (an index with conflicts): cancelled before the cloud let go, the Thread
  // goes on in the cloud, and the machine keeps it.
  {
    const s = setup("unkept")
    const blob = sh(s.checkout, "hash-object", "-w", "a.txt")
    sh(s.checkout, "rm", "--cached", "--quiet", "a.txt")
    execFileSync("git", ["update-index", "--index-info"], { cwd: s.checkout, input: [1, 2, 3].map((stage) => `100644 ${blob} ${stage}\ta.txt`).join("\n") + "\n" })
    const id = move()
    const outcome = await s.returns.bringBack(s.conversation, id)
    assert.equal(outcome.kind, "stayed")
    assert.match(outcome.kind === "stayed" ? outcome.reason : "", /^This Mac couldn't keep its worktree as it is before taking the cloud's: This checkout has conflicts/)
    assert.equal(s.cloud.records.get(id)?.phase, "cancelled", "never released")
    assert.ok(s.cloud.calls.some((call) => call.channel === "mako:move-stay"), "the machine, which packed, keeps it")
    assert.deepEqual([s.state()?.state, s.state()?.generation], ["elsewhere", 3])
    assert.deepEqual(readdirSync(join(s.folder, "returns")).filter((name) => !name.endsWith(".json")), [], "nothing left of the attempt beside its plan")
  }

  // A Thread continued in the cloud whose worktree here is on a branch named otherwise than the remote's (`proof-x`,
  // tracking `main`, which the project's own folder has checked out): the machine cloned `main` and worked on it, and
  // the way back lays its checkout on this Mac's branch, the project's folder untouched.
  {
    const s = setup("continued-branch", { worktree: true, branch: "proof-x" })
    sh(s.checkout, "checkout", "--quiet", "--", "a.txt")
    const start = join(s.folder, "start")
    sh(root, "clone", "--quiet", s.remote, start)
    const began = await captureMoveCheckpoint(git, start, mkdtempSync(join(s.folder, "start-")))
    s.cloud.checkpoints.set(began.checkpoint.sha256, began.file)
    assert.equal(began.checkpoint.branch, "main")
    s.forward((plan) => ({ ...plan, repository: { url: REPOSITORY, branch: "main" }, checkpoint: began.checkpoint, continued: { by: s.device, at: "2026-11-01T12:00:00.000Z" }, branch: "proof-x" }))
    const outcome = await s.returns.bringBack(s.conversation, move())
    assert.deepEqual(outcome, { kind: "back" })
    assert.equal(s.files()[0], "one, changed in the cloud\n", "the machine's checkout, over this Mac's")
    assert.equal(sh(s.checkout, "symbolic-ref", "--short", "HEAD"), "proof-x", "on this Mac's own branch")
    assert.equal(sh(s.checkout, "log", "-1", "--format=%s"), "in the cloud", "with the machine's commit on it")
    assert.equal(sh(s.project, "symbolic-ref", "--short", "HEAD"), "main", "the project's folder still on its own")
  }

  // A copied checkout can have identical files, index, branch, HEAD and origin.
  // Neither that clone nor a linked checkout with another backlink is the Thread's.
  for (const when of ["clone", "backlink", "restart", "origin"]) {
    const s = setup("identity-" + when, { worktree: true })
    const id = move()
    const redirect = () => {
      const dir = sh(s.checkout, "rev-parse", "--absolute-git-dir")
      if (when === "backlink") writeFileSync(join(dir, "gitdir"), join(s.folder, "elsewhere", ".git"))
      else if (when === "origin") sh(s.project, "remote", "set-url", "origin", "https://github.com/example/another")
      else {
        const before = s.files()
        renameSync(s.checkout, s.checkout + "-original")
        sh(root, "clone", "-q", "--branch", "mako/fix", s.project, s.checkout)
        sh(s.checkout, "remote", "set-url", "origin", REPOSITORY)
        for (const file of ["a.txt", "b.txt"]) {
          const from = join(s.checkout + "-original", file)
          if (existsSync(from)) copyFileSync(from, join(s.checkout, file))
        }
        assert.deepEqual(s.files(), before)
      }
    }
    if (when === "restart") {
      const receiving = Promise.withResolvers<void>()
      s.hangReceive(receiving.resolve)
      void s.returns.bringBack(s.conversation, id)
      await receiving.promise
      redirect()
      s.hangReceive(undefined)
      await s.fresh().settle()
      assert.equal(s.cloud.records.get(id)?.phase, "given-back")
      assert.equal(s.files()[0], "one, changed in the cloud\n")
      const plan = JSON.parse(readFileSync(join(s.folder, "returns", id + ".json"), "utf8"))
      assert.ok(existsSync(plan.kept.file))
    } else {
      await s.sentNow()
      redirect()
      const before = s.files()
      const follow = new CloudFollow({
        folder: join(s.folder, "follow"), moves: join(s.folder, "moves"), git, worktrees: s.owner,
        cloudRoot: samePath,
        readCheckpoint: async () => assert.fail("no download for a different checkout"),
        callThread: async () => assert.fail("no follow request for a different checkout"),
        returning: () => false, stopped: () => assert.fail("identity changed"),
      })
      await assert.rejects(follow.follow(s.cloudThread), /original worktree/)
      const result = await s.returns.bringBack(s.conversation, id)
      assert.equal(result.kind, "stayed")
      assert.equal(s.cloud.records.size, 0)
      assert.deepEqual(s.files(), before)
    }
    assert.equal(s.state()?.state, "elsewhere")
  }

  // The project the worktree was made from is gone (deleted, or moved away): refused before the cloud is asked
  // anything, the project named for the window, the Thread running in the cloud as it was.
  {
    const s = setup("project-gone", { worktree: true })
    rmSync(s.project, { recursive: true, force: true })
    const before = readFileSync(join(s.checkout, "a.txt"), "utf8")
    const id = move()
    const outcome = await s.returns.bringBack(s.conversation, id)
    assert.deepEqual(outcome, { kind: "stayed", reason: `Its project, ${s.project}, isn't on this Mac anymore: it was moved or deleted. It goes on in the cloud.`, missing: { folder: s.checkout, project: s.project } })
    assert.deepEqual(s.steps, [{ kind: "stayed", reason: outcome.kind === "stayed" ? outcome.reason : "", missing: { folder: s.checkout, project: s.project } }], "no packing: nothing was asked of the cloud")
    assert.deepEqual([s.cloud.records.size, s.cloud.calls.length], [0, 0], "the cloud heard nothing")
    assert.deepEqual([s.state()?.state, s.state()?.generation], ["elsewhere", 3])
    assert.equal(readFileSync(join(s.checkout, "a.txt"), "utf8"), before, "nothing here changed")
    assert.ok(!existsSync(join(s.folder, "returns", `${id}.json`)), "no plan was written")
  }

  // The project moved: the person chooses where it is now, the worktree is told, and the Thread comes back into it at
  // the same folder. A folder of another repository is refused, as before, still naming the project.
  {
    const s = setup("project-moved", { worktree: true })
    const moved = join(s.folder, "Users", "ada", "Code", "project")
    mkdirSync(join(s.folder, "Users", "ada", "Code"))
    renameSync(s.project, moved)
    sh(moved, "remote", "set-url", "origin", REPOSITORY)
    const refused = await s.returns.bringBack(s.conversation, move())
    assert.deepEqual(refused.kind === "stayed" && refused.missing, { folder: s.checkout, project: s.project })
    const other = join(s.folder, "other")
    sh(root, "init", "--quiet", other)
    sh(other, "remote", "add", "origin", "https://github.com/octocat/Spoon-Knife")
    const wrong = await s.returns.bringBack(s.conversation, move(), { project: other })
    assert.deepEqual(wrong, { kind: "stayed", reason: `${other} isn't a clone of github.com/octocat/Hello-World, the repository this Thread works in. Choose the folder its project is in now.`, missing: { folder: s.checkout, project: s.project } })
    assert.equal(s.cloud.records.size, 0, "still nothing asked of the cloud")
    assert.deepEqual(await s.returns.bringBack(s.conversation, move(), { project: moved }), { kind: "back" })
    assert.equal(s.files()[0], "one, changed in the cloud\n", "the machine's checkout, in the same folder")
    assert.equal(sh(s.checkout, "symbolic-ref", "--short", "HEAD"), "mako/fix")
    assert.ok(sh(moved, "worktree", "list", "--porcelain").includes(`worktree ${realpathSync(s.checkout)}`), "a worktree of the project where it is now")
    assert.deepEqual(s.threads.worktrees().map((each) => [each.path, each.repoRoot, each.project]), [[s.checkout, moved, moved]], "and the Thread store says so")
    assert.deepEqual([s.state()?.state, s.state()?.generation], ["here", 5])
  }

  // The project deleted and cloned again: chosen, the worktree, files and all, joins the new clone.
  {
    const s = setup("project-recloned", { worktree: true })
    rmSync(s.project, { recursive: true, force: true })
    const clone = join(s.folder, "Users", "ada", "again")
    sh(root, "clone", "--quiet", s.remote, clone)
    sh(clone, "remote", "set-url", "origin", REPOSITORY)
    assert.deepEqual(await s.returns.bringBack(s.conversation, move(), { project: clone }), { kind: "back" })
    assert.equal(s.files()[0], "one, changed in the cloud\n")
    assert.match(s.files()[1] ?? "", /b\.txt/)
    assert.ok(!readdirSync(join(s.folder, "Users", "ada", "worktrees")).some((name) => name.includes("mako-reattach")), "nothing left beside it")
  }

  // The worktree's folder is gone and its project is here: made again from the project, on its branch, and the Thread
  // comes back into it.
  {
    const s = setup("folder-gone", { worktree: true })
    sh(s.checkout, "restore", "a.txt")
    await s.sentNow()
    const dir = sh(s.checkout, "rev-parse", "--absolute-git-dir")
    writeFileSync(join(s.checkout, "staged.txt"), "kept in the original index")
    sh(s.checkout, "add", "staged.txt")
    rmSync(s.checkout, { recursive: true, force: true })
    const result = await s.returns.bringBack(s.conversation, move())
    assert.deepEqual(result.kind === "back" && result.landed?.merged, ["staged.txt"])
    assert.equal(s.files()[0], "one, changed in the cloud\n")
    assert.equal(sh(s.checkout, "symbolic-ref", "--short", "HEAD"), "mako/fix")
    assert.equal(sh(s.checkout, "rev-parse", "--absolute-git-dir"), dir)
    assert.equal(readFileSync(join(s.checkout, "staged.txt"), "utf8"), "kept in the original index")
  }

  // Even a valid sibling of the right repository is not the missing worktree.
  {
    const s = setup("redirected-folder", { worktree: true })
    const sibling = join(s.folder, "sibling")
    sh(s.project, "worktree", "add", "--quiet", "--detach", sibling)
    rmSync(s.checkout, { recursive: true, force: true })
    symlinkSync(sibling, s.checkout, "junction")
    const before = s.files()
    assert.equal((await s.returns.bringBack(s.conversation, move())).kind, "stayed")
    assert.equal(s.cloud.records.size, 0)
    assert.deepEqual(s.files(), before)
  }

  // Losing the worktree does not authorize substituting the project's HEAD.
  {
    const s = setup("missing-branch", { worktree: true })
    sh(s.project, "worktree", "remove", "--force", s.checkout)
    sh(s.project, "branch", "-D", "mako/fix")
    const head = sh(s.project, "rev-parse", "HEAD")
    assert.equal((await s.returns.bringBack(s.conversation, move())).kind, "stayed")
    assert.equal(s.cloud.records.size, 0)
    assert.equal(existsSync(s.checkout), false)
    assert.equal(sh(s.project, "rev-parse", "HEAD"), head)
  }

  // A return an earlier version left released, its worktree never kept, whose project went (the six Threads a proof
  // left): the next host makes it ready or gives it back, and the machine is told to keep it. It never runs nowhere.
  {
    const s = setup("released-unkept", { worktree: true })
    const id = move()
    // What the machine packed then, as it packed it.
    s.cloud.calls.push({ channel: "mako:move-depart", args: [{ move: id, folder: s.checkout, conversations: [s.conversation], device: s.device }] })
    const departure = await s.cloud.depart()
    s.cloud.records.set(id, { phase: "released", move: id, at: clock++, departure })
    mkdirSync(join(s.folder, "returns"), { recursive: true })
    writeFileSync(join(s.folder, "returns", `${id}.json`), JSON.stringify({
      move: id, thread: s.thread, asked: s.conversation, cloudThread: s.cloudThread, folder: s.checkout, forward: s.handoff,
      sessions: [{ session: s.session, conversationId: s.conversation, harness: "codex", nativeId: "n-1", generation: 3 }],
      phase: "released", device: s.device, departing: true, departure, began: clock++, timings: {},
    }))
    rmSync(s.project, { recursive: true, force: true })
    await s.fresh().settle()
    assert.equal(s.cloud.records.get(id)?.phase, "given-back", "given back to the cloud")
    assert.deepEqual(s.cloud.calls.filter((call) => call.channel === "mako:move-stay").map((call) => call.args), [[{ move: id, device: s.device, reason: `Its project, ${s.project}, isn't on this Mac anymore: it was moved or deleted. It goes on in the cloud.` }]], "and its machine runs it again")
    assert.deepEqual([s.state()?.state, s.state()?.generation], ["elsewhere", 3], "still the cloud's here")
    assert.deepEqual(await s.returns.bringBack(s.conversation, id), { kind: "stayed", reason: `Its project, ${s.project}, isn't on this Mac anymore: it was moved or deleted. It goes on in the cloud.`, missing: { folder: s.checkout, project: s.project } }, "asked again, it says why, with the project for the window")
    assert.deepEqual(readdirSync(join(s.folder, "returns")).filter((name) => !name.endsWith(".json")), [], "no copies left beside the plan")
  }
  // Archived from this Mac: begun to the archive, packed by its machine toward this Mac, released, then archived; its
  // Thread stays elsewhere here, and nothing of this Mac's changed. Asked again, the same, with nothing asked twice.
  const archivedOf = (s: ReturnType<typeof setup>, op: string): ArchivedThread => {
    const record = s.cloud.records.get(op)
    assert.equal(record?.phase, "archived")
    return { thread: s.cloudThread, move: op, archivedAt: new Date().toISOString(), sessions: [{ session: s.session, thread: s.thread, conversation: s.conversation, harness: "codex", state: "idle", createdAt: new Date().toISOString(), activityAt: new Date().toISOString(), generation: 3, nativeId: "n-1", runsOn: { kind: "cloud", threadId: s.cloudThread }, listedAt: new Date().toISOString() }] }
  }
  {
    const s = setup("archive", { worktree: true })
    const before = s.files()
    const op = move()
    assert.deepEqual(await s.archives().archive(s.cloudThread, op), { kind: "archived", thread: s.cloudThread })
    assert.deepEqual(s.archiveSteps.map((step) => step.kind), ["packing", "ending"])
    const record = s.cloud.records.get(op)
    assert.deepEqual([record?.phase, record?.to, record?.by], ["archived", "archive", s.device], "archived, by this Mac's word")
    assert.equal(record?.phase === "archived" && record.departure?.sessions[0]?.nativeId, "n-1", "what its machine packed is kept with it")
    const depart = s.cloud.calls.find((call) => call.channel === "mako:move-depart")
    assert.deepEqual(depart?.args, [{ move: op, folder: s.checkout, conversations: [s.conversation], device: s.device }])
    assert.deepEqual([s.state()?.state, s.files()], ["elsewhere", before], "this Mac's store and worktree are as they were")
    const calls = s.cloud.calls.length
    assert.deepEqual(await s.archives().archive(s.cloudThread, op), { kind: "archived", thread: s.cloudThread }, "asked again, the same")
    assert.equal(s.cloud.calls.length, calls, "and nothing asked twice")

    // Restored here, the Mac it came from: the second half of a return, from what the archive kept.
    s.steps.length = 0
    const archived = archivedOf(s, op)
    assert.deepEqual(await s.returns.restore(archived), { kind: "back" })
    assert.deepEqual(s.steps.map((step) => step.kind), ["bringing", "back"], "nothing packed again: its machine is gone")
    assert.equal(s.cloud.records.get(op)?.phase, "returned", "the archive is over")
    assert.deepEqual([s.state()?.state, s.state()?.generation], ["here", 5], "it runs here, one generation on")
    assert.equal(s.files()[0], "one, changed in the cloud\n", "the checkout the archive kept, over this Mac's")
    assert.ok(!s.cloud.calls.some((call) => call.channel === "mako:move-stay"), "no machine to tell")
    assert.deepEqual(await s.returns.restore(archived), { kind: "back" }, "asked again, the same")
  }

  // A Mac that can't take it back: its worktree is put back exactly, and the Thread stays archived, with no machine to
  // give it to. A Mac that doesn't hold it is told where to restore it, and asks nothing of the cloud.
  {
    const s = setup("archive-kept", { worktree: true })
    const op = move()
    assert.equal((await s.archives().archive(s.cloudThread, op)).kind, "archived")
    const before = s.files()
    s.failReceive(new Error("the records didn't come down"))
    const stayed = await s.returns.restore(archivedOf(s, op))
    assert.deepEqual(stayed, { kind: "stayed", reason: "the records didn't come down. It stays archived." })
    assert.deepEqual([s.files(), s.state()?.state], [before, "elsewhere"], "put back as it was, still the cloud's here")
    assert.equal(s.cloud.records.get(op)?.phase, "archived", "never given back to a machine that's gone")
    assert.ok(!s.cloud.calls.some((call) => call.channel === "mako:move-stay"))
    const elsewhere = setup("archive-elsewhere", { worktree: true })
    const theirs = { ...archivedOf(s, op), sessions: archivedOf(s, op).sessions.map((row) => ({ ...row, conversation: randomUUID() })) }
    const calls = elsewhere.cloud.calls.length
    assert.deepEqual(await elsewhere.returns.restore(theirs), { kind: "stayed", reason: "This Thread came to the cloud from another Mac, or began there: restore it on the Mac it came from." })
    assert.equal(elsewhere.cloud.calls.length, calls)
  }

  // Refused while it works: the gateway's words, nothing begun. A machine that won't pack (a turn just began) cancels it,
  // saying why. One that can't start offers to archive it anyway, which keeps only its records and can't be restored.
  {
    const s = setup("archive-refused", { worktree: true })
    s.cloud.refuseBegin = "This Thread is working. Archive it once its turn ends."
    const working = move()
    assert.deepEqual(await s.archives().archive(s.cloudThread, working), { kind: "refused", thread: s.cloudThread, reason: "This Thread is working. Archive it once its turn ends." })
    assert.equal(s.cloud.records.has(working), false, "nothing begun")
    s.cloud.depart = async () => { throw new Error("A Thread goes back between turns: codex is answering.") }
    const busy = move()
    assert.deepEqual(await s.archives().archive(s.cloudThread, busy), { kind: "refused", thread: s.cloudThread, reason: "This Thread is working (codex is answering). Archive it once its turn ends." }, "in the person's words")
    assert.equal(s.cloud.records.get(busy)?.phase, "cancelled", "cancelled: it goes on as it was")
    s.cloud.depart = async () => { throw new Error("This Thread couldn't start in the cloud. Try again in a moment.") }
    const unstarted = move()
    assert.deepEqual(await s.archives().archive(s.cloudThread, unstarted), { kind: "refused", thread: s.cloudThread, reason: "This Thread couldn't start in the cloud. Try again in a moment.", anyway: true })
    const departs = s.cloud.calls.filter((call) => call.channel === "mako:move-depart").length
    // What this Mac doesn't know the machine runs it can't ask it to pack: never archived without its checkout unasked.
    const unknown = s.there.splice(0)
    const nothing = move()
    assert.deepEqual(await s.archives().archive(s.cloudThread, nothing), { kind: "refused", thread: s.cloudThread, reason: "Mako can't tell yet what this Thread runs in the cloud, so its checkout can't be saved. Try again in a moment.", anyway: true })
    assert.equal(s.cloud.records.get(nothing)?.phase, "cancelled")
    s.there.push(...unknown)
    const anyway = move()
    assert.deepEqual(await s.archives().archive(s.cloudThread, anyway, true), { kind: "archived", thread: s.cloudThread })
    assert.equal(s.cloud.calls.filter((call) => call.channel === "mako:move-depart").length, departs, "archived anyway, its machine isn't asked again")
    const kept = s.cloud.records.get(anyway)
    assert.deepEqual([kept?.phase, kept?.phase === "archived" && kept.departure], ["archived", undefined], "with nothing packed")
  }

  // An archive whose last step wasn't heard stays as its plan says, and the next host finishes it: never left fenced.
  {
    const s = setup("archive-unheard", { worktree: true })
    const op = move()
    const releasing = s.account.releaseReturn
    s.account.releaseReturn = async (...args) => {
      const answered = await releasing(...args)
      s.cloud.unreachable = 1
      return answered
    }
    const first = await s.archives().archive(s.cloudThread, op)
    assert.equal(first.kind, "refused")
    assert.match(first.kind === "refused" ? first.reason : "", /couldn't hear the cloud/)
    assert.equal(s.cloud.records.get(op)?.phase, "released", "released, and not yet archived")
    s.account.releaseReturn = releasing
    await s.archives().settle()
    assert.equal(s.cloud.records.get(op)?.phase, "archived", "the next host archived it")
  }

  console.log("PASS: a Thread comes back from the cloud with one owner throughout: packed, released, laid over this Mac's worktree and claimed here; a machine that can't pack cancels it and keeps the Thread; records that can't be taken put the worktree back and give it back; an unheard release is settled by the next host; conversations begun in the cloud come back with it, and one begun as it set off gives it back rather than be left behind; asked again under a new id, an open return goes on; this Mac's own failure after the release waits on this Mac, and says so; a worktree that can't be kept cancels before the release; a project gone is refused with nothing asked of the cloud, a moved one is chosen and the worktree joins it, a deleted worktree is made again; a return left released and unkept is given back by the next host; an edit made as the checkout came down is merged in, a follow the way back overtook lays nothing, a forged carry writes nothing this Mac never sent, a file that can't be written back is named while the rest come, every repository's copy goes when it stays, and two agents told at once are each recorded; and a Thread archived from here packs and ends in the cloud, is refused while it works, is archived anyway only when asked, is finished by the next host when unheard, and comes back from its archive to the Mac it came from, or stays archived")
} finally {
  await git.close()
  rmSync(root, { recursive: true, force: true })
}
