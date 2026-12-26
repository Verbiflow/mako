import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, renameSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join, normalize } from "node:path"
import { z } from "zod"
import { decodeClientFrame, decodeGatewayFrame, encodeClientFrame, encodeGatewayFrame } from "@mako/protocol"
import { newKeyPair, newNonce, signDeviceCall, signGrant, signRunnerCert, softwareSigner } from "@mako/protocol/device-trust"
import { MoveCarrySchema } from "@mako/protocol/moves"
import { fromHostOperation, hostCallInput, toHostOperation } from "@mako/host/contracts/host-operations"
import { DIRECT_FRAME_BYTES } from "@mako/host/transport/direct-server"
import { Git } from "@mako/git"
import { withHostClient } from "@mako/host/base/host-client"
import { LiveAssets } from "@mako/host/conversations/live-assets"
import type { WaitingPrompt } from "@mako/host/conversations/move-messages"
import { CloudMoves, MovePlanSchema, devicesMovesRefusal, namedUuid, type CloudMovesOptions } from "@mako/host/conversations/cloud-moves"
import { PlacedCheckouts, projectMembers } from "@mako/host/conversations/placed-checkouts"
import { folderSource } from "@mako/host/conversations/folder-source"
import { deviceCallArgs } from "@mako/host/conversations/place-link"
import { DeviceArrivals, mapFolder, DeviceHandOverInputSchema, DeviceMoveRefuseInputSchema } from "@mako/host/conversations/device-moves"
import { moveRecords, RecordSync, MOVE_RECORD_BASE, type ReceivedRecords } from "@mako/sessions/record-sync"
import { RecordStore } from "@mako/sessions/record-store"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { CloudRecoveryError, RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { MoveFiles, sendMoveFiles } from "@mako/host/control/move-transfer"
import { MoveReadyInputSchema, type MoveArrivalDeps } from "@mako/host/conversations/move-arrival"
import type { JsonValue } from "@mako/host/contracts/json"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import type { ThreadMoveStep } from "@mako/host/contracts/cloud-threads"
import { MoveIdSchema, type MoveId } from "@mako/host/contracts/thread-execution"
import { checkProjectSlots } from "@mako/host/conversations/device-project"
import { CHECKOUT_GRANTS, CheckoutBorrowing, LOCAL_ACCOUNT } from "@mako/host/workspaces/checkout-borrowing"
import { recipePath, readProjectRecipe, RECIPE_PATH } from "@mako/host/workspaces/thread-recipe"
import { PROJECT_CHECKOUT_FILE, projectCheckoutText, worktreeCheckout } from "@mako/host/contracts/thread-worktrees"
import { PlaceReachInputSchema } from "@mako/host/contracts/device-move-check"
import { ThreadParentSchema } from "@mako/host/contracts/agents"
import { ThreadStore } from "@mako/host/threads/store"
import { DatabaseSync } from "node:sqlite"

/**
 * A Thread moving between two of the person's devices (docs/device-network.md), each end real: two Thread stores, two
 * checkouts of one remote, the owner's `CloudMoves` and the destination's `DeviceArrivals`, with the account as a
 * stand-in that keeps checkpoints in the owner's originals and carries each host call to the other device as the
 * gateway does (its arguments read by the generated wire schemas). One move, the cloud's steps: the destination gets
 * ready (clones the repository, makes the Thread's worktree), the owner releases, hands it over, the destination
 * applies the checkpoint, claims it in its own store and starts it; the owner confirms and follows it as the
 * destination's. Then back the other way into the worktree it left, a refusal that leaves the Thread where it was,
 * every refusal before the release that names its fix, what the owner weighs before anything moves
 * (`CloudMoves.check`), and a Thread of a project folder of several repositories there and back.
 */
// Its real path: a device names a checkout by the folder Git reports, and macOS's temporary folder is behind a link.
const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-device-moves-")))
// The unavailable second origin must stay offline even if the person has GitHub access.
process.env.GIT_ALLOW_PROTOCOL = "file"
const git = new Git()
const recipes = join(root, "recipes")
mkdirSync(recipes)
const sh = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim()
let clock = 1_000
const now = () => clock++

/** The account's originals as the two devices reach them: checkpoints by hash, under the device that wrote them. */
const bundles = new Map<string, Buffer>()
const server = createServer((request, response) => {
  if (request.url?.endsWith("/sessions")) return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ sessions: [] }))
  const body = bundles.get(request.url ?? "")
  return void (body ? response.writeHead(200).end(body) : response.writeHead(404).end())
})
await new Promise<void>((resolve) => server.listen(Number(process.env.MAKO_THREAD_PORT ?? 0), "127.0.0.1", resolve))
const { port } = z.object({ port: z.number() }).parse(server.address())
const originals = (device: string) => `http://127.0.0.1:${port}/v1/devices/${device}/originals`

/** One of the person's devices: its store, the conversations it runs, what its host was asked, and both move ends. */
type Device = {
  id: string
  name: string
  store: ThreadStore
  arrivals: DeviceArrivals
  handed?: z.infer<typeof DeviceHandOverInputSchema>
  readHead?: (path: string) => Promise<void>
  dropSecond?: boolean
  beforeGit?: (cwd: string, args: readonly string[]) => void
  beforeRefuse?: () => void
  failOpen?: boolean
  unavailableModel?: string
  defaultSignedOut?: boolean
  onReceive?: () => void
  failAttach?: boolean
  borrowing: CheckoutBorrowing
  withdrawn?: boolean
  duplicateReady?: boolean
  afterClaim?: () => void
  beforePlace?: () => void
  onArrived?: () => void
  restart: () => DeviceArrivals
  /** Each call its host took from another device, by channel. */
  took: string[]
  /** What the hand-over ran here after the arrival, through this host's own methods. */
  invoked: Array<{ channel: string; args: unknown[] }>
  /** Each session opened here as a move arrived. */
  opened: string[]
  /** Conversations a move took away and this device follows as another's. */
  followed: string[]
  /** Set to make the next arrival fail here before its claim: its records can't be read. */
  failArrival?: string
  acceptsFins?: boolean
  /** The account it's signed in to, which owns a Thread that arrives having been that account's. */
  owner?: string
  oldReceiver?: boolean
  revoked?: boolean
  free?: RecordStore
  account?: string
  dropReceipt?: boolean
  interrupt?: "before" | "accepted" | "unconfirmed"
  dropPiece?: boolean
  revokeOnWrite?: boolean
  space?: number
  transferred?: number
  staleParent?: string
  staging?: boolean
  peak?: number
  offline?: boolean
  oversize?: boolean
  failStage?: string
  failNative?: string
  holdClaim?: PromiseWithResolvers<void>
  loseConfirm?: string
  pauses?: string[]
  waiting?: WaitingPrompt
  assets: LiveAssets
  received?: string
  /**
   * The newest Codex that wrote what arrives here, when this device's own build is older and outside the span its Mako
   * measured: the records arrive kept, not written into Codex's store (`receiveRecords`' `keepOutdated`).
   */
  newerWriter?: string
  installed: Set<string>
  /** Harnesses installed here and not signed in. */
  signedOut: Set<string>
  /** The version of device moves it says: none for a Mako from before them. */
  moves?: number
  /** Each conversation's session here as a move asks for it. */
  sessions: Map<string, { harness: string; nativeId: string; nativePath: string; cwd: string; currentMode: string | null; title?: string; account?: string; settings?: import("@mako/sessions/settings").SessionSettings }>
  /** This device's one checkout finder, which a Thread started here and a Thread moved here both ask. */
  checkouts: PlacedCheckouts
  sign?: NonNullable<CloudMovesOptions["devices"]>["sign"]
  /** Run as the device takes `mako:move-ready`, before it gets ready. */
  onReady?: (input: z.infer<typeof MoveReadyInputSchema>) => void
  afterReady?: () => void
  afterStage?: () => void
}

const remote = join(root, "remote.git")
sh(root, "init", "--bare", "--quiet", remote)
const seed = join(root, "seed")
sh(root, "clone", "--quiet", remote, seed)
writeFileSync(join(seed, "a.txt"), "one\n")
sh(seed, "add", ".")
sh(seed, "commit", "--quiet", "-m", "base")
sh(remote, "fetch", "--quiet", seed, "main:main")
const repository = { url: "https://github.com/octocat/Hello-World" }
// A second repository, beside the first in a project folder of several.
const remoteWeb = join(root, "web.git")
sh(root, "init", "--bare", "--quiet", remoteWeb)
const seedWeb = join(root, "seed-web")
sh(root, "clone", "--quiet", remoteWeb, seedWeb)
writeFileSync(join(seedWeb, "page.html"), "<p>one</p>\n")
sh(seedWeb, "add", ".")
sh(seedWeb, "commit", "--quiet", "-m", "base")
sh(remoteWeb, "fetch", "--quiet", seedWeb, "main:main")
const repositoryWeb = { url: "https://github.com/octocat/Spoon-Knife" }
/** A repository's GitHub URL as this test's remote folder; one it doesn't know reads as an unreachable remote. */
const localRemote = (url: string) => (url === repository.url ? remote : url === repositoryWeb.url ? remoteWeb : join(root, "nowhere.git"))

const devices = new Map<string, Device>()
const device = (name: string, oneConversation = false): Device => {
  const id = randomUUID()
  const store = new class extends ThreadStore {
    override claim(...args: Parameters<ThreadStore["claim"]>) {
      const answer = super.claim(...args)
      made.afterClaim?.()
      return answer
    }
    override refuse(...args: Parameters<ThreadStore["refuse"]>) {
      made.beforeRefuse?.()
      return super.refuse(...args)
    }
    override attachWorktree(...args: Parameters<ThreadStore["attachWorktree"]>): void {
      super.attachWorktree(...args)
      if (made.failAttach) throw new Error("Interrupted after writing checkout rows")
    }
  }(join(root, `${name}.sqlite`), { now, oneConversation, realPath: (path) => path })
  const made: Omit<Device, "arrivals" | "restart"> = {
    borrowing: CheckoutBorrowing.inMemory(git),
    id, name, store, assets: new LiveAssets(join(root, name, "assets")), took: [], invoked: [], opened: [], followed: [], installed: new Set(["codex"]), signedOut: new Set(), moves: 2, sessions: new Map(),
    checkouts: new PlacedCheckouts({ git, projects: join(root, name, "projects"), known: () => [] }),
  }
  const restart = () => new DeviceArrivals({
    folder: join(root, name, "moves", "devices"),
    departures: join(root, name, "cloud", "moves"),
    repositoryOf: async (path) => {
      const origin = sh(path, "remote", "get-url", "origin")
      if (origin === repository.url || origin === repositoryWeb.url) return origin
      if (origin === remoteWeb) return repositoryWeb.url
      if (origin === remote) return repository.url
      throw new Error("Unknown repository")
    },
    finAccess: { load: async () => {}, allowed: () => made.acceptsFins !== false },
    owner: () => made.owner,
    git: new class extends Git {
      override async output(cwd: string, args: readonly string[], background = false) {
        if (args.join(" ") === "rev-parse HEAD") await made.readHead?.(cwd)
        return super.output(cwd, args, background)
      }
    }(),
    threads: () => store,
    files: {
      recordsRoot: join(root, name, "records"),
      capacity: async () => made.oversize ? { free: 1024 ** 3, block: 4096 } : ({ free: 128 * 1024 ** 2, quotaRemaining: 64 * 1024 ** 2 + (made.space ?? 1024 ** 2), block: 4096 }),
      account: () => ({ deviceId: async () => id, gateway: () => new URL("https://gateway.test"), accountId: () => made.account ?? "acct" }),
      authorize: async (from, thread, digest, proof) => {
        if (!proof) return
        const auth = proof.auth!
        assert.deepEqual(auth.cert.issuer, { kind: "device", device: from, key: auth.cert.issuer.key })
        assert.equal(auth.req.device, id)
        assert.equal(auth.req.thread, thread)
        assert.equal(auth.req.digest, digest)
        assert.equal(auth.req.action, "mako:move-bytes")
        return auth.grant
      },
      explicit: (remotes, allowed) => made.checkouts.explicit(remotes, allowed),
      allowed: async () => !made.revoked,
    },
    arrival: async ({ from, folder, take, local }): Promise<MoveArrivalDeps> => ({
      git: new class extends Git {
        override run(options: Parameters<Git["run"]>[0]) {
          made.beforeGit?.(options.cwd, options.args)
          return super.run(options)
        }
      }(),
      records: () => local?.link ?? ({ id: originals(from), base: originals(from), authorization: "Bearer test" }),
      workspace: () => folder,
      workspaceProblem: () => undefined,
      workspaceSettled: async () => ({ path: folder }),
      warm: async (_harness, _folder, tuning) => {
        if (made.unavailableModel && tuning?.model === made.unavailableModel) throw new Error("Choose another model")
      },
      receive: async (link, sessions) => {
        made.onReceive?.()
        if (made.free) {
          await made.holdClaim?.promise
          assert.equal(link.base, MOVE_RECORD_BASE)
          const remote = moveRecords(join(root, name, "records"), link)
          for (const { harness, nativeId, holdings } of sessions) {
            await new RecordSync(made.free, remote, { stream: true }).pull(harness, nativeId, { remoteOwns: true })
            const held = made.free.holdings(harness, nativeId)
            assert.ok(holdings && Object.entries(holdings).every(([key, head]) => (held[key] ?? -1) >= head))
            await made.free.restore({ harness, nativeId, home: join(root, name, "native") })
          }
        }
        if (made.failNative && sessions.some((session) => session.nativeId === made.failNative)) throw new Error("Could not restore this Fin")
        if (made.failArrival) throw new Error(made.failArrival)
        const pulled = { versions: 1, held: 0, chunks: 1, bytes: 1, requests: 1, ms: 1 }
        const wrote = made.newerWriter
        return sessions.map((session): ReceivedRecords => wrote
          ? { harness: session.harness, nativeId: session.nativeId, pulled, restored: { kind: "outdated", wrote: { version: wrote, source: "record" }, installed: "0.159.3" }, kept: join(root, name, "kept", session.nativeId) }
          : { harness: session.harness, nativeId: session.nativeId, pulled, restored: { kind: "restored", path: join(root, name, session.harness, session.nativeId), files: 1, rows: 0, ms: 1 } })
      },
      stage: async (link, sessions) => {
        const store = made.free
        if (!store) return []
        if (sessions.some(session => session.nativeId === made.failStage)) throw new Error("Fin staging failed")
        assert.equal(link.base, MOVE_RECORD_BASE)
        const sync = new RecordSync(store, moveRecords(join(root, name, "records"), link), { stream: true })
        return Promise.all(sessions.map(async ({ harness, nativeId }) => ({ harness, nativeId, ...await sync.pull(harness, nativeId, { remoteOwns: true }) })))
      },
      installed: () => null,
      open: async (session) => {
        made.opened.push(`${session.harness} ${session.nativeId} in ${session.folder}${session.transcript ? ", from Mako's transcript" : ""}`)
        if (made.failOpen) throw new Error("The harness could not start")
        made.sessions.set(session.conversationId, { harness: session.harness, nativeId: session.nativeId, nativePath: session.path, cwd: session.folder, currentMode: null, settings: session.tuning, account: session.account })
      },
      take,
      carryTree: (tree) => tree.fins.map((raw) => store.keepEdge(ThreadParentSchema.parse(raw))).length,
      signedIn: () => undefined,
      label: (harness) => (harness === "codex" ? "Codex" : harness),
      place: `on ${name}`,
      scratch: join(root, name, "scratch"),
    }),
    // The account's repositories are this test's remotes, cloned from their folders.
    checkout: (url, access, peer) => made.checkouts.find(localRemote(url), access, peer),
    projectFiles: async project => {
      const files = await made.borrowing.forArrival(project, recipes, { waiting: async () => made.withdrawn ? { project } : undefined })
      return {
        ...files,
        place: async (thread, here) => {
          made.beforePlace?.()
          await files.place(thread, here)
        },
      }
    },
    projectCheckout: (project, members, access, peer) => made.checkouts.findProject(project, access ? members : members.map((member) => ({ path: member.path, remote: localRemote(member.remote) })), access, peer),
    arrivalFolder: (_repoRoot, folder) => {
      const path = join(root, name, "worktrees", folder)
      return existsSync(path) ? path + "-" + randomUUID() : path
    },
    harness: async (harness) => ({ label: harness === "codex" ? "Codex" : harness, installed: made.installed.has(harness), ready: made.installed.has(harness) && !made.signedOut.has(harness), defaultReady: !made.defaultSignedOut, resumesElsewhere: true }),
    defaultReady: async () => !made.defaultSignedOut,
    received: (_conversation, request) => made.received === request,
    invoke: async (channel, args, client) => {
      made.invoked.push({ channel, args })
      if (channel !== "mako:live-prompt") return
      const [, key, , files] = hostCallSchema(channel).parse(args)
      assert.equal(client, "gateway:desktop:sender")
      assert.ok(files?.[0]?.upload)
      await withHostClient(client, async () => {
        await made.assets.hold(key, files)
        const [saved] = made.assets.retainPrompt(files, key)
        assert.deepEqual(readFileSync(saved!.path!), Buffer.alloc(600_000, 42))
        made.received = key
      })
      throw new Error("Lost answer after admission")
    },
    arrived: async () => made.onArrived?.(),
    name: async () => name,
    now,
  })
  const whole = Object.assign(made, { arrivals: restart(), restart })
  devices.set(id, whole)
  return whole
}

/** What a device's host answers, as the wire carries it. */
const AnswerSchema = z.json()
const FilePlan = z.object({ action: z.literal("xfer-plan"), scratch: z.object({ items: z.array(z.json()) }).loose() })
const FileCommand = z.record(z.string(), z.json())
const StagePayload = z.object({ action: z.literal("xfer-stage"), data: z.array(z.string()) })

/**
 * The account between devices: a host call to another device, its arguments read as the sending host reads them before
 * they go (`deviceCallArgs`), then as that host's wire reads them.
 */
const call = async (to: string, channel: string, args: readonly unknown[]): Promise<JsonValue> => {
  const target = devices.get(to)
  if (!target) throw new Error("That device isn't connected.")
  target.took.push(channel)
  if (target.offline && channel === "mako:move-refuse") throw new RuntimeDisconnectedError(false)
  const sent = deviceCallArgs(args)
  if (channel === "mako:move-ready") {
    const input = MoveReadyInputSchema.parse(hostCallSchema(channel).parse(sent)[0])
    target.onReady?.(input)
    if (input.from?.following && target.staleParent === input.from.thread) input.from.following.groupMove = randomUUID()
    const first = target.arrivals.ready(input)
    if (target.duplicateReady) {
      const [one, two] = await Promise.all([first, target.arrivals.ready(input)])
      assert.deepEqual(one, two)
    }
    const answer = await first
    target.afterReady?.()
    if (target.oldReceiver) delete answer.following
    return AnswerSchema.parse(JSON.parse(JSON.stringify(answer)))
  }
  if (channel === "mako:move-bytes") {
    const input = hostCallSchema(channel).parse(sent)[0]
    if (target.oversize) {
      // Six declared 96 MiB bundles exceed the move's allowance even with plenty of free space.
      const plan = FilePlan.parse(input.command)
      plan.scratch.items = Array.from({ length: 6 }, (_, i) => ({ path: "required/" + String(i).repeat(64) + ".bundle", size: 96 * 1024 ** 2, version: "0".repeat(64), kind: "file" }))
      input.command = { action: plan.action, dest: "required", scratch: AnswerSchema.parse(plan.scratch) }
    }
    const value = await target.arrivals.bytes(input)
    target.peak = Math.max(target.peak ?? 0, target.arrivals.receiving)
    const payload = StagePayload.safeParse(input.command).data
    if (payload) {
      target.transferred = (target.transferred ?? 0) + payload.data.reduce((n, part) => n + Buffer.byteLength(part, "base64"), 0)
      if (target.revokeOnWrite) target.revoked = true
      if (target.dropPiece) {
        delete target.dropPiece
        throw new RuntimeDisconnectedError(true)
      }
    }
    return value
  }
  if (channel === "mako:move-stage") {
    assert.ok(!target.staging, "worktrees of the same repository share the arrival refs")
    target.staging = true
    try {
      const answer = await target.arrivals.stage(hostCallSchema(channel).parse(sent)[0])
      target.afterStage?.()
      return AnswerSchema.parse(answer)
    } finally {
      target.staging = false
    }
  }
  if (channel === "mako:prompt-upload") {
    const [command] = hostCallSchema(channel).parse(sent)
    return withHostClient("gateway:desktop:sender", async () => AnswerSchema.parse(await target.assets.upload(command)))
  }
  if (channel === "mako:move-hand-over") {
    target.handed = DeviceHandOverInputSchema.parse(hostCallSchema(channel).parse(sent)[0])
    const input = target.handed
    if (target.interrupt) {
      if (target.interrupt === "accepted") await target.arrivals.handOver(input)
      if (target.interrupt === "unconfirmed") throw new RuntimeDisconnectedError(true)
      // Stop the sender at its durable dispatch intent. No answer or cleanup can get through.
      target.offline = true
      throw new RuntimeDisconnectedError(false)
    }
    const state = await (target.free ? target.arrivals.handOver(input) : withHostClient("gateway:desktop:sender", () => target.arrivals.handOver(input)))
    if (target.holdClaim) {
      const { move, from } = target.handed
      try {
        await assert.rejects(target.arrivals.refuse({ move, from, reason: "late cleanup" }), /confirm the handoff/)
        assert.ok(temporary(target).bytes > 0)
      } finally {
        target.holdClaim.resolve()
        delete target.holdClaim
      }
    }
    if (target.dropReceipt) {
      delete target.dropReceipt
      assert.equal((await target.arrivals.answer({ move: state.move, waitMs: 5000 }))?.kind, "claimed")
      throw new RuntimeDisconnectedError(true)
    }
    return AnswerSchema.parse(state)
  }
  if (target.interrupt && channel === "mako:move-answer") {
    const input = hostCallSchema(channel).parse(sent)[0]
    // Fail deterministically if the sender long-polls a staged receiver with no operation to resume.
    if (input.waitMs && !target.holdClaim && !target.store.arrivalAnswer(MoveIdSchema.parse(input.move))) throw new CloudRecoveryError(true)
  }
  if (target.interrupt && channel === "mako:move-refuse") {
    try {
      const answer = await target.arrivals.refuse(DeviceMoveRefuseInputSchema.parse(hostCallSchema(channel).parse(sent)[0]))
      if (target.interrupt === "before") throw new RuntimeDisconnectedError(true)
      return AnswerSchema.parse(answer)
    } finally {
      target.holdClaim?.resolve()
    }
  }
  const answer = channel === "mako:agents-capabilities" ? { orchestration: { version: 1 }, slots: { used: 0, of: 4 }, harnesses: [...target.installed], ...target.moves && { moves: target.moves } }
    : channel === "mako:place-harnesses" ? { harnesses: ["codex", "claude"].map((harness) => ({ harness, installed: target.installed.has(harness), installable: !target.installed.has(harness), installing: false, ready: target.installed.has(harness) && !target.signedOut.has(harness), models: [], accounts: [
      { name: "work", label: "Work", active: true },
      { name: "default", label: "Default", active: false, ...target.defaultSignedOut && { signedOut: true } },
    ] })) }
    : channel === "mako:place-reach" ? await target.checkouts.reach(localRemote(PlaceReachInputSchema.parse(hostCallSchema(channel).parse(sent)[0]).remote))
    : channel === "mako:move-answer" ? await target.arrivals.answer(hostCallSchema(channel).parse(sent)[0])
    : channel === "mako:move-refuse" ? await target.arrivals.refuse(DeviceMoveRefuseInputSchema.parse(hostCallSchema(channel).parse(sent)[0]))
    : undefined
  return AnswerSchema.parse(JSON.parse(JSON.stringify(answer ?? null)))
}

/** `from`'s side of a move: its own `CloudMoves`, with the account's originals and the other device's host. */
const mover = (from: Device, checkout: (conversation: string) => string | { path: string; project?: string; worktrees: Array<{ path: string }> } | undefined, steps: ThreadMoveStep[] = [], hooks: Partial<CloudMovesOptions> = {}): CloudMoves => {
  let sentCheckpoints = 0
  const account: ReturnType<CloudMovesOptions["account"]> = {
    token: async () => "token",
    gateway: () => new URL("https://gateway.test"),
    id: async () => "acct",
    accountId: () => "acct",
    session: () => { throw new Error("no session in this test") },
    deviceId: async () => from.id,
    createThread: async () => { throw new Error("a move to a device makes no cloud Thread") },
    askBases: async () => undefined,
    sendCheckpoint: async () => { throw new Error("a move to a device sends nothing to a cloud Thread") },
    sendDeviceCheckpoint: async (checkpoint: { sha256: string }, file: string) => {
      if (from.free) assert.fail("Free moves cannot write checkpoints to the archive")
      const key = `/v1/devices/${from.id}/originals/checkpoints/${checkpoint.sha256}`
      const sent = !bundles.has(key)
      if (from.dropSecond && ++sentCheckpoints === 2) bundles.delete(key)
      else bundles.set(key, readFileSync(file))
      return { sent }
    },
    handOverMove: async () => { throw new Error("the cloud carries no move to a device") },
    refuseMove: async () => { throw new Error("the cloud keeps no answer of a move to a device") },
    moveAnswer: async () => { throw new Error("the cloud keeps no answer of a move to a device") },
    threadRecords: async () => { throw new Error("a move to a device sends no records to a cloud Thread") },
    deviceRecords: async (id: string) => ({ id, base: `https://gateway.test/v1/devices/${id}/records`, authorization: "Bearer token" }),
    deviceOriginals: async (id: string) => from.free ? assert.fail("Free moves cannot use originals") : ({ id: originals(id), base: originals(id), authorization: "Bearer token" }),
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
  return new CloudMoves({
    carried: async () => { throw new Error("Device moves never copy project files to the cloud") },
    folder: join(root, from.name, "cloud", "moves"),
    git,
    account: () => account,
    threads: () => from.store,
    moves: {
      settledBlockers: async () => [],
      begin: (input) => from.store.beginMove(input),
      cancel: (input) => from.store.cancelMove(input),
      release: async (input) => {
        return from.store.release(input)
      },
      confirm: (input) => {
        if (from.loseConfirm && input.receipt.sessions.some(({ id }) => id === from.loseConfirm)) {
          delete from.loseConfirm
          throw new Error("Stopped after the destination claimed the Fin")
        }
        from.store.confirm(input)
      },
      reclaim: (input) => from.store.reclaim(input),
    },
    session: (id) => from.sessions.get(id),
    checkout: (id) => {
      const path = checkout(id)
      return path === undefined || path instanceof Object ? path : { path, worktrees: [{ path }] }
    },
    // The web repository's worktrees are named for it; every other folder is the first repository's.
    repositoryOf: async (folder) => (folder.endsWith("/web") ? repositoryWeb : repository),
    sendRecords: async (link, paths) => {
      const writer = from.free
      if (!writer) return paths.map(() => ({ harness: "codex", nativeId: "n-1", versions: 1, held: 0, chunks: 1, bytes: 10, requests: 1, ms: 1, holdings: { "codex:sessions/n-1.jsonl": 1 } }))
      assert.equal(link.base, MOVE_RECORD_BASE)
      const sync = new RecordSync(writer, moveRecords(join(root, from.name, "records"), link))
      const sent = []
      for (const path of paths) {
        const session = [...from.sessions.values()].find(each => each.nativePath === path)
        assert.ok(session)
        const { harness, nativeId } = session
        sent.push({ harness, nativeId, ...await sync.push(harness, nativeId), holdings: writer.holdings(harness, nativeId) })
      }
      return sent
    },
    cloud: {
      adopt: async () => { throw new Error("a move to a device follows nothing in the cloud") },
      callThread: async () => { throw new Error("a move to a device calls no cloud Thread") },
    },
    devices: {
      recordsRoot: join(root, from.name, "records"),
      sign: from.sign,
      call: (target, channel, args) => withHostClient("gateway:desktop:" + from.id, () => call(target.id, channel, args)),
      adopt: async (conversation) => void from.followed.push(`${conversation.conversationId} on ${devices.get(conversation.device)?.name}`),
    },
    live: {
      pinnedAccount: (id) => from.sessions.get(id)?.account,
      handOff: async (conversation) => {
        if (!from.pauses) return undefined
        from.pauses.push(conversation)
        return { requestId: randomUUID(), stopped: [] }
      },
      continueTurn: () => undefined,
      waitingPrompts: () => from.waiting ? [from.waiting] : [],
      carried: () => undefined,
    },
    remembered: () => ({ modeId: "access:full" }),
    harnessCloud: { of: () => ({ kind: "available", via: "test", verified: "test" }), label: (harness) => (harness === "codex" ? "Codex" : harness === "claude" ? "Claude Code" : harness), order: () => ["codex", "claude"] },
    step: (_conversation, _move, step) => steps.push(step),
    newCloudThread: () => "t-unused0000000000",
    ...hooks,
  })
}

const move = (): MoveId => MoveIdSchema.parse(randomUUID())

/** Stop the destination's last Git read while the owner asks for its answer and repeats the hand-over. */
async function heldCheckout<T>(target: Device, id: MoveId, path: string, run: () => Promise<T>): Promise<T> {
  const reading = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const starts = target.invoked.length
  const opens = target.opened.length
  target.readHead = async (cwd) => {
    if (cwd !== path) return
    reading.resolve()
    await release.promise
  }
  const moving = run()
  try {
    await Promise.race([reading.promise, moving.then(() => assert.fail("The move finished before reading the checkout"))])
    assert.equal(await target.arrivals.answer({ move: id }), null, "no early claim while a repository is missing")
    assert.ok(target.handed && target.handed.move === id)
    const status = await target.arrivals.handOver(target.handed)
    assert.equal(status.phase, "arriving")
    assert.equal(status.step, 0)
    assert.equal(target.opened.length, opens)
    assert.equal(target.invoked.length, starts)
  } finally {
    release.resolve()
    target.readHead = undefined
    await moving
  }
  return moving
}

function temporary(device: Device) {
  const path = join(root, device.name, "records", "moving")
  if (!existsSync(path)) return { stores: 0, bytes: 0 }
  let bytes = 0
  for (const entry of readdirSync(path, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) bytes += statSync(join(entry.parentPath, entry.name)).size
  return { stores: readdirSync(path).length, bytes }
}

function nativeStores(source: Device, destination: Device) {
  destination.moves = 3
  const stores = new NativeStores(false)
  const writer = new RecordStore(join(root, source.name, "records"), stores)
  source.free = writer
  destination.free = new RecordStore(join(root, destination.name, "records"), stores)
  const home = join(root, source.name, "native")
  mkdirSync(home, { recursive: true })
  return { writer, home }
}

/** The accounts a group move's launches were for, as account keys are written (origin and account). */
const OWNER = JSON.stringify(["https://example.com", "account"])
const OTHER = JSON.stringify(["https://example.com", "other"])

async function groupMove(scenario: "all" | "partial" | "lost" | "subset" | "large") {
  const source = device(`from-${scenario}`)
  const destination = device(`to-${scenario}`)
  const native = scenario === "large" || scenario === "lost" ? nativeStores(source, destination) : undefined
  const start = (name: string) => {
    const conversation = randomUUID()
    const nativeId = `n-${name}`
    const path = native ? join(native.home, nativeId + ".jsonl") : `/codex/${nativeId}.jsonl`
    const placed = source.store.registerJournal({ conversationId: conversation, createdAt: now(), harness: "codex", bindings: [{ provider: "codex", nativeId, path }] }, source.store.person())
    const cwd = join(root, source.name, "worktrees", name)
    sh(root, "clone", "--quiet", remote, cwd)
    sh(cwd, "checkout", "--quiet", "-b", `mako/${name}`)
    writeFileSync(join(cwd, "a.txt"), name)
    source.sessions.set(conversation, { harness: "codex", nativeId, nativePath: path, cwd, currentMode: "access:full" })
    return { ...placed, name, conversation }
  }
  const parent = start("parent")
  const names = scenario === "large" ? Array.from({ length: 8 }, (_, i) => "fin-" + i) : scenario === "partial" ? ["one", "two", "three", "four"] : ["one", "two", "three"]
  const fins = names.map((name) => {
    const fin = start(name)
    const op = `start:${parent.session}:${name}`
    source.store.keepEdge({ parent: parent.thread, parentSession: parent.session, child: fin.thread, op, name, role: "worker", origin: "started", asked: { brief: { objective: name } }, createdAt: now(), startedBy: { kind: "agent", session: parent.session } })
    return { ...fin, child: fin.thread, op }
  })
  if (scenario === "partial" || scenario === "subset") {
    // The account each was launched for here (`startFin`): the Apex and its first two Fins this account's, the third
    // another's, the fourth none's.
    const launched = new DatabaseSync(source.store.path)
    for (const [item, owner] of [[parent, OWNER], [fins[0]!, OWNER], [fins[1]!, OWNER], [fins[2]!, OTHER]] as const)
      launched.prepare("INSERT INTO journal_accounts VALUES (?, ?, ?, ?)").run(item.conversation, item.session, item.thread, owner)
    launched.close()
    // Signed in to the Apex's account where it goes, or to another.
    destination.owner = scenario === "partial" ? OWNER : OTHER
  }
  if (scenario === "all") destination.owner = OWNER
  if (native) {
    const { writer, home } = native
    for (const { harness, nativeId, nativePath } of source.sessions.values()) {
      writeFileSync(nativePath, JSON.stringify({ message: nativeId }) + "\n")
      await writer.capture({ harness, nativeId, home, records: { roots: [{ name: "test", path: home }], files: [nativePath], databases: [] } })
    }
  }
  const to = { device: destination.id, name: destination.name, withFins: fins.map((fin) => fin.thread) }
  source.pauses = []
  let refused = ""
  // The account and active providers are exercised in test-fins-device-notices. Here use the same acknowledged
  // routes with the real checkpoint, device dispatcher, handover journal and both stores.
  const hooks: Partial<CloudMovesOptions> = {
    movableFins: () => fins,
    checkMovingFins: (_parent, selected, target, following) => {
      assert.equal(target, destination.id)
      if (selected.some(({ child }) => child === refused)) throw new Error("A Fin has a pending approval")
      assert.equal(source.store.execution(parent.session)?.state === "elsewhere", following)
    },
    tree: (thread, planning) => thread === parent.thread ? { fins: planning ? [] : fins.map(() => ({ state: { kind: "working" } })) } : { apex: {} },
    prepareTree: async () => () => fins.map(({ child, op }) => ({ child, op, remote: { account: true, device: destination.id, access: "ask", source: { account: "fixture", device: source.id, name: source.name } } })),
    carriesTree: () => true,
    carriedTree: (thread) => {
      if (thread !== parent.thread || !source.store.edges().children(thread)[0]?.remote) return undefined
      return { fins: source.store.edges().children(thread).map(({ remote: _remote, ...edge }) => ({ ...edge, placed: { recorded: true, routed: true, working: true, target: { kind: "device", device: source.id, name: source.name } } })) }
    },
  }
  const moving = () => mover(source, (id) => source.sessions.get(id)?.cwd, [], hooks)
  if (scenario === "all") {
    const stale = await moving().move(parent.conversation, move(), { why: "asked" }, { to: { ...to, withFins: [fins[0]!.thread, randomUUID()] } })
    assert.ok(stale.kind === "kept-here" && /selection/.test(stale.reason))
    assert.equal(destination.took.includes("mako:move-ready"), false, "a stale selection never moves a smaller group")
    refused = fins[2]!.thread
    const denied = await moving().move(parent.conversation, move(), { why: "asked" }, { to })
    assert.equal(denied.kind, "kept-here")
    assert.deepEqual(source.pauses, [], "one ineligible member prevents every pause")
    assert.ok([parent, ...fins].every(({ session }) => source.store.execution(session)?.state === "here"))
    refused = ""
    destination.acceptsFins = false
    const deniedThere = await moving().move(parent.conversation, move(), { why: "asked" }, { to })
    assert.equal(deniedThere.kind, "kept-here")
    assert.deepEqual(source.pauses, [], "the receiving device can refuse before any turns pause")
    destination.acceptsFins = true
    destination.oldReceiver = true
    const old = await moving().move(parent.conversation, move(), { why: "asked" }, { to })
    assert.ok(old.kind === "kept-here" && /Update Mako/.test(old.reason))
    assert.deepEqual(source.pauses, [], "a receiver without the acknowledgement cannot take a group")
    delete destination.oldReceiver
    const work = source.sessions.get(fins[1]!.conversation)!
    work.currentMode = "access:ask"
    const restricted = await moving().move(parent.conversation, move(), { why: "asked" }, { to })
    assert.ok(restricted.kind === "kept-here" && /permissions/.test(restricted.reason), JSON.stringify(restricted))
    assert.deepEqual(source.pauses, [], "a restricted Fin keeps the whole group here")
    work.currentMode = "access:full"
    for (const change of ["permissions", "tuning"]) {
      const options = { effort: "high" }
      work.settings = { model: "running", options }
      destination.onReady = ({ from }) => {
        // The parent's ready call comes before any Fin has a plan to invalidate.
        if (!from?.following) return
        if (change === "permissions") work.currentMode = "access:ask"
        else options.effort = "low"
      }
      const changed = await moving().move(parent.conversation, move(), { why: "asked" }, { to })
      assert.ok(changed.kind === "kept-here" && changed.reason.includes(change), JSON.stringify(changed))
      assert.deepEqual(source.pauses, [], "a change during staging keeps every turn running")
      work.currentMode = "access:full"
    }
    delete destination.onReady
  }
  if (scenario === "large") {
    destination.oversize = true
    const over = await moving().move(parent.conversation, move(), { why: "asked" }, { to })
    assert.ok(over.kind === "kept-here" && /512 MiB across 32768 files/.test(over.reason), JSON.stringify(over))
    assert.equal(destination.transferred, undefined)
    delete destination.oversize
    destination.failStage = "n-fin-3"
    destination.offline = true
    const failed = await moving().move(parent.conversation, move(), { why: "asked" }, { to })
    assert.ok(failed.kind === "kept-here" && /Fin staging failed/.test(failed.reason), JSON.stringify(failed))
    assert.deepEqual(source.pauses, [])
    assert.ok([parent, ...fins].every(({ session }) => source.store.execution(session)?.state === "here"))
    assert.deepEqual(temporary(source), { stores: 0, bytes: 0 })
    const stranded = temporary(destination)
    const cached = destination.arrivals.receiving
    assert.equal(cached, 0, "the staging queue holds no transfer slots")
    assert.ok(stranded.stores > 1 && stranded.bytes > 0)
    delete destination.failStage
    delete destination.offline
    destination.arrivals = destination.restart()
    await destination.arrivals.resume()
    await moving().settle()
    assert.deepEqual(temporary(destination), { stores: 0, bytes: 0 })
    assert.equal(destination.took.includes("mako:move-hand-over"), false)
    console.log("Recovered unused group stores after disconnect", { cached, ...stranded, after: destination.arrivals.receiving })
  }
  if (scenario === "partial") destination.failNative = "n-two"
  if (scenario === "lost") {
    // The parent can still be kept here after every selected child staged successfully.
    let staged = 0
    destination.afterStage = () => { if (++staged === fins.length + 1) refused = fins[0]!.thread }
    const kept = await moving().move(parent.conversation, move(), { why: "asked" }, { to })
    assert.ok(kept.kind === "kept-here" && /pending approval/.test(kept.reason), JSON.stringify(kept))
    assert.deepEqual(source.pauses, [])
    assert.equal(destination.arrivals.receiving, 0)
    assert.deepEqual(temporary(source), { stores: 0, bytes: 0 })
    assert.deepEqual(temporary(destination), { stores: 0, bytes: 0 })
    delete destination.afterStage
    refused = ""
    destination.holdClaim = Promise.withResolvers<void>()
    source.loseConfirm = fins[1]!.session
  }
  if (scenario === "subset") {
    to.withFins = [fins[0]!.thread, fins[1]!.thread]
    destination.staleParent = fins[1]!.thread
  }
  const id = move()
  const began = performance.now()
  const result = await moving().move(parent.conversation, id, { why: "asked" }, { to })
  const elapsed = Math.round(performance.now() - began)
  assert.ok(result.kind === "moved", JSON.stringify(result))
  const expected = {
    large: fins.map(() => "destination"),
    all: ["destination", "destination", "destination"],
    partial: ["destination", "source", "destination", "destination"],
    lost: ["destination", "unconfirmed", "source"],
    subset: ["destination", "source"],
  }
  assert.deepEqual(result.fins?.map(({ at }) => at), expected[scenario], JSON.stringify(result))
  if (scenario === "subset") {
    assert.match(result.fins?.[1]?.reason ?? "", /parent or its Fin changed/)
    assert.ok(!source.pauses.includes(fins[2]!.conversation), "the unselected child was never interrupted")
  }
  const before = destination.took.filter(channel => channel === "mako:move-hand-over").length
  if (scenario === "lost") {
    const pending = temporary(source)
    assert.equal(pending.stores, 1, "keep only the Fin whose receipt was lost")
    assert.ok(pending.bytes > 0)
    assert.equal(before, 3, "the last Fin was never handed over")
    console.log("Unconfirmed group member", pending)
  }
  const updates: ThreadMoveStep[] = []
  const again = mover(source, (id) => source.sessions.get(id)?.cwd, updates, hooks)
  await again.settle()
  if (scenario === "lost") assert.ok(updates.some((step) => step.kind === "moved" && step.fins?.[1]?.at === "destination" && step.deviceName === destination.name))
  const repeated = await again.move(parent.conversation, id, { why: "asked" }, { to })
  assert.ok(repeated.kind === "moved")
  assert.deepEqual(repeated.fins?.map(({ at }) => at), scenario === "lost" ? ["destination", "destination", "source"] : result.fins?.map(({ at }) => at))
  const went = [parent, ...fins.filter((_, index) => repeated.fins?.[index]?.at === "destination")]
  assert.equal(new Set(source.pauses).size, source.pauses.length)
  for (const item of [parent, ...fins]) {
    const away = went.includes(item)
    assert.equal(source.store.execution(item.session)?.state, away ? "elsewhere" : "here")
    assert.equal(destination.store.execution(item.session)?.state, away ? "here" : undefined)
    if (item !== parent) {
      const edge = destination.store.edges().of(item.thread)
      assert.equal(edge?.parent, parent.thread)
      assert.equal(!!edge?.placed, !away, "a refused or unstarted Fin keeps its real route")
    }
    if (away) {
      const here = destination.store.worktrees().find((row) => row.thread === item.thread)
      assert.ok(here)
      assert.equal(readFileSync(join(here.path, "a.txt"), "utf8"), item.name)
    }
    if (away && native) {
      const file = "n-" + item.name + ".jsonl"
      assert.deepEqual(readFileSync(join(root, destination.name, "native", file)), readFileSync(join(native.home, file)))
    }
  }
  // The Apex's account went with it: where it arrived signed in to the same account, it's that account's there, as it was
  // here, so it places Fins as it did; a Fin moved with it, the same. One that was another account's, or none's, stays
  // as it was; and where it arrived signed in to another account, or from a device that held it for none, none is.
  const arrivedFor = (account: string, item: { session: string }) => destination.store.publication(account).sessions.has(item.session)
  if (scenario === "partial") {
    assert.equal(arrivedFor(OWNER, parent), true, "an Apex that moved in is its account's where it arrived")
    assert.equal(arrivedFor(OWNER, fins[0]!), true, "and so is a Fin of that account's that came with it")
    assert.equal(arrivedFor(OWNER, fins[2]!) || arrivedFor(OTHER, fins[2]!), false, "one launched for another account isn't owned there")
    assert.equal(arrivedFor(OWNER, fins[3]!), false, "nor one no account owned")
  }
  if (scenario === "subset") assert.equal(arrivedFor(OWNER, parent) || arrivedFor(OTHER, parent), false, "arrived signed in to another account, it's no one's there")
  if (scenario === "all") assert.equal(arrivedFor(OWNER, parent), false, "from a device that held it for no account, it's no one's there")
  if (scenario === "partial") {
    const back = move()
    const actor = destination.store.person()
    destination.store.beginMove({ move: back, actor, thread: parent.thread, target: source.store.self })
    const handoff = destination.store.release({ move: back, actor, operationId: randomUUID() })
    const receipt = source.store.claim({ handoff, actor: source.store.person(), operationId: randomUUID(), adopt: () => {
      for (const fin of [fins[0]!, fins[2]!, fins[3]!]) {
        assert.ok(source.store.edges().of(fin.thread)?.remote, "a returning parent cannot make an absent child local")
        const edge = destination.store.edges().of(fin.thread)!
        source.store.keepReturningFin({ ...edge, placed: { recorded: true, routed: true, target: { kind: "device", device: destination.id, name: destination.name } } })
      }
    } })
    destination.store.confirm({ receipt, actor, operationId: randomUUID() })
    assert.ok(source.store.edges().of(fins[0]!.thread)?.placed?.routed)
    assert.equal(source.store.edges().of(fins[1]!.thread)?.remote, undefined, "the child left here rejoins its parent")
    // The Fins that stayed are placed now, and named under their Apex here by their own launch records: only one
    // launched for the account its Apex is.
    const named = source.store.publication(OWNER).placed
    assert.equal(named?.has(fins[0]!.thread), true, "a Fin that stayed as its Apex came back is named under it")
    assert.equal(named?.has(fins[2]!.thread), false, "one launched for another account isn't")
    assert.equal(source.store.publication(OTHER).placed?.has(fins[2]!.thread), false, "for that account either, whose Apex it isn't")
    assert.equal(named?.has(fins[3]!.thread), false, "nor one no account owns")
  }
  await destination.arrivals.resume()
  if (native) {
    assert.equal(destination.took.filter(channel => channel === "mako:move-hand-over").length, before)
    assert.equal(destination.arrivals.receiving, 0)
    assert.ok(destination.peak && destination.peak <= 3)
    console.log("Temporary group stores", scenario, { peak: destination.peak, receiving: destination.arrivals.receiving, source: temporary(source), destination: temporary(destination) })
    assert.deepEqual(temporary(source), { stores: 0, bytes: 0 })
    assert.deepEqual(temporary(destination), { stores: 0, bytes: 0 })
    await source.free?.close()
    await destination.free?.close()
  }
  devices.delete(source.id)
  source.store.close()
  assert.equal(destination.invoked.filter(({ channel }) => channel === "mako:live-continue-turn").length, went.length)
  assert.equal(destination.opened.length, went.length)
  destination.store.close()
  console.log(`Fin worktrees ${scenario}: ${went.length} native Sessions arrived and continued once (${elapsed} ms)`)
}

const destinationChanges = ["worktree", "index", "branch", "commit", "second", "ignored", "second-ignored", "instructions", "marker", "layout"] as const

function ignoredMemo(folder: string) {
  appendFileSync(sh(folder, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude"), "\nmemo.txt\n")
  writeFileSync(join(folder, "memo.txt"), "existing local ignored")
}

/** Sign the transfer scope and let the destination read only the first repository. */
async function signedMove(sender: Device, receiver: Device) {
  const key = async () => softwareSigner(await newKeyPair())
  const [source, target, runner] = await Promise.all([key(), key(), key()])
  const at = Date.now()
  const scope = { env: "https://gateway.test", account: "acct", at, expires: at + 60_000 }
  const cert = await signRunnerCert({ ...scope, issuer: { kind: "device", device: sender.id, key: source.id }, runner: runner.spki }, source)
  sender.sign = async (device, call) => {
    const grant = await signGrant({ ...scope, id: randomUUID(), device, scope: { kind: "thread", thread: call.thread, label: "Move" }, caps: ["files"] }, target)
    return { auth: await signDeviceCall({ cert, grant, req: { ...call, device, at, nonce: newNonce() } }, runner) }
  }
  const reads: string[] = []
  const desktop = {
    accountId: () => scope.account,
    deviceId: async () => receiver.id,
    desktopGitRead: async (input: { account: string; device: string; remote: string; folder: string; operation: string }) => {
      assert.equal(input.account, scope.account)
      assert.equal(input.device, receiver.id)
      assert.equal(input.operation, "clone")
      reads.push(input.remote)
      if (input.remote !== repository.url) return false
      sh(root, "clone", "-q", remote, input.folder)
      sh(input.folder, "remote", "set-url", "origin", input.remote)
      return true
    },
  }
  receiver.checkouts = new PlacedCheckouts({
    projects: join(root, receiver.name, "projects"), known: () => [], desktop: () => desktop,
    git: new class extends Git {
      override async run(options: Parameters<Git["run"]>[0]) {
        if (options.args[0] === "clone") throw new Error("No local Git access")
        return super.run(options)
      }
    }(),
  })
  return reads
}

const setupCuts = ["claimed", "withdrawn", "revoked", "replaced", "placing", "cleanup", "approved-then-withdrawn"] as const

async function freeMove(change?: typeof destinationChanges[number] | typeof setupCuts[number] | "mixed" | Device["interrupt"]) {
  const sender = device(change ? change + "-source" : "source")
  const receiver = device(change ? change + "-target" : "target")
  const { writer, home } = nativeStores(sender, receiver)
  const nativePath = join(home, "session.jsonl")
  const nativeId = "native"
  const harness = "codex"
  writeFileSync(nativePath, '{"message":"continue here"}\n')
  await writer.capture({ harness, nativeId, home, records: { roots: [{ name: "test", path: home }], files: [nativePath], databases: [] } })
  const cwd = join(root, sender.name, "work")
  const api = join(cwd, "api")
  const web = join(cwd, "web")
  sh(root, "clone", "--quiet", remote, api)
  sh(root, "clone", "--quiet", remoteWeb, web)
  const members = [api, web].map(path => {
    sh(path, "checkout", "--quiet", "-b", "test/free")
    return { path, repoRoot: path, base: sh(path, "rev-parse", "HEAD") }
  })
  writeFileSync(join(api, "a.txt"), "required change")
  writeFileSync(join(web, "page.html"), "second change")
  writeFileSync(join(api, ".env"), "placeholder")
  const target = join(root, receiver.name, "worktrees", "work")
  const arrived = join(target, "api", "a.txt")
  const conversationId = randomUUID()
  const placed = sender.store.registerJournal({ conversationId, createdAt: now(), harness, bindings: [{ provider: harness, nativeId, path: nativePath }] }, sender.store.person())
  sender.store.attachWorktree({ path: cwd, thread: placed.thread, repoRoot: cwd, project: cwd, branch: "test/free", base: members[0]!.base }, members)
  sender.sessions.set(conversationId, { harness, nativeId, nativePath, cwd, currentMode: null })
  const run = (id: MoveId, missing = false) => mover(sender, () => ({ path: cwd, project: cwd, worktrees: members }), [], {
    ...missing && { sendRecords: async () => [] },
  }).move(conversationId, id, undefined, { to: { device: receiver.id }, desktopRead: change === "mixed" })
  try {
    if (change === "before" || change === "accepted" || change === "unconfirmed") {
      const id = move()
      receiver.interrupt = change
      if (change === "accepted") receiver.holdClaim = Promise.withResolvers<void>()
      const result = await run(id)
      assert.ok(receiver.handed)
      if (change === "unconfirmed") {
        assert.equal(result.kind, "kept-here")
      } else {
        assert.equal(result.kind, "unsettled")
        const saved = MovePlanSchema.parse(JSON.parse(readFileSync(join(root, sender.name, "cloud", "moves", id + ".json"), "utf8")))
        assert.equal(saved.phase, "handed")
        assert.equal(saved.timings.handed, undefined)
        assert.equal(sender.store.execution(placed.session)?.state, "in-transit")
        assert.equal(receiver.store.arrivalAnswer(id), undefined)
        receiver.offline = false
        const restarted = mover(sender, () => ({ path: cwd, project: cwd, worktrees: members }))
        if (change === "before") receiver.arrivals = receiver.restart()
        await restarted.settle()
        await restarted.settle()
      }
      assert.equal(receiver.took.filter(channel => channel === "mako:move-hand-over").length, 1)
      if (change === "accepted") {
        assert.equal(receiver.store.arrivalAnswer(id)?.kind, "claimed")
        assert.equal(sender.store.execution(placed.session)?.state, "elsewhere")
        await receiver.arrivals.resume()
        assert.equal(receiver.opened.length, 1)
      } else {
        assert.equal(receiver.store.arrivalAnswer(id)?.kind, "refused")
        assert.equal(sender.store.execution(placed.session)?.state, "here")
        const late = await withHostClient("gateway:desktop:" + sender.id, () => receiver.restart().handOver(receiver.handed!))
        assert.equal(late.phase, "refused")
        assert.equal(receiver.opened.length, 0)
        assert.equal(receiver.store.execution(placed.session), undefined)
      }
      console.log("Settled interrupted device handoff", change)
      return
    }
    if (setupCuts.some(cut => cut === change)) {
      const id = move()
      const journal = join(root, receiver.name, "moves", "devices", id + ".json")
      const main = join(root, receiver.name, "projects", "work")
      const marker = join(target, PROJECT_CHECKOUT_FILE)
      const local = join(target, "api", ".env")
      sender.waiting = { id: randomUUID(), text: "queued", attachments: [] }
      receiver.duplicateReady = change === "claimed"
      writeFileSync(join(cwd, "AGENTS.md"), "sender")
      receiver.afterStage = () => {
        mkdirSync(join(main, ".mako"))
        writeFileSync(join(main, RECIPE_PATH), JSON.stringify({ carry: ["api/.env"] }))
        appendFileSync(join(main, "api", ".git", "info", "exclude"), "\n.env\n")
        writeFileSync(join(main, "api", ".env"), "")
        writeFileSync(join(main, "AGENTS.md"), "receiver")
      }
      let saved: Buffer | undefined
      let placements = 0
      const cut = () => {
        saved = readFileSync(journal)
        throw new Error("Interrupted receiver")
      }
      const opened = change === "cleanup" || change === "approved-then-withdrawn"
      const broker = join(root, receiver.name, "loans")
      if (change === "cleanup") receiver.borrowing = CheckoutBorrowing.open(git, broker, {}, async () => { throw new Error("Cannot remove") })
      if (opened) receiver.onArrived = cut
      else if (change !== "placing") receiver.afterClaim = cut
      receiver.beforePlace = () => {
        placements++
        if (change === "placing") cut()
      }
      const result = await run(id)
      assert.equal(result.kind, "moved", JSON.stringify(result))
      await receiver.arrivals.resume()
      assert.ok(saved)
      assert.equal(receiver.store.arrivalAnswer(id)?.kind, "claimed")
      assert.equal(existsSync(marker), opened || change === "placing")
      assert.equal(existsSync(local), opened)
      assert.deepEqual(temporary(receiver), { stores: 0, bytes: 0 })
      devices.delete(sender.id)
      delete receiver.afterClaim
      delete receiver.onArrived
      if (change === "cleanup") await receiver.borrowing.borrowing.revoke(CHECKOUT_GRANTS.copy, { kind: "person", account: LOCAL_ACCOUNT })
      if (change === "withdrawn" || change === "approved-then-withdrawn") receiver.withdrawn = true
      if (change === "revoked") receiver.revoked = true
      if (change === "replaced") renameSync(join(main, "api"), join(main, "renamed"))
      // Restore exactly the journal at the crash, without the failing host's catch and final state.
      writeFileSync(journal, saved)
      receiver.arrivals = receiver.restart()
      await receiver.arrivals.resume()
      await receiver.restart().resume()
      assert.equal(placements, opened || change === "claimed" || change === "placing" ? 1 : 0)
      assert.equal(existsSync(marker), opened || change === "claimed" || change === "placing")
      if (change === "cleanup") {
        assert.ok(existsSync(local))
        await CheckoutBorrowing.open(git, broker).keep()
        assert.ok(!existsSync(local))
      } else if (!opened) assert.equal(existsSync(local), change === "claimed")
      if (change === "claimed") {
        assert.equal(readFileSync(marker, "utf8"), projectCheckoutText(main))
        assert.equal(readFileSync(join(target, "AGENTS.md"), "utf8"), "receiver")
        assert.deepEqual(readdirSync(join(root, receiver.name, "worktrees")).filter(path => path.startsWith("work")), ["work"])
      }
      assert.equal(receiver.opened.length, opened ? 1 : 0)
      assert.equal(receiver.invoked.length, 0)
      assert.equal(receiver.store.execution(placed.session)?.generation, 3)
      assert.ok(receiver.handed)
      const settled = await withHostClient("gateway:desktop:" + sender.id, () => receiver.arrivals.handOver(receiver.handed!))
      assert.equal(settled.phase, "failed", "the claim stands but no operation is replayed")
      assert.ok(settled.of > 1, "a waiting message was in the handover")
      console.log("Recovered the local project without replay", change)
      return
    }
    if (change === "mixed") {
      // Only the first repository is reachable on the destination. Preserve the second index separately.
      const reads = await signedMove(sender, receiver)
      sh(web, "add", "page.html")
      writeFileSync(join(web, "page.html"), "unstaged")
      writeFileSync(join(web, "draft.txt"), "untracked")
      const start = performance.now()
      const result = await run(move())
      assert.equal(result.kind, "moved", JSON.stringify(result))
      await receiver.arrivals.resume()
      const secondary = join(target, "web")
      assert.equal(readFileSync(arrived, "utf8"), "required change")
      assert.equal(sh(secondary, "rev-parse", "HEAD"), members[1]!.base)
      assert.equal(sh(secondary, "show", ":page.html"), "second change")
      assert.equal(readFileSync(join(secondary, "page.html"), "utf8"), "unstaged")
      assert.equal(readFileSync(join(secondary, "draft.txt"), "utf8"), "untracked")
      assert.equal(sh(secondary, "status", "--porcelain"), sh(web, "status", "--porcelain"))
      assert.equal(receiver.opened.length, 1)
      assert.ok(!receiver.took.includes("mako:move-refuse"), "a confirmed transfer needs no arbitration")
      console.log("Free two-repository move with one inaccessible origin", { sent: receiver.transferred, ms: Math.round(performance.now() - start) })
      assert.deepEqual(reads, [repository.url, repositoryWeb.url])
      return
    }
    if (change) {
      const primary = join(target, "api")
      const secondary = join(target, "web")
      const ignored = change === "ignored" || change === "second-ignored"
      const member = change === "second-ignored" ? secondary : primary
      if (change === "instructions") writeFileSync(join(cwd, "AGENTS.md"), "incoming rules")
      if (ignored) writeFileSync(join(member === primary ? api : web, "memo.txt"), "incoming")
      const snapshot = () => [primary, secondary].map(folder => ({
        status: sh(folder, "status", "--porcelain=v2", "--branch"),
        index: sh(folder, "ls-files", "--stage"),
        contents: readFileSync(folder === primary ? arrived : join(secondary, "page.html"), "utf8"),
        instructions: existsSync(join(target, "AGENTS.md")) ? readFileSync(join(target, "AGENTS.md"), "utf8") : null,
        memo: existsSync(join(folder, "memo.txt")) ? readFileSync(join(folder, "memo.txt"), "utf8") : null,
      }))
      let before: ReturnType<typeof snapshot> | undefined
      receiver.afterStage = () => {
        if (change === "marker") writeFileSync(join(target, PROJECT_CHECKOUT_FILE), projectCheckoutText(cwd))
        else if (change === "layout") mkdirSync(join(root, receiver.name, "projects", "work", "extra", ".git"), { recursive: true })
        else if (change === "instructions") writeFileSync(join(target, "AGENTS.md"), "my rules")
        else if (ignored) ignoredMemo(member)
        else if (change === "second") writeFileSync(join(secondary, "page.html"), "receiver edit")
        else if (change === "branch") sh(primary, "switch", "-q", "-c", "local-branch")
        else {
          writeFileSync(arrived, "receiver edit")
          if (change !== "worktree") sh(primary, "add", "a.txt")
          if (change === "index") writeFileSync(arrived, "one\n")
          if (change === "commit") sh(primary, "commit", "-qm", "Receiver commit")
        }
        if (ignored || change === "branch" || change === "commit") assert.equal(sh(member, "status", "--porcelain"), "")
        before = snapshot()
        // The next host must use the checkout it recorded at ready, even when Git reports a clean branch.
        receiver.arrivals = receiver.restart()
      }
      const result = await run(move())
      await receiver.arrivals.resume()
      assert.ok(before, "the receiver staged both repositories " + JSON.stringify(result))
      if (change === "marker") assert.equal(readFileSync(join(target, PROJECT_CHECKOUT_FILE), "utf8"), projectCheckoutText(cwd))
      assert.deepEqual(snapshot(), before, "preserve both checkouts after a " + change + " change")
      assert.equal(result.kind, "kept-here", JSON.stringify(result))
      assert.equal(sender.store.execution(placed.session)?.state, "here")
      assert.equal(receiver.store.execution(placed.session), undefined)
      assert.equal(receiver.opened.length, 0)
      assert.deepEqual(temporary(sender), { stores: 0, bytes: 0 })
      assert.deepEqual(temporary(receiver), { stores: 0, bytes: 0 })
      console.log("Preserved both repositories", change)
      return
    }
    receiver.account = "another"
    assert.equal((await run(move())).kind, "kept-here")
    receiver.account = undefined
    assert.equal((await run(move(), true)).kind, "kept-here")
    receiver.revoked = true
    assert.equal((await run(move())).kind, "kept-here")
    assert.equal(sender.store.execution(placed.session)?.generation, 1)
    assert.equal(receiver.transferred, undefined)
    receiver.revoked = false
    receiver.space = 4096
    const partial = await run(move())
    assert.ok(partial.kind === "kept-here" && /Only 1 of \d+ required move files fit/.test(partial.reason), JSON.stringify(partial))
    assert.equal(receiver.transferred, undefined)
    assert.equal(sender.store.execution(placed.session)?.state, "here")
    delete receiver.space
    receiver.revokeOnWrite = true
    const refused = await run(move())
    assert.equal(refused.kind, "kept-here", JSON.stringify(refused))
    assert.ok(receiver.transferred)
    assert.equal(sender.store.execution(placed.session)?.generation, 1)
    receiver.revokeOnWrite = receiver.revoked = false
    receiver.transferred = 0
    receiver.dropPiece = receiver.dropReceipt = true
    // A local ignored file outside the incoming changes must survive a successful move.
    receiver.afterStage = () => ignoredMemo(join(target, "api"))
    const start = performance.now()
    const result = await run(move())
    assert.equal(result.kind, "moved", JSON.stringify(result))
    assert.equal(receiver.took.filter(channel => channel === "mako:move-hand-over").length, 1)
    assert.equal(receiver.store.execution(placed.session)?.generation, 3)
    assert.equal(sender.store.execution(placed.session)?.state, "elsewhere")
    assert.equal(readFileSync(join(root, receiver.name, "native", "session.jsonl"), "utf8"), readFileSync(nativePath, "utf8"))
    assert.equal(readFileSync(arrived, "utf8"), "required change")
    assert.equal(readFileSync(join(target, "api", "memo.txt"), "utf8"), "existing local ignored")
    assert.ok(!readdirSync(join(target, "api")).includes(".env"))
    assert.equal(readFileSync(join(target, "web", "page.html"), "utf8"), "second change")
    console.log("Free move with a lost chunk reply and claim reply", { sent: receiver.transferred, ms: Math.round(performance.now() - start) })
  } finally {
    receiver.holdClaim?.resolve()
    await receiver.arrivals.resume()
    await writer.close()
    await receiver.free?.close()
    for (const device of [sender, receiver]) {
      devices.delete(device.id)
      device.store.close()
    }
  }
}

/** The origin disappears after the source clone. A peer without a checkout needs the initial
 * commit too. An existing checkout already has its large blob and must keep its own edits. */
async function offlineMove(reuse: boolean) {
  const sender = device("offline-from-" + reuse)
  const receiver = device("offline-to-" + reuse)
  const { writer, home } = nativeStores(sender, receiver)
  const nativePath = join(home, "session.jsonl")
  const nativeId = "native"
  const harness = "codex"
  const folder = join(root, sender.name, "offline")
  const held = join(root, receiver.name, "projects", "held")
  const missing = remote + ".offline"
  const conversationId = randomUUID()
  try {
    writeFileSync(nativePath, '{"message":"continue offline"}\n')
    await writer.capture({ harness, nativeId, home, records: { roots: [{ name: "test", path: home }], files: [nativePath], databases: [] } })
    sh(root, "clone", "-q", remote, folder)
    writeFileSync(join(folder, "base.txt"), randomBytes(65536).toString("hex"))
    sh(folder, "add", "base.txt")
    sh(folder, "commit", "-qm", "Existing history")
    const base = sh(folder, "rev-parse", "HEAD")
    sh(folder, "update-ref", "refs/remotes/origin/main", base)
    if (reuse) {
      sh(root, "clone", "-q", "--no-local", folder, held)
      sh(held, "remote", "set-url", "origin", remote)
      writeFileSync(join(held, "a.txt"), "other work")
    }
    sh(folder, "switch", "-qc", "test/offline")
    writeFileSync(join(folder, "a.txt"), "private commit")
    sh(folder, "commit", "-qam", "Unpublished history")
    const head = sh(folder, "rev-parse", "HEAD")
    writeFileSync(join(folder, "a.txt"), "staged")
    sh(folder, "add", "a.txt")
    writeFileSync(join(folder, "a.txt"), "working")
    writeFileSync(join(folder, "memo.txt"), "new file")
    const placed = sender.store.registerJournal({ conversationId, createdAt: now(), harness, bindings: [{ provider: harness, nativeId, path: nativePath }] }, sender.store.person())
    sender.store.attachWorktree({ path: folder, thread: placed.thread, repoRoot: folder, project: folder, branch: "test/offline", base })
    sender.sessions.set(conversationId, { harness, nativeId, nativePath, cwd: folder, currentMode: null })
    const moves = mover(sender, () => ({ path: folder, project: folder, worktrees: [] }))
    renameSync(remote, missing)
    const to = { device: receiver.id }
    if (reuse) {
      renameSync(folder, folder + ".saved")
      mkdirSync(folder)
      const plain = await moves.check(conversationId, to)
      assert.ok(plain.kind === "kept" && plain.reason.includes("Git checkout"), JSON.stringify(plain))
      rmSync(folder, { recursive: true })
      renameSync(folder + ".saved", folder)
      assert.deepEqual(receiver.took, [])
    }
    const check = await moves.check(conversationId, to)
    assert.equal(check.kind, "ready", JSON.stringify(check))
    assert.ok(!receiver.took.includes("mako:place-reach"))
    const began = performance.now()
    const result = await moves.move(conversationId, move(), undefined, { to })
    assert.equal(result.kind, "moved", JSON.stringify(result))
    const row = receiver.store.worktrees().find(entry => entry.thread === placed.thread)!
    assert.equal(sh(row.path, "rev-parse", "HEAD"), head)
    assert.equal(sh(row.path, "show", "HEAD:a.txt"), "private commit")
    assert.equal(sh(row.path, "show", ":a.txt"), "staged")
    assert.equal(readFileSync(join(row.path, "a.txt"), "utf8"), "working")
    assert.equal(readFileSync(join(row.path, "memo.txt"), "utf8"), "new file")
    assert.deepEqual(readFileSync(join(row.path, "base.txt")), readFileSync(join(folder, "base.txt")))
    assert.deepEqual(temporary(sender), { stores: 0, bytes: 0 })
    // The claim can reach the sender before the receiver finishes releasing the transfer.
    await receiver.arrivals.resume()
    assert.deepEqual(temporary(receiver), { stores: 0, bytes: 0 })
    if (reuse) {
      assert.equal(row.repoRoot, held)
      assert.equal(readFileSync(join(held, "a.txt"), "utf8"), "other work")
      assert.equal(sh(held, "rev-parse", "HEAD"), base)
    }
    const sent = receiver.transferred ?? 0
    console.log("Offline device move", { reuse, sent, ms: Math.round(performance.now() - began) })
    return sent
  } finally {
    if (existsSync(missing)) renameSync(missing, remote)
    await receiver.arrivals.resume()
    await writer.close()
    await receiver.free?.close()
    for (const device of [sender, receiver]) {
      devices.delete(device.id)
      device.store.close()
    }
  }
}

/** The same repository appears in many Thread rows. Only the current lookup may reuse its checks. */
async function checkoutLookup() {
  const projects = join(root, "lookup")
  const linked = join(root, "linked")
  sh(seed, "worktree", "add", "--quiet", "--detach", linked)
  const empty = join(root, "empty")
  sh(root, "init", "--quiet", empty)
  sh(empty, "remote", "add", "origin", remote)
  const partial = join(projects, "partial")
  sh(root, "clone", "-q", remoteWeb, join(partial, "api"))
  const rows = Array.from({ length: 12 }, () => [empty, linked, seed]).flat()
  let lists = 0
  const probes: string[] = []
  const clones: string[] = []
  const checkouts = new PlacedCheckouts({
    projects, known: () => { lists++; return rows },
    git: new class extends Git {
      override async run(options: Parameters<Git["run"]>[0]) {
        if (options.args.includes("--git-common-dir")) probes.push(options.cwd)
        if (options.args[0] === "clone") clones.push(options.args.at(-2)!)
        return super.run(options)
      }
    }(),
  })
  const members = [{ path: "api", remote }, { path: "web", remote: remoteWeb }]
  const found = await checkouts.findProject("shop", members, undefined, true)
  assert.ok("folder" in found)
  assert.equal(lists, 1)
  assert.equal(probes.filter(path => path === empty).length, 1)
  assert.equal(probes.filter(path => path === linked).length, 1)
  assert.ok(!probes.includes(join(partial, "api")), "a missing member rules out the folder before any Git probe")
  const main = normalize(sh(seed, "rev-parse", "--show-toplevel"))
  assert.deepEqual(clones.sort(), [main, remoteWeb].sort(), "reuse the populated main checkout and clone the missing repository")
  assert.equal(sh(join(found.folder, "api"), "remote", "get-url", "origin"), remote)
  assert.deepEqual(await checkouts.findProject("shop", members), found, "reuse both verified member roots")
  const web = join(found.folder, "web")
  renameSync(web, web + "-elsewhere")
  symlinkSync(web + "-elsewhere", web, "junction")
  const other = await checkouts.findProject("other", members)
  assert.ok("folder" in other && other.folder !== found.folder, "an outside root with the correct origin cannot fill a slot")
  sh(join(other.folder, "web"), "remote", "set-url", "origin", remote)
  const next = await checkouts.findProject("shop", members, undefined, true)
  assert.ok("folder" in next && next.folder !== other.folder && next.folder !== found.folder, "revalidate every origin on the next request")
  assert.equal(lists, 4)

  const drive = "D:\\Temp\\Device Trip\\web"
  const windows = new PlacedCheckouts({
    projects: join(root, "drive"), known: () => [drive],
    git: new class extends Git {
      override async output(cwd: string, args: readonly string[]) {
        assert.equal(cwd, drive)
        if (args.includes("--git-common-dir")) return "d:/Temp/Device Trip/web/.git"
        return args[0] === "remote" ? remoteWeb : "HEAD"
      }
      override async run(): Promise<never> { throw new Error("Unexpected clone") }
    }(),
  })
  assert.deepEqual(await windows.find(remoteWeb), { folder: drive })
}

/**
 * Another device's project folder of several repositories: what this device reads of its own (`folderSource`), and
 * what it answers a start for one (`findSameProject`): its own folder of the same project by the recorded identity,
 * whatever it holds and wherever, never a Thread's worktree, else every repository cloned into a new folder beside
 * any of that name.
 */
async function sameProjectLookup() {
  const git = new Git()
  // A project folder here: api and web, a linked worktree of api inside it (the same repository), and no docs.
  const own = join(root, "same", "monorepo")
  mkdirSync(own, { recursive: true })
  sh(root, "clone", "-q", remote, join(own, "api"))
  sh(root, "clone", "-q", remoteWeb, join(own, "web-app"))
  sh(join(own, "api"), "worktree", "add", "--quiet", "--detach", join(own, "api-review"))
  const loose = join(root, "same", "loose")
  mkdirSync(loose, { recursive: true })
  assert.deepEqual(await folderSource(git, own), { kind: "project", name: "monorepo", members: [{ path: "api", remote }, { path: "web-app", remote: remoteWeb }] }, "each repository once, a worktree of one left out")
  assert.deepEqual(await folderSource(git, join(own, "api")), { kind: "repository", remote })
  assert.deepEqual(await folderSource(git, loose), { kind: "none", why: "not-git" })

  const identity = "github.com/acme/api/.."
  const worktree = join(root, "same", "worktrees", "monorepo-1", "review")
  mkdirSync(worktree, { recursive: true })
  const asked: string[] = []
  const lookup = (folders: { known: string[]; worktrees?: { path: string; repoRoot: string; project: string }[] }) => new PlacedCheckouts({
    git, projects: join(root, "same", "projects"), known: () => folders.known, worktrees: () => folders.worktrees ?? [],
    identity: async (folder) => {
      asked.push(folder)
      return folder === own || folder === worktree ? identity : undefined
    },
  })
  // Asked for api, web and docs at other folders: its own folder of the project, by the identity the account records.
  const members = [{ path: "docs", remote: remoteWeb }, { path: "mako", remote }, { path: "api", remote: remoteWeb }]
  assert.deepEqual(await lookup({ known: [join(own, "api")] }).findSameProject({ name: "mako", identity, members }), { folder: own })
  assert.ok(!asked.includes(join(own, "api")), "a repository is never taken for the project folder holding it")
  // Only a Thread's worktree of it here: never a new Thread's folder. Nothing else: cloned whole, beside a folder of
  // the project's name that's already there, which is left as it was.
  mkdirSync(join(root, "same", "projects", "mako"), { recursive: true })
  writeFileSync(join(root, "same", "projects", "mako", "notes.txt"), "kept")
  const cloned = await lookup({ known: [join(worktree, "api")], worktrees: [{ path: worktree, repoRoot: join(own, "api"), project: worktree }] }).findSameProject({ name: "mako", identity, members })
  assert.deepEqual(cloned, { folder: join(root, "same", "projects", "mako-2") })
  assert.equal(readFileSync(join(root, "same", "projects", "mako", "notes.txt"), "utf8"), "kept")
  assert.equal(sh(join(cloned.folder, "mako"), "remote", "get-url", "origin"), remote)
  assert.equal(sh(join(cloned.folder, "docs"), "remote", "get-url", "origin"), remoteWeb)
  // Asked again, the clone is found, not made twice.
  assert.deepEqual(await lookup({ known: [] }).findSameProject({ name: "mako", members }), cloned)
}

/** The ordinary clone is deliberately unavailable. No test command reaches the example remote. */
async function desktopReads() {
  const projects = join(root, "explicit")
  const remote = repository.url
  const reads: string[] = []
  const device = randomUUID()
  let active = true
  const cloud = {
    accountId: () => active ? "current" : "changed",
    deviceId: async () => device,
    desktopGitRead: async (input: { account: string; device: string; remote: string; folder: string; operation: "clone" | "fetch" }) => {
      assert.equal(input.account, "current")
      assert.equal(input.device, device)
      assert.equal(input.operation, "clone")
      assert.ok(!existsSync(input.folder) && existsSync(join(input.folder, "..")))
      reads.push(input.remote)
      sh(root, "clone", "-q", localRemote(input.remote), input.folder)
      sh(input.folder, "remote", "set-url", "origin", input.remote)
      return true
    },
  }
  const checkouts = new PlacedCheckouts({
    projects, known: () => [], desktop: () => cloud,
    git: new class extends Git {
      override async run(options: Parameters<Git["run"]>[0]) {
        if (options.args.includes("clone") || options.args.includes("ls-remote")) throw new Error("offline")
        return super.run(options)
      }
    }(),
  })
  const access = checkouts.explicit([remote])
  assert.ok(access)
  assert.ok("refused" in await checkouts.reach(remote))
  const approved = checkouts.find(remote, access)
  const ordinary = checkouts.find(remote)
  assert.notEqual(approved, ordinary)
  assert.equal(approved, checkouts.find(remote, access))
  assert.ok("refused" in await ordinary)
  assert.ok("folder" in await approved)
  assert.deepEqual(reads, [remote])
  assert.ok("refused" in await checkouts.find(repositoryWeb.url, access))
  const all = checkouts.explicit([remote, repositoryWeb.url])
  const members = [{ path: "api", remote }, { path: "web", remote: repositoryWeb.url }]
  assert.ok("folder" in await checkouts.findProject("full", members, all))
  assert.deepEqual(reads, [remote, remote, repositoryWeb.url])
  active = false
  assert.ok("refused" in await checkouts.findProject("changed", [{ path: "other", remote }], all))
  assert.equal(reads.length, 3)
}

async function moveFileLimits() {
  const source = join(root, "out")
  const target = join(root, "in")
  const file = "1".repeat(64) + ".bundle"
  mkdirSync(join(source, "required"), { recursive: true })
  const bytes = randomBytes(8 * 1024 ** 2 + 19)
  writeFileSync(join(source, "required", file), bytes)
  const reserve = 64 * 1024 ** 2
  let available = 1
  const receiver = () => new MoveFiles(target, async () => ({ free: reserve * 2, quotaRemaining: reserve + available, block: 4096 }))
  let sink = receiver()
  const check = async () => {}
  let corrupt = false
  let interrupt = false
  let sent = 0
  let largest = 0
  const deviceId = randomUUID()
  const targetId = randomUUID()
  const id = move()
  const copy = () => sendMoveFiles(source, async command => {
    if (command.action !== "xfer-stage") return sink.run(command, check)
    if (corrupt) command.data = ["bad"]
    const operation = toHostOperation("mako:move-bytes", hostCallInput([{ move: id, scope: "0".repeat(64), command }], false), {
      id: randomUUID(), target: { kind: "runtime", runtimeId: "d-" + targetId }, actor: { kind: "client", client: "desktop", deviceId }, correlationId: randomUUID(), attempt: 1,
    })
    const client = encodeClientFrame({ type: "call", operation })
    const request = decodeClientFrame(client)
    assert.ok(request.type === "call")
    const frame = encodeGatewayFrame({ type: "operation", operation: request.operation })
    largest = Math.max(largest, Buffer.byteLength(client), Buffer.byteLength(frame))
    assert.ok(largest < DIRECT_FRAME_BYTES)
    const incoming = decodeGatewayFrame(frame)
    assert.ok(incoming.type === "operation")
    const call = fromHostOperation(incoming.operation)
    assert.ok(call.kind === "call" && call.channel === "mako:move-bytes")
    const received = hostCallSchema(call.channel).parse(call.args)[0]
    const reply = await sink.run(FileCommand.parse(received.command), check)
    sent += StagePayload.parse(command).data.reduce((total, part) => total + Buffer.byteLength(part, "base64"), 0)
    if (interrupt && sent >= 8 * 1024 ** 2) available = 0
    return reply
  }, check)
  await assert.rejects(copy(), /Free space/)
  available = reserve
  corrupt = true
  await assert.rejects(copy(), /changed|Damaged/)
  corrupt = false
  interrupt = true
  await assert.rejects(copy(), /Only 0 of 1 required move files fit/)
  assert.equal(readdirSync(join(target, "required")).includes(file), false)
  interrupt = false
  available = reserve
  sink = receiver()
  const resumed = await copy()
  assert.equal(resumed.sent, 19)
  assert.deepEqual(readFileSync(join(target, "required", file)), bytes)
  const unchanged = await copy()
  assert.equal(unchanged.sent, 0)
  console.log("Move bytes", { largest, resumed: resumed.sent, verified: resumed.reused, resumeMs: resumed.ms, unchanged: unchanged.sent, unchangedMs: unchanged.ms })
  const project = { asked: "D:\\src\\suite", here: target }
  assert.equal(mapFolder(project, "d:/src/suite/web"), join(target, "web"))
  for (const folder of [project.asked, "\\\\server\\share\\suite"]) {
    assert.match(devicesMovesRefusal(2, true, "receiver", folder) ?? "", /Update Mako/)
    assert.equal(devicesMovesRefusal(3, true, "receiver", folder), undefined)
  }
  assert.throws(() => mapFolder(project, "D:\\src\\suite\\..\\other"))
}

try {
  const windows = "D:\\repos\\shop"
  const slots = [{ path: windows + "\\services\\api", url: repository.url }, { path: "d:/repos/shop/web", url: repositoryWeb.url }]
  assert.deepEqual(projectMembers(windows, slots).map(({ path, remote }) => [path, remote]), [[join("services", "api"), repository.url], ["web", repositoryWeb.url]])
  for (const path of ["C:\\other", windows + "\\..\\outside", windows + "\\services", windows + "\\SERVICES\\api", windows + "\\CON.txt", windows + "\\folder."])
    assert.throws(() => projectMembers(windows, [slots[0]!, { path, url: repositoryWeb.url }]))

  // A partial clone cannot stand for the project, nor keep an independent checkout from being used.
  const cramped = join(root, "cramped")
  const checkouts = new PlacedCheckouts({
    projects: cramped, known: () => [],
    git: new class extends Git {
      override async run(options: Parameters<Git["run"]>[0]) {
        if (options.args.includes("clone") && options.args.includes(remoteWeb)) throw new Error("ENOSPC")
        return super.run(options)
      }
    }(),
  })
  const partial = await checkouts.findProject("shop", [{ path: "api", remote }, { path: "web", remote: remoteWeb }])
  assert.match("refused" in partial ? partial.refused : "", /Free up space/)
  assert.deepEqual(readdirSync(cramped), [])
  assert.ok("folder" in await checkouts.find(remote))
  // A new worktree belongs to the receiver as soon as it exists. Record
  // staging, a restart and bundle import must never adopt a later edit.
  for (const change of ["ready", "stage", "index", "commit", "ignored", "identity", "origin", "branch", "legacy", "claim"]) {
    const sender = device("sender-" + change)
    const target = device("target-" + change)
    const source = join(root, sender.name, "fix")
    sh(root, "clone", "--quiet", remote, source)
    sh(source, "checkout", "--quiet", "-b", "mako/fix")
    writeFileSync(join(source, "a.txt"), "incoming")
    if (change === "ignored") {
      mkdirSync(join(source, "local.txt"))
      writeFileSync(join(source, "local.txt", "child"), "incoming")
    }
    const conversation = randomUUID()
    const placed = sender.store.registerJournal({ conversationId: conversation, createdAt: now(), harness: "codex", bindings: [{ provider: "codex", nativeId: "n-1", path: "/codex/n-1.jsonl" }] }, sender.store.person())
    sender.sessions.set(conversation, { harness: "codex", nativeId: "n-1", nativePath: "/codex/n-1.jsonl", cwd: source, currentMode: null })
    const id = move()
    const path = join(root, target.name, "worktrees", "fix")
    const file = join(path, change === "ignored" ? "local.txt" : "a.txt")
    let injected = false, writes = 0
    const inject = () => {
      if (injected) return
      injected = true
      if (change === "branch") sh(path, "checkout", "--quiet", "-b", "local")
      else if (change === "origin") sh(path, "remote", "set-url", "origin", remoteWeb)
      else if (change === "identity") {
        renameSync(path, path + "-original")
        sh(root, "clone", "--quiet", remote, path)
        sh(path, "checkout", "--quiet", "--detach")
      } else if (change === "legacy") {
        const journal = join(root, target.name, "moves", "devices", id + ".json")
        const record = JSON.parse(readFileSync(journal, "utf8"))
        delete record.fresh
        writeFileSync(journal, JSON.stringify(record))
      } else {
        if (change === "ignored") writeFileSync(join(sh(path, "rev-parse", "--path-format=absolute", "--git-common-dir"), "info", "exclude"), "local.txt\n")
        writeFileSync(file, "independent local edit")
        if (change === "commit") sh(path, "commit", "--quiet", "-am", "independent")
        if (change === "index") {
          sh(path, "add", "a.txt")
          writeFileSync(file, "one\n")
        }
      }
    }
    if (change === "ready") target.afterReady = inject
    else if (change === "claim") target.readHead = async () => inject()
    else target.afterStage = () => {
      inject()
      target.arrivals = target.restart()
    }
    target.beforeGit = (_path, args) => { if (args.includes("checkout")) writes++ }
    const result = await mover(sender, () => source).move(conversation, id, undefined, { to: { device: target.id, name: target.name } })
    assert.ok(injected, JSON.stringify(result))
    assert.equal(result.kind, "kept-here", JSON.stringify(result))
    assert.equal(sender.store.execution(placed.session)?.state, "here")
    assert.equal(target.store.worktrees().length, 0)
    assert.equal(writes, change === "claim" ? 1 : 0, change)
    if (change === "branch") assert.equal(sh(path, "branch", "--show-current"), "local")
    else if (change === "origin") assert.equal(sh(path, "remote", "get-url", "origin"), remoteWeb)
    else if (change === "index") assert.equal(sh(path, "show", ":a.txt"), "independent local edit")
    else if (change === "commit") assert.equal(sh(path, "show", "HEAD:a.txt"), "independent local edit")
    else assert.equal(readFileSync(file, "utf8"), ["identity", "legacy"].includes(change) ? "one\n" : "independent local edit")
    await target.arrivals.resume()
    sender.store.close()
    target.store.close()
  }

  // Either sibling can ask to move. A checkout is still shared when the second Thread appears
  // only after staging, including on the original device while its owner is returning.
  for (const role of ["owner", "borrower", "after-stage", "return", "return-edit"]) {
    const sender = device("shared-" + role, true)
    const target = device("destination-" + role, true)
    const source = join(root, sender.name, "worktrees", "fix")
    sh(root, "clone", "--quiet", remote, source)
    sh(source, "checkout", "--quiet", "-b", "mako/fix")
    const store = sender.store
    const journal = (parentId?: string) => {
      const conversation = randomUUID()
      const placed = store.registerJournal({ conversationId: conversation, createdAt: now(), harness: "codex", bindings: [{ provider: "codex", nativeId: parentId ? "n-2" : "n-1" }], ...parentId && { ancestry: { parentId } } }, store.person())
      sender.sessions.set(conversation, { harness: "codex", nativeId: "n-1", nativePath: "/codex/n-1.jsonl", cwd: source, currentMode: null })
      return { ...placed, conversation }
    }
    const owner = journal()
    store.attachWorktree({ path: source, thread: owner.thread, repoRoot: source, project: source, branch: "mako/fix", base: sh(source, "rev-parse", "HEAD") })
    const joinPlace = () => {
      const sibling = journal(owner.conversation)
      assert.notEqual(sibling.thread, owner.thread)
      assert.equal(store.placeOf(sibling.thread), owner.thread)
      assert.equal(store.execution(sibling.session)?.state, "here")
      if (role === "return-edit") writeFileSync(join(source, "a.txt"), "local")
      if (!role.startsWith("return")) writeFileSync(join(source, "sibling.txt"), "local")
      return sibling
    }
    const to = { device: target.id, name: target.name }
    const outgoing = mover(sender, () => source)
    if (role.startsWith("return")) {
      const first = move()
      const sent = await outgoing.move(owner.conversation, first, undefined, { to })
      assert.equal(sent.kind, "moved", JSON.stringify(sent))
      const here = target.store.worktrees()[0]!.path
      writeFileSync(join(here, "a.txt"), "remote")
      sender.afterStage = () => { joinPlace(); sender.arrivals = sender.restart() }
      const back = await mover(target, () => here).move(owner.conversation, move(), undefined, { to: { device: sender.id, name: sender.name } })
      assert.match(back.kind === "kept-here" ? back.reason : "", /shares this worktree/, JSON.stringify(back))
      assert.equal(readFileSync(join(source, "a.txt"), "utf8"), role === "return-edit" ? "local" : "one\n")
      assert.equal(store.execution(owner.session)?.state, "elsewhere")
      assert.equal(target.store.execution(owner.session)?.state, "here")
      assert.deepEqual(await outgoing.move(owner.conversation, first), sent, "a sibling cannot revoke the authoritative move receipt")
    } else {
      if (role === "after-stage") target.afterStage = joinPlace
      const sibling = role === "after-stage" ? undefined : joinPlace()
      const moving = role === "borrower" ? sibling! : owner
      const result = await outgoing.move(moving.conversation, move(), undefined, { to })
      assert.match(result.kind === "kept-here" ? result.reason : "", /shares this worktree/, JSON.stringify(result))
      assert.equal(store.execution(moving.session)?.state, "here")
      assert.equal(readFileSync(join(source, "sibling.txt"), "utf8"), "local")
      assert.equal(existsSync(join(root, target.name, "worktrees", "fix", "sibling.txt")), false)
      assert.equal(target.opened.length, 0)
    }
    store.close()
    target.store.close()
  }

  for (const reserved of [".Git", ".mako", "GIT~1", ".mako-project.json", ".MAKO-PROJECT.JSON"]) assert.throws(() => checkProjectSlots([join(reserved, "repo")]))
  assert.throws(() => checkProjectSlots([join("Services", "api"), join("services", "web")]))
  await checkoutLookup()
  await sameProjectLookup()
  await desktopReads()
  await moveFileLimits()
  const cold = await offlineMove(false)
  const warm = await offlineMove(true)
  assert.ok(warm > 0 && warm < cold / 4, "only missing history goes over the device link")
  for (const cut of ["before", "accepted", "unconfirmed"] as const) await freeMove(cut)
  await freeMove("mixed")
  for (const cut of setupCuts) await freeMove(cut)
  await freeMove()
  for (const change of destinationChanges) await freeMove(change)
  for (const scenario of ["large", "all", "partial", "lost", "subset"] as const) await groupMove(scenario)
  const mac = device("studio")
  // Git reports physical checkout paths even when the device keeps its projects behind a symlink.
  mkdirSync(join(root, "build-box"))
  mkdirSync(join(root, "build-projects"))
  symlinkSync(join(root, "build-projects"), join(root, "build-box", "projects"), "junction")
  const linux = device("build-box")
  // The Mac's Thread: on its own branch in a checkout of the remote, with a change it hasn't committed.
  const checkout = join(root, "studio", "Users", "ada", "worktrees", "fix")
  sh(root, "clone", "--quiet", remote, checkout)
  sh(checkout, "checkout", "--quiet", "-b", "mako/fix")
  writeFileSync(join(checkout, "a.txt"), "one, changed by the Thread\n")
  const conversation = randomUUID()
  const placed = mac.store.registerJournal({ conversationId: conversation, createdAt: now(), harness: "codex", bindings: [{ provider: "codex", nativeId: "n-1", path: "/codex/n-1.jsonl" }] }, mac.store.person())
  mac.store.attachWorktree({ path: checkout, thread: placed.thread, repoRoot: checkout, project: checkout, branch: "mako/fix", base: sh(checkout, "rev-parse", "HEAD") })
  const tuned = { model: "reported-model", options: { effort: "high" } }
  mac.sessions.set(conversation, { settings: tuned, harness: "codex", nativeId: "n-1", nativePath: "/codex/n-1.jsonl", cwd: checkout, currentMode: null, title: "Fix the flaky test" })
  // The name it was started under, the Thread's own (`startNamesThread`): every device's list reads it from the owner's store.
  mac.store.keepThreadTitle(placed.thread, "Fix the flaky test")

  // Studio → build-box: the cloud's steps, the destination's store the keeper.
  {
    const steps: ThreadMoveStep[] = []
    const source = mac.sessions.get(conversation)!
    source.account = "work"
    const denied = await mover(mac, () => checkout).move(conversation, move(), undefined, { to: { device: linux.id, name: linux.name } })
    assert.ok(denied.kind === "kept-here" && /named account/.test(denied.reason))
    assert.equal(linux.took.length, 0, "a named pin cannot select a different device's same-named login")
    source.account = "default"
    const moves = mover(mac, (id) => (id === conversation ? checkout : undefined), steps, {
      remembered: () => ({ modeId: "access:ask", settings: { model: "earlier" } }),
    })
    // A newer offline restriction can be in the ledger alone. Don't discard it for the tab's older mode.
    source.currentMode = "access:full"
    const restricted = await moves.move(conversation, move(), undefined, { to: { device: linux.id, name: linux.name } })
    assert.ok(restricted.kind === "kept-here" && /choose its access level/.test(restricted.reason), JSON.stringify(restricted))
    assert.equal(linux.took.length, 0)
    steps.length = 0
    source.currentMode = null
    const id = move()
    const outcome = await heldCheckout(linux, id, join(root, "build-box", "worktrees", "fix"),
      () => moves.move(conversation, id, undefined, { to: { device: linux.id, name: linux.name } }))
    assert.deepEqual(outcome, { kind: "moved", cloudThread: "", device: { id: linux.id, name: "build-box" } }, JSON.stringify(outcome))
    assert.deepEqual(steps.map((step) => step.kind), ["packing", "handing-over", "resuming", "moved"])
    assert.deepEqual(linux.took.filter((channel, at, all) => all.indexOf(channel) === at), ["mako:agents-capabilities", "mako:move-ready", "mako:move-stage", "mako:move-answer", "mako:move-hand-over"], "asked what it takes, ready and staged before the release, then the answer asked, the hand-over, and the answer")
    const here = join(root, "build-box", "worktrees", "fix")
    assert.equal(readFileSync(join(here, "a.txt"), "utf8"), "one, changed by the Thread\n", "the change that wasn't committed came with it")
    assert.equal(sh(here, "symbolic-ref", "--short", "HEAD"), "mako/fix", "on its own branch")
    assert.equal(linux.sessions.get(conversation)?.account, "default", "open on the CLI login even with work active there")
    assert.deepEqual(linux.sessions.get(conversation)?.settings, tuned, "resume the running model and effort over older memory")
    assert.deepEqual(linux.opened, [`codex n-1 in ${here}`], "resumed natively, in its folder there")
    const start = linux.invoked.find((each) => each.channel === "mako:live-start")
    assert.deepEqual(start?.args.slice(0, 2), ["codex", here], "started there in the folder there, not the Mac's")
    const [, , options] = hostCallSchema("mako:live-start").parse(start?.args)
    assert.equal(options.title, "Fix the flaky test", "under its title here, which Codex's own session doesn't keep")
    assert.equal(options.modeId, "access:ask", "a tab reporting no mode keeps its saved restriction")
    assert.deepEqual(linux.store.titleEntry(placed.thread), { thread: placed.thread, title: "Fix the flaky test", source: "frozen" }, "the Thread's own name came with it, which build-box's list reads")
    const session = placed.session
    const there = linux.store.execution(session)
    assert.equal(there?.state, "here", "build-box runs it")
    assert.equal(there?.generation, 3, "released (2), claimed (3)")
    const left = mac.store.execution(session)
    assert.equal(left?.state, "elsewhere")
    assert.deepEqual(left?.state === "elsewhere" && left.owner, linux.store.self, "the studio's store says build-box's store owns it")
    assert.deepEqual(mac.followed, [`${conversation} on build-box`], "followed on the studio as build-box's")
    assert.ok(linux.store.worktrees().some((worktree) => worktree.path === here && worktree.thread === placed.thread), "kept as the Thread's worktree there")
    assert.deepEqual(await moves.move(conversation, id), outcome, "asked again, the same answer, nothing done twice")
    assert.equal(linux.invoked.filter((each) => each.channel === "mako:live-start").length, 1)
    assert.equal(sh(checkout, "status", "--porcelain"), "M a.txt", "the Mac's own checkout is left as it was")
  }

  // build-box → studio: the same move the other way, into the worktree the Thread left on the studio.
  {
    const here = join(root, "build-box", "worktrees", "fix")
    writeFileSync(join(here, "b.txt"), "made on build-box\n")
    sh(here, "add", "b.txt")
    sh(here, "commit", "--quiet", "-m", "on build-box")
    writeFileSync(join(here, "a.txt"), "one, changed again on build-box\n")
    const outcome = await mover(linux, (id) => (id === conversation ? here : undefined)).move(conversation, move(), undefined, { to: { device: mac.id, name: mac.name } })
    assert.equal(outcome.kind, "moved", JSON.stringify(outcome))
    assert.equal(readFileSync(join(checkout, "b.txt"), "utf8"), "made on build-box\n", "the commit came back")
    assert.equal(readFileSync(join(checkout, "a.txt"), "utf8"), "one, changed again on build-box\n", "and the change since")
    assert.equal(sh(checkout, "log", "-1", "--format=%s"), "on build-box")
    assert.equal(mac.store.execution(placed.session)?.state, "here", "the studio runs it again")
    assert.equal(mac.store.execution(placed.session)?.generation, 5)
    assert.equal(linux.store.execution(placed.session)?.state, "elsewhere")
    assert.deepEqual(mac.opened, [`codex n-1 in ${checkout}`], "into the worktree it left, at its own path")
  }

  // An arrival that fails before the claim (its records can't be read there): refused in the destination's store, and
  // the Thread runs on the studio again.
  {
    const source = mac.sessions.get(conversation)!
    assert.deepEqual(source.settings, tuned, "the return resumes the same tuning")
    assert.equal(source.account, "default")
    const to = { device: linux.id, name: linux.name }
    const moves = mover(mac, () => checkout)
    const reason = "Sign in to the default Codex account on build-box, then move the Thread again."
    linux.defaultSignedOut = true
    assert.deepEqual(await moves.check(conversation, to), { kind: "kept", reason })
    const refused = await moves.move(conversation, move(), undefined, { to })
    assert.ok(refused.kind === "kept-here" && refused.reason.includes(reason), JSON.stringify(refused))
    assert.equal(mac.store.execution(placed.session)?.generation, 5, "the source never released it")
    delete linux.defaultSignedOut
    linux.onReceive = () => { linux.defaultSignedOut = true }
    const late = await moves.move(conversation, move(), undefined, { to })
    assert.ok(late.kind === "kept-here" && late.reason.includes(reason), JSON.stringify(late))
    assert.equal(mac.store.execution(placed.session)?.state, "here", "a late sign-out refused the claim")
    delete linux.onReceive
    delete source.account
    assert.deepEqual(await moves.check(conversation, to), { kind: "ready" }, "an unpinned tab can use the active account")
    linux.unavailableModel = tuned.model
    const retired = await mover(mac, () => checkout).move(conversation, move(), undefined, { to: { device: linux.id, name: linux.name } })
    assert.ok(retired.kind === "kept-here" && /Choose another model/.test(retired.reason), JSON.stringify(retired))
    assert.equal(mac.store.execution(placed.session)?.state, "here")
    assert.equal(linux.opened.length, 1, "no second launch on the destination")
    delete linux.unavailableModel
    delete linux.defaultSignedOut
    linux.failArrival = "the originals answered 503"
    const id = move()
    const outcome = await mover(mac, (cid) => (cid === conversation ? checkout : undefined)).move(conversation, id, undefined, { to: { device: linux.id, name: linux.name } })
    assert.equal(outcome.kind, "kept-here", JSON.stringify(outcome))
    assert.match(outcome.kind === "kept-here" ? outcome.reason : "", /records couldn't be pulled here: the originals answered 503/)
    assert.equal(mac.store.execution(placed.session)?.state, "here", "taken back")
    assert.equal(linux.store.arrivalAnswer(id)?.kind, "refused", "build-box's store keeps the refusal")
    const again = z.object({ kind: z.string(), reason: z.string() }).loose().parse(await call(linux.id, "mako:move-refuse", [{ move: id, from: mac.id, reason: "again" }]))
    assert.equal(again.kind, "refused", "a refusal asked again is the one that stands")
    assert.match(again.reason, /the originals answered 503/)
    linux.failArrival = undefined
  }

  // Refused before anything is released, each with what fixes it.
  {
    linux.installed.delete("codex")
    const kept = await mover(mac, (cid) => (cid === conversation ? checkout : undefined)).move(conversation, move(), undefined, { to: { device: linux.id, name: linux.name } })
    assert.deepEqual(kept, { kind: "kept-here", reason: "It can't move to build-box: Codex isn't installed there. Install it on build-box, then move the Thread again." })
    assert.equal(mac.store.execution(placed.session)?.state, "here", "nothing released")
    linux.installed.add("codex")

    linux.signedOut.add("codex")
    const signedOut = await mover(mac, (cid) => (cid === conversation ? checkout : undefined)).move(conversation, move(), undefined, { to: { device: linux.id, name: linux.name } })
    assert.deepEqual(signedOut, { kind: "kept-here", reason: "It can't move to build-box: Codex isn't signed in on build-box. Sign in to it there, or move the Thread on another harness." }, "a harness installed and not signed in refuses at ready, not at its next turn there")
    assert.equal(mac.store.execution(placed.session)?.state, "here", "nothing released")
    linux.signedOut.delete("codex")

    linux.moves = undefined
    const old = await mover(mac, (cid) => (cid === conversation ? checkout : undefined)).move(conversation, move(), undefined, { to: { device: linux.id, name: linux.name } })
    assert.equal(old.kind, "kept-here")
    assert.match(old.kind === "kept-here" ? old.reason : "", /build-box runs a Mako that takes no Thread from another device yet\. Update Mako there/)
    linux.moves = 2

    const off = await mover(mac, (cid) => (cid === conversation ? checkout : undefined)).move(conversation, move(), undefined, { to: { device: randomUUID(), name: "laptop" } })
    assert.equal(off.kind, "kept-here")
    assert.match(off.kind === "kept-here" ? off.reason : "", /That device isn't connected/)
    assert.equal(mac.store.execution(placed.session)?.state, "here", "nothing released")
  }
  // What the owner weighs before anything moves (`CloudMoves.check`), as the place picker's row and `thread_move` say
  // it: each with its one fix, and nothing made, released or cloned on either device.
  {
    const moves = mover(mac, (cid) => (cid === conversation ? checkout : undefined))
    const to = { device: linux.id, name: linux.name }
    const took = linux.took.length
    assert.deepEqual(await moves.check(conversation, to), { kind: "ready" })
    assert.deepEqual(linux.took.slice(took).sort(), ["mako:agents-capabilities", "mako:place-harnesses", "mako:place-reach"], "asked what it takes, its harnesses and whether it reaches the remote; nothing more")
    linux.installed.delete("codex")
    assert.deepEqual(await moves.check(conversation, to), { kind: "harness", reason: "Codex isn't installed on build-box. Install it there, then move the Thread.", block: { kind: "install", harness: "codex", line: "Codex isn't installed on build-box" } })
    linux.installed.add("codex")
    linux.installed.add("claude")
    linux.signedOut.add("codex")
    const signedOut = await moves.check(conversation, to)
    assert.equal(signedOut.kind, "harness")
    assert.deepEqual(signedOut.kind === "harness" && signedOut.block, { kind: "switch", harness: "codex", line: "Codex isn't signed in on build-box", instead: "claude" }, "the nearest harness ready there")
    linux.signedOut.delete("codex")
    linux.installed.delete("claude")
    linux.moves = undefined
    assert.equal((await moves.check(conversation, to)).kind, "update")
    linux.moves = 2
    assert.deepEqual(await moves.check(conversation, { device: randomUUID(), name: "laptop" }), { kind: "unreachable", reason: "laptop didn't answer: That device isn't connected." })
    assert.equal(mac.store.execution(placed.session)?.state, "here", "nothing released by any of it")
  }

  // Harness builds that differ between the devices never keep a Thread or add a step: build-box's Codex is older than
  // the studio's that wrote the session, outside the span either Mako measured, so the session arrives kept and goes on
  // from Mako's transcript there; and the same the other way, the studio's Codex older than build-box's.
  {
    const to = { device: linux.id, name: linux.name }
    const moves = mover(mac, (cid) => (cid === conversation ? checkout : undefined))
    assert.deepEqual(await moves.check(conversation, to), { kind: "ready" }, "nothing weighs a version before it moves")
    linux.newerWriter = "0.164.0"
    const steps: ThreadMoveStep[] = []
    const outcome = await mover(mac, (cid) => (cid === conversation ? checkout : undefined), steps).move(conversation, move(), undefined, { to })
    assert.equal(outcome.kind, "moved", JSON.stringify(outcome))
    assert.deepEqual(steps.map((step) => step.kind), ["packing", "handing-over", "resuming", "moved"], "the same steps as any move")
    const here = join(root, "build-box", "worktrees", "fix")
    assert.equal(linux.opened.at(-1), `codex n-1 in ${here}, from Mako's transcript`, "taken over the kept records, to go on from the transcript")
    assert.equal(linux.store.execution(placed.session)?.state, "here", "build-box runs it")
    linux.newerWriter = undefined
    linux.sessions.set(conversation, { harness: "codex", nativeId: "n-1", nativePath: join(root, "build-box", "kept", "n-1"), cwd: here, currentMode: null })

    mac.newerWriter = "0.170.0"
    const back = await mover(linux, (cid) => (cid === conversation ? here : undefined)).move(conversation, move(), undefined, { to: { device: mac.id, name: mac.name } })
    assert.equal(back.kind, "moved", JSON.stringify(back))
    assert.equal(mac.opened.at(-1), `codex n-1 in ${checkout}, from Mako's transcript`, "back on the studio, from the transcript too")
    assert.equal(mac.store.execution(placed.session)?.state, "here")
    mac.newerWriter = undefined
  }

  // A Thread started on a device and a Thread moved there at the same moment, both in a project it has no clone of:
  // its one checkout finder clones it once, and both work in that clone.
  {
    const laptop = device("laptop")
    let started: Promise<{ folder: string } | { refused: string }> | undefined
    // As `mako:place-checkout` asks for a start, the moment the move asks the device to get ready.
    laptop.onReady = () => void (started = laptop.checkouts.find(remote))
    // The claim is already visible when opening fails. Stop before marking arrival complete, then resume
    // from the journal and the store as a new host would, without another claim, Git read or session open.
    const id = move()
    const stopped = Promise.withResolvers<void>()
    const staged = join(root, "waiting.bin")
    writeFileSync(staged, Buffer.alloc(600_000, 42))
    const source = [{ path: staged, size: 600_000, name: "waiting.bin", mimeType: "application/octet-stream" }]
    const request = randomUUID()
    const tab = mac.sessions.get(conversation)!
    tab.account = "default"
    tab.settings = tuned
    await mac.assets.hold(request, source)
    mac.waiting = { id: request, text: "inspect", assets: mac.assets, attachments: mac.assets.retainPrompt(source, request) }
    laptop.failOpen = true
    laptop.onArrived = () => {
      stopped.resolve()
      throw new Error("Stopped after claim")
    }
    const outcome = await mover(mac, (cid) => (cid === conversation ? checkout : undefined)).move(conversation, id, undefined, { to: { device: laptop.id, name: laptop.name } })
    assert.equal(outcome.kind, "moved", JSON.stringify(outcome))
    const start = await started
    const clones = readdirSync(join(root, "laptop", "projects"))
    assert.deepEqual(clones, ["remote"], "cloned once, for the start and the move both")
    assert.deepEqual(start, { folder: join(root, "laptop", "projects", "remote") }, "the start works in that clone")
    assert.ok(laptop.store.worktrees().some((worktree) => worktree.repoRoot === join(root, "laptop", "projects", "remote")), "and the moved Thread's worktree is of it")
    await stopped.promise
    assert.equal(laptop.invoked.length, 0)
    assert.equal(laptop.store.execution(placed.session)?.state, "here")
    assert.equal((await laptop.arrivals.refuse({ move: id, from: mac.id, reason: "Too late" })).kind, "claimed")
    const rows = laptop.store.worktrees()
    assert.equal(rows.length, 1)
    const restarted = laptop.restart()
    let reads = 0
    laptop.onArrived = undefined
    laptop.readHead = async () => { reads++ }
    await restarted.resume()
    await laptop.restart().resume()
    assert.equal(reads, 0)
    assert.equal(laptop.opened.length, 1)
    assert.deepEqual(laptop.invoked.map((call) => call.channel), ["mako:live-start", "mako:live-prompt"])
    const [, , resumed] = hostCallSchema("mako:live-start").parse(laptop.invoked[0]?.args)
    assert.equal(resumed.account, "default", "the start retains its pin after recovery")
    assert.deepEqual(resumed.tuning, tuned)
    assert.equal(laptop.received, request, "after restart the uploaded file is still bound to the sender")
    assert.ok(laptop.handed)
    assert.equal((await restarted.handOver(laptop.handed)).phase, "done")
    mac.waiting = undefined
    assert.deepEqual(laptop.store.worktrees(), rows)
  }
  // A project folder of several repositories: each repository's worktree moves at its place inside the project's, into
  // a folder of build-box's own that mirrors it, made in a checkout of the whole project there; and back.
  {
    const project = join(root, "studio", "Users", "ada", "shop")
    sh(root, "clone", "--quiet", remote, join(project, "api"))
    sh(root, "clone", "--quiet", remoteWeb, join(project, "web"))
    const thread = join(root, "studio", "Users", "ada", "worktrees", "shop-fix")
    const studioRows: Array<{ path: string; repoRoot: string }> = []
    for (const name of ["api", "web"]) {
      sh(join(project, name), "worktree", "add", "--quiet", "-b", "mako/shop-fix", join(thread, name))
      studioRows.push({ path: join(thread, name), repoRoot: join(project, name) })
    }
    writeFileSync(join(thread, "api", "a.txt"), "one, changed in the api\n")
    writeFileSync(join(thread, "web", "page.html"), "<p>changed in the web</p>\n")
    writeFileSync(join(thread, "web", "memo.txt"), "incoming memo")
    const alternate = join(root, "build-box", "projects", "other-layout")
    sh(root, "clone", "--quiet", remote, join(alternate, "service"))
    sh(root, "clone", "--quiet", remoteWeb, join(alternate, "frontend"))
    writeFileSync(await recipePath(git, recipes, alternate), JSON.stringify({ carry: ["service/.env"] }))
    writeFileSync(join(thread, PROJECT_CHECKOUT_FILE), projectCheckoutText(project))
    writeFileSync(join(thread, "AGENTS.md"), "other device")
    appendFileSync(join(project, "api", ".git", "info", "exclude"), "\n.env\n")
    writeFileSync(join(thread, "api", ".env"), "")
    writeFileSync(join(thread, ".env"), "")
    const dest = join(root, "build-box", "projects", "shop")
    const here = join(root, "build-box", "worktrees", "shop-fix")
    const shop = randomUUID()
    const shopPlaced = mac.store.registerJournal({ conversationId: shop, createdAt: now(), harness: "codex", bindings: [{ provider: "codex", nativeId: "n-shop", path: "/codex/n-shop.jsonl" }] }, mac.store.person())
    const studioMembers = studioRows.map((row) => ({ ...row, base: sh(row.path, "rev-parse", "HEAD") }))
    mac.store.attachWorktree({ path: thread, thread: shopPlaced.thread, repoRoot: project, project, branch: "mako/shop-fix", base: studioMembers[0]!.base }, studioMembers)
    mac.sessions.set(shop, { harness: "codex", nativeId: "n-shop", nativePath: "/codex/n-shop.jsonl", cwd: thread, currentMode: null, account: "default", settings: tuned })
    const shopCheckout = { path: thread, project, worktrees: studioRows.map((row) => ({ path: row.path })) }

    linux.moves = 1
    const older = await mover(mac, (cid) => (cid === shop ? shopCheckout : undefined)).check(shop, { device: linux.id, name: linux.name })
    assert.deepEqual(older, { kind: "update", reason: "build-box runs a Mako that takes a Thread of one repository only. Update Mako there, then move it again." })
    linux.moves = 2

    // Independent ignored bytes survive both a refusal and an eventual claim.
    // Restart after staging so every comparison uses the persisted evidence.
    const independent = Buffer.from([0, 12, 34, 255])
    const afterStage = (target: Device, file: string) => {
      const web = join(root, target.name, "worktrees", "shop-fix", "web")
      target.afterStage = () => {
        delete target.afterStage
        appendFileSync(join(sh(web, "rev-parse", "--path-format=absolute", "--git-common-dir"), "info", "exclude"), "\n" + file + "\n")
        writeFileSync(join(web, file), independent)
        target.arrivals = target.restart()
      }
      return web
    }
    for (const collision of [false, true]) {
      const other = device(collision ? "fresh-ignored" : "fresh-project")
      const file = collision ? "memo.txt" : "different.log"
      const otherWeb = afterStage(other, file)
      let checkouts = 0
      other.beforeGit = (path, args) => {
        if (args.includes("checkout")) checkouts++
        if (!collision && path === otherWeb && args.includes("unbundle")) writeFileSync(join(otherWeb, "new.txt"), "local edit")
      }
      const attempt = move()
      const freshConflict = await mover(mac, () => shopCheckout).move(shop, attempt, undefined, { to: { device: other.id, name: other.name } })
      assert.equal(freshConflict.kind, "kept-here", JSON.stringify(freshConflict))
      assert.equal(checkouts, 0)
      assert.equal(readFileSync(join(otherWeb, "..", "api", "a.txt"), "utf8"), "one\n")
      assert.deepEqual(readFileSync(join(otherWeb, file)), independent)
      if (!collision) assert.equal(readFileSync(join(otherWeb, "new.txt"), "utf8"), "local edit")
      assert.equal(mac.store.execution(shopPlaced.session)?.state, "here")
      assert.equal(other.store.arrivalAnswer(attempt)?.kind, "refused")
      await other.arrivals.resume()
      other.store.close()
    }

    const moveShop = (id: MoveId) => mover(mac, (cid) => (cid === shop ? shopCheckout : undefined)).move(shop, id, undefined, { to: { device: linux.id, name: linux.name } })
    const web = afterStage(linux, "different.log")
    linux.readHead = async (path) => {
      if (path === web) throw new Error("Could not read web HEAD")
    }
    const refused = move()
    const failed = await moveShop(refused)
    assert.ok(failed.kind === "kept-here" && failed.reason.includes("Could not read web HEAD"), JSON.stringify(failed))
    assert.equal(mac.store.execution(shopPlaced.session)?.state, "here")
    assert.equal(linux.store.arrivalAnswer(refused)?.kind, "refused")
    assert.deepEqual(readFileSync(join(web, "different.log")), independent)
    assert.deepEqual(linux.store.worktrees().filter((row) => row.thread === shopPlaced.thread), [])
    await linux.arrivals.resume()
    assert.ok(linux.handed && linux.handed.move === refused)
    assert.equal((await linux.arrivals.handOver(linux.handed)).phase, "refused")
    linux.readHead = undefined
    writeFileSync(await recipePath(git, recipes, dest), JSON.stringify({ carry: ["api/.env", "api/existing"] }))
    for (const member of ["api", "web"]) {
      appendFileSync(join(dest, member, ".git", "info", "exclude"), "\n.env\nexisting\n")
      writeFileSync(join(dest, member, ".env"), "")
    }
    writeFileSync(join(dest, "AGENTS.md"), "local instructions")
    writeFileSync(join(dest, "api", "existing"), "main")
    writeFileSync(join(here, "api", "existing"), "kept")
    linux.failAttach = true
    const rolledBack = move()
    const interruptedWrite = await moveShop(rolledBack)
    linux.failAttach = false
    assert.ok(interruptedWrite.kind === "kept-here" && interruptedWrite.reason.includes("Interrupted after writing checkout rows"), JSON.stringify(interruptedWrite))
    assert.equal(mac.store.execution(shopPlaced.session)?.state, "here")
    assert.equal(linux.store.arrivalAnswer(rolledBack)?.kind, "refused")
    assert.deepEqual(linux.store.worktrees().filter((row) => row.thread === shopPlaced.thread), [], "the claim rolls back its checkout rows too")

    assert.ok(!existsSync(join(here, PROJECT_CHECKOUT_FILE)) && !existsSync(join(here, "api", ".env")), "a failed claim cannot set up the mirror")
    const id = move()
    // The owner may see the claim and move on before the destination finishes the hand-over.
    const starts = linux.invoked.length
    const interrupted = Promise.withResolvers<void>()
    linux.onArrived = () => {
      interrupted.resolve()
      throw new Error("Stopped before starting the project")
    }
    const outcome = await heldCheckout(linux, id, web, () => moveShop(id))
    assert.equal(outcome.kind, "moved", JSON.stringify(outcome))
    await interrupted.promise
    assert.deepEqual(readFileSync(join(web, "different.log")), independent)
    assert.equal(readFileSync(join(web, "memo.txt"), "utf8"), "incoming memo")
    assert.equal(mac.store.execution(shopPlaced.session)?.state, "elsewhere")
    assert.equal(linux.store.execution(shopPlaced.session)?.state, "here")
    linux.onArrived = undefined
    assert.equal(readFileSync(join(here, PROJECT_CHECKOUT_FILE), "utf8"), projectCheckoutText(dest))
    assert.equal((await readProjectRecipe(git, here, recipes)).kind, "recipe")
    assert.equal(readFileSync(join(here, "AGENTS.md"), "utf8"), "local instructions")
    assert.equal(readFileSync(join(here, "api", "existing"), "utf8"), "kept")
    assert.ok(existsSync(join(here, "api", ".env")))
    assert.ok(!existsSync(join(here, "web", ".env")) && !existsSync(join(here, ".env")))
    const loans = await linux.borrowing.borrowing.leases({ borrower: { thread: shopPlaced.thread } })
    assert.deepEqual(loans.map(lease => lease.resource.ref).sort(), ["AGENTS.md", "api/.env"])
    assert.ok(loans.every(lease => lease.grant === CHECKOUT_GRANTS.copy))
    assert.deepEqual((await linux.borrowing.borrowing.grants()).map(grant => grant.id).sort(), [CHECKOUT_GRANTS.copy, CHECKOUT_GRANTS.live])
    const linked = join(here, "api", "via-link")
    const outside = join(root, "outside")
    mkdirSync(outside)
    mkdirSync(join(dest, "api", "via-link"))
    writeFileSync(join(dest, "api", "via-link", "local"), "")
    appendFileSync(join(dest, "api", ".git", "info", "exclude"), "via-link/\n")
    symlinkSync(outside, linked, "junction")
    await linux.borrowing.arrive(shopPlaced.thread, dest, here, [{ path: "api/via-link/local", link: false }, { path: "api/.env", link: false }])
    assert.ok(!existsSync(join(outside, "local")))
    rmSync(linked)
    assert.equal((await linux.borrowing.borrowing.leases({ borrower: { thread: shopPlaced.thread } })).length, loans.length)
    await linux.borrowing.borrowing.revoke(CHECKOUT_GRANTS.copy, { kind: "person", account: LOCAL_ACCOUNT })
    await linux.borrowing.keep()
    await linux.borrowing.arrive(shopPlaced.thread, dest, here, [{ path: "api/.env", link: false }])
    assert.ok(!existsSync(join(here, "api", ".env")) && !existsSync(join(here, "AGENTS.md")))
    assert.deepEqual(await linux.borrowing.borrowing.leases({ borrower: { thread: shopPlaced.thread } }), [])
    assert.deepEqual(await linux.borrowing.borrowing.asks(), [])
    assert.ok(existsSync(join(thread, "api", ".env")) && existsSync(join(dest, "api", ".env")))
    assert.equal(readFileSync(join(here, "api", "existing"), "utf8"), "kept")
    assert.equal(readFileSync(join(here, "api", "a.txt"), "utf8"), "one, changed in the api\n", "the first repository's change came")
    assert.equal(readFileSync(join(here, "web", "page.html"), "utf8"), "<p>changed in the web</p>\n", "and the other's, at its place inside")
    assert.deepEqual(readdirSync(join(root, "build-box", "projects")).filter((entry) => entry.startsWith("shop")), ["shop"], "the project cloned whole, once")
    assert.deepEqual(linux.opened.at(-1), `codex n-shop in ${here}`, "resumed in the project folder there")
    const rows = linux.store.worktrees().filter((worktree) => worktree.thread === shopPlaced.thread)
    assert.deepEqual(rows.map((row) => row.path).sort(), [join(here, "api"), join(here, "web")], "each repository's worktree kept as the Thread's")
    assert.ok(rows.every((row) => worktreeCheckout(row) === here), "and read as one checkout, the project folder there")
    const resumed = linux.sessions.get(shop)
    assert.equal(resumed?.account, "default")
    assert.deepEqual(resumed?.settings, tuned)

    writeFileSync(join(here, "web", "page.html"), "<p>changed again on build-box</p>\n")
    const returnShop = () => mover(linux, (cid) => (cid === shop ? { path: here, project: join(root, "build-box", "projects", "shop"), worktrees: rows.map((row) => ({ path: row.path })).sort((left, right) => left.path.localeCompare(right.path)) } : undefined)).move(shop, move(), undefined, { to: { device: mac.id, name: mac.name } })
    const secondary = join(thread, "web")
    const local = join(secondary, "page.html")
    const original = readFileSync(local)
    const before = linux.store.execution(shopPlaced.session)
    // A replacement clone can match every fact in the departure checkpoint.
    const heldWeb = secondary + "-held"
    const swapWeb = () => {
      renameSync(secondary, heldWeb)
      sh(root, "clone", "--quiet", remoteWeb, secondary)
      sh(secondary, "switch", "-qc", "mako/shop-fix")
      writeFileSync(local, original)
      writeFileSync(join(secondary, "memo.txt"), "incoming memo")
      for (const args of [["rev-parse", "HEAD"], ["branch", "--show-current"], ["remote", "get-url", "origin"], ["ls-files", "--stage"], ["status", "--porcelain"]])
        assert.equal(sh(secondary, ...args), sh(heldWeb, ...args))
    }
    const restoreWeb = () => {
      assert.equal(sh(secondary, "branch", "--show-current"), "mako/shop-fix")
      assert.deepEqual(readFileSync(local), original)
      rmSync(secondary, { recursive: true })
      renameSync(heldWeb, secondary)
    }
    swapWeb()
    const replaced = await returnShop()
    assert.match(replaced.kind === "kept-here" ? replaced.reason : "", /original worktree/)
    assert.deepEqual(linux.store.execution(shopPlaced.session), before)
    restoreWeb()
    writeFileSync(local, "edited while away")
    const conflict = await returnShop()
    assert.match(conflict.kind === "kept-here" ? conflict.reason : "", /Save your local changes/)
    assert.deepEqual(linux.store.execution(shopPlaced.session), before, "a conflict in the secondary checkout stops release")
    assert.equal(readFileSync(local, "utf8"), "edited while away")
    writeFileSync(local, original)
    sh(secondary, "remote", "set-url", "origin", remote)
    const wrong = await returnShop()
    assert.match(wrong.kind === "kept-here" ? wrong.reason : "", /original checkout/)
    assert.deepEqual(linux.store.execution(shopPlaced.session), before)
    sh(secondary, "remote", "set-url", "origin", remoteWeb)
    writeFileSync(join(project, "web", "page.html"), "independent main checkout")
    const api = join(thread, "api")
    const first = join(api, "a.txt")
    const sent = join(here, "api")
    const initial = readFileSync(first)
    writeFileSync(join(sent, "a.txt"), "staged on build-box")
    sh(sent, "add", "a.txt")
    writeFileSync(join(sent, "a.txt"), "changed on build-box")

    // Exercise the real carry encoding with the two checkpoints from this move. Destination mapping can
    // use a Windows root independently of whether that same root can be serialized by the sender.
    const manifest = MoveCarrySchema.parse(JSON.parse(readFileSync(join(sh(sent, "rev-parse", "--absolute-git-dir"), "mako-carry.json"), "utf8")))
    assert.equal(manifest.repositories.length, 2)
    const target = { asked: manifest.folder, here: "D:\\worktrees\\shop" }
    assert.deepEqual(manifest.repositories.map(({ path }) => mapFolder(target, path)), [target.here + "\\api", target.here + "\\web"])
    for (const folder of ["D:\\projects\\shop", "D:/projects/shop", "\\\\server\\share\\shop"]) {
      const separator = folder.includes("/") ? "/" : "\\"
      const repositories = manifest.repositories.map((member, at) => ({ ...member, path: folder + separator + (at ? "web" : "api") }))
      const encoded = JSON.stringify({ ...manifest, folder, repositories })
      const decoded = MoveCarrySchema.parse(JSON.parse(encoded))
      assert.deepEqual(decoded.repositories.map(repo => mapFolder({ asked: decoded.folder, here }, repo.path)), [join(here, "api"), join(here, "web")])
    }

    // A replacement during staging must not receive the first repository's changes either.
    mac.afterStage = () => {
      delete mac.afterStage
      swapWeb()
    }
    const swapped = await returnShop()
    assert.match(swapped.kind === "kept-here" ? swapped.reason : "", /original worktree/)
    assert.equal(linux.store.execution(shopPlaced.session)?.state, "here")
    assert.deepEqual(readFileSync(first), initial)
    restoreWeb()

    linux.dropSecond = true
    const missing = await returnShop()
    linux.dropSecond = false
    assert.match(missing.kind === "kept-here" ? missing.reason : "", /404/)
    assert.deepEqual(readFileSync(first), initial, "a missing second bundle cannot change the first worktree")
    assert.deepEqual(readFileSync(local), original)
    mac.beforeGit = (path, args) => {
      if (path === secondary && args.includes("unbundle")) throw new Error("ENOSPC importing web")
    }
    const full = await returnShop()
    assert.match(full.kind === "kept-here" ? full.reason : "", /Free up space/)
    assert.deepEqual(readFileSync(first), initial)
    assert.deepEqual(readFileSync(local), original)

    mac.beforeGit = (path, args) => {
      if (path === secondary && args.includes("unbundle")) writeFileSync(join(path, "new.txt"), "independent")
    }
    const duringImport = await returnShop()
    assert.match(duringImport.kind === "kept-here" ? duringImport.reason : "", /Save your local changes/)
    assert.deepEqual(readFileSync(first), initial)
    assert.equal(readFileSync(join(secondary, "new.txt"), "utf8"), "independent")
    rmSync(join(secondary, "new.txt"))

    // A local exclusion keeps a new file invisible to the departure comparison. Even an
    // edit made during the second import must stop the project before its first write.
    const excluded = join(sh(api, "rev-parse", "--path-format=absolute", "--git-common-dir"), "info", "exclude")
    const hidden = join(api, "local.txt")
    const incoming = join(sent, "local.txt")
    mkdirSync(join(excluded, ".."), { recursive: true })
    appendFileSync(excluded, "local.txt\n")
    writeFileSync(incoming, "incoming")
    let inserted = false
    mac.beforeGit = (path, args) => {
      if (path === secondary && args.includes("unbundle")) {
        inserted = true
        writeFileSync(hidden, "independent")
      }
    }
    const blocked = await returnShop()
    assert.equal(inserted, true, JSON.stringify(blocked))
    assert.match(blocked.kind === "kept-here" ? blocked.reason : "", /local files/)
    assert.deepEqual(readFileSync(first), initial)
    assert.equal(readFileSync(hidden, "utf8"), "independent")
    assert.deepEqual(readFileSync(local), original)
    assert.equal(linux.store.execution(shopPlaced.session)?.state, "here", "the sender reclaimed the refused move")
    rmSync(hidden)
    rmSync(incoming)

    // Once Git locks the index, a changed backlink must still stop publication.
    const backlink = join(sh(api, "rev-parse", "--absolute-git-dir"), "gitdir")
    const registered = readFileSync(backlink)
    let disconnected = false
    mac.beforeGit = (path, args) => {
      if (path === api && args.includes("diff-index")) {
        disconnected = true
        writeFileSync(backlink, join(secondary, ".git") + "\n")
      }
    }
    const detached = await returnShop()
    writeFileSync(backlink, registered)
    assert.ok(disconnected)
    assert.match(detached.kind === "kept-here" ? detached.reason : "", /original worktree/)
    assert.deepEqual(readFileSync(first), initial)
    assert.deepEqual(readFileSync(local), original)

    // Change the second worktree after all imports and before its replacement.
    let writes = 0
    mac.beforeGit = (path, args) => {
      if (path !== api) return
      if (args.includes("checkout")) writes++
      if (writes && args.includes("rev-parse") && args.at(-1) === "HEAD") {
        assert.equal(readFileSync(first, "utf8"), "changed on build-box")
        writeFileSync(local, "independent edit")
      }
    }
    const edited = await returnShop()
    assert.match(edited.kind === "kept-here" ? edited.reason : "", /Save your local changes/)
    assert.equal(writes, 1)
    assert.equal(readFileSync(first, "utf8"), "changed on build-box")
    assert.equal(readFileSync(local, "utf8"), "independent edit")
    assert.equal(linux.store.execution(shopPlaced.session)?.state, "here")
    mac.beforeGit = undefined
    writeFileSync(local, original)
    const receipt = join(root, mac.name, "moves", "devices", "returns", id, namedUuid(api) + ".json")
    const saved = readFileSync(receipt, "utf8")
    assert.ok(mac.handed)
    for (const altered of [saved.replace(JSON.stringify(api), JSON.stringify(secondary)), saved.replace(mac.handed.move, randomUUID())]) {
      assert.notEqual(altered, saved)
      writeFileSync(receipt, altered)
      const mismatch = await returnShop()
      assert.match(mismatch.kind === "kept-here" ? mismatch.reason : "", /earlier checkout/)
      assert.equal(mac.store.arrivalAnswer(MoveIdSchema.parse(mac.handed.move))?.kind, "refused")
    }
    writeFileSync(receipt, saved)
    sh(api, "add", "a.txt")
    const staged = await returnShop()
    assert.match(staged.kind === "kept-here" ? staged.reason : "", /the index/)
    assert.equal(sh(api, "show", ":a.txt"), "changed on build-box")
    writeFileSync(first, "staged on build-box")
    sh(api, "add", "a.txt")
    writeFileSync(first, "changed on build-box")

    const branch = sh(api, "branch", "--show-current")
    sh(api, "switch", "--quiet", "-c", "independent")
    const switched = await returnShop()
    assert.match(switched.kind === "kept-here" ? switched.reason : "", /the branch/)
    assert.equal(sh(api, "branch", "--show-current"), "independent")
    if (branch) sh(api, "switch", "--quiet", branch)
    else sh(api, "switch", "--quiet", "--detach")
    const head = sh(api, "rev-parse", "HEAD")
    const committed = sh(api, "commit-tree", "HEAD^{tree}", "-p", head, "-m", "independent")
    sh(api, "update-ref", "HEAD", committed)
    const advanced = await returnShop()
    assert.match(advanced.kind === "kept-here" ? advanced.reason : "", /HEAD/)
    assert.equal(sh(api, "rev-parse", "HEAD"), committed)
    sh(api, "update-ref", "HEAD", head)

    // A new attempt can build only on the verified state of the definitively refused one. Lose the
    // host after its first write, before any answer. The original hand-over resumes from its journal.
    writeFileSync(join(sent, "a.txt"), "newer change on build-box")
    const crashed = Promise.withResolvers<void>()
    let applied = false
    mac.beforeGit = (path, args) => {
      if (path !== api) return
      if (args.includes("checkout")) writes++
      if (args.includes("read-tree") && args.at(-2) === "--reset" && args.at(-1) !== "HEAD") applied = true
      if (applied && args.includes("rev-parse") && args.at(-1) === "HEAD") {
        applied = false
        mac.beforeGit = (cwd, command) => { if (cwd === api && command.includes("checkout")) writes++ }
        mac.beforeRefuse = () => {
          mac.beforeRefuse = undefined
          crashed.resolve()
          throw new Error("Stopped before recording a refusal")
        }
        throw new Error("Stopped after the first repository was replaced")
      }
    }
    const returning = returnShop()
    await Promise.race([crashed.promise, returning.then((result) => assert.fail(JSON.stringify(result)))])
    assert.equal(readFileSync(first, "utf8"), "newer change on build-box")
    assert.deepEqual(readFileSync(local), original)
    assert.ok(mac.handed)
    const returningId = MoveIdSchema.parse(mac.handed.move)
    assert.equal(mac.store.arrivalAnswer(returningId), undefined)
    mac.arrivals = mac.restart()
    await mac.arrivals.resume()
    const back = await returning
    assert.equal(mac.store.arrivalAnswer(returningId)?.kind, "claimed", JSON.stringify(back))
    assert.equal(writes, 2, "each attempt wrote the first member once, including recovery")
    assert.equal(sh(api, "show", ":a.txt"), "staged on build-box")
    assert.equal(readFileSync(first, "utf8"), "newer change on build-box")
    assert.equal(readFileSync(join(project, "web", "page.html"), "utf8"), "independent main checkout")
    assert.equal(back.kind, "moved", JSON.stringify(back))
    assert.equal(readFileSync(join(thread, "web", "page.html"), "utf8"), "<p>changed again on build-box</p>\n", "back into the project worktree it left on the studio")
    assert.equal(mac.store.execution(shopPlaced.session)?.state, "here")
    const restarted = linux.restart()
    await restarted.resume()
    assert.ok(linux.handed && linux.handed.move === id)
    assert.equal((await restarted.handOver(linux.handed)).phase, "failed")
    assert.equal(linux.invoked.length, starts, "an interrupted hand-over cannot start a Thread that has moved on")
    assert.deepEqual(linux.store.worktrees().filter((row) => row.thread === shopPlaced.thread), rows)
  }

  console.log("device moves: ok")
} finally {
  server.close()
  rmSync(root, { recursive: true, force: true })
}
