import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ProjectApexRequestSchema, ProjectApexReplySchema, type ProjectApexState } from "@mako/protocol/project-apex"
import { ListedSessionSchema, type ListedSession } from "@mako/protocol/thread-listing"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { accessModeId } from "@mako/host/contracts/access"
import { ProjectApexes } from "@mako/host/conversations/project-apex"
import { ProjectIdentities } from "@mako/host/conversations/project-identities"
import type { ProjectAuthority } from "@mako/host/conversations/project-owners"
import { AgentsWorld } from "./lib/agents-world.ts"

const root = await mkdtemp(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "project-owners-"))
const account = crypto.randomUUID()
const project = "github.com/example/billing"
let state: ProjectApexState = { kind: "empty", generation: 0 }
let row: ListedSession | undefined
let offline = false
let loseReserve = false
let loseRelease = false
const calls: string[] = []
const states = (): ProjectApexState => state

async function client(name: string, url: string) {
  const folder = join(root, name)
  await mkdir(join(folder, ".git"), { recursive: true })
  await writeFile(join(folder, ".git/config"), '[remote "origin"]\n  url = ' + url + "\n")
  const world = new AgentsWorld({ root: folder, publicationOwner: account, script: () => "Done." })
  const device = crypto.randomUUID()
  const authority: ProjectAuthority = {
    current: () => true, device,
    apex: async input => {
      calls.push(input.kind)
      if (offline) throw new Error("Unavailable")
      const ask = ProjectApexRequestSchema.parse(input)
      assert.equal(ask.project, project)
      if (ask.kind === "read") return ProjectApexReplySchema.parse({ state })
      if (state.generation !== ask.generation) return { applied: false, state }
      const base = { deviceId: device, conversationId: ask.conversationId, generation: state.generation + 1 }
      if (ask.kind === "reserve" && (state.kind === "empty" || state.kind === "released")) {
        state = { ...base, kind: "reserved" }
        if (loseReserve) throw new Error("Lost receipt")
      } else if (ask.kind === "release" && state.kind === "confirmed" && state.deviceId === device &&
          state.conversationId === ask.conversationId && row?.session === state.session && row.thread === state.threadId &&
          row.generation === state.placement && row.runsOn.kind === "device" && row.runsOn.deviceId === device) {
        state = { kind: "released", generation: state.generation + 1 }
        if (loseRelease) throw new Error("Release response lost")
      } else if ("session" in ask && row?.session === ask.session && row.thread === ask.threadId && row.generation === ask.placement &&
          row.runsOn.kind === "device" && row.runsOn.deviceId === device) {
        if (ask.kind === "transfer") {
          assert.ok(state.kind === "confirmed" && state.session === ask.session && state.threadId === ask.threadId &&
            ask.placement > state.placement && state.conversationId === ask.conversationId)
        }
        const origin = ask.kind === "confirm" && state.kind === "reserved" && state.generation > 1
          ? { deviceId: state.deviceId, generation: state.generation - 1 }
          : ask.kind === "transfer" && state.kind === "confirmed" ? state.replacement : undefined
        state = { ...base, kind: "confirmed", replacement: origin, threadId: ask.threadId, session: ask.session, placement: ask.placement }
      } else return { applied: false, state }
      return ProjectApexReplySchema.parse({ applied: true, state })
    },
  }
  const identities = () => new ProjectIdentities({ project: path => path, projectFolders: () => [] })
  const store = { here: world.store }
  const open = (book = identities()) => new ProjectApexes({
    store: () => store.here, account: () => account, project: path => path, identity: path => book.identity(path),
    publicationOwner: () => account, authority: () => authority, recipient: () => row, listing: () => row,
  })
  const host = open()
  const launch = (conversationId: string, selected = host) => selected.start(folder, {
    conversationId, projectApexAccount: account, modeId: accessModeId("full"),
    initialRequest: { id: crypto.randomUUID(), text: "Check totals from " + name, attachments: [] },
  }, async (input, check) => {
    await check()
    await world.live.start("codex", folder, input)
  })
  const release = (choice?: string) => {
    const [cwd, signedIn, picked] = hostCallSchema("mako:project-apex-release").parse([folder, account, choice])
    return host.release(cwd, signedIn, picked)
  }
  return { world, host, launch, folder, device, open, store, release }
}

async function measure(label: string, read: () => Promise<import("@mako/host/contracts/project-identity").ProjectBinding>) {
  const before = calls.length
  const samples: number[] = []
  const cpu = process.cpuUsage()
  const rss = process.memoryUsage.rss()
  for (let i = 0; i < 51; i++) {
    const start = performance.now()
    await read()
    samples.push(performance.now() - start)
  }
  const used = process.cpuUsage(cpu)
  samples.sort((a, b) => a - b)
  console.log({ label, n: samples.length, p50ms: samples[25], p95ms: samples[48], cpuMs: (used.user + used.system) / 1000,
    rssDeltaBytes: process.memoryUsage.rss() - rss, accountCalls: calls.length - before })
}

const a = await client("first", "git@github.com:Example/Billing.git")
const b = await client("second", "https://github.com/example/billing")
try {
  const da = await a.host.lookup(a.folder, account)
  const db = await b.host.lookup(b.folder, account)
  assert.deepEqual(calls, ["read", "read"])
  const race = await Promise.allSettled([a.launch(da.conversation), b.launch(db.conversation)])
  assert.equal(race.filter(r => r.status === "fulfilled").length, 1, JSON.stringify(race))
  const [owner, peer, id] = race[0].status === "fulfilled" ? [a, b, da.conversation] as const : [b, a, db.conversation] as const
  await owner.world.settle()
  assert.equal(owner.world.prompts.length, 1)
  assert.equal(peer.world.prompts.length, 0)
  assert.equal(calls.filter(kind => kind === "reserve").length, 2)
  await assert.rejects(peer.host.lookup(peer.folder, account))
  const { thread, session } = owner.world.store.journalPlacement(id)!
  const at = new Date().toISOString()
  row = ListedSessionSchema.parse({
    session, thread, conversation: id, harness: "codex", state: "idle", generation: 1, createdAt: at, listedAt: at, activityAt: at,
    project: { folder: owner.folder, identity: project }, apex: { name: "Billing", at: Date.now() },
    runsOn: { kind: "device", deviceId: owner.device },
  })
  owner.host.listed([row])
  const route = await peer.host.lookup(peer.folder, account)
  assert.equal(route.localDraft, peer === a ? da.conversation : db.conversation)
  assert.equal(route.ownerSession, session)
  assert.ok(route.admission)
  owner.host.admit(id, route.admission)
  assert.throws(() => owner.host.admit(id, "wrong"))
  assert.equal(route.thread, thread)
  assert.equal(route.conversation, id)
  assert.equal(states().kind, "confirmed")
  assert.equal(calls.filter(kind => kind === "confirm").length, 1)
  const listed = row
  row = undefined
  await assert.rejects(peer.host.lookup(peer.folder, account, id))
  row = { ...listed, apex: undefined }
  await assert.rejects(peer.host.lookup(peer.folder, account))
  row = { ...listed, state: "failed" }
  await assert.rejects(peer.host.lookup(peer.folder, account))
  row = { ...listed, generation: listed.generation + 1 }
  await assert.rejects(peer.host.lookup(peer.folder, account))
  row = listed
  offline = true
  const disconnected = peer.open()
  const count = calls.length
  const localArgs = hostCallSchema("mako:project-apex-draft").parse([peer.folder, account])
  assert.equal(await disconnected.localDraft(...localArgs), route.localDraft)
  assert.notEqual(await disconnected.localDraft(owner.folder, account), route.localDraft)
  await assert.rejects(disconnected.localDraft(peer.folder, crypto.randomUUID()))
  assert.equal(calls.length, count)
  await assert.rejects(peer.host.lookup(peer.folder, account))
  offline = false
  assert.deepEqual(await peer.open().lookup(peer.folder, account), route)
  await measure("cold identity + open", () => peer.open().lookup(peer.folder, account))
  await measure("warm open", () => peer.host.lookup(peer.folder, account))
  const before = calls.length
  await measure("remote reply guard", () => peer.host.lookup(peer.folder, account, id))
  await measure("local reply guard", () => owner.host.lookup(owner.folder, account, id))
  assert.equal(calls.length, before)
  // Model the journal after a completed move. Only a newer listing of the same Session can transfer the binding.
  const stale = await owner.release()
  assert.ok(stale.kind === "owner")
  assert.equal((await peer.release()).kind, "elsewhere")
  const moved = owner.store.here
  const previous = moved.execution.bind(moved)
  const here = previous(session)
  assert.ok(here?.state === "here")
  owner.store.here = peer.store.here
  peer.store.here = moved
  row = { ...listed, runsOn: { kind: "device", deviceId: peer.device } }
  await assert.rejects(peer.host.lookup(peer.folder, account))
  assert.equal(calls.filter(c => c === "transfer").length, 0)
  moved.execution = key => key === session ? { ...here, generation: 2 } : previous(key)
  row = { ...row, generation: 2 }
  await assert.rejects(owner.host.lookup(owner.folder, account, id))
  assert.equal((await peer.host.lookup(peer.folder, account)).thread, thread)
  assert.equal((await owner.host.lookup(owner.folder, account)).ownerSession, session)
  assert.equal(calls.filter(c => c === "transfer").length, 1)
  // A move keeps the binding. An explicit release is a separate operation by the current owner,
  // while the account can still verify that owner's placement.
  assert.equal(calls.filter(c => c === "release").length, 0)
  await assert.rejects(owner.release(stale.choice))
  await assert.rejects(peer.release(stale.choice))
  const control = await peer.release()
  assert.ok(control.kind === "owner")
  const beforeUnlisting = row
  row = undefined
  await assert.rejects(peer.release(control.choice))
  assert.equal(calls.filter(c => c === "release").length, 0)
  row = beforeUnlisting
  // The other window keeps its listing even after release. The owner must decide at admission.
  const proof = (await owner.host.lookup(owner.folder, account, id)).admission
  assert.ok(proof && proof !== route.admission)
  const prompt = hostCallSchema("mako:live-prompt")
  const guarded = prompt.parse([id, crypto.randomUUID(), "Check my draft", [], undefined, "project", { project: proof }])
  const direct = prompt.parse([id, crypto.randomUUID(), "Direct reply"])
  const accept = (args: typeof guarded) => {
    if (args[5] === "project") peer.host.admit(args[0], args[6]?.project)
    // This world still runs the Session whose store changed devices above.
    return owner.world.live.submit(args[0], args[1], args[2], args[3], args[4])
  }
  peer.host.admit(id, proof)
  const accepted = prompt.parse([id, crypto.randomUUID(), "Before release", [], undefined, "project", { project: proof }])
  assert.equal(accept(accepted).id, accepted[1])
  await owner.world.settle()
  assert.equal(owner.world.prompts.length, 2)
  assert.throws(() => peer.host.admit(id, route.admission))
  loseRelease = true
  assert.equal((await peer.release(control.choice)).kind, "released")
  assert.deepEqual(calls.slice(-3), ["read", "release", "read"])
  assert.equal((await peer.release()).kind, "released")
  assert.equal(calls.filter(c => c === "release").length, 1)
  const stillListed = calls.length
  assert.equal((await owner.host.lookup(owner.folder, account, id)).admission, proof)
  assert.throws(() => accept(guarded), /Reopen the project/)
  assert.equal(owner.world.live.took(id, guarded[1]), false)
  assert.equal(accept(direct).id, direct[1])
  await owner.world.settle()
  assert.equal(owner.world.prompts.length, 3)
  assert.equal(calls.length, stillListed)
  row = undefined
  const afterRelease = calls.length
  peer.host.unlisted([session])
  owner.host.unlisted([session])
  await assert.rejects(peer.host.lookup(peer.folder, account, id))
  await assert.rejects(owner.host.lookup(owner.folder, account, id))
  assert.equal(calls.length, afterRelease)
  assert.ok((await peer.host.lookup(peer.folder, account)).replacement)
  assert.equal(calls.at(-1), "read")
  owner.store.here = moved
  peer.store.here = peer.world.store
  const localFolder = await mkdtemp(join(root, "local-"))
  const localCalls = calls.length
  assert.equal((await owner.host.lookup(localFolder, account)).thread, undefined)
  assert.equal(calls.length, localCalls)
  state = { kind: "empty", generation: 0 }
  loseReserve = true
  const unknown = await peer.open().lookup(peer.folder, account)
  await assert.rejects(peer.launch(unknown.conversation))
  await assert.rejects(peer.open().lookup(peer.folder, account))
  state = { kind: "released", generation: 5 }
  assert.ok((await peer.open().lookup(peer.folder, account)).replacement)
  assert.equal(owner.world.prompts.length, 3)
  assert.equal(peer.world.prompts.length, 0)
  // Recreate the original local path-based identity. Reading it must not link it automatically.
  state = { kind: "empty", generation: 0 }
  const legacy = new ProjectApexes({ store: () => peer.world.store, account: () => account, project: path => path })
  const draft = await legacy.lookup(peer.folder, account)
  await peer.launch(draft.conversation, legacy)
  await peer.world.settle()
  const old = peer.world.store.journalPlacement(draft.conversation)!
  row = { ...listed, ...old, conversation: draft.conversation, runsOn: { kind: "device", deviceId: peer.device } }
  const candidate = await peer.host.lookup(peer.folder, account)
  assert.ok(candidate.link)
  assert.equal(candidate.thread, old.thread)
  assert.equal(states().kind, "empty")
  await assert.rejects(peer.host.lookup(peer.folder, account, undefined, "different"))
  const linked = await peer.host.lookup(peer.folder, account, undefined, candidate.link)
  assert.equal(linked.thread, old.thread)
  assert.equal(states().kind, "confirmed")
  assert.equal(calls.filter(c => c === "adopt").length, 1)
  await assert.rejects(owner.host.lookup(owner.folder, account), /disagree/)
  assert.equal(peer.world.prompts.length, 1)
  const choice = await peer.release()
  assert.ok(choice.kind === "owner")
  assert.equal((await peer.release(choice.choice)).kind, "released")
  loseReserve = false
  let previousOffer: string | undefined
  for (const cause of ["release", "archive"]) {
    const before = a.world.prompts.length + b.world.prompts.length
    const preview = await Promise.all([a.host.lookup(a.folder, account), b.host.lookup(b.folder, account)])
    const first = preview[0].replacement
    const second = preview[1].replacement
    assert.ok(first && second && first !== second)
    assert.equal(states().kind, "released")
    assert.equal(a.world.prompts.length + b.world.prompts.length, before)
    if (previousOffer) await assert.rejects(a.launch(previousOffer))
    previousOffer = first
    const race = await Promise.allSettled([a.launch(first), b.launch(second)])
    assert.equal(race.filter(result => result.status === "fulfilled").length, 1, cause)
    const [winner, loser, replacement] = race[0].status === "fulfilled" ? [a, b, first] as const : [b, a, second] as const
    await winner.world.settle()
    assert.equal(a.world.prompts.length + b.world.prompts.length, before + 1)
    const placed = winner.world.store.journalPlacement(replacement)!
    row = { ...listed, ...placed, conversation: replacement, runsOn: { kind: "device", deviceId: winner.device } }
    assert.equal((await winner.host.lookup(winner.folder, account)).thread, placed.thread)
    const reopened = await loser.open().lookup(loser.folder, account)
    assert.equal(reopened.thread, placed.thread)
    assert.equal(reopened.localDraft, await loser.host.localDraft(loser.folder, account))
    assert.equal(peer.world.store.journalPlacement(draft.conversation)?.thread, old.thread)
    assert.equal(owner.world.store.journalPlacement(id)?.thread, thread)
    assert.throws(() => winner.host.admit(id, proof))
    if (cause === "archive") {
      // Simulate moving just the replacement, keeping each host's own principal and older journal.
      const source = winner.world.store
      const target = loser.world.store
      const sourceRow = source.journalPlacement.bind(source)
      const targetRow = target.journalPlacement.bind(target)
      const sourceExecution = source.execution.bind(source)
      const targetExecution = target.execution.bind(target)
      const execution = sourceExecution(placed.session)
      assert.ok(execution?.state === "here" && reopened.admission)
      const priorDraft = await winner.host.localDraft(winner.folder, account)
      const otherDraft = await loser.host.localDraft(loser.folder, account)
      assert.ok(sourceRow(priorDraft) && targetRow(otherDraft))
      const belongs = target.journalBelongsTo.bind(target)
      const apex = target.apex.bind(target)
      const threads = target.threadConversations.bind(target)
      target.journalBelongsTo = (key, principal) => key === replacement ? source.journalBelongsTo(key, principal) : belongs(key, principal)
      target.apex = key => key === placed.thread ? source.apex(key) : apex(key)
      target.threadConversations = (keys, alongside) => {
        const selected = [...keys]
        return selected.includes(placed.thread) ? source.threadConversations(selected, alongside) : threads(selected, alongside)
      }
      let stale = reopened.admission
      for (const generation of [2, 3]) {
        const away = generation === 2
        const [next, other] = away ? [loser, winner] : [winner, loser]
        source.journalPlacement = key => key === replacement && away ? undefined : sourceRow(key)
        target.journalPlacement = key => key === replacement && away ? sourceRow(key) : targetRow(key)
        source.execution = key => key === placed.session ? { ...execution, generation } : sourceExecution(key)
        target.execution = key => key === placed.session ? { ...execution, generation } : targetExecution(key)
        row = { ...row, generation, runsOn: { kind: "device", deviceId: next.device } }
        const moved = await next.open().lookup(next.folder, account)
        assert.equal(moved.thread, placed.thread)
        const fresh = next.open()
        assert.equal((await fresh.lookup(next.folder, account)).conversation, replacement)
        const view = other.open()
        const current = await view.lookup(other.folder, account)
        assert.equal(current.ownerSession, placed.session)
        assert.ok(current.admission && current.admission !== stale)
        const beforeReply = calls.length
        assert.throws(() => fresh.admit(replacement, stale))
        fresh.admit(replacement, current.admission)
        assert.equal((await view.lookup(other.folder, account, replacement)).admission, current.admission)
        assert.equal(calls.length, beforeReply)
        stale = current.admission
        assert.equal(await winner.open().localDraft(winner.folder, account), priorDraft)
        assert.equal(await loser.open().localDraft(loser.folder, account), otherDraft)
        assert.deepEqual(source.journalPlacement(priorDraft), sourceRow(priorDraft))
        assert.deepEqual(target.journalPlacement(otherDraft), targetRow(otherDraft))
      }
      const confirmed = states()
      assert.ok(confirmed.kind === "confirmed" && confirmed.replacement)
      const reads = calls.length
      state = { ...confirmed, replacement: undefined }
      const olderGateway = loser.open()
      await assert.rejects(olderGateway.lookup(loser.folder, account), /disagree/)
      assert.equal(await olderGateway.localDraft(loser.folder, account), otherDraft)
      assert.deepEqual(calls.slice(reads), ["read"])
      state = { ...confirmed, replacement: { ...confirmed.replacement, generation: confirmed.generation } }
      await assert.rejects(loser.open().lookup(loser.folder, account))
      state = { ...confirmed, replacement: { ...confirmed.replacement, deviceId: crypto.randomUUID() } }
      await assert.rejects(loser.open().lookup(loser.folder, account))
      state = confirmed
      // Reopen both journals from disk. Only the placement change above is simulated.
      await winner.world.restart()
      await loser.world.restart()
      winner.store.here = winner.world.store
      loser.store.here = loser.world.store
      const restarted = winner.world.store
      const originalExecution = restarted.execution.bind(restarted)
      restarted.execution = key => key === placed.session ? { ...execution, generation: 3 } : originalExecution(key)
      assert.equal((await winner.open().lookup(winner.folder, account)).thread, placed.thread)
      assert.equal((await loser.open().lookup(loser.folder, account)).admission, stale)
      assert.equal(await winner.open().localDraft(winner.folder, account), priorDraft)
      assert.equal(await loser.open().localDraft(loser.folder, account), otherDraft)
      assert.equal(peer.world.store.journalPlacement(draft.conversation)?.thread, old.thread)
      assert.equal(owner.world.store.journalPlacement(id)?.thread, thread)
      assert.equal(a.world.prompts.length + b.world.prompts.length, before + 1)
    }
    if (cause === "release") {
      state = { kind: "released", generation: states().generation + 1 }
      winner.host.unlisted([placed.session])
      assert.throws(() => winner.host.admit(replacement, reopened.admission))
    }
  }
  console.log("Replacement races, A to B to A reopens, retained journals and draft keys, stale and unrelated identities passed.")
  console.log("Two hosts, one race winner, remote reopen, transfer after placement advance, confirmed owner release with lost response before unlisting, mixed listing, offline, uncertain reservation and explicit legacy linking passed.")
} finally {
  await a.world.close()
  await b.world.close()
  await rm(root, { recursive: true, force: true })
}
