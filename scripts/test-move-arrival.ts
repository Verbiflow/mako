import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import type { ReceivedRecords } from "@mako/sessions/record-sync"
import { arriveMove, MoveArrivalInputSchema, readyForMove, type ArrivingSession, type MoveArrivalDeps } from "@mako/host/conversations/move-arrival"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { DeviceIdSchema, HandoffSchema, MoveIdSchema, RuntimeIdSchema } from "@mako/host/contracts/thread-execution"
import { ThreadStore } from "@mako/host/threads/store"
import { RuntimeUpdates } from "@mako/host/harnesses/runtime-updates"
import type { ProviderUpdateSource } from "@mako/host/harnesses/update-source"
import { resumesFromWindows } from "@mako/host/harnesses/live-capabilities"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { installedReading } from "@mako/host/conversations/kept-resume"
import { DiscoveryProcesses } from "@mako/host/harnesses/discovery-process"
import { joinSpans, restoreGate } from "@mako/sessions/record-writers"

/**
 * A Thread arriving on a cloud machine opens each Session there before it answers, so the device asks the cloud to
 * claim only a move whose harnesses started: one that can't start fails the arrival, naming the harness and, when the
 * account gave the machine no sign-in for it, the setting that does. Records are written before anything opens.
 */

const root = mkdtempSync(join(tmpdir(), "mako-move-arrival-"))
const git = new Git()
try {
  const folder = join(root, "work")
  await git.output(root, ["init", "-q", folder])
  const gitDir = join(folder, ".git")
  const checkpoint = { version: 1 as const, sha256: "a".repeat(64), bytes: 1, head: "b".repeat(40), index: "c".repeat(40), work: "d".repeat(40) }
  const arriving = (failing: Record<string, string>, signedIn: Record<string, boolean | undefined>) => {
    const order: string[] = []
    const opened: ArrivingSession[] = []
    const deps: MoveArrivalDeps = {
      git,
      records: () => ({ id: "https://gateway.test/v1/threads/t-1", base: "https://gateway.test/v1/threads/t-1/records", authorization: "Bearer test" }),
      workspace: () => folder,
      workspaceProblem: () => undefined,
      workspaceSettled: async () => ({ path: folder }),
      warm: async () => {},
      receive: async (_link, sessions) => {
        order.push("receive")
        return sessions.map((session): ReceivedRecords => ({
          harness: session.harness, nativeId: session.nativeId,
          pulled: { versions: 1, held: 0, chunks: 1, bytes: 1, requests: 1, ms: 1 },
          restored: { kind: "restored", path: `/home/node/${session.harness}/${session.nativeId}`, files: 1, rows: 0, ms: 1 },
        }))
      },
      stage: async () => [],
      installed: () => null,
      open: async (session) => {
        order.push(`open ${session.harness}`)
        opened.push(session)
        const failure = failing[session.harness]
        if (failure) throw new Error(failure)
      },
      take: () => void order.push("take"),
      signedIn: (harness) => signedIn[harness],
      label: (harness) => ({ codex: "Codex", cursor: "Cursor", devin: "Devin" })[harness] ?? harness,
      scratch: join(root, "scratch"),
    }
    return { deps, order, opened }
  }
  const input = (move: string) => ({
    move, folder, checkpoint,
    sessions: [
      { harness: "codex", nativeId: "n-1", open: { conversationId: randomUUID(), modeId: "access:full", tuning: { model: "gpt-5.5" } } },
      { harness: "cursor", nativeId: "n-2", open: { conversationId: randomUUID() } },
    ],
  })
  // The checkout already arrived for these moves, so only the sessions are at stake.
  const arrivedMove = (move: string) => writeFileSync(join(gitDir, `mako-move-${move}.json`), JSON.stringify({ move, sha256: checkpoint.sha256, at: Date.now() }))

  // Every harness starts: written first, then each opened as it ran on the device, one at a time.
  {
    const move = randomUUID()
    arrivedMove(move)
    const { deps, order, opened } = arriving({}, {})
    const asked = input(move)
    const arrival = await arriveMove(deps, asked)
    assert.deepEqual(order, ["receive", "open codex", "open cursor"], "a device before handoffs: nothing taken")
    // Opened at the path its harness lists it here, so its start reads the session's history first, as a desktop's resume does.
    assert.deepEqual(opened[0], { harness: "codex", nativeId: "n-1", path: "/home/node/codex/n-1", folder, ...asked.sessions[0]!.open })
    assert.equal(arrival.checkout, "arrived")
    assert.ok(arrival.sessions.every((session) => session.opened && session.opened.ms >= 0), "each says how long its start took")
  }

  // A session the build here may not read (the device's own newer CLI wrote it, outside its harness's span) doesn't
  // refuse the move: its records stay kept and its conversation is taken over them, to go on from Mako's transcript at
  // its next message (`test-arrival-transcript.ts` follows it through the host's conversations).
  {
    const move = randomUUID()
    arrivedMove(move)
    const { deps, order, opened } = arriving({}, {})
    const writtenBy = deps.receive
    deps.receive = async (link, sessions, installed) => (await writtenBy(link, sessions, installed)).map((each) => each.harness === "codex"
      ? { ...each, restored: { kind: "outdated", wrote: { version: "0.180.0", source: "record" }, installed: "0.173.0" }, kept: "/kept/codex/n-1" }
      : each)
    const arrival = await arriveMove(deps, input(move))
    assert.deepEqual(order, ["receive", "open codex", "open cursor"], "each is opened, the one the build here can't read too")
    assert.deepEqual(opened.map((session) => [session.harness, session.path, session.transcript]), [["codex", "/kept/codex/n-1", true], ["cursor", "/home/node/cursor/n-2", undefined]], "over its kept records, to go on from the transcript")
    assert.deepEqual(arrival.sessions.map((session) => [session.harness, session.restored]), [["codex", "transcript"], ["cursor", "restored"]])
    const group = randomUUID()
    arrivedMove(group)
    await assert.rejects(arriveMove(deps, { ...input(group), nativeGroup: true }), /cannot resume natively/)
    assert.equal(opened.length, 2, "a selected group never silently falls back to transcript continuation")
    // Kept nowhere it can be read back from: refused while the device still has the Thread, never left to fail there.
    const unkept = arriving({}, {})
    const written = unkept.deps.receive
    unkept.deps.receive = async (link, sessions, installed) => (await written(link, sessions, installed)).map((each) => each.harness === "codex"
      ? { ...each, restored: { kind: "outdated", wrote: { version: "0.180.0", source: "record" }, installed: "0.173.0" } }
      : each)
    const again = randomUUID()
    arrivedMove(again)
    await assert.rejects(arriveMove(unkept.deps, input(again)), /Codex's session n-1 couldn't be read back here from Mako's records/)
  }

  // A device whose Mako moved a harness on (OpenCode 2.4.5, 2026-12-06) writes with a build this machine's older Mako
  // never measured: its own span stops at the build it runs. The device's Mako measured that build against this one and
  // sends its span with the session, which the machine joins to its own before the records are weighed, so the session
  // is written and opened natively, as one the same build wrote is. Without it, the machine left it to its transcript,
  // unopened: no native session there to take, bring back or list, and its hand-over's start failed (#2016's proof).
  {
    const devices = (sent: { from: string; through: string } | undefined) => {
      const move = randomUUID()
      arrivedMove(move)
      const { deps, order } = arriving({}, {})
      // This machine's OpenCode, as its Mako declares it: 2.4.4, proved to read 2.2.2 through 2.4.4. The build its
      // sessions run is Mako's own, so the declaration is what a restore weighs.
      const opencode: ProviderUpdateSource = {
        provider: "opencode", binary: async () => null, install: [],
        versions: { tested: "2.4.4", interchangeable: { from: "2.2.2", through: "2.4.4", how: "fixture" }, checked: { on: "2026-12-03", how: "fixture" }, feed: { npm: "@opencode/cli" }, bundled: { package: "@opencode/cli", version: "2.4.4" } },
      }
      const runtime = new RuntimeUpdates({ path: join(root, `readings-${move}.json`), processes: new DiscoveryProcesses(), sources: () => [opencode], emit: () => {} })
      deps.installed = (harness) => installedReading(runtime.restoreRuntime(harness))
      deps.learnSpan = (harness, span) => runtime.learnSpan(harness, span)
      // The records name the build that wrote them on the device; the machine's gate weighs them against its install.
      deps.receive = async (_link, sessions, installed) => sessions.map((session): ReceivedRecords => {
        order.push("receive")
        const gate = restoreGate({ record: ["2.4.5"], observed: [] }, installed[session.harness])
        return {
          harness: session.harness, nativeId: session.nativeId,
          pulled: { versions: 1, held: 0, chunks: 1, bytes: 1, requests: 1, ms: 1 },
          ...gate.kind === "older"
            ? { restored: { kind: "outdated", wrote: gate.wrote, installed: gate.installed }, kept: `/kept/${session.nativeId}` }
            : { restored: { kind: "restored", path: `/home/node/opencode/${session.nativeId}`, files: 1, rows: 0, ms: 1 } },
        }
      })
      const asked = { move, folder, checkpoint, sessions: [{ harness: "opencode", nativeId: "ses_1", open: { conversationId: randomUUID() }, ...sent && { interchangeable: sent } }] }
      // Through the generated wire schema, as the machine's host takes it: a field it drops is a span never learned.
      const [wired] = hostCallSchema("mako:move-arrive").parse([JSON.parse(JSON.stringify(asked))])
      return { arrival: arriveMove(deps, MoveArrivalInputSchema.parse(wired)), order, runtime }
    }
    const told = devices({ from: "2.2.2", through: "2.4.5" })
    const arrival = await told.arrival
    assert.deepEqual(arrival.sessions.map((session) => [session.harness, session.restored]), [["opencode", "restored"]], "written into its store, as the sender's Mako proved this build reads it")
    assert.deepEqual(told.order, ["receive", "open opencode"], "and opened natively")
    assert.deepEqual(told.runtime.restoreRuntime("opencode").interchangeable, { from: "2.2.2", through: "2.4.5" }, "every resume here weighs it the same after")
    const untold = devices(undefined)
    assert.deepEqual((await untold.arrival).sessions.map((session) => [session.harness, session.restored]), [["opencode", "transcript"]], "from a device before it: its transcript, as before")
    const apart = devices({ from: "2.4.5", through: "2.5.0" })
    assert.deepEqual((await apart.arrival).sessions.map((session) => session.restored), ["transcript"], "a span that doesn't meet this build's joins nothing")
    assert.deepEqual(apart.runtime.restoreRuntime("opencode").interchangeable, { from: "2.2.2", through: "2.4.4" }, "this build's own span stands")
  }
  assert.deepEqual(joinSpans({ from: "2.2.2", through: "2.4.4" }, { from: "2.4.4", through: "2.4.5" }), { from: "2.2.2", through: "2.4.5" }, "spans that share a build join")
  assert.deepEqual(joinSpans({ from: "2.2.2", through: "2.4.4" }, { from: "2.4.5", through: "2.4.6" }), { from: "2.2.2", through: "2.4.4" }, "spans that share none don't")
  assert.deepEqual(joinSpans(undefined, { from: "1.0.0", through: "1.0.1" }), { from: "1.0.0", through: "1.0.1" }, "a build that declares none takes the sender's")

  // With the device's handoff: the machine's store takes the Thread under the device's IDs before any session opens,
  // so each conversation's journal joins its own Session there, in the same Thread the device's store names.
  {
    let clock = 1_000
    const device = new ThreadStore(join(root, "device.sqlite"), { now: () => clock++, realPath: (path) => path })
    const machine = new ThreadStore(join(root, "machine.sqlite"), { now: () => clock++, realPath: (path) => path })
    const conversation = randomUUID()
    const placed = device.registerJournal({ conversationId: conversation, createdAt: clock++, harness: "codex", bindings: [{ provider: "codex", nativeId: "n-1", path: "/codex/n-1.jsonl" }] }, device.person())
    const move = MoveIdSchema.parse(randomUUID())
    device.beginMove({ move, thread: placed.thread, target: { kind: "cloud", runtime: RuntimeIdSchema.parse(randomUUID()) }, actor: device.person() })
    const handoff = device.release({ operationId: randomUUID(), move, actor: device.person() })
    arrivedMove(move)
    const { deps, order } = arriving({}, {})
    deps.take = (given) => {
      order.push("take")
      machine.takeArrival({ operationId: randomUUID(), handoff: given, actor: machine.person() })
    }
    deps.open = async (session) => {
      order.push(`open ${session.harness}`)
      machine.registerJournal({ conversationId: session.conversationId, createdAt: clock++, harness: session.harness, bindings: [{ provider: session.harness, nativeId: session.nativeId, path: `/home/node/${session.nativeId}` }] }, machine.person())
    }
    const asked = { move, folder, checkpoint, sessions: [{ harness: "codex", nativeId: "n-1", open: { conversationId: conversation } }], handoff }
    // As the machine's host takes it: through the generated wire schema, which must keep every field the arrival reads.
    const [wired] = hostCallSchema("mako:move-arrive").parse([JSON.parse(JSON.stringify(asked))])
    assert.deepEqual(MoveArrivalInputSchema.parse(wired).handoff, HandoffSchema.parse(JSON.parse(JSON.stringify(handoff))), "the handoff crosses the wire")
    await arriveMove(deps, MoveArrivalInputSchema.parse(wired))
    assert.deepEqual(order, ["receive", "take", "open codex"], "taken before anything opens")
    assert.deepEqual(machine.journalPlacement(conversation), placed, "the same Thread and Session in both stores")
    assert.equal(machine.execution(placed.session)?.state, "here", "the machine runs it")
    assert.throws(() => machine.takeArrival({ operationId: randomUUID(), handoff: { ...handoff, target: { kind: "device", device: DeviceIdSchema.parse(randomUUID()) } }, actor: machine.person() }), /addressed to a device/)
    device.close()
    machine.close()
  }

  // The project's carried files are placed again from the account's store as the move arrives, after its checkout is
  // applied (which cleans what Git doesn't track) and before any session opens, so what the person's Mac sent with the
  // move is what the app reads; one that can't be placed fails nothing.
  {
    const move = randomUUID()
    arrivedMove(move)
    const { deps, order } = arriving({}, {})
    let release: () => void = () => undefined
    const placed = new Promise<void>((resolve) => { release = resolve })
    deps.refreshCarried = async () => {
      order.push("carried asked")
      await placed
      order.push("carried placed")
    }
    const arriving_ = arriveMove(deps, input(move))
    // Asked once the checkout reads as it should, which takes a Git process, so no fixed wait reaches it on a slow machine.
    for (const began = Date.now(); !order.includes("carried asked") || !order.includes("receive"); await new Promise((resolve) => setTimeout(resolve, 5))) {
      assert.ok(Date.now() - began < 60_000, `the carried files and the records are both under way: ${order.join(", ")}`)
    }
    assert.ok(!order.includes("open codex"), "no session opens before the files are placed")
    release()
    const arrival = await arriving_
    assert.deepEqual(order, ["carried asked", "receive", "carried placed", "open codex", "open cursor"], "asked once the checkout arrived, beside the records")
    assert.ok((arrival.parts?.carried ?? -1) >= 0, "its time is one of the arrival's parts")

    const failing = arriving({}, {})
    failing.deps.refreshCarried = async () => { throw new Error("the agent can't be asked") }
    const again = randomUUID()
    arrivedMove(again)
    await arriveMove(failing.deps, input(again))
    assert.deepEqual(failing.order, ["receive", "open codex", "open cursor"])
  }

  // One can't start: the arrival fails, naming it; with no sign-in given for it, naming the setting too.
  {
    const move = randomUUID()
    arrivedMove(move)
    const { deps } = arriving({ cursor: "API key is required for cloud operations." }, { codex: true, cursor: false })
    await assert.rejects(arriveMove(deps, input(move)), (error: Error) => {
      assert.equal(error.message, `Cursor couldn't start in the cloud: API key is required for cloud operations. Mako Cloud has no sign-in for Cursor: turn on "Use this Mac's sign-ins" in Settings › Devices & sync, then move the Thread again.`)
      return true
    })
    // Signed in, or before the machine was given any set, the harness's own words stand alone.
    for (const given of [true, undefined]) {
      const again = arriving({ cursor: "Cursor's service refused the session." }, { cursor: given })
      await assert.rejects(arriveMove(again.deps, input(move)), { message: "Cursor couldn't start in the cloud: Cursor's service refused the session." })
    }
  }

  // A device that doesn't ask for its sessions to be opened gets the arrival as before: written, nothing started.
  {
    const move = randomUUID()
    arrivedMove(move)
    const { deps, order } = arriving({}, {})
    const asked = input(move)
    await arriveMove(deps, { ...asked, sessions: asked.sessions.map(({ harness, nativeId }) => ({ harness, nativeId })) })
    assert.deepEqual(order, ["receive"])
  }
  // Before the device releases it: answered once the folder is cloned and each harness's settings read ahead (a
  // harness that can't read them is left to its open), refused with why when the folder couldn't be made.
  // Warm hosts may have an older MCP list than the departing device. A launch cannot outrun the refresh.
  {
    const order: string[] = []
    const refreshed = Promise.withResolvers<void>()
    const ready = readyForMove({
      workspaceSettled: async () => ({ path: folder }),
      refreshMcp: async () => { await refreshed.promise; order.push("definitions") },
      warm: async () => { order.push("warm") },
    }, { folder, harnesses: ["codex"] })
    refreshed.resolve()
    await ready
    assert.deepEqual(order, ["definitions", "warm"])
    await assert.rejects(readyForMove({
      workspaceSettled: async () => ({ path: folder }),
      refreshMcp: async () => { throw new Error("offline") },
      warm: async () => { order.push("unexpected") },
    }, { folder, harnesses: ["codex"] }), /MCP/)
    assert.deepEqual(order, ["definitions", "warm"])
  }
  let refreshed = false
  await readyForMove({
    workspaceSettled: async () => ({ path: folder }),
    refreshMcp: async () => { refreshed = true },
    warm: async () => {},
  }, { folder })
  assert.ok(refreshed, "a prewarmed destination refreshes its MCP list before the first turn")
  const missing = await readyForMove({
    workspaceSettled: async () => ({ path: folder }),
    warm: async () => {},
    signedIn: (harness) => harness === "cursor" ? false : harness === "codex" ? true : undefined,
  }, { folder, harnesses: ["codex", "cursor", "devin", "cursor"] })
  assert.deepEqual(missing.missingSignIns, ["cursor"], "only confirmed missing defaults are named")
  const warmed: string[] = []
  assert.deepEqual(await readyForMove({ workspaceSettled: async () => ({ path: folder }), warm: async (harness) => void warmed.push(harness) }, { folder, harnesses: ["codex", "cursor", "codex"] }), { folder, carry: true, promptActor: true, promptHold: true, account: true }, "ready, taking a move's carry, Mako's actor on a prompt and a session's pinned account")
  // A machine names the harnesses that go on with a session recorded in a Windows folder; a device sends it no other's.
  const resuming = sealedDrivers()
  const windows = await readyForMove({ workspaceSettled: async () => ({ path: folder }), warm: async () => {}, fromWindows: () => [...resuming.values()].filter(resumesFromWindows).map((driver) => driver.provider) }, { folder })
  assert.deepEqual([...windows.foreignFolder ?? []].sort(), ["antigravity", "claude", "codex", "cursor", "devin", "grok", "opencode"], "each harness measured from a Windows folder")
  assert.equal("foreignFolder" in await readyForMove({ workspaceSettled: async () => ({ path: folder }), warm: async () => {}, fromWindows: () => [] }, { folder }), false, "a machine with none says nothing")
  const claude = resuming.get("claude")!
  assert.ok(claude.resume.kind === "native" && claude.resume.elsewhere)
  const { fromWindows: _measured, ...elsewhere } = claude.resume.elsewhere
  assert.equal(resumesFromWindows({ ...claude, resume: { ...claude.resume, elsewhere } }), false, "going on in another folder isn't going on from Windows until it's measured")
  // A session's own settings are what its start resolves: those are read ahead, then any harness named without them.
  const tuned: Array<[string, string | undefined]> = []
  await readyForMove({ workspaceSettled: async () => ({ path: folder }), warm: async (harness, _folder, tuning) => void tuned.push([harness, tuning?.model]) }, { folder, harnesses: ["opencode", "codex"], launches: [{ harness: "opencode", tuning: { model: "opencode/big-pickle" } }] })
  assert.deepEqual(tuned, [["opencode", "opencode/big-pickle"], ["codex", undefined]])
  assert.deepEqual(warmed, ["codex", "cursor"], "each harness once")
  assert.deepEqual(await readyForMove({ workspaceSettled: async () => ({ path: folder }), warm: async () => { throw new Error("API key is required") } }, { folder, harnesses: ["cursor"] }), { folder, carry: true, promptActor: true, promptHold: true, account: true }, "not judged ahead")
  let reading = false
  assert.deepEqual(await readyForMove({ workspaceSettled: async () => ({ path: folder }), warm: () => { reading = true; return new Promise(() => {}) } }, { folder, harnesses: ["opencode"] }), { folder, carry: true, promptActor: true, promptHold: true, account: true }, "not waited for: the device sends ahead while it's read")
  assert.ok(reading, "started, all the same")
  // The arrival writes a session's records into its harness's store only once that harness's first launch, read ahead
  // here, made the store: OpenCode's, on a Linux machine that had never run it, refused the write beside it.
  {
    let launched!: () => void
    const launching = new Map<string, Promise<void>>()
    await readyForMove({ workspaceSettled: async () => ({ path: folder }), warm: () => new Promise<void>((done) => { launched = done }), launching }, { folder, harnesses: ["opencode"] })
    assert.ok(launching.has(folder), "the read is kept for the arrival")
    const { deps, order } = arriving({}, {})
    deps.launching = launching
    const move = randomUUID()
    arrivedMove(move)
    const arrival = arriveMove(deps, input(move))
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.ok(!order.includes("receive"), "nothing is written while the harness's first launch is under way")
    order.push("launched")
    launched()
    await arrival
    assert.deepEqual(order.slice(0, 2), ["launched", "receive"])
    assert.equal(launching.size, 0, "and taken once")
  }
  await assert.rejects(readyForMove({ workspaceSettled: async () => ({ problem: "the repository isn't reachable from the cloud" }), warm: async () => {} }, { folder }), { message: "The cloud machine couldn't make this Thread's folder: the repository isn't reachable from the cloud" })
  await assert.rejects(readyForMove({ workspaceSettled: async () => ({ path: "/Users/someone/else" }), warm: async () => {} }, { folder }), /not the move's/)
  console.log("PASS: a machine is ready for a move once its folder is cloned; an arriving Thread's sessions are written, then opened one at a time before the machine answers, filed first under the device's Thread and Sessions; one that can't start fails the arrival by name, with the sign-in setting when the cloud has none for it")
} finally {
  await git.close()
  rmSync(root, { recursive: true, force: true })
}
