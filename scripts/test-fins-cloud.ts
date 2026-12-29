// A Fin placed in the cloud, on one host with the account and the cloud Thread's host stood in for: the gate that
// keeps `place: cloud` refused as it ships, and, opened, a start reserved, made into its cloud Thread on its own
// machine and placed there with its committed source, each step under the start's one op, through lost answers, a
// refusal, an uncommitted folder and a stop. No network, provider, account or machine is used.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PROTOCOL_VERSION, type Json } from "@mako/protocol"
import { problem } from "@mako/protocol/envelope"
import { type CloudFinAnswer, type CloudFinPlace, type CloudFinPlaced, type CloudFinReservation, type CloudFinStart, cloudFinThread } from "@mako/protocol/cloud-fins"
import { HostJobs } from "@mako/host/base/host-jobs"
import { ORCHESTRATION_VERSION } from "@mako/host/contracts/agents"
import { cloudAvailable, cloudMakoLacks } from "@mako/host/contracts/cloud-placement"
import type { AgentsStartResult } from "@mako/host/contracts/agent-tools"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import type { PlaceLink } from "@mako/host/conversations/agent-places"
import { RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { hostReplyValue } from "@mako/host/contracts/host-operations"
import type { TreeEdgeAsk } from "@mako/protocol/tree-notices"
import { STOP_AGAIN_MS, STOP_ANSWER_BY_MS, STOPS_JOB } from "@mako/host/conversations/away-stops"
import type { CloudFins } from "@mako/host/conversations/agent-deps"
import { type FinSourceStart, sealFinSource } from "@mako/host/conversations/fin-source"
import { processHostConfig } from "@mako/host/host-config"
import { AgentsWorld } from "./lib/agents-world"

const REMOTE = "https://github.com/acme/app"
const SOURCE = sealFinSource({ version: 1, repository: { url: REMOTE, branch: "main" }, commit: "a".repeat(40), cwd: "." })
const FOLDER = "/home/user/app"
const STATUS = { at: 1, day: "2026-11-17", planSandboxes: 2, sandboxCentsPerHour: 120, runningSandboxes: 0, dailySpendCents: 10_000, spentTodayCents: 0, reservedTodayCents: 0 }

/** The account's refusals a case asks for, by step. */
type Refusals = { reserve?: Extract<CloudFinAnswer, { ok: false }>["reason"] }

/** The account, as the cloud start asks it: what each call was, and how it answers, losing an answer on demand. */
function account() {
  const calls: string[] = []
  const reservations = new Map<string, CloudFinReservation>()
  const lose = new Set<"reserve" | "start" | "cancel">()
  /** Steps whose every answer is lost, as an account that never gets one back to this device. */
  const always = new Set<"reserve" | "start" | "cancel">()
  const refuse: Refusals = {}
  const answer = (op: string): CloudFinAnswer => ({ ok: true, reservation: reservations.get(op)!, limits: STATUS })
  const lost = (step: "reserve" | "start" | "cancel") => {
    if (!lose.delete(step) && !always.has(step)) return
    throw new Error(`the account's answer to ${step} was lost`)
  }
  const fins: CloudFins = {
    harnesses: async () => ["codex", "claude"],
    capture: async () => SOURCE,
    reserve: async (start: CloudFinStart) => {
      calls.push(`reserve ${start.op} ${start.inputSha256.slice(0, 8)} ${start.thread}`)
      if (refuse.reserve) return { ok: false, reason: refuse.reserve, limits: STATUS }
      const kept = reservations.get(start.op)
      if (kept && (kept.inputSha256 !== start.inputSha256 || kept.thread !== start.thread)) return { ok: false, reason: "conflict", limits: STATUS }
      if (!kept) reservations.set(start.op, { ...start, by: randomUUID(), at: 1, phase: "reserved", cancel: false, generation: 0, planRevision: 1, leaseUntil: 3_600_001, retireUntil: 3_900_001, reservedCents: 120 })
      lost("reserve")
      return answer(start.op)
    },
    start: async (place: CloudFinPlace): Promise<CloudFinPlaced> => {
      calls.push(`start ${place.op} ${place.repository.url} ${place.harness}`)
      const kept = reservations.get(place.op)
      if (!kept || kept.cancel) return { ok: false, reason: kept ? "cancelled" : "missing", detail: "no reservation to make" }
      reservations.set(place.op, { ...kept, phase: "running", generation: 1 })
      lost("start")
      return { ok: true, thread: place.thread, machine: "m-0123456789abcdef", folder: FOLDER, reservation: reservations.get(place.op)! }
    },
    cancel: async (start: CloudFinStart) => {
      calls.push(`cancel ${start.op}`)
      const kept = reservations.get(start.op)
      if (kept) reservations.set(start.op, { ...kept, cancel: true, phase: kept.phase === "reserved" ? "cancelled" : "retiring" })
      lost("cancel")
      return kept ? answer(start.op) : { ok: false, reason: "missing", limits: STATUS }
    },
  }
  return { fins, calls, reservations, lose, always, refuse }
}

/** The cloud Thread's host, as the Apex's link reaches it: it offers committed sources and starts the Fin it's given. */
function cloudHost(calls: string[]): PlaceLink {
  return {
    self: async () => "00000000-0000-4000-8000-0000000000aa",
    devices: async () => [],
    call: async (target, channel, args): Promise<Json> => {
      assert.equal(target.kind, "cloud", "everything of a cloud start goes to its cloud Thread")
      calls.push(`${channel} ${target.kind === "cloud" ? target.thread : ""}`)
      if (channel === "mako:agents-capabilities") return { orchestration: { version: ORCHESTRATION_VERSION }, slots: { used: 0, of: 1 }, harnesses: ["codex", "claude"], committedSource: 1 }
      if (channel === "mako:agents-place") {
        // SAFETY: `mako:agents-place` carries one AgentsPlaceInput, which the sender parsed against its contract before the call.
        const input = args[0] as { name: string; harness: string; workspace: { folder?: string; remote?: string; source?: { sha256: string } } }
        assert.deepEqual([input.workspace.folder, input.workspace.remote, input.workspace.source?.sha256], [FOLDER, undefined, SOURCE.sha256], "it works in its machine's clone, at its committed source")
        return { child: randomUUID(), name: input.name, harness: input.harness, access: "auto", state: "working", sourceSha256: SOURCE.sha256 }
      }
      if (channel === "mako:agents-cancel") return { cancelled: true }
      throw new Error(`unexpected ${channel}`)
    },
  }
}

const root = await realpath(await mkdtemp(join(tmpdir(), "mako-fins-cloud-")))
const started = (answer: AgentsStartResult) => {
  assert.ok(!("refused" in answer), `refused: ${"refused" in answer ? answer.why : ""}`)
  return answer
}
const refused = (answer: AgentsStartResult) => {
  assert.ok("refused" in answer, "expected a refusal")
  return answer
}
/** Cursor's standing as the tests declare it: a cloud machine doesn't run it; every other harness it does. */
const CLOUD_OF = (harness: string) => (harness === "cursor" ? cloudMakoLacks("Not proven on a machine.") : cloudAvailable("test", "test"))
const START = { brief: { objective: "Fix the parser." }, harness: "codex", name: "parser", place: "cloud", clientKey: "k1" }

async function world(name: string, fins?: CloudFins, link: string[] = [], room: Partial<ConstructorParameters<typeof AgentsWorld>[0]> = {}) {
  return new AgentsWorld({ root: join(root, name), script: () => "Noted.", noRoomWatch: true, away: cloudHost(link), remoteOf: async () => REMOTE, ...(fins && { cloudFins: fins }), ...room })
}

try {
  // Only a proof's host opens them: MAKO_CLOUD_FIN_PROOF on a host sharing the person's ~/.mako is refused outright.
  {
    const socket = join(root, "host.sock")
    // A production host's environment, so the configuration reads no development build (none exists before CI builds one).
    const shared = processHostConfig({ HOME: root, MAKO_PROD: "1", MAKO_WEB_SOCKET: socket, MAKO_PROFILE: "dev", MAKO_CLOUD_FIN_PROOF: "open" })
    assert.ok("refused" in shared && shared.code === 78, "a profile shares the person's ~/.mako: refused")
    const proof = processHostConfig({ HOME: root, MAKO_PROD: "1", MAKO_WEB_SOCKET: socket, MAKO_DATA_ROOT: join(root, "proof-host"), MAKO_CLOUD_URL: "https://cloud.proof.test", MAKO_CLOUD_FIN_PROOF: "open" })
    assert.ok(!("refused" in proof) && proof.environment.isolated && proof.cloudFinProof, "an isolated host opens them when asked, naming its cloud")
    const unnamed = processHostConfig({ HOME: root, MAKO_PROD: "1", MAKO_WEB_SOCKET: socket, MAKO_DATA_ROOT: join(root, "proof-host"), MAKO_CLOUD_FIN_PROOF: "open" })
    assert.ok("refused" in unnamed && unnamed.code === 78 && unnamed.refused.includes("MAKO_CLOUD_URL"), "with no MAKO_CLOUD_URL it would reach the build's own cloud: refused")
    const unasked = processHostConfig({ HOME: root, MAKO_PROD: "1", MAKO_WEB_SOCKET: socket, MAKO_DATA_ROOT: join(root, "proof-host") })
    assert.ok(!("refused" in unasked) && !unasked.cloudFinProof, "and only when asked")
    console.log("proof gate: only an isolated host asked by MAKO_CLOUD_FIN_PROOF, naming a cloud of its own, opens cloud Fins")
  }

  // Closed, as it ships: refused exactly as before, nothing asked of the account.
  {
    const host = await world("closed")
    try {
      const apex = await host.apex("claude")
      const answer = refused(await host.agents.start(apex.caller, { ...START, cwd: host.root }))
      assert.deepEqual([answer.refused, answer.why], ["place-unavailable", "A Fin can't be placed in the cloud yet: name one of the person's devices with device:<name>, or use place: here."])
      assert.equal(host.store.queuedSpawns().length, 0)
      console.log("closed: place: cloud is refused as it ships, and nothing is recorded or sent")
    } finally {
      await host.close()
    }
  }

  // The cloud's room is its own: a device with none of its own sends a Fin there, five Fins whose machines last couldn't
  // be reached hold none of a plan's five places, and five the account counts at work there do.
  {
    const cloud = account()
    let running = 0
    const host = await world("own-room", cloud.fins, [], { finLimit: () => 0, cloudLimits: () => ({ atOnce: 5, running }) })
    try {
      const apex = await host.apex("claude")
      const first = started(await host.agents.start(apex.caller, { ...START, cwd: host.root }))
      assert.equal(first.state, "working", "this device being full holds back no start in the cloud")
      const edge = host.store.edges().of(first.child!)!
      for (let index = 0; index < 5; index += 1) {
        const child = ThreadIdSchema.parse(randomUUID())
        host.store.keepEdge({ ...edge, child, name: `asleep-${index}`, op: `${edge.op}-asleep-${index}`, createdAt: Date.now() - 7 * 24 * 3_600_000, placed: { target: { kind: "cloud", thread: child }, working: true, epoch: 1, unconfirmedAt: 1 } })
      }
      assert.equal(started(await host.agents.start(apex.caller, { ...START, name: "second", clientKey: "k2", cwd: host.root })).state, "working", "nor do Fins whose machines can't be reached")
      running = 5
      const waits = started(await host.agents.start(apex.caller, { ...START, name: "third", clientKey: "k3", cwd: host.root }))
      assert.equal(waits.state, "queued", `machines the account counts at work do: ${JSON.stringify(waits)}`)
      assert.match(waits.why ?? "", /machines the person's cloud plan runs at once are at work; it starts by itself as soon as there's room/)
      console.log("own room: a full device sent Fins to the cloud, unreachable machines held none of its places, and past the plan's number a start waited there")
    } finally {
      await host.close()
    }
  }

  // A cloud Fin whose Thread was archived, or went back to a device, is fenced there for good: the gateway answers
  // every ask of it `fenced` with its own sentence. Its edge closes on that answer, saying why, so the next relink
  // (`knock`) asks it nothing. Before, the fence read as a passing failure: the edge stayed open on the cloud Thread,
  // every relink asked it again, and the Fin read as unconfirmed for good. A return still under way isn't final:
  // its Fin stays open, and is asked again.
  {
    const titles = {
      archived: "This Thread is archived: restore it to work in it again",
      returned: "This Thread went back to its device, which runs it now",
      returning: "This Thread is going back to its device; it takes no work meanwhile",
    }
    for (const [fence, title] of Object.entries(titles)) {
      const cloud = account()
      const lists: string[] = []
      const base = cloudHost([])
      const away: PlaceLink = {
        ...base,
        call: async (target, channel, args, how) => {
          if (channel !== "mako:agents-list") return base.call(target, channel, args, how)
          lists.push(target.kind === "cloud" ? target.thread : "")
          // The gateway's refusal of a call for a Thread under a return, as the Apex's link reads its reply.
          return hostReplyValue({ v: PROTOCOL_VERSION, id: randomUUID(), ok: false, problem: problem("fenced", title, randomUUID(), "not-applied", { status: 409 }) })
        },
      }
      const host = new AgentsWorld({ root: join(root, `fenced-${fence}`), script: () => "Noted.", noRoomWatch: true, away, remoteOf: async () => REMOTE, cloudFins: cloud.fins })
      const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
      try {
        const apex = await host.apex("claude")
        const child = started(await host.agents.start(apex.caller, { ...START, cwd: host.root })).child!
        const edge = () => host.store.edges().of(child)!
        host.agents.knock()
        for (let turn = 0; turn < 400 && !lists.length; turn += 1) await settle()
        for (let turn = 0; turn < 40; turn += 1) await settle()
        assert.equal(lists.length, 1, `${fence}: the relink asked its cloud Thread once`)
        if (fence === "returning") {
          assert.equal(edge().closedAt, undefined, "a return under way may yet be cancelled: its Fin stays open")
          host.agents.knock()
          for (let turn = 0; turn < 400 && lists.length < 2; turn += 1) await settle()
          assert.equal(lists.length, 2, "and the next relink asks again")
          continue
        }
        assert.ok(edge().closedAt, `${fence}: a fenced answer closes its edge`)
        assert.match(edge().closedReason ?? "", fence === "archived" ? /archived/ : /went back to a device/)
        assert.deepEqual([edge().placed?.working, edge().placed?.unconfirmedAt], [false, undefined], "it holds no cloud place, and isn't left unconfirmed")
        // The relink's list came back refused after the fence closed its edge: nothing is kept to confirm it later.
        assert.equal(host.agents["placed"].unconfirmedCloud.has(child), false, `${fence}: no unconfirmed reading is kept for a closed edge`)
        host.agents.knock()
        for (let turn = 0; turn < 40; turn += 1) await settle()
        assert.equal(lists.length, 1, `${fence}: the next relink asks it nothing`)
        const listed = await host.agents.list(apex.caller, {})
        assert.ok(!("refused" in listed))
        assert.equal(lists.length, 1, "nor does agents_list")
      } finally {
        await host.close()
      }
    }
    console.log("fenced: an archived cloud Fin and one gone back to a device closed on the fence and weren't asked again; one still going back stayed open")
  }

  // Its Apex's own calls hear the fence too, each closing the edge as a list does: a message, a read, an answer and
  // a stop. A message and an answer are refused saying why; a stop to an archived Fin reads as stopped, since it runs
  // nowhere, and one to a Fin gone back to a device is refused, since a stop can't reach it there. Neither keeps a
  // stop, so the kept-stop job sends nothing more to that Thread, and no relink asks it.
  {
    const ARCHIVED = "This Thread is archived: restore it to work in it again"
    const RETURNED = "This Thread went back to its device, which runs it now"
    const cases = [["send", ARCHIVED], ["read", ARCHIVED], ["answer", ARCHIVED], ["stop", ARCHIVED], ["stop", RETURNED]] as const
    for (const [call, title] of cases) {
      const fence = title === ARCHIVED ? "archived" : "returned"
      const cloud = account()
      const asked: string[] = []
      const base = cloudHost([])
      const away: PlaceLink = {
        ...base,
        call: async (target, channel, args, how) => {
          if (!["mako:agents-send", "mako:agents-read", "mako:agents-answer", "mako:agents-stop", "mako:agents-list"].includes(channel)) return base.call(target, channel, args, how)
          asked.push(channel)
          return hostReplyValue({ v: PROTOCOL_VERSION, id: randomUUID(), ok: false, problem: problem("fenced", title, randomUUID(), "not-applied", { status: 409 }) })
        },
      }
      let look: (() => void | Promise<void>) | undefined
      const every = HostJobs.prototype.every
      HostJobs.prototype.every = function (this: HostJobs, name, everyMs, run, options) {
        if (name === STOPS_JOB) look = run
        return every.call(this, name, everyMs, run, options)
      }
      const host = new AgentsWorld({ root: join(root, `fenced-${call}-${fence}`), script: () => "Noted.", noRoomWatch: true, away, remoteOf: async () => REMOTE, cloudFins: cloud.fins })
      const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
      const what = `${call}, ${fence}`
      try {
        const apex = await host.apex("claude")
        const child = started(await host.agents.start(apex.caller, { ...START, cwd: host.root })).child!
        const edge = () => host.store.edges().of(child)!
        if (call === "send") {
          const sent = await host.agents.send(apex.caller, { to: "parser", text: "Also check the lexer.", clientKey: "s1" })
          assert.ok("refused" in sent && /archived/.test(sent.why), `${what}: refused saying why, ${JSON.stringify(sent)}`)
        } else if (call === "read") {
          const read = await host.agents.read(apex.caller, { child: "parser" })
          assert.ok("text" in read, `${what}: ${JSON.stringify(read)}`)
        } else if (call === "answer") {
          const answered = await host.agents.answer(apex.caller, { to: "parser", answer: "Eight", clientKey: "a1" })
          assert.ok("refused" in answered && /archived/.test(answered.why), `${what}: refused saying why, ${JSON.stringify(answered)}`)
        } else {
          const stopped = await host.agents.stop(apex.caller, { child: "parser", reason: "not needed" })
          if (fence === "archived") assert.deepEqual(stopped, { stopped: ["parser"] }, `${what}: it runs nowhere, so it's stopped`)
          else assert.ok("refused" in stopped && /went back to a device/.test(stopped.why) && /can't reach it there/.test(stopped.why), `${what}: a stop can't reach it there, ${JSON.stringify(stopped)}`)
        }
        assert.deepEqual(asked, [`mako:agents-${call}`], `${what}: asked its cloud Thread once`)
        assert.ok(edge().closedAt, `${what}: the fence closes its edge`)
        assert.match(edge().closedReason ?? "", fence === "archived" ? /archived/ : /went back to a device/)
        assert.deepEqual([edge().placed?.working, edge().placed?.stop], [false, undefined], `${what}: idle, with no stop kept to send there`)
        await look?.()
        host.agents.knock()
        for (let turn = 0; turn < 40; turn += 1) await settle()
        assert.equal(asked.length, 1, `${what}: neither the stops' job nor a relink asks it again`)
      } finally {
        HostJobs.prototype.every = every
        await host.close()
      }
    }
    console.log("fenced, active: a message, a read, an answer and a stop to a fenced cloud Fin closed its edge, kept no stop, and nothing asked it again")
  }

  // A stop kept while its machine couldn't be reached, then the fence: the relink's list closes the edge, and the stop
  // goes with it. Nothing sends it to that Thread again, and an hour on its Apex isn't told it "was never confirmed
  // stopped", which is false of a Thread that runs nowhere.
  {
    const cloud = account()
    let now = Date.now()
    let fenced = false
    const stops: number[] = []
    const base = cloudHost([])
    const away: PlaceLink = {
      ...base,
      call: async (target, channel, args, how) => {
        if (channel !== "mako:agents-stop" && channel !== "mako:agents-list") return base.call(target, channel, args, how)
        if (channel === "mako:agents-stop") stops.push(now)
        if (!fenced) throw new RuntimeDisconnectedError(true)
        return hostReplyValue({ v: PROTOCOL_VERSION, id: randomUUID(), ok: false, problem: problem("fenced", "This Thread is archived: restore it to work in it again", randomUUID(), "not-applied", { status: 409 }) })
      },
    }
    let look: (() => void | Promise<void>) | undefined
    const every = HostJobs.prototype.every
    HostJobs.prototype.every = function (this: HostJobs, name, everyMs, run, options) {
      if (name === STOPS_JOB) look = run
      return every.call(this, name, everyMs, run, options)
    }
    const host = new AgentsWorld({ root: join(root, "fenced-kept-stop"), script: () => "Noted.", noRoomWatch: true, away, remoteOf: async () => REMOTE, cloudFins: cloud.fins, now: () => now })
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
    try {
      const apex = await host.apex("claude")
      const child = started(await host.agents.start(apex.caller, { ...START, cwd: host.root })).child!
      const edge = () => host.store.edges().of(child)!
      const kept = await host.agents.stop(apex.caller, { child: "parser", reason: "not needed" })
      assert.ok(!("refused" in kept) && kept.pending?.length === 1, JSON.stringify(kept))
      assert.ok(edge().placed?.stop, "a stop kept for a machine that can't be reached")
      fenced = true
      host.agents.knock()
      for (let turn = 0; turn < 400 && edge().closedAt === undefined; turn += 1) await settle()
      assert.ok(edge().closedAt, "the relink's list hears the fence and closes the edge")
      for (let turn = 0; turn < 40; turn += 1) await settle()
      assert.equal(edge().placed?.stop, undefined, "and keeps no stop")
      const sent = stops.length
      for (let pass = 0; pass < 20; pass += 1) {
        now += STOP_AGAIN_MS * 4
        await look?.()
        await settle()
      }
      assert.equal(stops.length, sent, "nothing sends the stop to that Thread again")
      assert.equal(host.prompts.filter((prompt) => prompt.text.includes("was never confirmed stopped")).length, 0, "and its Apex isn't told it never stopped")
      console.log("fenced, kept stop: a stop kept for an unreachable machine went with the edge the fence closed, and was never sent again")
    } finally {
      HostJobs.prototype.every = every
      await host.close()
    }
  }

  // What follows a Fin's edge closing on the fence is what follows any placed Fin's edge moving (`FinRows.childMoved`):
  // its record with the account ends, and its Apex's roster no longer reads it as at work.
  {
    const cloud = account()
    const asks: TreeEdgeAsk[] = []
    let fenced = false
    const base = cloudHost([])
    const away: PlaceLink = {
      ...base,
      call: async (target, channel, args, how) => {
        if (channel !== "mako:agents-list" || !fenced) return base.call(target, channel, args, how)
        return hostReplyValue({ v: PROTOCOL_VERSION, id: randomUUID(), ok: false, problem: problem("fenced", "This Thread is archived: restore it to work in it again", randomUUID(), "not-applied", { status: 409 }) })
      },
    }
    const tree = { open: () => true, edge: async (ask: TreeEdgeAsk) => (asks.push(ask), { ok: true as const }), post: async () => ({ kind: "unserved" as const }) }
    const host = new AgentsWorld({ root: join(root, "fenced-after"), script: () => "Noted.", noRoomWatch: true, away, remoteOf: async () => REMOTE, cloudFins: cloud.fins, tree })
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
    try {
      const apex = await host.apex("claude")
      const fin = started(await host.agents.start(apex.caller, { ...START, cwd: host.root }))
      const edge = () => host.store.edges().of(fin.child!)!
      for (let turn = 0; turn < 400 && !edge().placed?.recorded; turn += 1) await settle()
      assert.ok(edge().placed?.recorded, "on record with the account while at work")
      const reading = () => host.agents.roster(apex.conversation).find((entry) => entry.child?.thread === fin.child)?.child?.state?.kind
      assert.equal(reading(), "working")
      fenced = true
      host.agents.knock()
      for (let turn = 0; turn < 400 && edge().closedAt === undefined; turn += 1) await settle()
      assert.ok(edge().closedAt, "the fence closes its edge")
      for (let turn = 0; turn < 400 && edge().placed?.recorded; turn += 1) await settle()
      assert.deepEqual(asks.filter((ask) => ask.ask === "end").map((ask) => ask.ask === "end" && ask.op), [edge().op], "its record with the account ends")
      assert.equal(edge().placed?.recorded, undefined)
      assert.notEqual(reading(), "working", "and its Apex's roster doesn't read it as at work")
      console.log("fenced, after: its record with the account ended, and its Apex's roster no longer read it as at work")
    } finally {
      await host.close()
    }
  }

  // A fence describes the cloud Thread it was asked of. If the Fin's edge changed while the call was on its way (its
  // place moved to another cloud Thread, or a move of it began), the fence says nothing of where it is now, and its
  // edge stays open. The op guard can't be driven from here: the store never rewrites a kept edge with another op, and
  // the one way a child gets a new op, its edge released and written again as a handed Fin's (`Apexes.hand`), leaves it
  // with no placed cloud record, which the guard's `!placed` turns away first.
  {
    for (const change of ["thread", "moving"] as const) {
      const cloud = account()
      let child = ""
      let host: AgentsWorld | undefined
      const base = cloudHost([])
      const away: PlaceLink = {
        ...base,
        call: async (target, channel, args, how) => {
          if (channel !== "mako:agents-list") return base.call(target, channel, args, how)
          // While the ask is on its way, its edge changes.
          const thread = target.kind === "cloud" ? target.thread : ""
          host!.store.keepPlaced(child, change === "thread" ? { target: { kind: "cloud", thread: "t-00000000000000ff" } } : { moving: { thread, move: randomUUID() } })
          return hostReplyValue({ v: PROTOCOL_VERSION, id: randomUUID(), ok: false, problem: problem("fenced", "This Thread is archived: restore it to work in it again", randomUUID(), "not-applied", { status: 409 }) })
        },
      }
      host = new AgentsWorld({ root: join(root, `fenced-changed-${change}`), script: () => "Noted.", noRoomWatch: true, away, remoteOf: async () => REMOTE, cloudFins: cloud.fins })
      try {
        const apex = await host.apex("claude")
        child = started(await host.agents.start(apex.caller, { ...START, cwd: host.root })).child!
        const listed = await host.agents.list(apex.caller, {})
        assert.ok(!("refused" in listed))
        assert.equal(host.store.edges().of(child)?.closedAt, undefined, `${change}: a fence of the Thread its edge no longer names closes nothing`)
      } finally {
        await host.close()
      }
    }
    console.log("fenced, changed: a fence that came back after its Fin's place or move changed left the edge open")
  }

  // Opened: reserved, made into its cloud Thread on its machine, then placed there, all under one op, digest and Thread.
  {
    const cloud = account()
    const link: string[] = []
    const host = await world("open", cloud.fins, link)
    try {
      const apex = await host.apex("claude")
      const answer = started(await host.agents.start(apex.caller, { ...START, cwd: host.root }))
      assert.equal(answer.state, "working")
      const op = `start:${apex.caller.kind === "agent" ? apex.caller.session : ""}:k1`
      const thread = await cloudFinThread(op)
      assert.deepEqual(cloud.calls.map((call) => call.split(" ")[0]), ["reserve", "start"], "reserved, then made")
      assert.ok(cloud.calls[0]!.endsWith(thread), "under the op's own cloud Thread")
      assert.deepEqual(link, [`mako:agents-capabilities ${thread}`, `mako:agents-place ${thread}`], "then placed there, checked first for committed sources")
      const edge = host.store.edges().all.find((each) => each.placed)
      assert.deepEqual(edge?.placed?.target, { kind: "cloud", thread })
      assert.equal(host.store.queuedSpawns().length, 0, "its row went once its Apex had its record")
      console.log("open: a cloud start is reserved, made into its own cloud Thread and machine, and placed there with its committed source")
    } finally {
      await host.close()
    }
  }

  // A Fin starts a cloud Fin as its lead does. The account holds the Apex a placement names to a Thread the placing
  // device lists, and a Fin listed inside its lead's Thread has no row of its own: the Thread whose row it is goes,
  // never the Fin's, which the account would refuse. A workspace branch is the Fin's source, captured at that branch.
  {
    const cloud = account()
    const reserve = cloud.fins.reserve
    cloud.fins.reserve = async (start) => {
      const answer = await reserve(start)
      return answer.ok ? { ...answer, limits: { ...answer.limits, apexes: true } } : answer
    }
    const captured: [string, FinSourceStart | undefined][] = []
    cloud.fins.capture = async (folder, from) => {
      captured.push([folder, from])
      return SOURCE
    }
    const named: (string | undefined)[] = []
    let listed = ""
    const start = cloud.fins.start
    cloud.fins.start = async (place) => {
      named.push(place.apex)
      if (place.apex !== listed) return { ok: false, reason: "thread", detail: "That Apex isn't one this device runs" }
      return start(place)
    }
    const link: string[] = []
    const host = await world("fin-starts-cloud", cloud.fins, link)
    try {
      const apex = await host.apex("claude", "full")
      listed = host.store.journalPlacement(apex.conversation)!.thread
      const fin = started(await host.agents.start(apex.caller, { brief: { objective: "Run the benchmark." }, harness: "codex", name: "bench", clientKey: "bench", cwd: host.root }))
      assert.ok(fin.conversation, "a Fin here, with its own conversation")
      const finCaller = host.caller(fin.conversation!)
      const finThread = host.store.journalPlacement(fin.conversation!)!.thread
      assert.notEqual(finThread, listed)
      const answer = started(await host.agents.start(finCaller, { ...START, clientKey: "from-fin", cwd: host.root, workspace: { branch: "fin/bench" } }))
      assert.equal(answer.state, "working")
      assert.deepEqual(named, [listed], "the placement names the Thread the device lists, not the Fin that started it")
      assert.deepEqual(captured, [[host.root, { branch: "fin/bench" }]], "its source is the workspace branch's")
      const edge = host.store.edges().all.find((each) => each.placed)
      assert.equal(edge?.parent, finThread, "and it's the Fin's own Fin, reporting to it")
      // Its lead, starting one itself, names its own Thread as it always did.
      started(await host.agents.start(apex.caller, { ...START, clientKey: "from-lead", cwd: host.root }))
      assert.deepEqual(named, [listed, listed])
      assert.deepEqual(captured[1], [host.root, undefined], "with no workspace, the folder's own committed source")
      // A base and no branch starts from the base's pushed tip, as a local start makes its worktree from base; never ignored.
      started(await host.agents.start(apex.caller, { ...START, clientKey: "from-base", cwd: host.root, workspace: { base: "origin/release" } }))
      assert.deepEqual(captured[2], [host.root, { base: "origin/release" }], "a base alone is the source's start")
      started(await host.agents.start(apex.caller, { ...START, clientKey: "both", cwd: host.root, workspace: { branch: "fin/next", base: "main" } }))
      assert.deepEqual(captured[3], [host.root, { branch: "fin/next" }], "with both, the branch it works on")
      cloud.fins.capture = async () => { throw new Error("The Fin's committed source could not be verified (unpublished in web).") }
      const tag = refused(await host.agents.start(apex.caller, { ...START, clientKey: "from-tag", cwd: host.root, workspace: { base: "v1.0" } }))
      assert.equal(tag.refused, "place-unavailable")
      assert.match(tag.why, /from the base v1\.0 starts from the pushed tip of the branch v1\.0 .*unpublished in web.*a tag or a commit can't be its base/, "a base that isn't a pushed branch is refused, saying why")
      console.log("a Fin's cloud Fin: placed under the Thread this device lists, from its workspace branch's source")
    } finally {
      await host.close()
    }
  }

  // A lost answer at each account step: the start is asked again under the same op and digest, never twice reserved.
  for (const step of ["reserve", "start"] as const) {
    const cloud = account()
    const host = await world(`lost-${step}`, cloud.fins)
    try {
      const apex = await host.apex("claude")
      cloud.lose.add(step)
      const first = started(await host.agents.start(apex.caller, { ...START, cwd: host.root }))
      assert.equal(first.state, "queued", "whether it was made isn't known: its row stays")
      assert.equal(host.store.queuedSpawns().length, 1)
      const again = started(await host.agents.start(apex.caller, { ...START, cwd: host.root }))
      assert.ok(again.state === "working" || again.state === "queued")
      // A place freeing drains what waits: the row is asked again under its op.
      host.agents.capacityChanged()
      for (let turn = 0; turn < 200 && !host.store.edges().all.some((each) => each.placed); turn++) await new Promise((resolve) => setTimeout(resolve, 10))
      const reserves = cloud.calls.filter((call) => call.startsWith("reserve "))
      assert.equal(new Set(reserves).size, 1, "every reserve was the same start: one op, one digest, one Thread")
      assert.equal(cloud.reservations.size, 1, "and the account holds one reservation")
      assert.ok(host.store.edges().all.some((each) => each.placed), "and it was placed once the answers came")
      console.log(`lost ${step} answer: asked again under the same op and digest, one reservation, then placed`)
    } finally {
      await host.close()
    }
  }

  // The account's refusal reads as its reason; an uncommitted folder is refused before anything leaves.
  {
    const cloud = account()
    cloud.refuse.reserve = "slots"
    const host = await world("refused", cloud.fins)
    try {
      const apex = await host.apex("claude")
      const full = refused(await host.agents.start(apex.caller, { ...START, cwd: host.root }))
      assert.equal(full.refused, "budget")
      assert.match(full.why, /plan runs as many cloud machines at once/)
      const uncommitted = account()
      uncommitted.fins.capture = async () => { throw new Error("the folder has uncommitted changes") }
      const other = await world("uncommitted", uncommitted.fins)
      try {
        const apex2 = await other.apex("claude")
        const answer = refused(await other.agents.start(apex2.caller, { ...START, cwd: other.root }))
        assert.equal(answer.refused, "place-unavailable")
        assert.match(answer.why, /committed, pushed source.*uncommitted changes/)
        assert.deepEqual(uncommitted.calls, [], "nothing asked of the account")
        assert.equal(other.store.queuedSpawns().length, 0)
      } finally {
        await other.close()
      }
      console.log("refusals: a full plan reads as budget with the account's reason; an uncommitted folder is refused before anything leaves")
    } finally {
      await host.close()
    }
  }

  // A project folder of several repositories: its machine makes the folder's own path, the first repository at its
  // place and the others cloned beside it, under one op and digest; a cloud from before folders gives back its reservation.
  {
    const PROJECT = "/home/user/project"
    const project = sealFinSource({ version: 1, repository: { url: REMOTE, branch: "main" }, commit: "a".repeat(40), cwd: ".", project: { path: "app", others: [{ path: "web", repository: { url: "https://github.com/acme/web", branch: "main" }, commit: "b".repeat(40) }] } })
    for (const folders of [false, true]) {
      const cloud = account()
      cloud.fins.capture = async () => project
      const placedAt: (string | undefined)[] = []
      const reserve = cloud.fins.reserve
      cloud.fins.reserve = async (start) => {
        const answer = await reserve(start)
        return answer.ok && folders ? { ...answer, limits: { ...answer.limits, folders: true } } : answer
      }
      cloud.fins.start = async (place) => {
        cloud.calls.push(`start ${place.op} ${place.repository.url} ${place.harness}`)
        placedAt.push(place.folder)
        const kept = cloud.reservations.get(place.op)!
        cloud.reservations.set(place.op, { ...kept, phase: "running", generation: 1 })
        return { ok: true, thread: place.thread, machine: "m-0123456789abcdef", folder: place.folder ?? FOLDER, reservation: cloud.reservations.get(place.op)! }
      }
      const link: [string, Json | undefined][] = []
      const host = new AgentsWorld({ root: join(root, `project-${folders}`), script: () => "Noted.", noRoomWatch: true, remoteOf: async () => undefined, cloudFins: cloud.fins, away: {
        self: async () => "00000000-0000-4000-8000-0000000000aa",
        devices: async () => [],
        call: async (_target, channel, args): Promise<Json> => {
          link.push([channel, args[0]])
          if (channel === "mako:agents-capabilities") return { orchestration: { version: ORCHESTRATION_VERSION }, slots: { used: 0, of: 1 }, harnesses: ["codex", "claude"], committedSource: 1, projectSource: 1 }
          if (channel === "mako:move-ready") return { folder: `${PROJECT}/app` }
          // SAFETY: `mako:agents-place` carries one AgentsPlaceInput, which the sender parsed against its contract before the call.
          const input = args[0] as { name: string; harness: string; workspace: { folder?: string; source?: { sha256: string } } }
          assert.deepEqual([input.workspace.folder, input.workspace.source?.sha256], [`${PROJECT}/app`, project.sha256], "it's placed at its first repository's folder, with the project's source")
          return { child: randomUUID(), name: input.name, harness: input.harness, access: "auto", state: "working", sourceSha256: project.sha256 }
        },
      } })
      try {
        const apex = await host.apex("claude")
        const answer = await host.agents.start(apex.caller, { ...START, cwd: PROJECT })
        if (!folders) {
          assert.ok("refused" in answer && answer.why.includes("folder of several repositories") && answer.why.includes("(app, web)"), JSON.stringify(answer))
          assert.equal([...cloud.reservations.values()][0]?.phase, "cancelled", "its reservation is given back")
          assert.deepEqual(link, [], "and nothing is made or placed")
          continue
        }
        started(answer)
        assert.deepEqual(placedAt, [`${PROJECT}/app`], "the account makes its machine at the first repository's own folder")
        assert.deepEqual(link.map(([channel]) => channel), ["mako:agents-capabilities", "mako:move-ready", "mako:agents-place"])
        assert.deepEqual(link[1]![1], { folder: `${PROJECT}/app`, repositories: [{ path: `${PROJECT}/web`, url: "https://github.com/acme/web", branch: "main" }], harnesses: ["codex"] })
        const edge = host.store.edges().all.find((each) => each.placed)
        assert.ok(edge, "placed")
      } finally {
        await host.close()
      }
    }
    // A folder no machine can make at its own path (a Windows one, a network share's, one outside a home folder) is
    // made where its first repository's name says, in lowercase, as a moved Thread's is (`cloudRootOf`): each
    // repository at its place there, and nothing of the device's path is sent.
    for (const [from, there] of [
      ["/srv/project", "/home/mako/projects/acme/app"],
      ["C:\\Users\\someone\\Größe 1\\project", "/home/mako/projects/acme/app"],
      ["c:/Users/someone/project/", "/home/mako/projects/acme/app"],
      ["\\\\server\\share\\project\\", "/home/mako/projects/acme/app"],
    ] as const) {
      const named = sealFinSource({ ...project, repository: { url: "https://github.com/Acme/App", branch: "main" } })
      const cloud = account()
      cloud.fins.capture = async () => named
      const sent: CloudFinPlace[] = []
      const reserve = cloud.fins.reserve
      cloud.fins.reserve = async (start) => {
        const answer = await reserve(start)
        return answer.ok ? { ...answer, limits: { ...answer.limits, folders: true } } : answer
      }
      cloud.fins.start = async (place) => {
        sent.push(place)
        const kept = cloud.reservations.get(place.op)!
        cloud.reservations.set(place.op, { ...kept, phase: "running", generation: 1 })
        return { ok: true, thread: place.thread, machine: "m-0123456789abcdef", folder: place.folder ?? FOLDER, reservation: cloud.reservations.get(place.op)! }
      }
      const link: [string, Json | undefined][] = []
      const host = new AgentsWorld({ root: join(root, `project-there-${randomUUID()}`), script: () => "Noted.", noRoomWatch: true, remoteOf: async () => undefined, cloudFins: cloud.fins, away: {
        self: async () => "00000000-0000-4000-8000-0000000000aa",
        devices: async () => [],
        call: async (_target, channel, args): Promise<Json> => {
          link.push([channel, args[0]])
          if (channel === "mako:agents-capabilities") return { orchestration: { version: ORCHESTRATION_VERSION }, slots: { used: 0, of: 1 }, harnesses: ["codex", "claude"], committedSource: 1, projectSource: 1 }
          if (channel === "mako:move-ready") return { folder: `${there}/app` }
          // SAFETY: `mako:agents-place` carries one AgentsPlaceInput, which the sender parsed against its contract before the call.
          const input = args[0] as { name: string; harness: string }
          return { child: randomUUID(), name: input.name, harness: input.harness, access: "auto", state: "working", sourceSha256: named.sha256 }
        },
      } })
      try {
        const apex = await host.apex("claude")
        started(await host.agents.start(apex.caller, { ...START, cwd: from }))
        assert.deepEqual(sent.map((each) => each.folder), [`${there}/app`], `${from}: the account makes its machine at the first repository's place in the folder its name gives`)
        assert.deepEqual(link.map(([channel]) => channel), ["mako:agents-capabilities", "mako:move-ready", "mako:agents-place"])
        assert.deepEqual(link[1]![1], { folder: `${there}/app`, repositories: [{ path: `${there}/web`, url: "https://github.com/acme/web", branch: "main" }], harnesses: ["codex"] }, `${from}: the others are cloned beside it`)
        // SAFETY: `mako:agents-place` carries one AgentsPlaceInput, which the sender parsed against its contract before the call.
        assert.equal((link[2]![1] as { workspace: { folder?: string } }).workspace.folder, `${there}/app`, `${from}: the Fin works there`)
        const wire = JSON.stringify([sent, link])
        assert.ok(!wire.includes("\\") && !/(?<![a-z])[a-z]:\//i.test(wire) && !wire.includes("someone") && !wire.includes("/srv/"), `${from}: no folder of the device's goes to the cloud: ${wire}`)
        const edge = host.store.edges().all.find((each) => each.placed)
        assert.ok(edge?.placed?.target.kind === "cloud", `${from}: its lead keeps it as placed in the cloud`)
      } finally {
        await host.close()
      }
    }
    // One repository from a Windows folder: the machine clones it at the folder its name gives, and is sent none.
    {
      const cloud = account()
      const sent: CloudFinPlace[] = []
      const start = cloud.fins.start
      cloud.fins.start = async (place) => {
        sent.push(place)
        return start(place)
      }
      const host = await world("windows-one", cloud.fins)
      try {
        const apex = await host.apex("claude")
        started(await host.agents.start(apex.caller, { ...START, cwd: "C:\\Users\\someone\\app" }))
        assert.deepEqual(sent.map((each) => [each.repository.url, each.folder]), [[REMOTE, undefined]], "its repository, with no folder of the device's")
      } finally {
        await host.close()
      }
    }
    console.log("project folder: its machine makes the folder's own path, or one its first repository names for a Windows folder or one outside a home folder, with each repository at its place; one repository from a Windows folder sends no folder")
  }

  // A stop of a Fin whose machine never answers: sent again ever later for an hour, then no more. Its Apex is told once
  // that nobody confirmed it, it's recorded as stopped nowhere, and it holds none of the cloud's places. Once the
  // machine is heard from the stop goes to it, and only its answer closes the Fin.
  {
    const cloud = account()
    let now = Date.now()
    let machine: "silent" | "up" = "silent"
    let child = ""
    let sent = 0
    const base = cloudHost([])
    const away: PlaceLink = {
      ...base,
      call: async (target, channel, args) => {
        if (channel === "mako:agents-stop") {
          sent += 1
          if (machine === "silent") throw new RuntimeDisconnectedError(true)
          return { stopped: ["parser"] }
        }
        if (channel === "mako:agents-list") {
          if (machine === "silent") throw new RuntimeDisconnectedError(true)
          return { children: [{ child, name: "parser", state: { kind: "working", since: 1 }, said: { owner: 1, seq: 1 } }] }
        }
        return base.call(target, channel, args)
      },
    }
    let look: (() => void | Promise<void>) | undefined
    const every = HostJobs.prototype.every
    HostJobs.prototype.every = function (this: HostJobs, name, everyMs, run, options) {
      if (name === STOPS_JOB) look = run
      return every.call(this, name, everyMs, run, options)
    }
    const host = new AgentsWorld({ root: join(root, "stop-unanswered"), script: () => "Noted.", noRoomWatch: true, away, remoteOf: async () => REMOTE, cloudFins: cloud.fins, cloudLimits: () => ({ atOnce: 1, running: 0 }), now: () => now })
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
    const paused = () => host.jobs.list().find((job) => job.name === STOPS_JOB)?.paused
    const pass = async (ms: number) => {
      for (const end = now + ms; now < end; ) {
        // A paused job runs nothing, however long it is.
        if (paused()) return void (now = end)
        now += STOP_AGAIN_MS
        await look!()
        await settle()
      }
    }
    const notes = () => host.prompts.filter((prompt) => prompt.text.includes("fin:parser was never confirmed stopped"))
    try {
      const apex = await host.apex("claude")
      assert.equal(paused(), true, "with no stop kept, nothing looks for one")
      child = started(await host.agents.start(apex.caller, { ...START, cwd: host.root })).child!
      const edge = () => host.store.edges().of(child)!
      const answer = await host.agents.stop(apex.caller, { child: "parser", reason: "not needed" })
      assert.ok(!("refused" in answer) && answer.stopped.length === 0 && /within the hour you're told/.test(answer.pending?.[0]?.why ?? ""), JSON.stringify(answer))
      assert.match(answer.pending?.[0]?.why ?? "", /^The cloud can't be reached now, .* it goes once the cloud answers,/, "the place named as a sentence reads it")
      assert.equal(paused(), false, "a kept stop is looked at by itself, whatever else the host does")
      await pass(STOP_ANSWER_BY_MS - 5 * 60_000)
      assert.ok(sent >= 5 && sent <= 8, `an hour's sends back off: ${sent}`)
      assert.equal(edge().placed?.stop?.unanswered, undefined, "and it isn't given up on before the hour")
      await pass(10 * 60_000)
      assert.ok(edge().placed?.stop?.unanswered, "past it, it is")
      assert.equal(edge().closedAt, undefined, "and it isn't recorded as stopped, since nobody knows")
      for (let turn = 0; turn < 400 && !notes().length; turn += 1) await settle()
      assert.equal(notes().length, 1, "its Apex is told")
      assert.match(notes()[0]!.text, /whether it still runs there isn't known/)
      const status = await host.agents.status(apex.caller, {})
      assert.match(JSON.stringify(status), /hasn't answered since, so whether it still runs there isn't known/, "and agents_status says it")
      assert.equal(started(await host.agents.start(apex.caller, { ...START, name: "next", clientKey: "next", cwd: host.root })).state, "working", "it holds none of the cloud's places: the plan's only one takes the next Fin")
      for (let turn = 0; turn < 400 && !paused(); turn += 1) await pass(STOP_AGAIN_MS)
      const over = sent
      await pass(24 * 60 * 60_000)
      assert.equal(sent, over, "a day later nothing more was sent")
      assert.equal(paused(), true, "and nothing looks")
      await host.restart()
      await settle()
      await pass(60 * 60_000)
      assert.deepEqual([sent, notes().length], [over, 1], "nor after a restart, which tells its Apex nothing again")
      // Its Apex stops it again: a new stop, sent at once and waited for as the first was.
      const again = await host.agents.stop(apex.caller, { child: "parser" })
      assert.ok(!("refused" in again) && again.pending?.length === 1)
      assert.equal(sent, over + 1)
      assert.equal(edge().placed?.stop?.unanswered, undefined)
      await pass(2 * 60 * 60_000)
      assert.ok(edge().placed?.stop?.unanswered, "which ends the same way")
      // The machine is up again and says it holds the Fin: the stop goes, and its answer closes it.
      machine = "up"
      await host.agents.list(apex.caller, {})
      for (let turn = 0; turn < 400 && edge().closedAt === undefined; turn += 1) await settle()
      assert.ok(edge().closedAt, "its machine heard from, the stop reached it and it says it stopped")
      assert.deepEqual([edge().placed?.stop, edge().placed?.working], [undefined, false])
      console.log(`stop, never answered: ${over} sends in its hour, then none for a day; its Apex was told once, nothing said it stopped, and it went once the machine was heard from`)
    } finally {
      HostJobs.prototype.every = every
      await host.close()
    }
  }

  // An account that keeps failing to answer isn't asked at every drain: the first time again at once, then after a
  // wait that doubles. Before, each drain asked again, about twice a second for as long as the account failed.
  {
    const cloud = account()
    const host = await world("lost-again", cloud.fins)
    try {
      const apex = await host.apex("claude")
      cloud.always.add("reserve")
      assert.equal(started(await host.agents.start(apex.caller, { ...START, cwd: host.root })).state, "queued")
      const reserves = () => cloud.calls.filter((call) => call.startsWith("reserve ")).length
      // Ends and places freeing come often while Fins work: each drains the queue.
      const until = performance.now() + 3_000
      while (performance.now() < until) {
        host.agents.capacityChanged()
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const asked = reserves()
      assert.ok(asked <= 4, `the account was asked ${asked} times in 3 seconds of drains`)
      // Once it answers, the start goes at its next try, within the wait.
      cloud.always.delete("reserve")
      for (let turn = 0; turn < 600 && !host.store.edges().all.some((each) => each.placed); turn++) {
        host.agents.capacityChanged()
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      assert.ok(host.store.edges().all.some((each) => each.placed), "placed once the account answered")
      assert.equal(new Set(cloud.calls.filter((call) => call.startsWith("reserve "))).size, 1, "every ask was the same start")
      console.log(`lost answers again: the account was asked ${asked} times in 3 s of drains, then the start was placed`)
    } finally {
      await host.close()
    }
  }

  // A stop before the start was made: the account's cancel settles it, and nothing is placed.
  {
    const cloud = account()
    const link: string[] = []
    const host = await world("stop-unmade", cloud.fins, link)
    try {
      const apex = await host.apex("claude")
      // The account reserves it each time, and its answer never comes back.
      cloud.always.add("reserve")
      assert.equal(started(await host.agents.start(apex.caller, { ...START, cwd: host.root })).state, "queued")
      const op = [...cloud.reservations.keys()][0]!
      assert.deepEqual(await host.agents.stop(apex.caller, { child: "parser", reason: "not needed" }), { stopped: ["parser"] })
      assert.ok(cloud.calls.includes(`cancel ${op}`), "the account was told: a reservation may exist though its answer never came")
      assert.equal(cloud.reservations.get(op)?.phase, "cancelled", "never made: its reservation is closed")
      assert.equal(host.store.queuedSpawns().length, 0, "and its row is settled")
      assert.deepEqual(link, [], "nothing was asked of a cloud Thread that was never made")
      console.log("stop, never made: a cloud start whose reservation's answer was lost is cancelled by the account, and nothing is placed")
    } finally {
      await host.close()
    }
  }

  // A stop of a start made into its cloud Thread whose answer never came: the account retires it, and its Thread is told.
  {
    const cloud = account()
    const link: string[] = []
    const host = await world("stop-made", cloud.fins, link)
    try {
      const apex = await host.apex("claude")
      cloud.always.add("start")
      assert.equal(started(await host.agents.start(apex.caller, { ...START, cwd: host.root })).state, "queued")
      const op = [...cloud.reservations.keys()][0]!
      assert.equal(cloud.reservations.get(op)?.phase, "running", "made, though its answer was lost")
      assert.deepEqual(await host.agents.stop(apex.caller, { child: "parser", reason: "not needed" }), { stopped: ["parser"] })
      assert.equal(cloud.reservations.get(op)?.phase, "retiring", "the account retires its machine: never called stopped by a clock")
      assert.ok(link.some((call) => call.startsWith("mako:agents-cancel")), "and its cloud Thread is told, so a start that reaches it after won't run")
      assert.ok(!link.some((call) => call.startsWith("mako:agents-place")), "nothing was placed")
      assert.equal(host.store.queuedSpawns().length, 0)
      console.log("stop, made: a cloud start made into its machine is retired by the account and stopped at its cloud Thread")
    } finally {
      await host.close()
    }
  }

  // The same, its machine never answering: once the account says the reservation settled there's no machine left, so the
  // stop is over without one.
  {
    const cloud = account()
    const cancel = cloud.fins.cancel
    let settled = false
    cloud.fins.cancel = async (start) => {
      const answer = await cancel(start)
      return answer.ok && settled ? { ...answer, reservation: { ...answer.reservation, phase: "settled" } } : answer
    }
    const base = cloudHost([])
    const host = new AgentsWorld({ root: join(root, "stop-settled"), script: () => "Noted.", noRoomWatch: true, remoteOf: async () => REMOTE, cloudFins: cloud.fins, away: { ...base, call: async (target, channel, args) => {
      if (channel === "mako:agents-cancel") throw new RuntimeDisconnectedError(true)
      return base.call(target, channel, args)
    } } })
    try {
      const apex = await host.apex("claude")
      cloud.always.add("start")
      assert.equal(started(await host.agents.start(apex.caller, { ...START, cwd: host.root })).state, "queued")
      const waits = await host.agents.stop(apex.caller, { child: "parser" })
      assert.ok(!("refused" in waits) && waits.stopped.length === 0 && waits.pending?.length === 1, "retiring isn't stopped")
      assert.equal(host.store.queuedSpawns().length, 1)
      settled = true
      assert.deepEqual(await host.agents.stop(apex.caller, { child: "parser" }), { stopped: ["parser"] })
      assert.equal(host.store.queuedSpawns().length, 0)
      console.log("stop, machine retired: a start whose machine never answered its stop is settled once the account says that machine is gone")
    } finally {
      await host.close()
    }
  }

  // A harness a cloud machine doesn't run (`HarnessDefinition.cloud`, here Cursor's): named for the cloud, by the Apex,
  // it's refused with why and the nearest harness that runs there, nothing asked of the account; only inherited (its
  // Apex's own) it goes to that harness, the answer saying so. Never a silent failure on the machine, never Cursor.
  {
    const cloud = account()
    cloud.fins.harnesses = async () => ["codex", "claude", "cursor"]
    const link: string[] = []
    const host = new AgentsWorld({ root: join(root, "no-cloud"), script: () => "Noted.", noRoomWatch: true, away: cloudHost(link), remoteOf: async () => REMOTE, cloudFins: cloud.fins, cloud: CLOUD_OF })
    try {
      const apex = await host.apex("claude")
      const named = refused(await host.agents.start(apex.caller, { ...START, harness: "cursor", cwd: host.root }))
      assert.deepEqual([named.refused, named.why], ["place-unavailable", "Cursor can't run in the cloud yet: Not proven on a machine. Tell the person, and offer Claude in the cloud (harness: claude) or Cursor on this device (place: here)."])
      assert.deepEqual([cloud.calls, link, host.store.queuedSpawns().length], [[], [], 0], "nothing reserved, made, placed or queued")
      const lead = await host.apex("cursor")
      const inherited = started(await host.agents.start(lead.caller, { brief: { objective: "Fix the lexer." }, name: "lexer", place: "cloud", clientKey: "k2", cwd: host.root }))
      assert.equal(inherited.note, "Cursor can't run in the cloud yet, so it runs on Claude, the person's next harness that does.")
      assert.ok(cloud.calls.some((call) => call.startsWith("start ") && call.endsWith(" claude")), "made on the harness that runs there")
      const status = await host.agents.status(apex.caller, {})
      assert.ok(!("refused" in status) && status.room.cloud?.runs.includes("claude") && status.room.cloud.not?.includes("cursor"), "agents_status says which harnesses run in the cloud")
      assert.deepEqual(host.agents.capabilities().cloud?.not, ["cursor"], "and so does the place's capabilities answer")
      console.log("no cloud: a harness a cloud machine doesn't run is refused by name with the nearest that does, and an inherited one goes to that one")
    } finally {
      await host.close()
    }
  }

  // On a cloud machine only the harnesses that run there are here: a Fin named for Cursor is refused with why, a Fin
  // its Cursor Apex starts goes to the nearest, and a move to Cursor is refused the same way.
  {
    const host = new AgentsWorld({ root: join(root, "machine"), script: () => "Noted.", noRoomWatch: true, cloud: CLOUD_OF, harnesses: ["claude", "codex", "grok", "opencode", "devin", "antigravity"] })
    try {
      const apex = await host.apex("claude")
      const named = refused(await host.agents.start(apex.caller, { brief: { objective: "Fix it." }, harness: "cursor", name: "fix", clientKey: "m1", cwd: host.root }))
      assert.deepEqual([named.refused, named.why], ["unknown-harness", "Cursor can't run in the cloud yet: Not proven on a machine. Tell the person, and offer Claude in the cloud (harness: claude) or Cursor on one of their devices (place: device:<name>)."])
      const lead = await host.apex("cursor")
      const inherited = started(await host.agents.start(lead.caller, { brief: { objective: "Fix it." }, name: "fix", clientKey: "m2", cwd: host.root }))
      assert.match(inherited.runsOn ?? inherited.note ?? "", /Claude|claude/)
      assert.match(inherited.note ?? "", /^Cursor can't run in the cloud yet, so it runs on Claude/)
      const moved = await host.agents.move(lead.caller, { child: "fix", harness: "cursor", clientKey: "m3" })
      assert.ok("refused" in moved && moved.why === "Cursor can't run in the cloud yet: Not proven on a machine. Tell the person, and offer Claude in the cloud (harness: claude) or leaving it on the harness it runs on.", "a move to it is refused the same way")
      console.log("on a machine: Cursor is refused by name with the nearest harness, an inherited start goes there, and a move to it is refused")
    } finally {
      await host.close()
    }
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
console.log("cloud Fins: all passed")
