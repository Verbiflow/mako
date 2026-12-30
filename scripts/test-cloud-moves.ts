import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { cloudRootOf } from "@mako/host/contracts/cloud-folder"
import { cloudAvailable, cloudMakoLacks } from "@mako/host/contracts/cloud-placement"
import { mock } from "node:test"
import { DatabaseSync } from "node:sqlite"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { LiveRecords } from "@mako/host/conversations/live-records"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { syncMemory } from "@mako/host/conversations/live-ledger"
import { SessionMemory } from "@mako/host/threads/session-memory"
import { finAdmissionFailure } from "./lib/fin-admission-failure.ts"
import { AgentsWorld } from "./lib/agents-world.ts"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { z } from "zod"
import { Git } from "@mako/git"
import { decodeOperation, ThreadFileHistorySchema } from "@mako/protocol"
import type { CloudFinStart, CloudFinStatus } from "@mako/protocol/cloud-fins"
import { localWords } from "@mako/protocol/computer-words"
import type { MoveAnswer, MoveCheckpoint, MoveHandOverRequest } from "@mako/protocol/moves"
import { CloudRecoveryError } from "@mako/host/contracts/host-connection"
import { fromHostOperation } from "@mako/host/contracts/host-operations"
import { CloudMoves, MovePlanSchema, cloudRuntimeOf, namedUuid, type CloudMovesOptions } from "@mako/host/conversations/cloud-moves"
import { DeviceCheckpointSchema, type DeviceCheckpoint } from "@mako/protocol/device-checkpoints"
import { checkpointThreads, CloudCheckpoints, type CheckpointAccount } from "@mako/host/conversations/cloud-checkpoints"
import { folderRepository } from "@mako/host/conversations/cloud-conversations"
import { PROJECT_CHECKOUT_FILE, projectCheckoutText } from "@mako/host/contracts/thread-worktrees"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"
import { applyArrivalCheckout, readyForMove } from "@mako/host/conversations/move-arrival"
import { memberPath, projectMembers } from "@mako/host/conversations/placed-checkouts"
import type { TakenReady } from "@mako/host/conversations/cloud-readiness"
import { HarnessSkewLog, skewText } from "@mako/host/conversations/harness-skew"
import { captureMoveCheckpoint } from "@mako/host/workspaces/move-checkpoint"
import { openCarry } from "@mako/host/workspaces/move-carry"
import { MoveNotQuietError } from "@mako/host/conversations/live-moves"
import type { ThreadMoveStep } from "@mako/host/contracts/cloud-threads"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { encodeRuntimeValue, type EncodedValue } from "@mako/host/contracts/runtime-value"
import { ThreadIdSchema, type ThreadId } from "@mako/host/contracts/thread-identity"
import { MoveIdSchema, type MoveId } from "@mako/host/contracts/thread-execution"
import { ThreadStore, type JournalFacts } from "@mako/host/threads/store"
import { LiveAssets } from "@mako/host/conversations/live-assets"
import type { WaitingPrompt } from "@mako/host/conversations/move-messages"

/** A conversation's own work in these tests: a turn running (its request), messages waiting, and what a handoff did with them. */
type Work = {
  running?: string
  /** Work the agent left running in the background after the turn `left`: what a handoff stops and names. */
  background?: { left: string; stopped: string[] }
  waiting: WaitingPrompt[]
  paused: string[]
  continuedHere: Array<{ conversationId: string; continues: string; requestId: string; stopped?: string[]; stayed?: true }>
  carried: string[]
}

/**
 * A Thread of this Mac's moving to the cloud (`CloudMoves`), against the real Thread store and a real checkout, with
 * the gateway and the machine as stand-ins that keep the gateway's rule (one answer per move, the first): what goes
 * ahead while the Thread still runs here, the release only once nothing works, the machine's arrival with what was
 * sent after the release, the claim, the confirm and each Session resumed natively under its own id; and every way
 * it can fail, each leaving one owner: busy (kept here, nothing released), an arrival that fails (refused, taken
 * back), a claim this Mac never heard (found and gone on with), an answer it can't hear (unsettled, then settled by
 * the next host), and a Thread outside a worktree.
 */
// Project registration resolves symlinks, including those in the system temporary directory.
const root = realpathSync(mkdtempSync(join(tmpdir(), "thread-moves-")))
const git = new Git()
const sh = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim()
let clock = 1_000

/** The gateway as a move sees it: checkpoints by hash, records sent, and one answer per move, the first. */
class Gateway {
  readonly made: Array<{ threadId: string; folder: string | undefined; harness: string | undefined; placeOn?: string }> = []
  readonly checkpoints = new Map<string, number>()
  /** Each checkpoint the move asked the cloud about, by its hash: whether it keeps it, and its bytes if not. */
  readonly asked: string[] = []
  readonly sentRecords: string[][] = []
  readonly answers = new Map<string, MoveAnswer>()
  readonly calls: Array<{ channel: string; args: readonly unknown[]; options?: { refuseUnstarted?: boolean } }> = []
  /** The Thread's state here each time the machine was asked whether it's ready. */
  readonly readyWhile: string[] = []
  /** Set to make the machine's arrival fail, or its readiness (a cloud too full to start it), or the next refusals unreachable. */
  arrival: Error | undefined
  ready: Error | undefined
  /** Set to hold the claim until it settles: a cloud slow to answer after this Mac let go. */
  claiming: Promise<void> | undefined
  /** Set to make handing a move over fail on the way, as a network down does. */
  handOverDown: Error | undefined
  /** Each move handed over, and the cloud carrying it through: its operations run in order, the arrival first. */
  readonly handOvers = new Map<string, Promise<void>>()
  unreachable = 0
  /** What the machine answers when it's ready: one that takes a carry says so (`{ folder, carry: true }`). */
  readyAnswer: { folder: string; carry: true; tree?: true; promptActor?: true; promptHold?: true; account?: true; missingSignIns?: string[]; foreignFolder?: string[] } | undefined
  answered(move: string, answer: MoveAnswer): MoveAnswer {
    const first = this.answers.get(move) ?? answer
    this.answers.set(move, first)
    return first
  }
  reach(): void {
    if (this.unreachable > 0) {
      this.unreachable -= 1
      throw new Error("the network is down")
    }
  }
}

type Setup = { moves: CloudMoves; fresh(): CloudMoves; gateway: Gateway; threads: ThreadStore; steps: ThreadMoveStep[]; conversation: string; thread: string; session: string; checkout: string; busy: { reasons: string[]; late: string[] }; folder: string; started: string[]; work: Work }

// A scratch folder may be under /Users or /home. Model an external disk for the placement
// decision while keeping all the checkouts and file operations in the test's own scratch folder.
const externalDisk: typeof cloudRootOf = (input) =>
  cloudRootOf({ ...input, folder: input.folder.startsWith(root) ? `/Volumes/test${input.folder.slice(root.length)}` : input.folder })

/** `make`: the move's options as a case changes them, from the setup's own. */
function setup(name: string, options: { threads?: ThreadStore; worktree?: boolean; ready?: TakenReady; make?: (base: CloudMovesOptions) => CloudMovesOptions } = {}): Setup {
  const folder = join(root, name)
  const remote = join(folder, "remote.git")
  const checkout = join(folder, "Users", "ada", "worktrees", "fix")
  sh(root, "init", "--bare", "--quiet", remote)
  sh(root, "clone", "--quiet", remote, checkout)
  writeFileSync(join(checkout, "a.txt"), "one\n")
  sh(checkout, "add", ".")
  sh(checkout, "commit", "--quiet", "-m", "base")
  sh(checkout, "push", "--quiet", "origin", "main")
  sh(checkout, "checkout", "--quiet", "-b", "mako/fix")
  writeFileSync(join(checkout, "a.txt"), "one, changed by the Thread\n")
  const threads = options.threads ?? new ThreadStore(join(folder, "threads.sqlite"), { now: () => clock++, realPath: (path) => path })
  const conversation = randomUUID()
  const facts: JournalFacts = { conversationId: conversation, createdAt: clock++, harness: "codex", bindings: [{ provider: "codex", nativeId: "n-1", path: "/codex/n-1.jsonl" }] }
  const placed = threads.registerJournal(facts, threads.person())
  const gateway = new Gateway()
  const steps: ThreadMoveStep[] = []
  const reasons: string[] = []
  /** `late`: busy only by the time of the release, after the move asked first and made its cloud Thread. */
  const late: string[] = []
  const busy = { reasons, late }
  const started: string[] = []
  /** The conversation's own work: a turn running (its request), messages waiting, and what a handoff did with them. */
  const work: Work = { waiting: [], paused: [], continuedHere: [], carried: [] }
  const repository = { url: "https://github.com/octocat/Hello-World" }
  const account: ReturnType<CloudMovesOptions["account"]> = {
    token: async () => "token",
    gateway: () => new URL("https://gateway.test"),
    id: async () => "acct",
    session: () => {
      throw new Error("no session in this test")
    },
    deviceId: async () => randomUUID(),
    createThread: async (threadId, _repository, making) => {
      gateway.made.push({ threadId, folder: making?.folder, harness: making?.harness, ...making?.placeOn && { placeOn: making.placeOn } })
      return { ready: false }
    },
    askBases: async () => undefined,
    sendCheckpoint: async (_threadId, checkpoint: MoveCheckpoint) => {
      gateway.asked.push(checkpoint.sha256)
      const sent = !gateway.checkpoints.has(checkpoint.sha256)
      gateway.checkpoints.set(checkpoint.sha256, checkpoint.bytes)
      return { sent }
    },
    // As the Thread's object carries a move through: each operation to the machine in order, the arrival first; then
    // the claim (or, if the machine couldn't take the Thread, the refusal); then the rest.
    handOverMove: async (_threadId, move, request: MoveHandOverRequest) => {
      if (gateway.handOverDown) throw gateway.handOverDown
      if (!gateway.handOvers.has(move)) {
        const calls = request.operations.map((text) => {
          const call = fromHostOperation(decodeOperation(text))
          assert.equal(call.kind, "call", JSON.stringify(call))
          return call.kind === "call" ? { channel: call.channel, args: call.args } : { channel: "", args: [] }
        })
        gateway.handOvers.set(move, (async () => {
          for (const [index, { channel, args }] of calls.entries()) {
            gateway.calls.push({ channel, args })
            if (index > 0) continue
            if (gateway.arrival) {
              gateway.answered(move, { kind: "refused", move, at: clock++, reason: gateway.arrival.message })
              return
            }
            await gateway.claiming
            gateway.answered(move, { kind: "claimed", move, at: clock++, sessions: request.claim.sessions.map((session) => ({ id: session.id, generation: session.generation + 1 })) })
          }
        })())
      }
      return { move, phase: "arriving" as const, step: 0, of: request.operations.length, since: clock, attempt: 1 }
    },
    refuseMove: async (_threadId, move, reason) => {
      gateway.reach()
      return gateway.answered(move, { kind: "refused", move, at: clock++, reason })
    },
    moveAnswer: async (_threadId, move, waitMs) => {
      // Held open, as the cloud holds it, until the move it carries is answered.
      if (waitMs) await gateway.handOvers.get(move)
      return gateway.answers.get(move)
    },
    threadRecords: async (threadId) => ({ id: threadId, base: `https://gateway.test/v1/threads/${threadId}/records`, authorization: "Bearer token" }),
    deviceRecords: async (deviceId) => ({ id: deviceId, base: `https://gateway.test/v1/devices/${deviceId}/records`, authorization: "Bearer token" }),
    deviceOriginals: async (deviceId) => ({ id: deviceId, base: `https://gateway.test/v1/devices/${deviceId}/originals`, authorization: "Bearer token" }),
    // The way back's, which this test never takes (`test-cloud-returns.ts` does).
    readCheckpoint: () => Promise.reject(new Error("no return in this test")),
    beginReturn: () => Promise.reject(new Error("no return in this test")),
    releaseReturn: () => Promise.reject(new Error("no return in this test")),
    cancelReturn: () => Promise.reject(new Error("no return in this test")),
    giveBackReturn: () => Promise.reject(new Error("no return in this test")),
    finishReturn: () => Promise.reject(new Error("no return in this test")),
    archiveReturn: () => Promise.reject(new Error("no archive in this test")),
    returnState: () => Promise.reject(new Error("no return in this test")),
    wake: () => undefined,
    stop: () => undefined,
  }
  const make = () => new CloudMoves((options.make ?? ((base) => base))({
    folder: join(folder, "moves"),
    git,
    account: () => account,
    threads: () => threads,
    moves: {
      settledBlockers: async () => [...busy.reasons],
      begin: (input) => threads.beginMove(input),
      cancel: (input) => threads.cancelMove(input),
      release: async (input) => {
        const late = [...busy.reasons, ...busy.late]
        if (late.length) throw new MoveNotQuietError(late)
        return threads.release(input)
      },
      confirm: (input) => threads.confirm(input),
      reclaim: (input) => threads.reclaim(input),
    },
    session: (id) => (id === conversation ? { harness: "codex", nativeId: "n-1", nativePath: "/codex/n-1.jsonl", cwd: checkout, currentMode: "access:auto" } : undefined),
    checkout: () => (options.worktree === false ? undefined : { path: checkout, worktrees: [{ path: checkout }] }),
    repositoryOf: async () => repository,
    // The checkouts here are in the temporary folder, which stands in for a person's.
    cloudRoot: ({ folder, project }) => project ?? folder,
    sendRecords: async (_link, paths) => {
      gateway.sentRecords.push(paths)
      // Each send holds a newer head, as a Session that went on between the send ahead and the one after the release.
      return paths.map(() => ({ harness: "codex", nativeId: "n-1", versions: 1, held: 0, chunks: 1, bytes: 10, requests: 1, ms: 1, holdings: { "codex:sessions/n-1.jsonl": gateway.sentRecords.length } }))
    },
    cloud: {
      adopt: async (conversation) => void started.push(`adopt ${conversation.conversationId} ${conversation.threadId}`),
      callThread: async (_threadId, channel, args, _conversationId, options): Promise<EncodedValue> => {
        gateway.calls.push({ channel, args, ...options && { options } })
        if (channel === "mako:move-arrive" && gateway.arrival) throw gateway.arrival
        if (channel === "mako:move-ready") {
          if (gateway.ready) throw gateway.ready
          // Asked while the Thread still runs here: nothing has been released yet.
          gateway.readyWhile.push(threads.execution(threads.journalPlacement(conversation)!.session)?.state ?? "none")
          if (gateway.readyAnswer) return encodeRuntimeValue(gateway.readyAnswer)
        }
        return encodeRuntimeValue({ ok: true })
      },
    },
    live: {
      handOff: async (conversationId) => {
        if (conversationId !== conversation) return undefined
        const running = work.running
        const background = work.background
        work.running = undefined
        work.background = undefined
        if (running) work.paused.push(running)
        // Paused, the turn settles: nothing keeps the Thread here now.
        busy.reasons.splice(0)
        const requestId = running ?? background?.left
        return requestId ? { requestId, stopped: background?.stopped ?? [] } : undefined
      },
      continueTurn: (conversationId, input) => void work.continuedHere.push({ conversationId, continues: input.continues, requestId: input.requestId, ...input.stopped?.length && { stopped: [...input.stopped] }, ...input.stayed && { stayed: input.stayed } }),
      waitingPrompts: () => [...work.waiting],
      carried: (_conversationId, requestIds) => {
        work.carried.push(...requestIds)
        work.waiting = work.waiting.filter((prompt) => !requestIds.includes(prompt.id))
      },
    },
    remembered: () => ({ settings: { model: "gpt-5.5" } }),
    step: (_conversationId, _move, step) => steps.push(step),
    newCloudThread: () => `t-${name.padEnd(16, "0").slice(0, 16).replace(/[^0-9a-f]/g, "a")}`,
    ...options.ready && { ready: { take: async () => options.ready } },
  }))
  return { moves: make(), fresh: make, gateway, threads, steps, conversation, thread: placed.thread, session: placed.session, checkout, busy, folder, started, work }
}

const move = (): MoveId => MoveIdSchema.parse(randomUUID())
const ArgsSchema = z.array(z.unknown())
const state = (s: Setup) => s.threads.execution(s.threads.journalPlacement(s.conversation)!.session)
const plan = (s: Setup, id: string) => MovePlanSchema.parse(JSON.parse(readFileSync(join(s.folder, "moves", `${id}.json`), "utf8")))
/** A move's arrival as it names its carry, if it does. */
const CarryArrivalSchema = z.object({ carry: z.object({ sha256: z.string() }).loose().optional() }).loose()

const ReadyFolderSchema = z.object({ folder: z.string() })
const StagedCheckpointSchema = z.object({ checkpoint: z.object({ sha256: z.string() }) })

const GroupLaunchSchema = z.object({ conversationId: z.string(), account: z.string() })
const GroupArrivalSchema = z.object({ sessions: z.tuple([z.object({ open: GroupLaunchSchema })]) })

// The parent and one selected Fin, including the explicit default that a live binding records.
const groupBindings = {
  default: ["default", "default"],
  "missing-default": ["work", "default"],
  named: ["work", "work"],
  mixed: ["default", "work"],
  "missing-name": ["default", "work"],
  "wrong-name": ["work", "other"],
  "wrong-harness": ["work", "work"],
  expired: ["default", "work"],
  changed: ["default", "default"],
} as const

const admissionFailures = ["reserve-disconnect", "start-disconnect", "reserve-timeout", "start-timeout", "reserve-truncated", "start-truncated"] as const

async function cloudGroup(world: AgentsWorld, scenario: keyof typeof groupBindings | typeof admissionFailures[number] | "all" | "four" | "old" | "limit" | "partial" | "lost" | "race" | "price" | "version" | "sign-in" | "stage-failed" | "slow-stage" | "place") {
  const device = randomUUID()
  const fins: Array<{ conversation: string; child: ThreadId; name: string; op: string; cwd: string }> = []
  const paused: string[] = []
  const cancelled: string[] = []
  const placed: string[] = []
  const placedAt: Array<string | undefined> = []
  const requested: string[] = []
  const reserveFailure = scenario.startsWith("reserve-")
  const startFailure = scenario.startsWith("start-")
  let inFlight = 0
  let cancelledEarly = false
  let interrupted: string | undefined
  const staged = new Set<string>()
  const wave = Promise.withResolvers<void>()
  let firstWave = 0
  let parentCheckpoint: string | undefined
  const limits: CloudFinStatus = { moves: true, at: clock, day: "2026-01-01", runningSandboxes: 0, reservedTodayCents: 0, planSandboxes: 6, sandboxCentsPerHour: 4, dailySpendCents: 500, spentTodayCents: 0 }
  const held = (start: CloudFinStart, phase: "reserved" | "running" | "cancelled") => ({
    ...start, by: device, phase, cancel: phase === "cancelled", at: clock, generation: 1, planRevision: 1, leaseUntil: clock + 1000, retireUntil: 0, reservedCents: 1,
  })
  let lost = scenario === "lost"
  let listings = 0
  const bindings = new Map<string, string>()
  const failure = scenario.endsWith("-timeout") ? "timeout" : scenario.endsWith("-disconnect") ? "disconnect" : "truncated"
  let admission: Awaited<ReturnType<typeof finAdmissionFailure>> | undefined
  const attempt = async <T extends { ok: boolean }>(thread: string, call: Promise<T>) => {
    assert.ok(admission)
    interrupted ??= JSON.stringify(plan(s, id))
    inFlight++
    try {
      return await admission.race(thread, call)
    } finally {
      inFlight--
    }
  }
  const s = setup("group-" + scenario, { threads: world.store, make: base => {
    const account = base.account()!
    return {
      ...base,
      // Each machine holds a checkout from an external disk where the repository says.
      ...scenario === "place" && { cloudRoot: externalDisk, foreignFolder: async () => ["codex"] },
      account: () => ({
        ...account, accountId: () => "fixture", deviceId: async () => device, cloudFinLimits: async () => limits,
        moveAccounts: async () => {
          listings++
          if (scenario === "missing-name") return []
          return [{ harness: scenario === "wrong-harness" ? "opencode" : "codex", account: "work", mine: true, label: null,
            savedAt: new Date(0).toISOString(), expiresAt: scenario === "expired" ? new Date(1).toISOString() : null }]
        },
        reserveCloudFin: async start => {
          requested.push(start.thread)
          if (reserveFailure && admission && requested.length <= 2) return attempt(start.thread, admission.cloud.reserveCloudFin(start))
          return scenario === "limit" && requested.length === 2
            ? { ok: false, reason: "slots", limits } : { ok: true, reservation: held(start, "reserved"), limits }
        },
        startCloudFin: async start => {
          placed.push(start.thread)
          placedAt.push(start.folder)
          if (startFailure && admission && placed.length <= 2) return attempt(start.thread, admission.cloud.startCloudFin(start))
          if (scenario === "stage-failed") {
            inFlight++
            await new Promise(resolve => setImmediate(resolve))
            inFlight--
          }
          // Dropping an explicit default would let a launch follow a later account selection.
          if (scenario === "changed") bindings.delete(fins[0]!.conversation)
          return { ok: true, reservation: held(start, "running"), thread: start.thread, machine: "m-0000000000000001", folder: start.folder! }
        },
        cancelCloudFin: async start => {
          if (inFlight) cancelledEarly = true
          cancelled.push(start.thread)
          return { ok: true, reservation: held(start, "cancelled"), limits }
        },
        moveAnswer: async (thread, id, wait) => {
          const answer = await account.moveAnswer(thread, id, wait)
          if (lost && answer && thread === placed[0]) throw new CloudRecoveryError(true)
          return answer
        },
      }),
      session: id => {
        const fin = fins.find(each => each.conversation === id)
        return fin ? { harness: "codex", nativeId: fin.name, nativePath: "/codex/" + fin.name + ".jsonl", cwd: fin.cwd, currentMode: "access:auto" } : base.session(id)
      },
      remembered: () => ({ modeId: "access:auto" }),
      checkout: id => {
        const fin = fins.find(each => each.conversation === id)
        return fin ? { path: fin.cwd, worktrees: [{ path: fin.cwd }] } : base.checkout(id)
      },
      sendRecords: async (link, paths) => (await base.sendRecords(link, paths)).map((record, i) => ({ ...record, nativeId: paths[i]!.split("/").at(-1)!.split(".")[0]! })),
      cloud: { ...base.cloud, callThread: async (thread, channel, args, id, options) => {
        if (channel === "mako:move-stage") {
          if (thread === s.gateway.made[0]?.threadId) {
            // Only work started alongside this call can have reached the gateway by the next turn.
            await new Promise(resolve => setImmediate(resolve))
            firstWave = placed.length
            if (scenario === "slow-stage") {
              assert.equal(firstWave, 1)
              await wave.promise
              await new Promise(resolve => setImmediate(resolve))
            }
            if (scenario === "stage-failed" || scenario === "slow-stage") throw new Error("Parent staging failed.")
            if (scenario === "all") {
              parentCheckpoint = StagedCheckpointSchema.parse(args[0]).checkpoint.sha256
              writeFileSync(join(s.checkout, "a.txt"), "An edit during staging\n")
            }
          }
          staged.add(thread)
          if (staged.size === 1) wave.resolve()
        }
        if (channel !== "mako:move-ready") return base.cloud.callThread(thread, channel, args, id, options)
        const { folder } = ReadyFolderSchema.parse(args[0])
        return encodeRuntimeValue({ folder, ...scenario === "place" && { foreignFolder: ["codex"] }, tree: true, carry: true, promptActor: true, promptHold: true, account: true,
          ...(scenario === "sign-in" || scenario === "missing-default" || scenario === "named") && { missingSignIns: ["codex"] }, ...scenario !== "old" && { nativeGroup: { codex: scenario === "version" ? "2" : "1" } } })
      } },
      live: { ...base.live, pinnedAccount: id => bindings.get(id), handOff: async id => {
        assert.equal(staged.size, fins.length + 1, "every machine must finish staging before the first pause")
        paused.push(id)
        return { requestId: randomUUID(), stopped: [] }
      } },
      nativeVersion: () => "1",
      movableFins: () => fins,
      finEdge: child => s.threads.edges().of(child),
      checkMovingFins: (_parent, selected, _target, following) => {
        if ((scenario === "partial" && following && selected[0]?.child === fins[1]!.child) || (scenario === "race" && placed.length)) throw new Error("A message arrived.")
      },
      tree: (thread, planning) => thread === s.thread ? { fins: planning ? [] : fins.map(() => ({ state: { kind: "working" } })) } : { apex: {} },
      prepareTree: async (_thread, destination) => () => fins.map(({ child, op }) => ({ child, op, remote: { account: true, device: destination, access: "ask", source: { account: "fixture", device, name: "Source" } } })),
      carriesTree: () => true,
      // Use the released edges as the host projects them, before JSON encoding can drop absent fields.
      carriedTree: thread => world.agents.carriedTree(thread),
    }
  } })
  const parent = s.threads.journalPlacement(s.conversation)!
  const pins = Object.entries(groupBindings).find(([name]) => name === scenario)?.[1]
  if (pins) bindings.set(s.conversation, pins[0])
  // Leave a batch queued behind the disconnect races to catch any later dispatch.
  const four = ["stage-failed", "slow-stage", "four", "reserve-disconnect"].includes(scenario)
  const count = pins ? 1 : four ? 4 : scenario === "start-disconnect" ? 5 : reserveFailure || startFailure ? 2 : 3
  for (const name of ["one", "two", "three", "four", "five"].slice(0, count)) {
    const conversation = randomUUID()
    const { thread: child } = s.threads.registerJournal({ conversationId: conversation, createdAt: clock++, harness: "codex", bindings: [{ provider: "codex", nativeId: name, path: "/codex/" + name + ".jsonl" }] }, s.threads.person())
    const cwd = join(s.folder, name)
    sh(s.checkout, "worktree", "add", "--quiet", "-b", "mako/" + name, cwd, "main")
    const op = "start:" + parent.session + ":" + name
    s.threads.keepEdge({ parent: parent.thread, parentSession: parent.session, child, op, name, role: "worker", origin: "started", asked: { brief: { objective: name } }, createdAt: clock++, startedBy: { kind: "agent", session: parent.session } })
    if (pins) bindings.set(conversation, pins[1])
    fins.push({ conversation, child, op, name, cwd })
  }
  const id = move()
  if (reserveFailure || startFailure) admission = await finAdmissionFailure(device, limits, failure)
  const before = performance.now()
  const cpu = process.cpuUsage()
  const result = await s.moves.move(s.conversation, id, { why: "asked" }, { to: { cloud: true, withFins: fins.map(fin => fin.child), centsPerHour: scenario === "price" ? 3 : 4 } }).finally(() => admission?.close(reserveFailure))
  const usage = process.cpuUsage(cpu)
  console.log("group", scenario, Math.round(performance.now() - before), "ms", Math.round((usage.user + usage.system) / 1000), "ms CPU")
  if (admission) {
    assert.ok(result.kind === "kept-here" && /recover this move/.test(result.reason), JSON.stringify(result))
    assert.equal(plan(s, id).cleanupPending, undefined)
    const fresh = s.fresh()
    await fresh.settle()
    assert.deepEqual(await fresh.move(s.conversation, id), result)
    assert.equal(cancelledEarly, false)
    assert.deepEqual(cancelled, reserveFailure ? requested.slice(1) : requested, "cancel each outstanding intent exactly once")
    assert.deepEqual(paused, [])
    assert.equal(s.gateway.answers.size, 0, "a lost answer precludes an automatic refusal")
    assert.equal(s.gateway.handOvers.size, 0)
    // Independently reopen the last durable plan as if the host stopped before either reply arrived.
    assert.ok(interrupted)
    writeFileSync(join(s.folder, "moves", id + ".json"), interrupted)
    cancelled.length = 0
    const restarted = s.fresh()
    await restarted.settle()
    assert.deepEqual(await restarted.move(s.conversation, id), result)
    assert.deepEqual(cancelled, requested)
    assert.equal(s.gateway.answers.size, 0)
    assert.equal(s.gateway.handOvers.size, 0)
    assert.equal(requested.length, reserveFailure ? Math.min(3, count) : count)
    assert.deepEqual(placed, reserveFailure ? [] : requested.slice(0, 2))
    assert.equal(state(s)?.state, "here")
    for (const fin of fins) {
      const session = s.threads.journalPlacement(fin.conversation)!.session
      assert.equal(s.threads.execution(session)?.state, "here")
    }
    return
  }
  if (scenario === "stage-failed" || scenario === "slow-stage") {
    assert.ok(result.kind === "kept-here" && /Parent staging failed/.test(result.reason), JSON.stringify(result))
    assert.equal(placed.length, 1, "a failed stage stops the next wave of starts")
    assert.equal(cancelledEarly, false)
    assert.equal(cancelled.length, 4)
    assert.deepEqual(paused, [])
    assert.equal(s.gateway.handOvers.size, 0)
    return
  }
  if (pins) {
    if (["missing-name", "wrong-name", "wrong-harness", "expired", "missing-default", "changed"].includes(scenario)) {
      assert.equal(result.kind, "kept-here", JSON.stringify(result))
      assert.deepEqual(paused, [])
      assert.equal(s.gateway.handOvers.size, 0)
      if (scenario === "missing-default") assert.match(result.reason, /no sign-in/)
      else if (scenario === "changed") assert.match(result.reason, /permissions changed/)
      else {
        assert.match(result.reason, /Reconnect the selected/)
        assert.equal(requested.length, 0)
        assert.equal(s.gateway.made.length, 0)
        assert.equal(placed.length, 0)
      }
    } else {
      assert.equal(result.kind, "moved", JSON.stringify(result))
      assert.equal(firstWave, 1)
      assert.equal(result.fins?.[0]?.at, "destination")
      for (const channel of ["mako:move-arrive", "mako:live-start"]) {
        const opened = s.gateway.calls.filter(call => call.channel === channel).map(call => {
          const args = ArgsSchema.parse(call.args)
          return channel === "mako:live-start" ? GroupLaunchSchema.parse(args[2]) : GroupArrivalSchema.parse(args[0]).sessions[0].open
        })
        assert.deepEqual(opened, [...bindings].map(([conversationId, account]) => ({ conversationId, account })), channel)
      }
    }
    assert.equal(listings, pins.some(name => name !== "default") ? 1 : 0)
    return
  }
  if (["limit", "old", "race", "price", "version", "sign-in"].includes(scenario)) {
    assert.equal(result.kind, "kept-here", JSON.stringify(result))
    assert.deepEqual(paused, [])
    assert.equal(cancelled.length, scenario === "price" ? 0 : scenario === "limit" ? 2 : 3, JSON.stringify(result))
    if (scenario === "price" || scenario === "limit") assert.equal(s.gateway.made.length, 0)
    if (scenario !== "race") assert.deepEqual(placed, [])
    return
  }
  assert.ok(result.kind === "moved", JSON.stringify(result))
  assert.equal(new Set(placed).size, count)
  if (scenario === "four") assert.equal(firstWave, 1)
  if (scenario === "place") {
    const there = "/home/mako/repos/octocat/hello-world"
    assert.deepEqual([s.gateway.made[0]?.folder, ...placedAt], [there, ...fins.map(() => there)], "each Fin's machine is made at its place in the cloud")
    for (const call of s.gateway.calls) assert.ok(!JSON.stringify(call.args).includes(s.folder), `${call.channel} names no folder of this device`)
  }
  assert.equal(s.gateway.made.length, 1, "only the parent needs a separate create")
  assert.deepEqual(result.fins?.map(fin => fin.at), scenario === "lost" ? ["unconfirmed", "source", "source"] :
    scenario === "partial" ? ["destination", "source", "destination"] : fins.map(() => "destination"), JSON.stringify(result))
  assert.equal(cancelled.length, scenario === "lost" ? 2 : scenario === "partial" ? 1 : 0)
  if (scenario === "all") {
    assert.equal(firstWave, 3)
    assert.ok(parentCheckpoint)
    const final = await captureMoveCheckpoint(git, s.checkout, mkdtempSync(join(root, "final-")))
    assert.notEqual(final.checkpoint.sha256, parentCheckpoint)
    const arrival = s.gateway.calls.find(call => call.channel === "mako:move-arrive")
    assert.equal(StagedCheckpointSchema.parse(arrival?.args[0]).checkpoint.sha256, final.checkpoint.sha256, "the handover includes the edit made during staging")
    const departed = plan(s, id).handoff!
    const back = { ...departed, move: move(), source: departed.target, target: departed.source,
      sessions: departed.sessions.map(session => ({ ...session, generation: session.generation + 2 })) }
    s.threads.claim({ handoff: back, actor: s.threads.person(), operationId: randomUUID(), adopt: () => {
      for (const fin of fins) {
        const edge = s.threads.edges().of(fin.child)!
        const child = plan(s, namedUuid("mako fin move\0" + id + "\0" + fin.child))
        assert.throws(() => s.threads.keepReturningFin({ ...edge, placed: { recorded: true, routed: true, target: { kind: "cloud", thread: result.cloudThread } } }, cloudRuntimeOf), /confirm/)
        s.threads.keepReturningFin({ ...edge, placed: { recorded: true, routed: true, target: { kind: "cloud", thread: child.cloudThread } } }, cloudRuntimeOf)
      }
    } })
    assert.equal(s.threads.edges().of(fins[0]!.child)?.placed?.target.kind, "cloud")
  }
  if (lost) {
    lost = false
    const fresh = s.fresh()
    await fresh.settle()
    const recovered = await fresh.move(s.conversation, id)
    assert.ok(recovered.kind === "moved" && recovered.fins?.[0]?.at === "destination", JSON.stringify(recovered))
    assert.equal(s.gateway.handOvers.size, 2)
  }
}

/** Use the same selector as the desktop. Only the second linked checkout has work the remote lacks. */
async function checkpointProject() {
  for (const [base, api, web] of [
    ["/work/repo", "/work/repo/packages/api", "/work/repo/packages/web"],
    ["D:\\work\\repo", "d:/work/repo/packages/api", "D:\\work\\repo\\packages\\web"],
  ] as const) {
    const slots = (second: string) => projectMembers(base, [{ path: api, url: "a" }, { path: second, url: "b" }])
    assert.deepEqual(slots(web).map(row => row.path), [join("packages", "api"), join("packages", "web")])
    assert.throws(() => slots(api + "/nested"))
    assert.throws(() => slots(api.replace("api", "API")))
    assert.throws(() => slots(base + "/../elsewhere"))
  }
  // The quiet-project wire takes absolute POSIX paths.
  if (process.platform === "win32") return
  const project = join(root, "linked")
  const source = join(root, "sources")
  const members = ["api", "web"].map(name => ({
    path: join(project, "packages", name), repoRoot: join(source, "packages", name), url: "https://github.com/example/" + name,
  }))
  const [api, web] = members
  assert.ok(api && web)
  let service: ThreadWorktreeService
  const s = setup("checkpoint-project", { make: base => ({
    ...base,
    checkout: id => service.threadCheckout(id),
    session: id => {
      const session = base.session(id)
      return session && { ...session, cwd: web.path }
    },
    repositoryOf: path => folderRepository(git, path),
    repositoryIsPublic: async () => true,
  }) })
  const remote = join(s.folder, "remote.git")
  for (const member of members) {
    sh(root, "clone", "-q", remote, member.repoRoot)
    sh(member.repoRoot, "remote", "set-url", "origin", member.url)
    sh(member.repoRoot, "worktree", "add", "-q", "-b", "topic", member.path)
  }
  service = new ThreadWorktreeService({ git, root: join(s.folder, "worktrees"), threads: s.threads })
  const thread = s.threads.journalPlacement(s.conversation)!.thread
  const base = sh(api.path, "rev-parse", "HEAD")
  s.threads.attachWorktree({ thread, path: project, repoRoot: source, project: source, base, branch: "topic" },
    [...members].reverse().map(({ path, repoRoot }) => ({ path, repoRoot, base })))
  writeFileSync(join(web.path, "a.txt"), "staged")
  sh(web.path, "add", "a.txt")
  writeFileSync(join(web.path, "a.txt"), "working")
  writeFileSync(join(web.path, "new.txt"), "untracked")
  writeFileSync(join(web.path, ".env.local"), "excluded")
  let excluded: string | undefined = web.repoRoot
  const records: DeviceCheckpoint[] = []
  const sent: string[] = []
  let now = Date.now(), generation = 1
  let withdraw = true
  const account: CheckpointAccount = {
    sendCloudCheckpointBundle: async ({ sha256 }, file) => {
      sent.push(sha256)
      if (withdraw) excluded = api.repoRoot
      copyFileSync(file, join(s.folder, sha256))
      return { sent: true }
    },
    keepCloudCheckpoint: async record => {
      records.push(DeviceCheckpointSchema.parse(record))
      return { kept: true }
    },
    dropCloudCheckpoint: async () => undefined,
  }
  const uploader = (hourlyBytes?: number) => new CloudCheckpoints({
    git, hourlyBytes, now: () => now, account: () => account, off: async () => undefined, file: join(s.folder, "saved.json"), scratch: join(s.folder, "scratch"),
    optedOut: folder => folder === excluded,
    threads: () => checkpointThreads([{
      thread, conversation: s.conversation, session: s.session, generation, harness: "codex", nativeId: "n-1", state: "idle",
      project: { folder: source }, folder: web.path, repository: { url: web.url },
      createdAt: new Date().toISOString(), activityAt: new Date().toISOString(),
    }], () => null),
    threadOf: () => s.thread, plan: id => s.moves.readyPlan(id),
  })
  const checkpoints = uploader()
  const plan = await s.moves.readyPlan(s.conversation)
  assert.equal(plan.folder, api.path)
  await assert.rejects(s.moves.goAway(s.conversation, randomUUID(), { why: "sleep" }), /all its worktrees/)
  await checkpoints.sweep()
  assert.deepEqual(sent, [], "a sibling opted out")
  excluded = undefined
  const alternate = join(root, "alternate")
  sh(web.repoRoot, "worktree", "add", "-q", "-b", "other", alternate)
  const saved = join(root, "saved")
  renameSync(web.path, saved)
  renameSync(alternate, web.path)
  writeFileSync(join(web.path, "wrong.txt"), "another worktree")
  await checkpoints.sweep()
  assert.deepEqual(sent, [], "a sibling from another linked checkout cannot stand in")
  renameSync(web.path, alternate)
  renameSync(saved, web.path)
  sh(web.repoRoot, "remote", "remove", "origin")
  await checkpoints.sweep()
  assert.deepEqual(sent, [], "a sibling has no origin")
  sh(web.repoRoot, "remote", "add", "origin", web.url)
  sh(web.repoRoot, "update-ref", "refs/remotes/origin/main", base)
  await checkpoints.sweep()
  assert.equal(sent.length, 1, "an opt-out between uploads stops the second")
  assert.equal(records.length, 0, "the first bundle alone cannot be published")
  withdraw = false
  excluded = undefined
  sent.length = 0
  await checkpoints.sweep()
  const record = records[0]
  assert.ok(record, "the second repository alone needs a checkpoint")
  assert.deepEqual(sent, [record.checkpoint.sha256, record.others?.[0]?.checkpoint.sha256])
  assert.equal(record.changed, 2)
  assert.ok(record.left?.some(row => row.path === join(web.path, ".env.local")))
  assert.equal(record.project, project)
  assert.equal(record.projectFrom, project)
  assert.deepEqual(record.others?.map(row => [row.path, row.url]), [[web.path, web.url]])
  // Where no machine can make the project, each repository goes by where the machine holds it, with no bundle sent again.
  const placed: DeviceCheckpoint[] = []
  const held = "/home/mako/projects/example/api"
  const takes: CheckpointAccount = {
    ...account, sendCloudCheckpointBundle: async () => ({ sent: false }), takesCloudPlace: () => true,
    keepCloudCheckpoint: async (each) => { placed.push(DeviceCheckpointSchema.parse(each)); return { kept: true } },
  }
  const elsewhere = new CloudCheckpoints({
    git, now: () => now, off: async () => undefined, file: join(s.folder, "elsewhere.json"), scratch: join(s.folder, "scratch"),
    account: () => takes,
    threads: () => [{ thread: s.thread, conversation: s.conversation, sessions: [{ session: s.session, generation }], running: [], project: source, activityAt: now }],
    threadOf: () => s.thread, plan: async (id) => ({ ...await s.moves.readyPlan(id), cloudRoot: held }),
  })
  await elsewhere.sweep()
  assert.deepEqual(placed.map((each) => [each.folder, each.project, each.projectFrom, each.others?.map((other) => other.path)]), [[`${held}/packages/api`, held, project, [`${held}/packages/web`]]])
  assert.deepEqual(placed[0]?.left, record.left, "what stayed is said by its path here")
  const here = (path: string) => join(s.folder, "machine", memberPath(project, path))
  const folder = here(api.path)
  const target = here(web.path)
  const clone = async ({ path, url }: { path: string; url: string }) => {
    sh(root, "clone", "-q", remote, path)
    sh(path, "remote", "set-url", "origin", url)
  }
  await clone({ path: folder, url: api.url })
  const deps = {
    git, scratch: join(s.folder, "restore"), bundle: (hash: string) => join(s.folder, hash),
    workspaceSettled: async () => ({ path: folder }), warm: async () => {}, clone,
  }
  const others = record.others!.map(row => ({ ...row, path: here(row.path) }))
  const input = { move: move(), folder, checkpoint: record.checkpoint, others }
  const restore = (rows = others) => applyArrivalCheckout(deps, { ...input, others: rows }, { id: "fixture", base: "https://example.com", authorization: "fixture" })
  await assert.rejects(restore(), /prepared project/)
  await readyForMove(deps, { folder, repositories: others.map(({ path, url, branch }) => ({ path, url, branch })) })
  await assert.rejects(restore([]), /prepared project/)
  await assert.rejects(restore([...others, ...others]), /prepared project/)
  const broken = others.map(row => ({ ...row, checkpoint: { ...row.checkpoint, sha256: "0".repeat(64) } }))
  await assert.rejects(restore(broken), /couldn't be prepared/)
  sh(target, "remote", "set-url", "origin", api.url)
  await assert.rejects(restore(), /original worktree/)
  sh(target, "remote", "set-url", "origin", web.url)
  writeFileSync(join(target, "a.txt"), "local")
  await assert.rejects(restore(), /local changes/)
  assert.equal(readFileSync(join(target, "a.txt"), "utf8"), "local")
  assert.equal(sh(folder, "branch", "--show-current"), "main", "an incomplete project changes no branch")
  writeFileSync(join(target, "a.txt"), "one\n")
  await restore()
  await assert.rejects(restore(broken), /different checkout/)
  assert.equal((await restore()).checkout, "arrived")
  assert.equal(sh(folder, "branch", "--show-current"), "topic")
  assert.equal(sh(target, "show", ":a.txt"), "staged")
  assert.equal(readFileSync(join(target, "a.txt"), "utf8"), "working")
  assert.equal(readFileSync(join(target, "new.txt"), "utf8"), "untracked")
  assert.equal(sh(target, "branch", "--show-current"), "topic")
  assert.equal(existsSync(join(target, ".env.local")), false)
  assert.equal(sh(web.path, "show", ":a.txt"), "staged")
  assert.equal(readFileSync(join(web.repoRoot, "a.txt"), "utf8"), "one\n")

  const run = git.run.bind(git)
  let packs = 0
  let intervene: (() => void) | undefined
  const packing = mock.method(git, "run", async (input: Parameters<Git["run"]>[0]) => {
    const result = await run(input)
    if (input.args.includes("bundle") && input.args.includes("create")) {
      packs++
      const change = intervene
      intervene = undefined
      change?.()
    }
    return result
  })
  const sweep = async (using = checkpoints) => {
    now += 3_600_000
    sent.length = 0
    packs = 0
    await using.sweep()
    assert.equal(intervene, undefined)
  }
  try {
    const first = join(api.path, "a.txt"), second = join(web.path, "a.txt")
    const restarted = uploader()
    await sweep(restarted)
    assert.equal(sent.length, 0)
    await sweep(restarted)
    assert.equal(packs, 0, "a byte-identical capture recovers the cache after a restart")
    writeFileSync(first, "prior")
    writeFileSync(second, "prior")
    await sweep(uploader(record.checkpoint.bytes))
    assert.equal(sent.length, 0, "reserve the whole group before sending its first bundle")
    assert.equal(records.length, 1)
    intervene = () => {
      writeFileSync(first, "later")
      writeFileSync(second, "later")
    }
    await sweep()
    assert.equal(records.length, 1, "the old first file and the new second file never existed together")
    assert.equal(sent.length, 0)
    assert.ok(await checkpoints.anyKept())
    await sweep()
    assert.equal(records.length, 2, "the next quiet capture succeeds")
    await sweep()
    assert.equal(packs, 0, "neither unchanged slot is repacked")
    assert.equal(sent.length, 0)
    writeFileSync(second, "third")
    intervene = () => sh(api.path, "add", "a.txt")
    await sweep()
    assert.equal(records.length, 2, "a staged change in the first member stops the second")
    assert.equal(sh(api.path, "show", ":a.txt"), "later")
    await sweep()
    assert.equal(records.length, 3)
    writeFileSync(second, "final")
    await sweep()
    assert.equal(packs, 1)
    assert.equal(sent.length, 1)
    assert.equal(records[3]?.checkpoint.sha256, records[2]?.checkpoint.sha256)
    assert.notEqual(records[3]?.others?.[0]?.checkpoint.sha256, records[2]?.others?.[0]?.checkpoint.sha256)
    writeFileSync(second, "again")
    intervene = () => writeFileSync(join(api.path, "late.txt"), "concurrent")
    await sweep()
    assert.equal(records.length, 4, "a new untracked file invalidates a previously captured member")
    assert.equal(readFileSync(join(api.path, "late.txt"), "utf8"), "concurrent")
    intervene = () => { generation++ }
    await sweep()
    assert.equal(sent.length, 0, "a moved Session cannot publish a stale group")
    assert.equal(records.length, 4)
  } finally {
    packing.mock.restore()
  }
}

/** A Fin's parent is itself a linked project. Neither marker alone proves which repositories it belongs to. */
async function nestedCheckpointProject(inside: string) {
  if (process.platform === "win32") return
  let service: ThreadWorktreeService
  const s = setup("nested-checkpoints-" + inside, { make: base => ({
    ...base, checkout: id => service.threadCheckout(id),
    session: id => {
      const session = base.session(id)
      return session && { ...session, cwd: service.threadCheckout(id)!.worktrees[0]!.path }
    },
    repositoryOf: path => folderRepository(git, path),
    repositoryIsPublic: async () => true,
  }) })
  const source = join(s.folder, "source")
  for (const name of ["api", "web"]) {
    const path = join(source, inside, name)
    sh(root, "clone", "-q", join(s.folder, "remote.git"), path)
    sh(path, "remote", "set-url", "origin", "https://github.com/example/" + name)
  }
  service = new ThreadWorktreeService({ git, root: join(s.folder, "trees"), threads: s.threads })
  const create = async (id: string, from: string, branch: string) => {
    await service.prepare(id, from, branch, { kind: "branch", branch, make: { from: "origin/main" } })
    await service.attach(id)
    await service.settled()
    return service.threadCheckout(id)!
  }
  const parentId = randomUUID()
  s.threads.registerJournal({ conversationId: parentId, createdAt: clock++, harness: "codex", bindings: [] }, s.threads.person())
  const parent = await create(parentId, source, "parent")
  const child = await create(s.conversation, parent.path, "child")
  assert.equal(child.project, parent.path)
  assert.equal(readFileSync(join(child.path, PROJECT_CHECKOUT_FILE), "utf8"), projectCheckoutText(inside ? parent.path : source))
  const api = join(child.path, inside, "api"), web = join(child.path, inside, "web")
  writeFileSync(join(web, "a.txt"), "new")
  const records: DeviceCheckpoint[] = []
  const sent: string[] = []
  const dropped: string[] = []
  const account: CheckpointAccount = {
    sendCloudCheckpointBundle: async bundle => { sent.push(bundle.sha256); return { sent: true } },
    keepCloudCheckpoint: async record => { records.push(DeviceCheckpointSchema.parse(record)); return { kept: true } },
    dropCloudCheckpoint: async thread => { dropped.push(thread) },
  }
  let excluded: string | undefined
  const checkpoints = new CloudCheckpoints({
    git, account: () => account, off: async () => undefined, file: join(s.folder, "saved.json"), scratch: join(s.folder, "scratch"),
    optedOut: folder => folder === excluded,
    threads: () => [{ thread: s.thread, conversation: s.conversation, sessions: [{ session: s.session, generation: 1 }],
      running: [], project: child.path, activityAt: Date.now() }],
    threadOf: () => s.thread, plan: id => s.moves.readyPlan(id),
  })
  const plan = await s.moves.readyPlan(s.conversation)
  assert.equal(plan.folder, api)
  for (excluded of [source, join(source, inside, "web"), parent.path, join(parent.path, inside, "api")]) await checkpoints.sweep()
  assert.equal(sent.length, 0)
  excluded = undefined
  const marker = join(parent.path, PROJECT_CHECKOUT_FILE)
  const saved = readFileSync(marker)
  writeFileSync(marker, projectCheckoutText(child.path))
  await checkpoints.sweep()
  assert.equal(sent.length, 0)
  writeFileSync(marker, saved)
  const backlink = join(sh(join(parent.path, inside, "web"), "rev-parse", "--absolute-git-dir"), "gitdir")
  const original = readFileSync(backlink)
  writeFileSync(backlink, join(web, ".git"))
  await checkpoints.sweep()
  assert.equal(sent.length, 0, "a valid child cannot stand in for its parent's backlink")
  writeFileSync(backlink, original)
  const rows = s.threads.worktrees()
  const duplicate = rows.find(row => row.path === join(parent.path, inside, "web"))!
  const ambiguous = mock.method(s.threads, "worktrees", () => [...rows, duplicate])
  try {
    await checkpoints.sweep()
    assert.equal(sent.length, 0)
  } finally {
    ambiguous.mock.restore()
  }
  await checkpoints.sweep()
  assert.equal(records.length, 1, "the nested linked project has a checkpoint")
  assert.equal(records[0]?.project, child.path)
  assert.equal(records[0]?.checkpoint.branch, "child")
  assert.equal(records[0]?.others?.[0]?.path, web)
  excluded = join(source, inside, "web")
  checkpoints.started(s.conversation)
  await checkpoints.sweep()
  assert.deepEqual(dropped, [s.thread])
}

try {
  await nestedCheckpointProject("")
  await nestedCheckpointProject("packages")
  await checkpointProject()
  for (const scenario of [...admissionFailures, "default", "missing-default", "named", "mixed", "missing-name", "wrong-name", "wrong-harness", "expired", "changed",
    "all", "four", "old", "limit", "partial", "lost", "race", "price", "version", "sign-in", "stage-failed", "slow-stage", "place"] as const) {
    const world = new AgentsWorld({ root: join(root, "group-world-" + scenario), noRoomWatch: true, script: () => "Done." })
    try {
      await cloudGroup(world, scenario)
    } finally {
      await world.close()
    }
  }
  {
    const s = setup("group-selection")
    s.work.running = "active"
    const outcome = await s.moves.move(s.conversation, move(), { why: "asked" }, { to: { cloud: true, withFins: [randomUUID()], centsPerHour: 4 } })
    assert.ok(outcome.kind === "kept-here" && /selection/.test(outcome.reason), JSON.stringify(outcome))
    assert.equal(s.work.running, "active")
    assert.equal(s.gateway.made.length, 0)
  }
  // The real live index supplies both resident and recovered session metadata without journal reads or commits.
  {
    const world = new AgentsWorld({ root: join(root, "metadata-world"), script: () => "Done." })
    const { conversation } = await world.apex("codex")
    world.say(conversation, "seed the native session")
    await world.settle()
    let live = world.live
    const s = setup("metadata-plan", { make: (base) => ({
      ...base,
      session: (id) => {
        if (id !== conversation) return base.session(id)
        const found = live.session(id)
        return found && { ...found, cwd: base.checkout(id)!.path }
      },
      live: { ...base.live, pinnedAccount: (id, harness) => id === conversation ? live.pinnedAccount(id, harness, "move") : undefined },
      devices: { call: async () => { throw new Error("unexpected destination call") }, adopt: async () => {} },
    }) })
    const planWithoutJournals = async (path: string, named = false) => {
      const noLoad = mock.method(LiveRecords.prototype, "load", () => { throw new Error("readiness loaded a conversation journal") })
      const noRead = mock.method(LiveJournal.prototype, "read")
      const noSliced = mock.method(LiveJournal.prototype, "readSliced")
      const noCommit = mock.method(LiveJournal.prototype, "commit", () => { throw new Error("readiness committed a conversation journal") })
      try {
        assert.deepEqual((await s.moves.readyPlan(s.conversation)).paths, ["/codex/n-1.jsonl", path])
        if (named) {
          const check = await s.moves.check(s.conversation, { device: randomUUID() })
          assert.ok(check.kind === "kept" && /named account/.test(check.reason), JSON.stringify(check))
        }
        assert.equal(noRead.mock.callCount() + noSliced.mock.callCount() + noLoad.mock.callCount(), 0)
      } finally {
        noLoad.mock.restore()
        noRead.mock.restore()
        noSliced.mock.restore()
        noCommit.mock.restore()
      }
    }
    try {
      const warm = live.session(conversation)
      assert.ok(warm?.nativeId && warm.nativePath, "the harness started and its native path is indexed")
      s.threads.registerJournal({ conversationId: conversation, createdAt: clock++, harness: warm.harness, bindings: [{ provider: warm.harness, nativeId: warm.nativeId, path: warm.nativePath }], ancestry: { parentId: s.conversation, placement: "parent-thread" } }, s.threads.person())
      await planWithoutJournals(warm.nativePath)
      await world.close()
      const journals = join(world.root, "journals")
      for (const account of ["work", "default", undefined, "invalid"] as const) {
        const db = new DatabaseSync(join(journals, `${conversation}.sqlite`))
        try {
          const row = z.object({ value: z.string() }).parse(db.prepare("SELECT value FROM metadata WHERE id=1").get())
          const metadata = z.object({ control: z.object({ activeBindingId: z.string(), bindings: z.array(z.object({ id: z.string() }).loose()) }).loose() }).loose().parse(JSON.parse(row.value))
          const control = metadata.control
          const binding = control.bindings.find((binding) => binding.id === control.activeBindingId)
          assert.ok(binding)
          control.bindings = [{ ...binding, id: randomUUID(), path: "/retired-binding/path", account: "obsolete" }, { ...binding, account }]
          if (account === "invalid") control.activeBindingId = randomUUID()
          db.prepare("UPDATE metadata SET value=? WHERE id=1").run(JSON.stringify(metadata))
        } finally { db.close() }
        live = new LiveConversations({ root: journals, appPath: world.root, driver: () => undefined, history: async () => null, emit: () => {} })
        try {
          assert.equal(live.held(conversation), undefined, "the secondary journal is cold after reopening")
          if (account === "invalid") {
            await assert.rejects(s.moves.readyPlan(s.conversation), /verify/)
          } else {
            assert.equal(live.pinnedAccount(conversation, warm.harness), account)
            assert.doesNotMatch(JSON.stringify(live.listed()), /obsolete|nativeBindings|"pin":/)
            await planWithoutJournals(warm.nativePath, account === "work")
            assert.equal(live.held(conversation), undefined, "planning left it cold")
            assert.ok(live.snapshot(conversation))
            assert.equal(live.pinnedAccount(conversation, warm.harness), account)
            assert.ok(live.letGo(conversation))
            assert.equal(live.pinnedAccount(conversation, warm.harness), account, "eviction kept the active pin")
          }
        } finally { await live.stop() }
      }
    } finally {
      if (live === world.live) await world.close()
      s.threads.close()
    }
  }
  for (const change of ["account", "model", "effort"] as const) {
    const settings = { model: change === "effort" ? undefined : "running", options: { effort: "high" } }
    let pin: string | undefined = "default"
    const s = setup("late-" + change, { make: (base) => ({
      ...base,
      session: (id) => {
        const session = base.session(id)
        return session && { ...session, settings }
      },
      live: { ...base.live, pinnedAccount: () => pin },
      moves: { ...base.moves, release: async (input) => {
        if (change === "account") pin = undefined
        else if (change === "model") settings.model = "other"
        else settings.options.effort = "low"
        return base.moves.release(input)
      } },
    }) })
    s.gateway.readyAnswer = { folder: s.checkout, carry: true, account: true }
    const result = await s.moves.move(s.conversation, move())
    assert.ok(result.kind === "kept-here" && /tuning/.test(result.reason), JSON.stringify(result))
    assert.deepEqual(state(s), { state: "here", owner: s.threads.self, generation: 1 })
    assert.equal(s.gateway.handOvers.size, 0)
    s.threads.close()
  }
  // Losing the ledger write must never let a remembered grant override a restriction, whether
  // it happened before planning, during preparation or while recovering a saved plan.
  for (const when of ["before", "release", "restart"] as const) {
    const ledger = new SessionMemory(join(root, `mode-${when}.sqlite`), { pid: process.pid, startedAt: Date.now(), label: "move fixture" })
    ledger.remember("codex", "n-1", { modeId: "access:full" })
    const failed = mock.method(ledger, "remember", () => { throw new Error("ledger write failed") })
    const id = move()
    let saved: string | undefined
    let currentMode = "access:full"
    const restrict = () => {
      const before: LiveSnapshot["session"] = {
        id: s.conversation, harness: "codex", nativeId: "n-1", cwd: s.checkout, connection: "connected",
        status: "ready", modes: [], configOptions: [], currentMode,
      }
      currentMode = "access:ask"
      syncMemory(ledger, before, { ...before, currentMode })
    }
    const s: Setup = setup("mode-" + when, { make: (base) => ({
      ...base,
      remembered: (harness, nativeId) => ledger.recall(harness, nativeId),
      session: (key) => {
        const session = base.session(key)
        return session && { ...session, currentMode }
      },
      step: (conversation, moveId, step) => {
        if (when === "restart" && step.kind === "packing" && !saved) {
          saved = readFileSync(join(s.folder, "moves", id + ".json"), "utf8")
          throw new Error("Stopped before preparation")
        }
        base.step(conversation, moveId, step)
      },
      moves: { ...base.moves, release: async (input) => {
        if (when === "release") restrict()
        return base.moves.release(input)
      } },
    }) })
    try {
      if (when === "before") restrict()
      const first = await s.moves.move(s.conversation, id)
      if (when === "restart") {
        assert.ok(saved && first.kind === "kept-here" && /Stopped before preparation/.test(first.reason))
        assert.equal(s.gateway.made.length, 0)
        assert.equal(MovePlanSchema.parse(JSON.parse(saved)).sessions[0]?.currentMode, currentMode)
        writeFileSync(join(s.folder, "moves", id + ".json"), saved)
        restrict()
        await s.fresh().settle()
      }
      assert.equal(failed.mock.callCount(), 1)
      assert.equal(ledger.recall("codex", "n-1")?.modeId, "access:full")
      if (when === "before") {
        assert.ok(first.kind === "kept-here" && /choose its access level/.test(first.reason), JSON.stringify(first))
        assert.equal(s.gateway.made.length, 0)
      } else assert.match(plan(s, id).reason ?? "", /permissions changed/)
      assert.deepEqual(state(s), { state: "here", owner: s.threads.self, generation: 1 })
      assert.equal(s.gateway.handOvers.size, 0)
    } finally {
      ledger.close()
      s.threads.close()
    }
  }
  // The whole way: ahead, released, arrived with what was sent after, claimed, confirmed, resumed under its own id.
  {
    let synced = false
    const s = setup("moved", { make: (base) => ({ ...base, syncMcp: async () => { synced = true } }) })
    const id = move()
    const moving = s.moves.move(s.conversation, id)
    while (!s.steps.length) await new Promise((resolve) => setTimeout(resolve, 2))
    assert.ok(s.moves.leaving(s.thread), "while it moves, the Thread is leaving: nothing keeps it ready meanwhile")
    const outcome = await moving
    assert.ok(synced, "the source follows the account before handing over")
    assert.ok(!s.moves.leaving(s.thread), "moved, it isn't leaving any more")
    assert.equal(outcome.kind, "moved", JSON.stringify(outcome))
    assert.deepEqual(s.steps.map((step) => step.kind), ["packing", "handing-over", "resuming", "moved"])
    assert.deepEqual(s.gateway.made.map((made) => made.folder), [s.checkout], "its machine clones at this Mac's own path")
    assert.equal(s.gateway.sentRecords.length, 2, "records sent ahead, and what changed after the release")
    const arrive = s.gateway.calls.find((call) => call.channel === "mako:move-arrive")
    const sent = plan(s, id)
    assert.equal(sent.phase, "started")
    // As the wire carries it: JSON, where an unset field is absent.
    assert.deepEqual(z.json().parse(JSON.parse(JSON.stringify(arrive?.args))), z.json().parse(JSON.parse(JSON.stringify([{ move: id, folder: s.checkout, checkpoint: plan(s, id).checkpoint, sessions: [{ harness: "codex", nativeId: "n-1", holdings: { "codex:sessions/n-1.jsonl": 2 }, open: { conversationId: s.conversation, modeId: "access:auto", tuning: { model: "gpt-5.5" } } }], handoff: plan(s, id).handoff }]))), "the machine is told what the last send held, to hold at least that, to file the Thread under this Mac's IDs, and to open the session as it ran here before the claim")
    const start = s.gateway.calls.find((call) => call.channel === "mako:live-start")
    assert.deepEqual(start?.args, ["codex", s.checkout, { conversationId: s.conversation, resume: "n-1", modeId: "access:auto", tuning: { model: "gpt-5.5" } }], "resumed natively, with the settings it ran with")
    assert.ok(s.gateway.calls.findIndex((call) => call.channel === "mako:move-arrive") < s.gateway.calls.findIndex((call) => call.channel === "mako:live-start"), "nothing starts before the arrival")
    assert.deepEqual(s.gateway.calls.find((call) => call.channel === "mako:move-ready")?.args, [{ folder: s.checkout, harnesses: ["codex"], launches: [{ harness: "codex", tuning: { model: "gpt-5.5" } }] }], "each session's launch settings read ahead, with the settings it runs with")
    assert.deepEqual(s.gateway.calls.find((call) => call.channel === "mako:move-ready")?.options, { refuseUnstarted: true }, "never queued: a cloud that can't start it says so at once")
    assert.deepEqual(s.gateway.readyWhile, ["here"], "its machine was ready before the release")
    assert.deepEqual(s.started, [`adopt ${s.conversation} ${outcome.kind === "moved" ? outcome.cloudThread : ""}`], "followed here as the cloud's, which started it")
    const startedThere = s.gateway.calls.find((call) => call.channel === "mako:live-start")
    assert.deepEqual(ArgsSchema.parse(startedThere?.args).slice(0, 2), ["codex", s.checkout], "the cloud started it on the machine, after the arrival")
    const execution = state(s)
    assert.equal(execution?.state, "elsewhere")
    assert.equal(execution?.state === "elsewhere" && execution.owner.kind === "cloud" && execution.owner.runtime, cloudRuntimeOf(outcome.kind === "moved" ? outcome.cloudThread : ""))
    assert.equal(execution?.generation, 3, "released (2), claimed (3)")
    assert.deepEqual(await s.moves.move(s.conversation, id), outcome, "asked again, the same answer, nothing done twice")
    const made = s.gateway.made.length
    assert.deepEqual(await s.moves.move(s.conversation, move()), { kind: "kept-here", reason: localWords("This Thread runs in the cloud already. Bring it back to this Mac first to move it again.") }, "a new move of a Thread in the cloud says where it is")
    assert.equal(s.gateway.made.length, made, "and makes nothing")
    assert.equal(s.gateway.calls.filter((call) => call.channel === "mako:live-start").length, 1)
  }

  // To another of the person's devices: never a cloud Thread, and nothing here when this host can't reach devices
  // (`test-device-moves.ts` moves one between two).
  {
    const s = setup("to-a-device", { ready: { cloudThread: "t-ready000000000d" } })
    const outcome = await s.moves.move(s.conversation, move(), undefined, { to: { device: randomUUID(), name: "build-box" } })
    assert.deepEqual(outcome, { kind: "kept-here", reason: "This Mako moves Threads to the cloud, not to another device." })
    assert.deepEqual(s.gateway.made, [], "no cloud Thread made, none kept ready taken")
    assert.equal(state(s)?.state, "here")
  }

  // A move that throws after the release (following it here failed) sends no last step, and still says it stopped
  // running here, so no list keeps the Thread moving with Move to the cloud hidden.
  {
    const ended: string[] = []
    const s = setup("adopt-throws", { make: (base) => ({ ...base, cloud: { ...base.cloud, adopt: async () => { throw new Error("couldn't follow it here") } }, ended: (id) => void ended.push(id) }) })
    const id = move()
    await assert.rejects(s.moves.move(s.conversation, id), /couldn't follow it here/)
    assert.ok(!s.steps.some((step) => step.kind === "moved" || step.kind === "kept-here"), "no step said its end")
    assert.deepEqual(ended, [id], "its end is said all the same")
    assert.ok(!s.moves.leaving(s.thread))
  }

  // Taking the cloud Thread kept ready: the checkout readiness sent last isn't asked about again, since the cloud keeps
  // it (one call fewer on the way, and the one a move once stalled on); one that changed since goes as any would.
  {
    const scratch = mkdtempSync(join(root, "ready-checkpoint-"))
    // As readiness last sent it: this very checkout's checkpoint.
    const ready: TakenReady = { cloudThread: "t-ready0000000000" }
    const s = setup("ready-unchanged", { ready })
    ready.checkpoint = (await captureMoveCheckpoint(git, s.checkout, scratch)).checkpoint.sha256
    const id = move()
    assert.deepEqual(await s.moves.move(s.conversation, id), { kind: "moved", cloudThread: "t-ready0000000000" }, "moved to the cloud Thread kept ready")
    assert.deepEqual(s.gateway.asked, [plan(s, id).carry?.ref.sha256], "the checkpoint readiness sent isn't asked about, ahead or after the release; the carry goes once")
    assert.equal(plan(s, id).checkpoint?.sha256, ready.checkpoint, "and it's the checkpoint the machine arrives with")
    const earlier: TakenReady = { cloudThread: "t-ready0000000001" }
    const changed = setup("ready-changed", { ready: earlier })
    earlier.checkpoint = (await captureMoveCheckpoint(git, changed.checkout, scratch)).checkpoint.sha256
    writeFileSync(join(changed.checkout, "a.txt"), "changed since readiness sent it\n")
    const changedMove = move()
    assert.equal((await changed.moves.move(changed.conversation, changedMove)).kind, "moved")
    const checkouts = changed.gateway.asked.filter((sha256) => sha256 !== plan(changed, changedMove).carry?.ref.sha256)
    assert.equal(checkouts.length, 1, "a checkout that changed since goes once")
    assert.notEqual(checkouts[0], earlier.checkpoint)
    rmSync(scratch, { recursive: true, force: true })
  }

  // Busy: refused before anything is made in the cloud, so no machine starts for a move that can't go.
  {
    const s = setup("busy")
    s.busy.reasons.push("Codex is running a turn")
    const outcome = await s.moves.move(s.conversation, move())
    assert.deepEqual(outcome, { kind: "kept-here", reason: "Moves happen between turns: Codex is running a turn." })
    assert.deepEqual(state(s), { state: "here", owner: s.threads.self, generation: 1 }, "nothing begun; the Session is as it was")
    assert.deepEqual([s.gateway.made.length, s.gateway.sentRecords.length, s.gateway.checkpoints.size], [0, 0, 0], "no cloud Thread made, nothing sent")
    assert.equal(s.gateway.answers.size, 0)
  }

  // A private repository a cloud machine couldn't clone (Mako's GitHub App isn't on it) is said before anything is made,
  // with the App's page that fixes it; a public one, or a cloud that can't say, refuses nothing.
  {
    const install = "https://github.com/apps/mako/installations/new"
    const asked: string[] = []
    const blocked = setup("access-blocked", { make: (base) => ({ ...base, repositoryIsPublic: async () => false, account: () => ({ ...base.account()!, githubAccess: async (url: string) => (asked.push(url), { state: "not-installed" as const, install }) }) }) })
    const reason = "Mako's GitHub App can't read octocat/Hello-World yet, so a cloud machine couldn't clone it. Give the App access to it; the move goes on once it can."
    const access = { repository: "octocat/Hello-World", install }
    assert.deepEqual(await blocked.moves.move(blocked.conversation, move()), { kind: "kept-here", reason, access }, "kept, naming the repository and its fix")
    assert.deepEqual(blocked.steps, [{ kind: "kept-here", reason, access }])
    assert.deepEqual(asked, ["https://github.com/octocat/Hello-World"])
    assert.deepEqual([blocked.gateway.made.length, blocked.gateway.sentRecords.length, blocked.gateway.checkpoints.size], [0, 0, 0], "no cloud Thread made, nothing sent")
    const open = setup("access-public", { make: (base) => ({ ...base, repositoryIsPublic: async () => true, account: () => ({ ...base.account()!, githubAccess: async () => { throw new Error("a public repository isn't asked about") } }) }) })
    assert.equal((await open.moves.move(open.conversation, move())).kind, "moved", "a public repository moves")
    const granted = setup("access-granted", { make: (base) => ({ ...base, repositoryIsPublic: async () => false, account: () => ({ ...base.account()!, githubAccess: async () => ({ state: "granted" as const }) }) }) })
    assert.equal((await granted.moves.move(granted.conversation, move())).kind, "moved", "a private one the App reads moves")
  }

  // The checkout is looked at again just before the release and after it, so nothing written meanwhile is left behind. One
  // that didn't change is the bytes that went ahead: they're sent once, and its carry is made once.
  {
    let reads = 0
    let carries = 0
    const counted = new Git()
    const run = counted.run.bind(counted)
    counted.run = (options) => {
      if (options.args.includes("add") && options.args.includes("--all")) reads++
      if (options.args.includes("update-index") && options.args.includes("--index-info")) carries++
      return run(options)
    }
    const s = setup("unchanged", { make: (base) => ({ ...base, git: counted }) })
    assert.equal((await s.moves.move(s.conversation, move())).kind, "moved")
    assert.equal(reads, 3, "looked at ahead, before the release and after it")
    assert.equal(carries, 1, "its carry made once, ahead, and not again")
  }

  // A Thread in a tree of agents moves only when that wouldn't cut the tree (`treeCut`). A Fin stays where its Apex is,
  // and an Apex stays with its Fins that haven't ended, idle ones too: refused by the plan in words that say what is so
  // and what clears it, before anything is made, and a handoff (a quit, a sleep) is refused the same, at once, rather
  // than after a machine was made and its pause waited out. An Apex whose Fins all ended moves as any Thread.
  {
    const fin = localWords('This Thread is one of "Ship the importer"\'s Fins. It reports to the Thread that started it on this Mac, so it stays where that Thread is.')
    const led = setup("tree-fin", { make: (base) => ({ ...base, tree: () => ({ apex: { title: "Ship the importer" } }) }) })
    assert.deepEqual(await led.moves.move(led.conversation, move()), { kind: "kept-here", reason: fin, tree: "fin" }, "marked as its tree's refusal, which no retry changes")
    assert.deepEqual(led.steps, [{ kind: "kept-here", reason: fin, tree: "fin" }])
    assert.deepEqual(await led.moves.harnessCheck(led.conversation), { kind: "kept", tree: { kind: "fin", apex: "Ship the importer" }, refusal: fin }, "the popover's check hears it before any press")
    assert.equal(led.moves.treeKeeps(led.conversation), fin, "an agent's move and a going-away read the same words without a plan")
    assert.equal(await led.moves.refusal(led.conversation), fin, "a quit wouldn't hand it off either")
    await assert.rejects(led.moves.readyPlan(led.conversation), /one of "Ship the importer"'s Fins/, "and no cloud Thread stands by for a move that can't happen")
    assert.deepEqual(state(led), { state: "here", owner: led.threads.self, generation: 1 }, "nothing begun")
    assert.deepEqual([led.gateway.made.length, led.gateway.sentRecords.length, led.gateway.checkpoints.size], [0, 0, 0], "no cloud Thread made, nothing sent")
    const away = setup("tree-fin-away", { make: (base) => ({ ...base, tree: () => ({ apex: { away: true } }) }) })
    assert.deepEqual(await away.moves.move(away.conversation, move()), { kind: "kept-here", reason: localWords("This Thread is a Fin of a Thread on another device. Its reports reach that Thread from this Mac, so it stays here."), tree: "fin" })

    const open = localWords("This Thread leads 2 Fins that haven't ended, and their reports reach it only on this Mac. It can move once they finish or are stopped.")
    const fins = [{ state: { kind: "idle" } }, { state: { kind: "working" } }, { state: { kind: "ended" } }]
    const apex = setup("tree-apex", { make: (base) => ({ ...base, tree: () => ({ fins }) }) })
    assert.deepEqual(await apex.moves.move(apex.conversation, move()), { kind: "kept-here", reason: open, tree: "open-fins" }, "how many are open, and what clears it")
    apex.work.running = "r-apex"
    const began = Date.now()
    assert.deepEqual(await apex.moves.move(apex.conversation, move(), { why: "quit" }), { kind: "kept-here", reason: open, tree: "open-fins" }, "a handoff is refused the same")
    assert.ok(Date.now() - began < 5_000, "at once, not after its pause was waited out")
    assert.equal(apex.work.running, "r-apex", "its turn was never paused")
    assert.deepEqual(apex.work.continuedHere, [])
    assert.deepEqual([apex.gateway.made.length, apex.gateway.sentRecords.length, apex.gateway.checkpoints.size], [0, 0, 0], "and no machine was made for it")
    const one = setup("tree-apex-one", { make: (base) => ({ ...base, tree: () => ({ fins: [{ state: { kind: "queued" } }] }) }) })
    const oneOpen = localWords("This Thread leads a Fin that hasn't ended, and its reports reach it only on this Mac. It can move once that Fin finishes or is stopped.")
    assert.deepEqual(await one.moves.move(one.conversation, move()), { kind: "kept-here", reason: oneOpen, tree: "open-fins" })
    // A Fin started after the plan asked holds the release: kept in the plan's own words, marked the same, and the
    // cloud Thread made ahead is refused so its machine ends.
    const made: { length: number }[] = []
    const late = setup("tree-apex-late", { make: (base) => ({ ...base, tree: () => (made[0]?.length ? { fins: [{ state: { kind: "starting" } }] } : {}) }) })
    made.push(late.gateway.made)
    late.busy.late.push('"Lead" leads Fins that haven\'t ended, which a move would leave behind')
    const lateMove = move()
    assert.deepEqual(await late.moves.move(late.conversation, lateMove), { kind: "kept-here", reason: oneOpen, tree: "open-fins" })
    assert.equal(late.gateway.made.length, 1, "its cloud Thread was made ahead, before the Fin started")
    assert.equal(late.gateway.answers.get(lateMove)?.kind, "refused")
    assert.deepEqual(state(late), { state: "here", owner: late.threads.self, generation: 1 })

    // A move with local Fins must prove both ends of its route before pausing a running turn.
    for (const route of ["old", "unsupported", "ready"] as const) {
      let asks = 0
      let released = false
      const moving = setup(`local-fins-${route}`, { make: (base) => ({
        ...base,
        tree: (_thread, planning) => planning ? {} : { fins },
        carriesTree: () => true,
        carriedTree: () => released ? { fins: [{ child: "confirmed" }] } : undefined,
        prepareTree: async () => {
          asks++
          if (route === "unsupported") throw new Error("No route")
          return () => { released = true; return [] }
        },
      }) })
      moving.work.running = "running"
      moving.gateway.readyAnswer = { folder: moving.checkout, carry: true, promptActor: true, ...(route !== "old" && { tree: true }) }
      assert.deepEqual(await moving.moves.harnessCheck(moving.conversation), { kind: "moves", fins: 2 })
      assert.equal(asks, 0, "a preview does not register any routes")
      const id = move()
      const result = await moving.moves.move(moving.conversation, id, { why: "asked" })
      assert.equal(asks, route === "old" ? 0 : 1)
      if (route === "ready") {
        assert.equal(result.kind, "moved")
        assert.equal(plan(moving, id).carry?.manifest.tree, true, "the final capture includes the newly registered routes")
      } else {
        assert.equal(result.kind, "kept-here")
        assert.equal(moving.work.running, "running")
        assert.equal(released, false)
      }
    }

    // With its tree (link 36): an Apex whose open Fins all report through the account moves with them, its carry
    // taking their records; one on this Mac still keeps it, said with how many would go; and a cloud that can't take a
    // tree keeps it as before.
    const elsewhere = [{ state: { kind: "working" }, reports: "account" as const }, { state: { kind: "idle" }, reports: "account" as const }]
    const asked: string[] = []
    const carried = setup("tree-apex-carried", { make: (base) => ({ ...base, tree: () => ({ fins: elsewhere }), carriesTree: () => true, carriedTree: (thread) => (asked.push(thread), { fins: [{ child: "a Fin's record" }] }) }) })
    assert.equal(carried.moves.treeKeeps(carried.conversation), undefined, "Fins that report through the account don't keep it")
    assert.equal((await carried.moves.move(carried.conversation, move())).kind, "moved", "it moves with them")
    assert.ok(asked.length >= 1, "its carry took their records")
    const pinned = setup("tree-apex-pinned", { make: (base) => ({ ...base, tree: () => ({ fins: [...elsewhere, { state: { kind: "working" } }] }), carriesTree: () => true }) })
    assert.deepEqual(await pinned.moves.move(pinned.conversation, move()), { kind: "kept-here", reason: `${oneOpen} Its 2 Fins elsewhere would go with it.`, tree: "open-fins" })
    // A Fin just started elsewhere is on record with the account only once the account answered: a move asked in
    // between (0.9 s after the start, in #1929's live proof) waits for that answer (`treeSettled`) and weighs the tree
    // as it stands then, whoever asks: the person's move, the popover's check, an agent's `thread_move`.
    {
      let answered = 0
      const settle = async () => {
        await new Promise((resolve) => setTimeout(resolve, 50))
        answered += 1
      }
      const just = (name: string) => setup(name, { make: (base) => ({ ...base, tree: () => ({ fins: [{ state: { kind: "starting" }, ...answered && { reports: "account" as const } }] }), treeSettled: settle, carriesTree: () => true, carriedTree: () => ({ fins: [{ child: "a Fin's record" }] }) }) })
      const moving = just("tree-apex-just-started-moves")
      assert.equal((await moving.moves.move(moving.conversation, move())).kind, "moved", "the move went")
      answered = 0
      const now = just("tree-apex-just-started")
      assert.equal(now.moves.treeKeeps(now.conversation), oneOpen, "read from memory before the account answered, the Fin keeps it")
      assert.equal(await now.moves.treeKeepsSettled(now.conversation), undefined, "once it answered, it doesn't")
      answered = 0
      const checked = just("tree-apex-just-started-check")
      assert.notEqual((await checked.moves.harnessCheck(checked.conversation)).kind, "kept", "and the popover offers it")
    }
    const older = setup("tree-apex-older-cloud", { make: (base) => ({ ...base, tree: () => ({ fins: elsewhere }), carriesTree: () => false }) })
    assert.deepEqual(await older.moves.move(older.conversation, move()), { kind: "kept-here", reason: open, tree: "open-fins" }, "a cloud that can't take its tree keeps it here")

    const done = setup("tree-apex-ended", { make: (base) => ({ ...base, tree: () => ({ fins: [{ state: { kind: "ended" } }, { state: { kind: "ended" } }] }) }) })
    assert.equal(done.moves.treeKeeps(done.conversation), undefined)
    assert.equal((await done.moves.move(done.conversation, move())).kind, "moved", "an Apex whose Fins all ended moves")
  }

  // This Mac's harness builds older, or newer, than the cloud's never keep a Thread here or add a step: the move goes
  // as any other, a Session the cloud's build can't read going on there from Mako's transcript (`MoveArrival`). The
  // window's check says nothing keeps it, a quit or a sleep would hand it off, and the log names the difference once
  // per image, asked beside the move and never waited on.
  {
    const cloud = { image: "mako-machine-000000000000", revision: "8ffdb27bb0de296e7fb484a91c9a1c6dcac939c0", harnesses: { codex: "0.164.0" } }
    for (const here of ["0.159.3", "0.165.0"]) {
      const said: string[] = []
      let asked = 0
      let answer: () => void = () => {}
      const answered = new Promise<void>((resolve) => { answer = resolve })
      const log = new HarnessSkewLog({
        image: async () => {
          asked += 1
          // The cloud answers only once the move is done: nothing in the move waits on it.
          await answered
          return cloud
        },
        installed: () => ({ version: here, offer: { kind: "update", runtimeId: "codex", label: "Update with npm" } }),
        skewed: (skew) => void said.push(skewText(skew)),
      })
      const s = setup(`harness-${here}`, { make: (base) => ({ ...base, skew: (moving) => log.note(moving) }) })
      assert.deepEqual(await s.moves.harnessCheck(s.conversation), { kind: "moves" }, `Codex ${here} here: the popover offers the move`)
      assert.equal(await s.moves.refusal(s.conversation), undefined, "a quit or a sleep would hand it off")
      assert.equal(asked, 0, "neither asks the cloud what it runs")
      const outcome = await s.moves.move(s.conversation, move())
      assert.equal(outcome.kind, "moved", `Codex ${here} here, 0.164.0 in the cloud: it moves`)
      assert.deepEqual(s.steps.map((step) => step.kind), ["packing", "handing-over", "resuming", "moved"], "the same steps as any move")
      assert.equal(asked, 1, "the log asked once, beside the move")
      answer()
      await new Promise((resolve) => setImmediate(resolve))
      assert.deepEqual(said, [`codex ${here} here, 0.164.0 in the cloud`], "and names the difference once it hears")
    }
  }

  // A Session on a harness a cloud machine doesn't run (its declaration, `HarnessDefinition.cloud`): refused before
  // anything is made, naming why and the nearest harness that runs there; the window's check says the same.
  {
    const harnessCloud: NonNullable<CloudMovesOptions["harnessCloud"]> = {
      of: (harness) => harness === "codex" ? cloudMakoLacks("Not proven on a machine.") : cloudAvailable("test", "test"),
      label: (harness) => ({ codex: "Codex", claude: "Claude Code" })[harness] ?? harness,
      order: () => ["codex", "claude"],
    }
    const s = setup("harness-no-cloud", { make: (base) => ({ ...base, harnessCloud }) })
    const words = localWords("Codex can't run in the cloud yet, so this Thread stays on this Mac: Not proven on a machine. Switch it to Claude Code to move it.")
    assert.deepEqual(await s.moves.move(s.conversation, move()), { kind: "kept-here", reason: words })
    assert.deepEqual([s.gateway.made.length, s.gateway.sentRecords.length], [0, 0], "no cloud Thread made, nothing sent")
    assert.deepEqual(await s.moves.harnessCheck(s.conversation), { kind: "harness", harness: "codex", refusal: words, instead: "claude" }, "the popover's check says it, with the switch")
    assert.equal(await s.moves.refusal(s.conversation), words, "a quit or a sleep wouldn't hand it off either")
  }

  // A Thread in the main checkout whose own branch's worktree the cloud can't open sessions from is refused before it
  // goes onto that branch: moved, or handed off, it's left exactly where it was, its turn unpaused.
  // Every plain name for that worktree taken, the folder it would go in says so.
  for (const [why, named] of [["asked", true], ["sleep", true], ["asked", false], ["sleep", false]] as const) {
    const branched: string[] = []
    let opens: string[] = []
    let worktrees = "C:\\mako"
    const s = setup(`place-main-${why}${named ? "" : "-unnamed"}`, { make: (base) => {
      const { cloudRoot: _anywhere, ...rest } = base
      return {
        ...rest,
        checkout: () => branched.length ? base.checkout(s.conversation) : undefined,
        session: (id) => { const session = base.session(id); return session && { ...session, cwd: s.checkout } },
        planned: async () => named ? { repository: s.checkout, folder: "C:\\mako\\web", branch: "mako/web", repositories: [{ root: s.checkout, folder: "C:\\mako\\web" }] } : undefined,
        worktreesIn: () => worktrees,
        ownBranch: async (id) => (branched.push(id), id),
        foreignFolder: async () => opens,
      }
    } })
    const before = [sh(s.checkout, "status", "--short", "--branch"), sh(s.checkout, "branch", "--list"), sh(s.checkout, "worktree", "list"), sh(s.checkout, "for-each-ref")]
    const words = localWords("Mako Cloud can’t open codex from this Thread’s folder yet, so it stays on this Mac. It can move once Mako Cloud updates itself.")
    const outcome = await s.moves.move(s.conversation, move(), why === "asked" ? undefined : { why })
    assert.deepEqual(outcome, { kind: "kept-here", reason: words })
    assert.deepEqual(branched, [], "it never left the main checkout")
    assert.deepEqual(s.steps.map((step) => step.kind), ["kept-here"], "neither paused nor put on a branch")
    assert.deepEqual([s.gateway.made, s.gateway.calls, s.gateway.sentRecords, s.gateway.checkpoints.size], [[], [], [], 0], "no cloud Thread made, nothing sent")
    assert.deepEqual(state(s), { state: "here", owner: s.threads.self, generation: 1 })
    assert.deepEqual([sh(s.checkout, "status", "--short", "--branch"), sh(s.checkout, "branch", "--list"), sh(s.checkout, "worktree", "list"), sh(s.checkout, "for-each-ref")], before)
    await assert.rejects(s.moves.readyPlan(s.conversation), { message: words })
    if (!named) {
      // Worktrees that go where the cloud makes the same folder ask nothing of its image.
      worktrees = "/Users/someone/.mako/worktrees"
      await assert.rejects(s.moves.readyPlan(s.conversation), /can't be named now/)
      continue
    }
    opens = ["codex"]
    assert.equal((await s.moves.readyPlan(s.conversation)).cloudRoot, "/home/mako/repos/octocat/hello-world", "and it's kept ready once the cloud can open it")
  }

  // A folder no cloud machine can make (a Windows one, or outside a person's folder): its machine holds it where its
  // repository's name says, and everything sent names that, never this device's folder. A Windows path is a relative one
  // here, which stands in for a Windows disk's.
  for (const [name, checkout, project] of [
    ["windows", "C:\\work\\Größe 1\\web", undefined],
    ["windows-project", join("C:\\work\\shop", "web"), "C:\\work\\shop"],
    ["volume", join(root, "volume", "web"), undefined],
    ["volume-project", join(root, "volume", "shop", "web"), join(root, "volume", "shop")],
  ] as const) {
    const windows = checkout.startsWith("C:")
    const at = (folder: string, ...names: string[]) => [folder, ...names].join(windows ? "\\" : "/")
    const bundles = new Map<string, string>()
    const lib = project && join(project, "worker")
    const members = [checkout, ...lib ? [lib] : []]
    const outside = join(root, `${name}-notes.txt`)
    const left = windows ? ["C:\\Users\\ada\\notes.txt"] : [outside]
    const taken: unknown[][] = []
    const history = ThreadFileHistorySchema.parse({ format: 1, thread: randomUUID(), from: randomUUID(), choices: [], parts: [{
      journal: randomUUID(), device: "pc", through: 1, at: 1, roots: [{ path: checkout, repository: true }], names: [], writes: [{ seq: 1, at: 1, path: at(checkout, "a.txt") }],
      activity: [{ session: "s", kind: "call", id: "c", start: 1, end: 2, checkout, cwd: at(checkout, "Src"), named: [at(checkout, "a.txt"), ...left] }],
    }] })
    /** The harnesses the cloud's image opens from another folder. */
    let opens: string[] = []
    /** A second tab's conversation, on another harness; archived once its own case is done. */
    let other: string | undefined
    let archived = false
    /** The folder its Session works in, when it isn't the one inside the first repository. */
    let worksIn: string | undefined
    const s = setup(`place-${name}`, { make: (base) => {
      return {
        ...base,
        cloudRoot: externalDisk,
        foreignFolder: async () => opens,
        harnessCloud: { of: () => cloudAvailable("test", "test"), label: (harness) => ({ codex: "Codex", claude: "Claude Code" })[harness] ?? harness, order: () => ["codex", "claude"] },
        account: () => ({ ...base.account()!, sendCheckpoint: async (thread, checkpoint, file) => {
          const kept = join(root, `${checkpoint.sha256}.bundle`)
          copyFileSync(file, kept)
          bundles.set(checkpoint.sha256, kept)
          return base.account()!.sendCheckpoint(thread, checkpoint, file)
        } }),
        checkout: () => ({ path: project ?? checkout, worktrees: members.map((path) => ({ path, repoRoot: path })), ...project && { project } }),
        // A folder inside a repository, in another case where this disk takes one.
        archived: (id) => archived && id === other,
        session: (id) => { const session = base.session(id === other ? s.conversation : id); return session && { ...session, ...id === other && { harness: "claude", nativeId: "n-2", nativePath: "/claude/n-2.jsonl" }, cwd: worksIn ?? join(checkout, existsSync(join(checkout, "sRC")) ? "sRC" : "Src") } },
        outside: () => left.map((path) => ({ path, access: "write" as const })),
        history: async () => history,
        ready: { take: async (...asked) => { taken.push(asked); return undefined } },
      }
    } })
    process.chdir(root)
    mkdirSync(dirname(checkout), { recursive: true })
    renameSync(s.checkout, checkout)
    mkdirSync(join(checkout, "Src"))
    writeFileSync(join(checkout, "Src", "b.txt"), "in a folder\n")
    if (lib) sh(root, "clone", "--quiet", join(s.folder, "remote.git"), lib)
    writeFileSync(outside, "outside\n")
    const top = `/home/mako/${project ? "projects" : "repos"}/octocat/hello-world`
    const there = project ? `${top}/web` : top
    const devicePaths = (text: string) => {
      return text.includes("\\\\") || text.includes(root) || /[a-z]:[\\/]w/i.test(text)
    }
    // A cloud whose machines can't open this harness's sessions from elsewhere: every way to it says so first, with the
    // harness that can, and nothing is made or sent.
    for (const [able, end, instead] of [[[], "It can move once Mako Cloud updates itself.", undefined], [["claude"], "Switch it to Claude Code to move it.", "claude"]] as const) {
      opens = [...able]
      const words = localWords(`Mako Cloud can’t open Codex from this Thread’s folder yet, so it stays on this Mac. ${end}`)
      assert.deepEqual(await s.moves.move(s.conversation, move()), { kind: "kept-here", reason: words })
      assert.deepEqual(await s.moves.harnessCheck(s.conversation), { kind: "harness", harness: "codex", refusal: words, ...instead && { instead } }, "the popover says it in place of its offer")
      assert.equal(await s.moves.refusal(s.conversation), words, "a quit hands it to nothing")
      await assert.rejects(s.moves.readyPlan(s.conversation), { message: words }, "nor is it kept ready")
      assert.deepEqual([s.gateway.made, s.gateway.calls, s.gateway.sentRecords, s.gateway.checkpoints.size], [[], [], [], 0], "nothing made or sent")
    }
    opens = ["claude", "codex"]
    assert.equal(await s.moves.refusal(s.conversation), undefined, "a quit would hand it off, and an agent hears nothing against it")
    assert.deepEqual((await s.moves.readyPlan(s.conversation)).sessionFolders, { [s.session]: `${there}/Src` }, "a note and a cloud checkpoint name its Session's folder there, as the disk spells it")
    if (lib) {
      // Another repository's folder may be a link to where it really is: the machine still has it inside the project.
      const really = join(root, `${name}-worker`)
      renameSync(lib, really)
      symlinkSync(really, lib)
      worksIn = lib
      assert.deepEqual((await s.moves.readyPlan(s.conversation)).sessionFolders, { [s.session]: `${top}/worker` }, "one in another repository is named there too")
      worksIn = undefined
      rmSync(lib)
      renameSync(really, lib)
    }
    // A Thread with a tab on another harness goes only where both open.
    const second = randomUUID()
    const { session: tab } = s.threads.createSession({ operationId: randomUUID(), thread: ThreadIdSchema.parse(s.thread), actor: s.threads.person() })
    s.threads.registerJournal({ conversationId: second, createdAt: clock++, harness: "claude", bindings: [{ provider: "claude", nativeId: "n-2", path: "/claude/n-2.jsonl" }], session: tab }, s.threads.person())
    other = second
    for (const [able, harness] of [[["codex"], "claude"], [["claude"], "codex"]] as const) {
      opens = [...able]
      const check = await s.moves.harnessCheck(s.conversation)
      assert.equal(check.kind === "harness" && check.harness, harness, "either tab keeps it here")
    }
    opens = ["claude", "codex"]
    s.gateway.readyAnswer = { folder: there, carry: true, foreignFolder: ["codex"] }
    assert.match(JSON.stringify(await s.moves.move(s.conversation, move())), /didn't get ready/, "nor does a machine that opens one of the two take it")
    assert.equal(state(s)?.state, "here")
    archived = true
    // A machine made from an image before the one the cloud names now: the move stops before its release.
    for (const foreignFolder of [undefined, ["claude"]]) {
      s.gateway.readyAnswer = { folder: there, carry: true, ...foreignFolder && { foreignFolder } }
      assert.deepEqual(await s.moves.move(s.conversation, move()), { kind: "kept-here", reason: "Its cloud machine didn't get ready: It’s from before Mako Cloud’s last update, so this Thread stays here. Move it again for a new one." })
      assert.deepEqual(state(s), { state: "here", owner: s.threads.self, generation: 1 }, "never released")
    }

    s.gateway.readyAnswer = { folder: there, carry: true, foreignFolder: ["claude", "codex"] }
    s.gateway.calls.length = 0
    s.gateway.made.length = 0
    const id = move()
    if (project) {
      // Its host stopped before the hand-over was heard, and a Mako from before a Thread had two places wrote its record
      // back without the cloud's: the next one works it out again, and the Session's folder in it.
      s.gateway.handOverDown = new Error("the host stopped")
      s.gateway.unreachable = 1
      await s.moves.move(s.conversation, id)
      s.gateway.handOverDown = undefined
      const file = join(s.folder, "moves", `${id}.json`)
      const saved = plan(s, id)
      assert.equal(saved.phase, "released")
      delete saved.cloudRoot
      for (const session of saved.sessions) delete session.cwdThere
      writeFileSync(file, JSON.stringify(saved))
      await s.fresh().settle()
      assert.equal(plan(s, id).phase, "started")
    } else assert.equal((await s.moves.move(s.conversation, id)).kind, "moved")
    assert.deepEqual(s.gateway.made.map((made) => made.folder), [there])
    assert.deepEqual(taken.at(-1), [s.thread, checkout, { url: "https://github.com/octocat/Hello-World" }, there], "a cloud Thread kept ready is taken by both places")
    const args = (channel: string) => ArgsSchema.parse(s.gateway.calls.find((call) => call.channel === channel)?.args)
    const ready = ReadyFolderSchema.extend({ repositories: z.array(z.object({ path: z.string() })).optional() }).parse(args("mako:move-ready")[0])
    assert.deepEqual([ready.folder, ready.repositories?.map((each) => each.path)], [there, lib ? [`${top}/worker`] : undefined])
    assert.equal(ReadyFolderSchema.parse(args("mako:move-stage")[0]).folder, there)
    const arrival = ReadyFolderSchema.extend({ sessions: z.array(z.object({ open: z.object({ cwd: z.string() }) })) }).parse(args("mako:move-arrive")[0])
    assert.deepEqual([arrival.folder, arrival.sessions[0]?.open.cwd, args("mako:live-start")[1]], [there, `${there}/Src`, `${there}/Src`], "a Session's folder as the disk spells it")
    for (const call of s.gateway.calls) assert.ok(!devicePaths(JSON.stringify(call.args)), `${call.channel} names this device's folder: ${JSON.stringify(call.args)}`)
    const kept = plan(s, id)
    const opened = await openCarry(git, bundles.get(kept.carry!.ref.sha256)!, kept.carry!.ref, mkdtempSync(join(root, "opened-")))
    assert.equal(opened.carry.folder, top)
    assert.deepEqual(opened.carry.repositories.map((each) => each.path), [there, ...lib ? [`${top}/worker`] : []])
    assert.deepEqual(opened.history?.parts[0]?.activity[0], { session: "s", kind: "call", id: "c", start: 1, end: 2, checkout: there, cwd: `${there}/Src`, named: [`${there}/a.txt`, ...windows ? [] : left] })
    if (windows) assert.ok(!devicePaths(JSON.stringify([opened.carry, opened.history])), "nor does anything its carry holds")
    // What stayed is said to the person here, by its path here.
    const moved = s.steps.at(-1)
    assert.deepEqual(moved?.kind === "moved" && moved.carried?.left, left.map((path) => ({ path, why: "elsewhere" })))
    // The way back and the follow read this device's folders from the plan.
    assert.deepEqual([kept.folder, kept.project, kept.cloudRoot, kept.others.map((each) => each.path)], [checkout, project, top, lib ? [lib] : []])
    assert.ok(MovePlanSchema.safeParse(JSON.parse(readFileSync(join(s.folder, "moves", `${id}.json`), "utf8"))).success)

    // From the project's own folder, a Thread is kept ready at the worktree it would move from, in both places.
    const again = setup(`place-${name}-ready`, { worktree: false, make: (base) => {
      return { ...base, cloudRoot: externalDisk, session: (id) => { const session = base.session(id); return session && { ...session, cwd: join(checkout, existsSync(join(checkout, "sRC")) ? "sRC" : "Src") } }, foreignFolder: async () => opens, ownBranch: async (each) => each, planned: async () => ({ folder: checkout, repository: checkout, branch: "mako/fix", repositories: members.map((folder) => ({ root: folder, folder })), ...project && { project, projectFrom: project } }) }
    } })
    const planned = await again.moves.readyPlan(again.conversation)
    assert.deepEqual([planned.folder, planned.project, planned.cloudRoot], [checkout, project, top])
    assert.deepEqual(planned.sessionFolders, { [again.session]: `${there}/Src` }, "and each Session's folder there, as the disk spells it")
    // To another device: this device's folder is told as before, and it gets no place in the cloud.
    const device = setup(`place-${name}-device`, { make: (base) => ({ ...base, cloudRoot: () => assert.fail("no cloud holds it"), git: Object.assign(new Git(), { succeeds: async () => true }), checkout: () => ({ path: checkout, worktrees: [{ path: checkout }] }), session: (each) => { const session = base.session(each); return session && { ...session, cwd: checkout } }, devices: { call: async () => null, adopt: async () => {} } }) })
    assert.equal(await device.moves.refusal(device.conversation, { device: randomUUID() }), undefined, "another device takes it")
  }

  // Busy only by the release (a turn started after the move asked): the release refuses, nothing released, the Thread runs here.
  {
    const s = setup("busy-late")
    s.busy.late.push("Codex is running a turn")
    const id = move()
    const outcome = await s.moves.move(s.conversation, id)
    assert.deepEqual(outcome, { kind: "kept-here", reason: "Moves happen between turns: Codex is running a turn." })
    assert.deepEqual(state(s), { state: "here", owner: s.threads.self, generation: 1 }, "the move was cancelled; the Session is as it was")
    assert.equal(s.gateway.made.length, 1, "its cloud Thread was made ahead")
    assert.equal(s.gateway.answers.get(id)?.kind, "refused", "and refused, so the cloud ends its machine")
    assert.ok(!s.gateway.calls.some((call) => call.channel === "mako:move-arrive"))
  }

  // The source stayed here before release. Recovery can still interrupt retiring the unused destination.
  for (const unconfirmed of [false, true]) {
    const answer = Promise.withResolvers<never>()
    let refusals = 0
    const s = setup(`cleanup-held-${unconfirmed}`, { make: base => ({
      ...base,
      account: () => ({ ...base.account()!, refuseMove: async () => {
        refusals++
        return answer.promise
      } }),
      moves: { ...base.moves, settledBlockers: async (_thread, wait) => wait?.pauseBy !== undefined ? ["saving"] : [] },
    }) })
    const id = move()
    const turn = randomUUID()
    s.work.running = turn
    const outcome = await s.moves.move(s.conversation, id, { why: "quit" })
    assert.equal(outcome.kind, "kept-here", "cleanup cannot hold up a local continuation")
    assert.equal(plan(s, id).cleanupPending, true)
    assert.deepEqual(s.work.continuedHere.map(item => item.continues), [turn])
    await s.moves.settle()
    assert.equal(refusals, 1, "settling while cleanup runs cannot start another refusal")
    answer.reject(new CloudRecoveryError(unconfirmed))
    const deadline = Date.now() + 5_000
    while (plan(s, id).cleanupPending && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve))
    assert.equal(plan(s, id).cleanupPending, undefined, "a recovery answer retires automatic cleanup")
    assert.equal(plan(s, id).recovery, undefined, "the source never released")
    const fresh = s.fresh()
    await fresh.settle()
    assert.deepEqual(await fresh.move(s.conversation, id), outcome)
    assert.equal(refusals, 1)
    assert.equal(state(s)?.state, "here")
    assert.equal(s.work.continuedHere.length, 1)
  }

  // A failed pause keeps ownership. Cleanup can be offline even when the host is ready to resume.
  {
    let offline = true
    let attempts = 0
    const s = setup("offline-cleanup", { make: (base) => ({
      ...base,
      account: () => ({ ...base.account()!, refuseMove: async (...args) => {
        attempts++
        if (offline) throw new Error("offline")
        return base.account()!.refuseMove(...args)
      } }),
      moves: { ...base.moves, settledBlockers: async (_thread, wait) => wait?.pauseBy !== undefined ? ["still saving"] : [] },
    }) })
    const turn = randomUUID()
    s.work.running = turn
    const id = move()
    const outcome = await s.moves.move(s.conversation, id, { why: "quit" })
    assert.equal(outcome.kind, "kept-here")
    assert.equal(attempts, 1)
    assert.equal(state(s)?.state, "here")
    assert.deepEqual(s.work.continuedHere.map((item) => item.continues), [turn])
    offline = false
    await s.fresh().settle()
    assert.equal(s.gateway.answers.get(id)?.kind, "refused", "a new host retires the unused destination")
    assert.equal(attempts, 2)
    assert.deepEqual(await s.moves.move(s.conversation, id), outcome)
    assert.equal(s.work.continuedHere.length, 1, "cleanup and a replay never run the turn twice")
    assert.equal(s.gateway.handOvers.size, 0)
  }

  // A harness that can't start on the machine: the arrival fails before the claim, so the cloud refuses and this Mac
  // takes the Thread back, rather than a cloud Thread that can't run.
  {
    const s = setup("no-start")
    s.gateway.arrival = new Error("Cursor couldn't start in the cloud: API key is required.")
    const id = move()
    const outcome = await s.moves.move(s.conversation, id)
    assert.deepEqual(outcome, { kind: "kept-here", reason: "Cursor couldn't start in the cloud: API key is required." })
    assert.equal(s.gateway.answers.get(id)?.kind, "refused", "nothing was claimed")
    assert.equal(state(s)?.state, "here")
    assert.deepEqual(s.started, [], "never adopted as the cloud's")
  }

  // A cloud that can't start the machine (full): the Thread is never released, and the cloud Thread made for it ends.
  {
    const s = setup("full")
    s.gateway.ready = new Error("Mako's cloud is full right now")
    const id = move()
    const outcome = await s.moves.move(s.conversation, id)
    assert.deepEqual(outcome, { kind: "kept-here", reason: "Its cloud machine didn't get ready: Mako's cloud is full right now" }, "the reason names the step")
    assert.deepEqual(state(s), { state: "here", owner: s.threads.self, generation: 1 }, "never released: it ran here throughout")
    assert.equal(s.gateway.answers.get(id)?.kind, "refused", "so the cloud ends the machine it was making")
    assert.ok(!s.gateway.calls.some((call) => call.channel === "mako:move-arrive"))
  }

  // A hold before release changes nothing here and does not ask the held destination for a refusal.
  {
    const s = setup("held-ready")
    s.gateway.ready = new CloudRecoveryError(true)
    const id = move()
    assert.equal((await s.moves.move(s.conversation, id)).kind, "kept-here")
    assert.equal(plan(s, id).cleanupPending, undefined)
    await s.fresh().settle()
    assert.deepEqual(state(s), { state: "here", owner: s.threads.self, generation: 1 })
    assert.equal(s.gateway.answers.size, 0)
    assert.equal(s.gateway.handOvers.size, 0)
  }

  // An arrival that fails: refused at the gateway, taken back here.
  {
    const s = setup("refused")
    const waiting = { id: randomUUID(), text: "after the move", attachments: [] }
    s.work.waiting.push(waiting)
    s.gateway.arrival = new Error("the machine's clone isn't there")
    const id = move()
    const outcome = await s.moves.move(s.conversation, id)
    assert.deepEqual(outcome, { kind: "kept-here", reason: "the machine's clone isn't there" })
    assert.equal(s.gateway.answers.get(id)?.kind, "refused")
    assert.deepEqual([state(s)?.state, state(s)?.generation], ["here", 3], "taken back two owner changes on")
    assert.deepEqual(s.work.waiting, [waiting], "a hand-over refused before claim takes no queued work")
    assert.deepEqual(s.work.carried, [])
    assert.ok(!s.gateway.calls.some((call) => call.channel === "mako:live-start"))
  }

  // The cloud claimed it but this Mac never heard: its refusal finds the claim, and the move goes on.
  {
    const s = setup("lost-claim")
    const id = move()
    s.gateway.answered(id, { kind: "claimed", move: id, at: 1, sessions: [{ id: s.session, generation: 3 }] })
    const outcome = await s.moves.move(s.conversation, id)
    assert.equal(outcome.kind, "moved")
    assert.equal(state(s)?.state, "elsewhere")
    assert.ok(!s.gateway.calls.some((call) => call.channel === "mako:move-arrive"), "a claimed move isn't sent again")
  }

  // A reply can cross moves on the first read too. Neither a refusal nor a claim for another move
  // authorizes a change of owner, and a restart cannot turn the mismatch into another handover.
  for (const kind of ["refused", "claimed"] as const) {
    const s = setup(`wrong-first-${kind}`)
    const id = move()
    s.gateway.answers.set(id, kind === "refused"
      ? { kind, move: move(), at: 1, reason: "some other move stayed" }
      : { kind, move: move(), at: 1, sessions: [{ id: s.session, generation: 3 }] })
    const outcome = await s.moves.move(s.conversation, id)
    assert.equal(outcome.kind, "unsettled")
    assert.equal(state(s)?.state, "in-transit")
    assert.equal(plan(s, id).recovery, "unknown")
    const fresh = s.fresh()
    await fresh.settle()
    assert.deepEqual(await fresh.move(s.conversation, id), outcome)
    assert.equal(s.gateway.handOvers.size, 0)
    assert.equal(state(s)?.state, "in-transit")
    s.gateway.answers.delete(id)
    s.gateway.answered(id, { kind: "refused", move: id, at: 1, reason: "this move stayed" })
    assert.equal((await fresh.move(s.conversation, id)).kind, "kept-here")
    assert.equal(state(s)?.state, "here")
  }

  // Once the owner asks for recovery, no restart, 404 or failed check can decide ownership for it.
  for (const at of ["answer", "hand-over", "poll", "refusal"] as const) {
    const calls: string[] = []
    const unknown = at === "hand-over" || at === "refusal"
    const hold = new CloudRecoveryError(unknown)
    let failure: Error | undefined = hold
    const s = setup(`held-${at}`, { make: (base) => {
      const account = base.account()!
      return { ...base, account: () => ({
        ...account,
        moveAnswer: async (thread, id, wait) => {
          calls.push(wait ? "poll" : "answer")
          if (failure && (calls.length > 1 || at === "answer")) throw failure
          return account.moveAnswer(thread, id, wait)
        },
        handOverMove: async (_thread, id, request) => {
          calls.push("hand-over")
          if (at === "refusal") throw new Error("hand-over failed")
          if (at === "hand-over") throw hold
          return { move: id, phase: "arriving", step: 0, of: request.operations.length, since: clock, attempt: 1 }
        },
        refuseMove: async () => {
          calls.push("refusal")
          throw hold
        },
      }) }
    } })
    const id = move()
    const outcome = await s.moves.move(s.conversation, id)
    assert.equal(outcome.kind, "unsettled")
    assert.match(outcome.kind === "unsettled" ? outcome.reason : "", /Contact Mako support/)
    const expected = ["answer"]
    if (at !== "answer") expected.push("hand-over")
    if (at === "poll" || at === "refusal") expected.push(at)
    assert.deepEqual(calls, expected)
    assert.equal(plan(s, id).recovery, unknown ? "unknown" : "not-applied")
    const restarted = s.fresh()
    await restarted.settle()
    assert.deepEqual(calls, expected)
    assert.deepEqual(s.steps.at(-1), outcome)
    assert.deepEqual([...restarted.heldMoves()], [{ move: id, conversationId: s.conversation, step: outcome }])
    for (const next of [hold, new Error("offline"), undefined]) {
      failure = next
      const checks = await Promise.all([restarted.move(s.conversation, id), restarted.move(s.conversation, id)])
      assert.deepEqual(checks, [outcome, outcome])
      expected.push("answer")
      assert.deepEqual(calls, expected)
      assert.equal(state(s)?.state, "in-transit")
      assert.equal(state(s)?.generation, 2)
      await restarted.settle()
      assert.deepEqual(calls, expected)
    }
    s.gateway.answers.set(id, { kind: "refused", move: move(), at: 1, reason: "a different move" })
    assert.deepEqual(await restarted.move(s.conversation, id), outcome)
    assert.equal(state(s)?.state, "in-transit")
    expected.push("answer")
    s.gateway.answers.delete(id)
    const refused = at === "refusal"
    s.gateway.answered(id, refused ? { kind: "refused", move: id, at: 1, reason: "declined" } : { kind: "claimed", move: id, at: 1, sessions: [{ id: s.session, generation: 3 }] })
    const settled = await restarted.move(s.conversation, id)
    assert.equal(settled.kind, refused ? "kept-here" : "moved")
    assert.equal(state(s)?.state, refused ? "here" : "elsewhere")
    assert.equal(plan(s, id).recovery, undefined)
    assert.deepEqual([...restarted.heldMoves()], [])
    await s.fresh().settle()
    assert.deepEqual(calls, [...expected, "answer"])
  }

  // An ordinary lost status read keeps waiting on the existing hand-over.
  {
    let polls = 0
    const s = setup("temporary", { make: (base) => ({ ...base, account: () => ({
      ...base.account()!,
      moveAnswer: async (thread, id, wait) => {
        if (wait && ++polls === 1) throw new Error("temporary outage")
        return base.account()!.moveAnswer(thread, id, wait)
      },
    }) }) })
    assert.equal((await s.moves.move(s.conversation, move())).kind, "moved")
    assert.equal(polls, 2)
    assert.equal(s.gateway.handOvers.size, 1)
  }

  // An answer this Mac can't hear: the Thread runs nowhere, and the next host settles it as the cloud answered.
  {
    const s = setup("unsettled")
    s.gateway.handOverDown = new Error("the gateway didn't answer")
    s.gateway.unreachable = 1
    const id = move()
    const outcome = await s.moves.move(s.conversation, id)
    assert.equal(outcome.kind, "unsettled")
    assert.equal(state(s)?.state, "in-transit", "released and unanswered: it runs nowhere")
    assert.equal(s.steps.at(-1)?.kind, "unsettled")
    s.gateway.handOverDown = undefined
    await s.moves.settle()
    assert.equal(plan(s, id).phase, "started", "the next try finds no answer, hands it over, and the cloud claims it")
    assert.equal(state(s)?.state, "elsewhere")
  }

  // The database committed the release before the move file caught up. Recover its existing receipt.
  {
    let first = true
    const s = setup("release-interrupted", { make: (base) => ({
      ...base, moves: { ...base.moves, release: async (input) => {
        const receipt = await base.moves.release(input)
        if (first) {
          first = false
          throw new Error("interrupted after commit")
        }
        return receipt
      } },
    }) })
    s.work.running = randomUUID()
    const id = move()
    assert.equal((await s.moves.move(s.conversation, id, { why: "asked" })).kind, "unsettled")
    assert.equal(plan(s, id).phase, "preparing")
    assert.equal(state(s)?.state, "in-transit")
    assert.equal(s.work.continuedHere.length, 0)
    const made = s.gateway.made.length
    await s.fresh().settle()
    assert.equal(s.gateway.made.length, made, "no second preparation")
    assert.equal(s.work.paused.length, 1)
    assert.equal(state(s)?.state, "elsewhere")
  }

  // A host that stopped after the release: the next one settles the move from its plan.
  for (const stale of [false, true]) {
    const s = setup("restart-" + stale)
    const id = move()
    s.gateway.handOverDown = new Error("the host stopped")
    s.gateway.unreachable = 1
    await s.moves.move(s.conversation, id)
    assert.equal(plan(s, id).phase, "released")
    s.gateway.handOverDown = undefined
    // An older host could have released under a different saved grant. It has no live observation on disk.
    if (stale) {
      const saved = plan(s, id)
      delete saved.sessions[0]!.currentMode
      saved.sessions[0]!.modeId = "access:full"
      writeFileSync(join(s.folder, "moves", id + ".json"), JSON.stringify(saved))
    }
    await s.fresh().settle()
    assert.equal(plan(s, id).phase, stale ? "kept-here" : "started")
    assert.equal(state(s)?.state, stale ? "here" : "elsewhere")
    assert.equal(s.gateway.handOvers.size, stale ? 0 : 1)
    s.threads.close()
  }

  // A Thread in the main checkout stays here and says why; so does one this Mac isn't signed in for.
  {
    const s = setup("main-checkout", { worktree: false })
    const outcome = await s.moves.move(s.conversation, move())
    assert.equal(outcome.kind, "kept-here")
    assert.match(outcome.kind === "kept-here" ? outcome.reason : "", /its own worktree/)
    assert.equal(s.gateway.made.length, 0, "nothing made in the cloud")
  }
  // A handoff of a Thread at work (rule 2): everything ahead while the turn runs, then the turn paused, the Thread
  // released and claimed, and in the cloud the turn continued as Mako's and the waiting message sent, carried from here.
  {
    const s = setup("handoff")
    s.gateway.readyAnswer = { folder: s.checkout, carry: true, promptHold: true }
    const turn = randomUUID()
    s.work.running = turn
    s.busy.reasons.push("a tab is running a turn")
    const pasted = join(s.folder, "pasted.txt")
    writeFileSync(pasted, "a file the waiting message names\n")
    const assets = new LiveAssets(join(s.folder, "assets"))
    const staged = [{ name: "pasted.txt", mimeType: "text/plain", path: pasted }]
    const request = randomUUID()
    await assets.hold(request, staged)
    const waiting = { id: request, text: "and then run the tests", displayText: "run tests", tuning: { model: "selected" }, hold: { at: Date.now() + 90_000, after: turn }, assets, attachments: assets.retainPrompt(staged, request) }
    writeFileSync(pasted, "new contents after admission")
    s.work.waiting.push(waiting)
    const id = move()
    const outcome = await s.moves.move(s.conversation, id, { why: "asked" })
    assert.equal(outcome.kind, "moved", JSON.stringify(outcome))
    assert.deepEqual(s.steps.map((step) => step.kind), ["packing", "pausing", "handing-over", "resuming", "moved"])
    assert.deepEqual(s.work.paused, [turn], "the running turn paused")
    const channels = s.gateway.calls.map((call) => call.channel)
    assert.ok(channels.indexOf("mako:move-ready") < channels.indexOf("mako:move-arrive"), "the machine was ready before the pause")
    const continued = s.gateway.calls.find((call) => call.channel === "mako:live-continue-turn")
    assert.deepEqual(ArgsSchema.parse(continued?.args)[2], { reason: "handed-off", continues: turn }, "the turn continues in the cloud, as Mako's")
    const sent = s.gateway.calls.find((call) => call.channel === "mako:live-prompt")
    const [conversation, requestId, text, attachments] = ArgsSchema.parse(sent?.args)
    assert.deepEqual([conversation, requestId, text], [s.conversation, waiting.id, waiting.text], "the waiting message goes under its own id")
    assert.equal(z.array(z.object({ data: z.string() }).loose()).parse(attachments)[0]?.data, Buffer.from("a file the waiting message names\n").toString("base64"), "with the bytes of the file it names")
    assert.deepEqual(ArgsSchema.parse(sent?.args).slice(4), [waiting.tuning, undefined, { displayText: waiting.displayText, hold: waiting.hold }])
    assert.ok(channels.indexOf("mako:live-continue-turn") < channels.indexOf("mako:live-prompt"), "the turn first, then what waited behind it")
    assert.deepEqual(s.work.carried, [waiting.id], "marked here as gone with the Thread")
    assert.equal(state(s)?.state, "elsewhere")
    const again = await s.moves.move(s.conversation, id, { why: "asked" })
    assert.deepEqual(again, outcome, "asked again, the same, nothing paused or sent twice")
    assert.equal(s.gateway.calls.filter((call) => call.channel === "mako:live-continue-turn").length, 1)
  }

  for (const failure of ["changed", "missing", "oversized"]) {
    const s = setup("attachment-" + failure)
    const assets = new LiveAssets(join(s.folder, "assets"))
    const input = [{ name: "note.txt", mimeType: "text/plain", data: Buffer.from("first").toString("base64") }]
    const [file] = assets.retainPrompt(input)
    assert.ok(file?.path)
    if (failure === "missing") rmSync(file.path)
    if (failure === "changed") writeFileSync(file.path, "other")
    if (failure === "oversized") truncateSync(file.path, 256 * 1024 * 1024 + 1)
    const prompt = { id: randomUUID(), text: "after", assets, attachments: [{ ...file, data: undefined }] }
    s.work.waiting.push(prompt)
    const turn = randomUUID()
    s.work.running = turn
    s.busy.reasons.push("a tab is running a turn")
    const before = state(s)?.generation
    const answer = await s.moves.move(s.conversation, move(), { why: "asked" })
    assert.equal(answer.kind, "kept-here", failure)
    assert.equal(s.work.running, turn, "an unavailable attachment never interrupts the turn")
    assert.equal(state(s)?.generation, before, "never released")
    assert.deepEqual(s.work.waiting, [prompt])
    assert.equal(s.gateway.handOvers.size, 0)
  }

  // Two builds speaking the same link can differ on whether a prompt carries its hold.
  for (const kind of ["paused", "scheduled", "display", "late", "plain"]) {
    const turn = randomUUID()
    const prompt: WaitingPrompt = { id: randomUUID(), text: "later", attachments: [] }
    if (kind === "paused") prompt.hold = "stop"
    if (kind === "scheduled") prompt.hold = { at: Date.now() + 90_000, after: turn }
    if (kind === "display") prompt.displayText = "display"
    const s = setup("older-" + kind, { make: base => ({ ...base, live: { ...base.live,
      handOff: async id => {
        const paused = await base.live.handOff(id)
        if (kind === "late") prompt.displayText = "edited during pause"
        if (kind === "plain") prompt.hold = "mako"
        return paused
      },
    } }) })
    s.gateway.readyAnswer = { folder: s.checkout, carry: true, promptActor: true }
    s.work.running = turn
    s.busy.reasons.push("a tab is running a turn")
    s.work.waiting.push(prompt)
    const answer = await s.moves.move(s.conversation, move(), { why: "asked" })
    if (kind === "plain") {
      assert.equal(answer.kind, "moved")
      const call = s.gateway.calls.find(call => call.channel === "mako:live-prompt")
      assert.deepEqual(ArgsSchema.parse(call?.args).slice(0, 4), [s.conversation, prompt.id, prompt.text, []])
      assert.equal(ArgsSchema.parse(call?.args).length, 5)
      continue
    }
    assert.equal(answer.kind, "kept-here")
    assert.equal(state(s)?.state, "here")
    assert.deepEqual(s.work.waiting, [prompt])
    assert.equal(s.gateway.handOvers.size, 0)
    if (kind === "late") assert.equal(s.work.continuedHere[0]?.continues, turn)
    else {
      assert.equal(s.work.running, turn)
      assert.deepEqual(s.work.paused, [])
    }
  }

  // A Thread pinned to one of the harness's accounts goes on that account in the cloud: its start there names it, which
  // is the pin Mako Cloud keeps, and what the machine asks for by name. One that isn't pinned names none.
  {
    const pinning = (base: CloudMovesOptions): CloudMovesOptions => ({ ...base, live: { ...base.live, pinnedAccount: (_conversationId, harness) => (harness === "codex" ? "work" : undefined) } })
    const pinned = setup("pinned-account", { make: pinning })
    pinned.gateway.readyAnswer = { folder: pinned.checkout, carry: true, promptActor: true, account: true, missingSignIns: ["codex"] }
    const outcome = await pinned.moves.move(pinned.conversation, move(), { why: "asked" })
    assert.equal(outcome.kind, "moved", JSON.stringify(outcome))
    const start = pinned.gateway.calls.find((call) => call.channel === "mako:live-start")
    const StartOptions = z.object({ account: z.string().optional() }).loose()
    assert.equal(StartOptions.parse(ArgsSchema.parse(start?.args)[2]).account, "work", "the move's start names the account the session is pinned to")
    const Arrival = z.object({ sessions: z.array(z.object({ open: StartOptions.optional() }).loose()) }).loose()
    const arrive = pinned.gateway.calls.find((call) => call.channel === "mako:move-arrive")
    assert.equal(Arrival.parse(ArgsSchema.parse(arrive?.args)[0]).sessions[0]?.open?.account, "work", "and so does its open there, on a machine that takes one")
    const older = setup("pinned-account-older", { make: pinning })
    older.gateway.readyAnswer = { folder: older.checkout, carry: true, promptActor: true }
    older.work.running = randomUUID()
    assert.equal((await older.moves.move(older.conversation, move(), { why: "asked" })).kind, "kept-here")
    assert.deepEqual(older.work.paused, [], "no pause for a destination that cannot preserve a pin")
    assert.ok(!older.gateway.calls.some((call) => call.channel === "mako:move-arrive"))
    const offline = setup("offline-mcp", { make: (base) => ({ ...base, syncMcp: async () => { throw new Error("offline") } }) })
    offline.work.running = randomUUID()
    const stayed = await offline.moves.move(offline.conversation, move(), { why: "asked" })
    assert.equal(stayed.kind, "kept-here")
    assert.match(stayed.reason, /MCP/)
    assert.deepEqual(offline.work.paused, [])
    for (const main of [false, true]) {
      const failed = setup(`offline-carry-${main}`, { make: (base) => ({
        ...base,
        ...main && { checkout: () => undefined, ownBranch: async (id) => id },
        carried: async () => { throw new Error("private detail") },
      }) })
      failed.work.running = randomUUID()
      const kept = await failed.moves.move(failed.conversation, move(), { why: "asked" })
      assert.equal(kept.kind, "kept-here")
      assert.match(kept.reason, /Settings → Projects/)
      assert.doesNotMatch(kept.reason, /private detail/)
      assert.deepEqual(failed.work.paused, [])
      assert.ok(!failed.gateway.calls.some((call) => call.channel === "mako:move-ready"))
    }
    // A new Fin can appear while the account checks the approved files, even in the main checkout.
    let verified = false
    const duringCarry = setup("fin-during-carry", { make: (base) => ({
      ...base,
      checkout: () => undefined,
      ownBranch: async () => assert.fail("the Fin keeps the parent in its checkout"),
      carried: async (_folder, _why, url) => {
        assert.equal(url, "https://github.com/octocat/Hello-World")
        verified = true
      },
      tree: () => verified ? { fins: [{ state: { kind: "starting" } }] } : {},
    }) })
    duringCarry.work.running = randomUUID()
    const stayedWithFin = await duringCarry.moves.move(duringCarry.conversation, move(), { why: "asked" })
    assert.ok(verified)
    assert.equal(stayedWithFin.kind, "kept-here")
    assert.match(stayedWithFin.reason, /running Fins/)
    assert.deepEqual(duringCarry.work.paused, [])
    assert.equal(duringCarry.gateway.made.length, 0)
    const missing = setup("missing-sign-in")
    missing.gateway.readyAnswer = { folder: missing.checkout, carry: true, account: true, missingSignIns: ["codex"] }
    missing.work.running = randomUUID()
    const refusal = await missing.moves.move(missing.conversation, move(), { why: "asked" })
    assert.equal(refusal.kind, "kept-here")
    assert.match(refusal.reason, /Devices & sync/)
    assert.deepEqual(missing.work.paused, [], "a missing default login leaves the running turn alone")
    const plain = setup("unpinned-account")
    assert.equal((await plain.moves.move(plain.conversation, move(), { why: "asked" })).kind, "moved")
    const unpinned = plain.gateway.calls.find((call) => call.channel === "mako:live-start")
    assert.equal("account" in StartOptions.parse(ArgsSchema.parse(unpinned?.args)[2]), false, "an unpinned one names none")
  }

  // Each session goes with the span of its harness's versions this Mako proved read each other's sessions, so a
  // machine on an older Mako, which never measured the build that wrote it, opens it natively (`learnSpan`).
  {
    const spanned = setup("spanned", { make: (base) => ({ ...base, interchangeable: (harness) => (harness === "codex" ? { from: "0.150.0", through: "0.180.0" } : undefined) }) })
    assert.equal((await spanned.moves.move(spanned.conversation, move(), { why: "asked" })).kind, "moved")
    const Arrival = z.object({ sessions: z.array(z.object({ interchangeable: z.unknown().optional() }).loose()) }).loose()
    const arrive = spanned.gateway.calls.find((call) => call.channel === "mako:move-arrive")
    assert.deepEqual(Arrival.parse(ArgsSchema.parse(arrive?.args)[0]).sessions.map((session) => session.interchangeable), [{ from: "0.150.0", through: "0.180.0" }], "the arrival names the span")
  }

  // A turn wait the Thread's agent armed ends with the move, and its agent hears so there: named among what the handoff
  // stopped when its turn goes on there, else as one message of its own, under the move's id, sent once.
  {
    const note = "Mako: your wait \"Waiting for CI on #412\" ended when this Thread moved here. If you still need it, call wait again."
    const departed: number[] = []
    const withWait = (base: CloudMovesOptions): CloudMovesOptions => ({ ...base, live: { ...base.live, waitsDeparting: (_conversationId, since) => (departed.push(since), [note]) } })
    const s = setup("wait-handoff", { make: withWait })
    const turn = randomUUID()
    s.work.running = turn
    s.busy.reasons.push("a tab is running a turn")
    const outcome = await s.moves.move(s.conversation, move(), { why: "asked" })
    assert.equal(outcome.kind, "moved", JSON.stringify(outcome))
    const continued = s.gateway.calls.find((call) => call.channel === "mako:live-continue-turn")
    assert.deepEqual(ArgsSchema.parse(continued?.args)[2], { reason: "handed-off", continues: turn, stopped: [note] }, "the continuation names the ended wait")
    assert.ok(!s.gateway.calls.some((call) => call.channel === "mako:live-prompt"), "and no message of its own")

    const idle = setup("wait-idle", { make: withWait })
    idle.gateway.readyAnswer = { folder: idle.checkout, carry: true, promptActor: true }
    const id = move()
    const moved = await idle.moves.move(idle.conversation, id, { why: "asked" })
    assert.equal(moved.kind, "moved", JSON.stringify(moved))
    const prompts = idle.gateway.calls.filter((call) => call.channel === "mako:live-prompt")
    assert.equal(prompts.length, 1, "an idle Thread hears it as one message")
    const [conversation, requestId, text] = ArgsSchema.parse(prompts[0]?.args)
    assert.equal(conversation, idle.conversation)
    assert.equal(text, note)
    assert.deepEqual(ArgsSchema.parse(prompts[0]?.args)[5], { actor: { kind: "service", name: "turn-wait" } }, "as Mako's words, never the person's")
    assert.equal(requestId, namedUuid(`mako move\0${id}\0${idle.conversation}\0turn-waits`), "under the move's id, so a repeat runs once")
    await idle.moves.move(idle.conversation, id, { why: "asked" })
    assert.equal(idle.gateway.calls.filter((call) => call.channel === "mako:live-prompt").length, 1, "asked again, sent once")
    assert.ok(departed.length >= 2 && departed.every((since) => since > 0), "asked with the move's start")

    // A machine from before `promptActor` would draw the note as the person's message: it isn't sent there.
    const older = setup("wait-idle-older", { make: withWait })
    older.gateway.readyAnswer = { folder: older.checkout, carry: true }
    const olderMoved = await older.moves.move(older.conversation, move(), { why: "asked" })
    assert.equal(olderMoved.kind, "moved", JSON.stringify(olderMoved))
    assert.ok(!older.gateway.calls.some((call) => call.channel === "mako:live-prompt"), "dropped, not sent as the person's")
  }

  // A move refused after the hand-over ended the Thread's waits: the Thread stays, and its waits are armed again here,
  // since the move's start, or nothing would ever wake its agent.
  {
    const stayed: Array<{ conversation: string; since: number }> = []
    const departedAt: number[] = []
    const s = setup("wait-refused", {
      make: (base) => ({
        ...base,
        live: {
          ...base.live,
          waitsDeparting: (_conversationId, since) => (departedAt.push(since), ["Mako: your wait \"CI\" ended when this Thread moved here. If you still need it, call wait again."]),
          waitsStayed: (conversation, since) => void stayed.push({ conversation, since }),
        },
      }),
    })
    s.gateway.arrival = new Error("the machine's clone isn't there")
    const outcome = await s.moves.move(s.conversation, move())
    assert.equal(outcome.kind, "kept-here", JSON.stringify(outcome))
    assert.ok(departedAt.length > 0, "the hand-over ended the waits")
    assert.deepEqual(stayed, [{ conversation: s.conversation, since: departedAt[0]! }], "and the refusal arms them again, since the move's start")
  }

  // A quit's handoff answers once this Mac let go (`released`), while the claim is still out; the move goes on in this
  // host and the cloud. A sleep's wait for every move in flight (`settled`) needs this Mac only until the cloud has the
  // move: handed over, the cloud claims and starts it while the Mac sleeps.
  {
    const s = setup("quit")
    const turn = randomUUID()
    s.work.running = turn
    s.busy.reasons.push("a tab is running a turn")
    let answer: () => void = () => undefined
    s.gateway.claiming = new Promise((resolve) => { answer = resolve })
    const id = move()
    const outcome = await s.moves.move(s.conversation, id, { why: "quit" }, { answer: "released" })
    assert.equal(outcome.kind, "released", JSON.stringify(outcome))
    assert.ok(s.steps.some((step) => step.kind === "handing-over"), "answered once released")
    assert.ok(!s.steps.some((step) => step.kind === "moved"), "before the cloud claimed it")
    assert.equal(await s.moves.settled(Date.now() + 30_000), 0, "this Mac isn't needed once the cloud has it")
    assert.equal(plan(s, id).phase, "handed", "handed over, the claim still out")
    assert.ok(!s.steps.some((step) => step.kind === "moved"))
    assert.equal(state(s)?.state, "in-transit", "nothing runs it until the cloud claims it")
    answer()
    assert.equal((await s.moves.move(s.conversation, id, { why: "quit" })).kind, "moved", "the move, joined, ends once the cloud claimed it")
    assert.equal(s.steps.at(-1)?.kind, "moved")
    assert.equal(state(s)?.state, "elsewhere")
    assert.deepEqual(await s.moves.move(s.conversation, id, { why: "quit" }, { answer: "released" }), { kind: "moved", cloudThread: outcome.kind === "released" ? outcome.cloudThread : "" }, "asked again once done: moved")
  }

  // Only background work running, the turn that left it over: the handoff stops it, and the agent is told what stopped
  // where the Thread lands, continuing from that turn.
  {
    const s = setup("background")
    const left = randomUUID()
    s.work.background = { left, stopped: ["npm run dev", "npm test -- --watch"] }
    const outcome = await s.moves.move(s.conversation, move(), { why: "sleep", releaseBy: Date.now() + 60_000 })
    assert.equal(outcome.kind, "moved", JSON.stringify(outcome))
    const continued = s.gateway.calls.find((call) => call.channel === "mako:live-continue-turn")
    assert.deepEqual(ArgsSchema.parse(continued?.args)[2], { reason: "handed-off", continues: left, stopped: ["npm run dev", "npm test -- --watch"] }, "continued there from the turn that left it, naming what stopped")
    assert.deepEqual(s.steps.at(-1), { kind: "moved", conversations: [s.conversation], continued: true })
  }

  // Background work only, and the cloud refuses: it goes on here, named the same way.
  {
    const s = setup("background-refused")
    const left = randomUUID()
    s.work.background = { left, stopped: ["npm run dev"] }
    s.gateway.arrival = new Error("the machine couldn't open the session")
    const outcome = await s.moves.move(s.conversation, move(), { why: "quit" })
    assert.equal(outcome.kind, "kept-here")
    assert.deepEqual(s.work.continuedHere.map(({ continues, stopped }) => ({ continues, stopped })), [{ continues: left, stopped: ["npm run dev"] }])
  }

  // Without a handoff, a Thread at work stays, as ever.
  {
    const s = setup("busy-no-handoff")
    s.work.running = randomUUID()
    s.busy.reasons.push("a tab is running a turn")
    const outcome = await s.moves.move(s.conversation, move())
    assert.equal(outcome.kind, "kept-here")
    assert.deepEqual(s.work.paused, [], "nothing paused")
  }

  // A sleeping Mac's deadline already gone: nothing is released, and the turn is paused and parked, so the Thread reads
  // idle while the Mac is off, for Continue in the cloud from another device. It goes on here once the Mac hears its
  // account again; a quit's, which has no deadline to miss, isn't parked.
  {
    const s = setup("too-late")
    const turn = randomUUID()
    s.work.running = turn
    s.busy.reasons.push("a tab is running a turn")
    const outcome = await s.moves.move(s.conversation, move(), { why: "sleep", releaseBy: Date.now() })
    assert.equal(outcome.kind, "kept-here")
    assert.match(outcome.kind === "kept-here" ? outcome.reason : "", /There wasn't time/)
    assert.deepEqual([s.work.paused, s.work.running, s.work.continuedHere], [[turn], undefined, []], "paused, and not going on while the Mac is off")
    assert.equal(state(s)?.state, "here")
    assert.equal(s.gateway.made.length, 0, "nothing made in the cloud")
    await s.fresh().unpark()
    assert.deepEqual(s.work.continuedHere.map(({ continues, stayed }) => ({ continues, stayed })), [{ continues: turn, stayed: true }], "back, it goes on here, as Mako's")
    await s.fresh().unpark()
    assert.equal(s.work.continuedHere.length, 1, "once")
  }

  // A shutdown's handoff out of time while its cloud machine is still getting ready: the turn is paused and parked all
  // the same, and the cloud Thread made for the move is refused, so the cloud ends its machine.
  {
    let ready: () => void = () => undefined
    const s = setup("shutdown-late", { make: (base) => ({ ...base, cloud: { ...base.cloud, callThread: async (...args) => {
      if (args[1] === "mako:move-ready") await new Promise<void>((resolve) => { ready = resolve })
      return base.cloud.callThread(...args)
    } } }) })
    const turn = randomUUID()
    s.work.running = turn
    s.busy.reasons.push("a tab is running a turn")
    const id = move()
    const outcome = await s.moves.move(s.conversation, id, { why: "shutdown", releaseBy: Date.now() + 4_300 })
    assert.equal(outcome.kind, "kept-here", JSON.stringify(outcome))
    assert.deepEqual([s.work.paused, s.work.continuedHere], [[turn], []], "paused and parked")
    ready()
    for (let tries = 0; !s.gateway.answers.has(id) && tries < 200; tries++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(s.gateway.answers.get(id)?.kind, "refused", "the cloud Thread made ahead is refused once it's there")
    assert.equal(state(s)?.state, "here")
  }

  // A Thread in the main checkout at work, handed off as the Mac sleeps: its turn paused first, then onto its own branch
  // as the same session (a fork would leave the paused turn behind), then to the cloud, where the turn goes on.
  {
    let onBranch = false
    const order: string[] = []
    const s: Setup = setup("own-branch-handoff", { make: (base) => ({
      ...base,
      checkout: (id) => (onBranch ? base.checkout(id) : undefined),
      ownBranch: async (id, options) => {
        order.push(`own-branch${options?.asItself ? " as itself" : ""}${s.work.running ? " while running" : ""}`)
        onBranch = true
        return id
      },
      live: { ...base.live, handOff: async (id) => (order.push("pause"), base.live.handOff(id)) },
    }) })
    const turn = randomUUID()
    s.work.running = turn
    s.busy.reasons.push("a tab is running a turn")
    const outcome = await s.moves.move(s.conversation, move(), { why: "sleep", releaseBy: Date.now() + 60_000 }, { answer: "handed" })
    assert.equal(outcome.kind, "released", JSON.stringify(outcome))
    assert.deepEqual(order.slice(0, 2), ["pause", "own-branch as itself"], "paused, then onto its own branch as itself")
    assert.deepEqual(s.work.paused, [turn])
    assert.equal(s.gateway.made[0]?.folder, s.checkout, "the cloud Thread is made at its worktree")
    for (let tries = 0; !s.steps.some((step) => step.kind === "moved") && tries < 200; tries++) await new Promise((resolve) => setTimeout(resolve, 10))
    const continued = s.gateway.calls.find((call) => call.channel === "mako:live-continue-turn")
    assert.deepEqual(ArgsSchema.parse(continued?.args)[2], { reason: "handed-off", continues: turn }, "the paused turn goes on in the cloud")
    assert.deepEqual(s.steps.map((step) => step.kind), ["pausing", "own-branch", "packing", "pausing", "handing-over", "resuming", "moved"])
  }

  // Handed off, a Thread in the main checkout that can't go onto its own branch as itself stays, its turn parked as the
  // Mac goes off; on a quit, its turn goes on here at once.
  for (const why of ["sleep", "quit"] as const) {
    const s = setup(`own-branch-refused-${why}`, { make: (base) => ({ ...base, checkout: () => undefined, ownBranch: async () => { throw new Error("It couldn't go onto its own branch as the same session.") } }) })
    const turn = randomUUID()
    s.work.running = turn
    s.busy.reasons.push("a tab is running a turn")
    const outcome = await s.moves.move(s.conversation, move(), { why, ...why === "sleep" && { releaseBy: Date.now() + 60_000 } })
    assert.equal(outcome.kind, "kept-here")
    assert.deepEqual(s.work.paused, [turn])
    assert.deepEqual(s.work.continuedHere.map((each) => each.continues), why === "sleep" ? [] : [turn], why)
    assert.equal(s.steps.at(-1)?.kind, "kept-here")
  }

  // Paused, then the cloud refuses (its machine couldn't take the Thread): taken back, and the turn goes on here as Mako's.
  {
    const s = setup("paused-refused")
    const turn = randomUUID()
    s.work.running = turn
    s.busy.reasons.push("a tab is running a turn")
    s.gateway.arrival = new Error("the machine couldn't open the session")
    const id = move()
    const outcome = await s.moves.move(s.conversation, id, { why: "quit" })
    assert.equal(outcome.kind, "kept-here")
    assert.deepEqual(s.work.continuedHere.map((each) => each.continues), [turn], "the paused turn continues here")
    assert.deepEqual(s.work.continuedHere.map((each) => each.stayed), [true], "saying it stayed: no transcript draws it as moved")
    assert.deepEqual(s.steps.at(-1), { kind: "kept-here", reason: outcome.kind === "kept-here" ? outcome.reason : "", continued: true })
    assert.equal(state(s)?.state, "here")
    assert.ok(!s.gateway.calls.some((call) => call.channel === "mako:live-continue-turn"), "nothing continued in the cloud")
  }
  // A Thread in the main checkout goes onto its own branch first, in one move: weighed first (busy, nothing moves onto a
  // branch), then onto its branch, then to the cloud from its worktree. When its harness forks there, the fork goes.
  {
    let onBranch = false
    const branched: string[] = []
    const s = setup("own-branch", { make: (base) => ({ ...base, checkout: (id) => (onBranch ? base.checkout(id) : undefined), ownBranch: async (id) => (branched.push(id), (onBranch = true), id) }) })
    s.busy.reasons.push("its turn is running")
    assert.equal((await s.moves.move(s.conversation, move())).kind, "kept-here")
    assert.deepEqual(branched, [], "a move that can't go moves nothing onto a branch")
    s.busy.reasons.splice(0)
    s.steps.splice(0)
    assert.equal((await s.moves.move(s.conversation, move())).kind, "moved")
    assert.deepEqual(branched, [s.conversation])
    assert.deepEqual(s.steps.map((step) => step.kind), ["own-branch", "packing", "handing-over", "resuming", "moved"])
    assert.equal(s.gateway.made[0]?.folder, s.checkout, "the cloud Thread is made at its worktree")
    // When its harness couldn't go on in the worktree and forked there instead, the fork goes, and the conversation it
    // left archived in the main checkout stays here as it is: no tab shows it, so it holds nothing up.
    let forked = false
    const fork = randomUUID()
    const f: Setup = setup("own-branch-fork", { make: (base) => ({
      ...base,
      checkout: (id) => (forked && id === fork ? base.checkout(id) : undefined),
      session: (id) => {
        const shown = base.session(f.conversation)
        if (!shown) return undefined
        if (id === fork) return { ...shown, nativeId: "n-2", nativePath: "/codex/n-2.jsonl" }
        return id === f.conversation ? { ...shown, cwd: join(f.folder, "Users", "ada", "project") } : undefined
      },
      archived: (id) => forked && id === f.conversation,
      ownBranch: async (id) => {
        f.threads.registerJournal({ conversationId: fork, createdAt: clock++, harness: "codex", bindings: [{ provider: "codex", nativeId: "n-2", path: "/codex/n-2.jsonl" }], ancestry: { parentId: id, placement: "parent-thread" } }, f.threads.person())
        forked = true
        return fork
      },
    }) })
    const outcome = await f.moves.move(f.conversation, move())
    assert.deepEqual(outcome, { kind: "moved", cloudThread: f.gateway.made[0]?.threadId, conversation: fork }, JSON.stringify(outcome))
    assert.deepEqual(f.steps.find((step) => step.kind === "own-branch" && step.to), { kind: "own-branch", to: fork }, "the step names the fork")
    const opened = f.gateway.calls.filter((call) => call.channel === "mako:live-start").map((call) => z.object({ conversationId: z.string() }).loose().parse(call.args[2]).conversationId)
    assert.deepEqual(opened, [fork], "only the fork opens in the cloud; the archived conversation stays here")
    // A fork whose harness has no session for it yet (it starts with its first turn) stays on its branch here, saying so.
    let fresh = false
    const unstarted = randomUUID()
    const g: Setup = setup("own-branch-fork-unstarted", { make: (base) => ({
      ...base,
      checkout: (id) => (fresh && id === unstarted ? base.checkout(id) : undefined),
      session: (id) => (id === unstarted ? { harness: "codex", cwd: g.checkout, currentMode: null } : base.session(id)),
      archived: (id) => fresh && id === g.conversation,
      ownBranch: async () => ((fresh = true), unstarted),
    }) })
    const kept = await g.moves.move(g.conversation, move())
    assert.match(JSON.stringify(kept), /"kind":"kept-here".*on its own branch now, as a conversation forked from this one/)
    assert.equal(g.gateway.made.length, 0, "no cloud Thread is made for a fork with nothing to carry")
    // Without a way onto its own branch, it says what to do, as before.
    const plain = setup("main-checkout-plain", { worktree: false })
    assert.match(JSON.stringify(await plain.moves.move(plain.conversation, move())), /from its own worktree/)
  }

  // What it carries besides its checkout, to a machine that says it takes one: its outside files and file history, in
  // one carry the arrival names; a secret stays, said. To a machine from before carries, nothing of it, and said so.
  {
    const tmp = mkdtempSync("/tmp/mako-cloud-moves-")
    writeFileSync(join(tmp, "notes.md"), "written outside its folder\n")
    const outside: CloudMovesOptions["outside"] = () => [{ path: join(tmp, "notes.md"), access: "write" }, { path: join(tmp, "credentials"), access: "write", secret: true }]
    const history: CloudMovesOptions["history"] = async (thread) => ThreadFileHistorySchema.parse({ format: 1, thread, from: randomUUID(), parts: [], choices: [] })
    const s = setup("carried", { make: (base) => ({ ...base, outside, history }) })
    s.gateway.readyAnswer = { folder: s.checkout, carry: true }
    const id = move()
    assert.equal((await s.moves.move(s.conversation, id)).kind, "moved")
    const carry = plan(s, id).carry
    const arrival = CarryArrivalSchema.parse(ArgsSchema.parse(s.gateway.calls.find((call) => call.channel === "mako:move-arrive")?.args)[0])
    assert.equal(arrival.carry?.sha256, carry?.ref.sha256, "the arrival names the carry")
    assert.deepEqual(carry?.manifest.outside.map((entry) => entry.path), [join(tmp, "notes.md")])
    assert.equal(carry?.manifest.history, true)
    assert.deepEqual(s.steps.at(-1), { kind: "moved", conversations: [s.conversation], carried: { repositories: 1, outside: 1, left: [{ path: join(tmp, "credentials"), why: "secret" }] } })
    const older = setup("carried-older", { make: (base) => ({ ...base, outside, history }) })
    assert.equal((await older.moves.move(older.conversation, move())).kind, "moved")
    const olderArrival = CarryArrivalSchema.parse(ArgsSchema.parse(older.gateway.calls.find((call) => call.channel === "mako:move-arrive")?.args)[0])
    assert.equal(olderArrival.carry, undefined, "a machine from before carries is sent none")
    assert.deepEqual(older.steps.at(-1), { kind: "moved", conversations: [older.conversation], carried: { repositories: 1, outside: 0, left: [{ path: join(tmp, "notes.md"), why: "older-cloud" }, { path: join(tmp, "credentials"), why: "secret" }] } })
    rmSync(tmp, { recursive: true, force: true })
  }

  // A project of several repositories: the cloud Thread is made at the first repository's worktree, the machine clones
  // the others as it gets ready, every repository goes by its own checkpoint named in the carry, and each session opens
  // in its own folder, the project's worktree.
  {
    let project = ""
    let api = ""
    const s = setup("several", {
      make: (base) => ({
        ...base,
        checkout: () => ({ path: project, worktrees: [{ path: api }, { path: join(project, "fix") }] }),
        session: (id) => {
          const shot = base.session(id)
          return shot && { ...shot, cwd: project }
        },
      }),
    })
    project = join(s.checkout, "..")
    api = join(project, "fix-api")
    sh(root, "clone", "--quiet", join(s.folder, "remote.git"), api)
    sh(api, "checkout", "--quiet", "-b", "mako/fix")
    writeFileSync(join(api, "api.txt"), "the api's change\n")
    s.gateway.readyAnswer = { folder: s.checkout, carry: true }
    const id = move()
    assert.equal((await s.moves.move(s.conversation, id)).kind, "moved")
    assert.equal(s.gateway.made[0]?.folder, s.checkout, "made at the first repository's worktree")
    const ready = z.object({ repositories: z.array(z.object({ path: z.string(), url: z.string() })).optional() }).loose().parse(ArgsSchema.parse(s.gateway.calls.find((call) => call.channel === "mako:move-ready")?.args)[0])
    assert.deepEqual(ready.repositories, [{ path: api, url: "https://github.com/octocat/Hello-World" }], "the machine clones the other as it gets ready")
    const carry = plan(s, id).carry
    assert.deepEqual(carry?.manifest.repositories.map((repository) => repository.path), [s.checkout, api])
    assert.equal(carry?.manifest.folder, project)
    const arrival = z.object({ sessions: z.array(z.object({ open: z.object({ cwd: z.string().optional() }).loose().optional() }).loose()) }).loose().parse(ArgsSchema.parse(s.gateway.calls.find((call) => call.channel === "mako:move-arrive")?.args)[0])
    assert.equal(arrival.sessions[0]?.open?.cwd, project, "each session opens in its own folder")
    const start = ArgsSchema.parse(s.gateway.calls.find((call) => call.channel === "mako:live-start")?.args)
    assert.equal(start[1], project)
    assert.ok(carry?.manifest.repositories.every((repository) => s.gateway.checkpoints.has(repository.checkpoint.sha256)), "every repository's checkpoint was sent")
  }

  console.log("PASS: a Thread moves to the cloud natively with one owner throughout: ahead, released only when quiet, arrived with what was sent after, claimed, resumed under its own id; busy, a failed arrival, a lost claim, an unheard answer and a stopped host each settle with one owner; a Thread at work is handed off by pausing its turn and continuing it, and what waited, in the cloud, or continuing it here when it can't go")
} finally {
  await git.close()
  rmSync(root, { recursive: true, force: true })
}
