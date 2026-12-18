import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { newKeyPair, signGrant, signKeyEntry, signRevoke, softwareSigner, type DeviceTrust } from "@mako/protocol/device-trust"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { PromptDeliverySchema } from "@mako/host/contracts/prompt-delivery"
import { MoveIdSchema, RuntimeIdSchema } from "@mako/host/contracts/thread-execution"
import { captureDispatchOrigin, type DispatchCaller, type DispatchHost } from "@mako/host/conversations/dispatch-origin"
import { ColdJournal, LiveJournal } from "@mako/host/conversations/live-journal"
import { threadHistoryTools } from "@mako/host/conversations/thread-history"
import { ThreadStore } from "@mako/host/threads/store"

const root = mkdtempSync(join(tmpdir(), "dispatch-"))
const mac = new ThreadStore(join(root, "mac.sqlite"))
const cloud = new ThreadStore(join(root, "cloud.sqlite"), { self: { kind: "cloud", runtime: RuntimeIdSchema.parse(randomUUID()) } })
const windows = new ThreadStore(join(root, "windows.sqlite"))
const actor = { kind: "service", name: "handoff" } as const
const id = randomUUID()
const harness = "test-alpha"
const macDevice = { origin: "https://example.com", account: randomUUID(), device: randomUUID() }
const here = { ...macDevice, device: randomUUID() }

try {
  const placement = mac.registerJournal({ conversationId: id, createdAt: 1, harness, bindings: [] }, mac.person())
  let snapshot: LiveSnapshot = {
    session: { id, harness, cwd: root, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] },
    base: null, permissions: [], requests: [], blocks: [], revision: 1, createdAt: 1,
    threadId: placement.thread, sessionId: placement.session,
  }
  function moveTo(from: ThreadStore, to: ThreadStore) {
    const move = MoveIdSchema.parse(randomUUID())
    from.beginMove({ move, thread: placement.thread, target: to.self, actor })
    const handoff = from.release({ move, operationId: randomUUID(), actor })
    const receipt = to.claim({ handoff, operationId: randomUUID(), actor })
    from.confirm({ receipt, operationId: randomUUID(), actor })
    assert.equal(to.journalPlacement(id)?.session, placement.session)
  }
  function record(threads: ThreadStore, host: DispatchHost, generation: number) {
    const deps = { threads, dispatchHost: () => host }
    assert.equal(captureDispatchOrigin(deps, id, generation + 1), undefined)
    const origin = captureDispatchOrigin(deps, id, generation)
    assert.equal(origin?.session, placement.session)
    const requestId = randomUUID()
    const text = `prompt ${generation}`
    const nativeDelivery = PromptDeliverySchema.parse({
      attemptId: randomUUID(), bindingId: randomUUID(), ownerEpoch: randomUUID(), gated: true,
      ownerGeneration: generation, origin, evidence: { kind: "accepted", source: "native-echo" },
    })
    snapshot.requests.push({ id: requestId, text, attachments: [], nativeDelivery, status: "completed" })
    snapshot.blocks.push({ type: "user", provider: generation === 3 ? "test-beta" : harness, requestId, text })
    snapshot.blocks.push({ type: "user", requestId: randomUUID(), steeringFor: requestId, text: "steer" })
    snapshot.revision++
    // Simulate carrying the journal to each host, closing and decoding it again there.
    const folder = mkdtempSync(join(root, "host-"))
    const journal = new LiveJournal(folder, id)
    journal.commit(snapshot)
    journal.close()
    const reopened = new LiveJournal(folder, id)
    const read = reopened.read()
    reopened.close()
    assert.ok(read)
    const cold = ColdJournal.open(folder, id)
    assert.ok(cold)
    assert.deepEqual(cold.snapshot.requests, read.requests)
    cold.close()
    assert.deepEqual(read.requests.at(-1)?.nativeDelivery, nativeDelivery)
    snapshot = { ...read, sessionId: placement.session, threadId: placement.thread }
  }
  const laptop: DispatchHost = { kind: "device", system: "macOS", signedIn: macDevice }
  record(mac, laptop, 1)
  moveTo(mac, cloud)
  assert.equal(captureDispatchOrigin({ threads: mac, dispatchHost: () => laptop }, id, 3), undefined)
  record(cloud, { kind: "cloud", system: "Linux", signedIn: macDevice }, 3)
  moveTo(cloud, windows)
  record(windows, { kind: "device", system: "Windows", signedIn: here }, 5)
  const first = snapshot.requests[0]!.nativeDelivery!
  assert.ok(first.origin?.deviceRef)
  assert.equal(snapshot.requests[1]!.nativeDelivery?.origin?.deviceRef, undefined)
  // Read the historical Session from another Thread on Windows. The Mac no longer owns any listed Session.
  const viewerId = randomUUID()
  const viewer = windows.registerJournal({ conversationId: viewerId, createdAt: 2, harness, bindings: [] }, windows.person())
  const caller = { ...here, ...viewer, revision: 1, generation: 1 }
  const own = { ...snapshot, session: { ...snapshot.session, id: viewerId }, threadId: viewer.thread, sessionId: viewer.session, requests: [], blocks: [] }
  const now = Date.now()
  const signer = await softwareSigner(await newKeyPair())
  const { origin: env, account, device } = macDevice
  const key = { device, id: signer.id, spki: signer.spki, name: "private name", posture: "file" as const }
  const genesis = await signKeyEntry({ env, account, seq: 0, prev: "", op: "genesis", key, at: now }, signer)
  const grantFor = (thread: string, cap: "files" | "run" = "files") => signGrant({
    id: randomUUID(), env, account, device, scope: { kind: "thread", thread, label: "test" }, caps: [cap], at: now, expires: now + 60_000,
  }, signer)
  const grant = await grantFor(viewer.thread)
  const trust: DeviceTrust = { keys: [genesis], grants: [grant], revokes: [], revision: 1, pairings: [] }
  const revoked = await signRevoke({ id: randomUUID(), env, account, device, grant: grant.id, at: now }, signer)
  let current: DispatchCaller | undefined = caller
  let paired = true
  let heard = true
  let checks = 0
  let forbidden = 0
  let changeDuringRead = () => {}
  const unused = () => { forbidden++; throw new Error("must not look up devices, projects or files") }
  const tools = threadHistoryTools({
    conversations: () => [own, { ...snapshot, sessionId: placement.session }], snapshot: async (which) => which === viewerId ? own : snapshot, store: () => windows,
    catalog: { list: () => [], ref: () => undefined, open: async () => null, entry: async () => null },
    dispatchCaller: (which) => which === viewerId ? current : undefined,
    project: {
      local: unused, lastMoved: () => undefined, origin: () => undefined, hide: (value) => value,
      places: {
        cloud: () => ({
          accountId: () => current?.account, deviceId: async () => current?.device, accountHeard: () => heard,
          cloudOrigin: () => current?.origin, cloudBlocked: unused, deviceRecords: unused,
          deviceTrust: async () => { checks++; changeDuringRead(); return trust },
        }),
        paired: (peer, pinned, thread, apex) => paired && peer === device && pinned === key.id && thread === viewer.thread && apex === viewer.thread,
        listed: () => ({ account, rows: [], archived: new Map() }), link: { call: unused }, projectKey: unused,
      },
    },
  })
  const read = (turns = "1") => tools.answer(viewerId, { action: "read", thread: placement.thread, turns })
  const output = await read("1-3")
  assert.match(output, /Turn 1 .*macOS device \(generation 1, accepted\)/)
  assert.match(output, /Turn 2 .*test-beta .*Linux cloud \(generation 3, accepted\)/)
  assert.match(output, /Turn 3 .*Windows device \(generation 5, accepted\)/)
  assert.equal(output.match(/file producer unknown/g)?.length, 3)
  assert.match(await read("3"), /this device/)
  await read("2")
  await tools.answer(viewerId, { action: "turns", thread: placement.thread })
  await tools.answer(viewerId, { action: "search", thread: placement.thread, query: "prompt" })
  assert.equal(checks, 0, "only an explicitly selected device turn needs peer verification")
  const matched = await read()
  assert.match(matched, /device matched.*control.devices.*scratchList.*preview:true/)
  assert.equal(checks, 1)
  for (const value of [...Object.values(macDevice), key.name, here.device, placement.session, first.origin.deviceRef, root])
    assert.ok(!(matched + output).includes(value))
  const noHint = async () => assert.doesNotMatch(await read(), /device matched|control.devices|this device|scratchList/)
  for (current of [undefined, { ...caller, account: randomUUID() }, { ...caller, origin: "https://other.example.com" }]) await noHint()
  current = caller
  heard = false
  await noHint()
  heard = true
  paired = false
  await noHint()
  paired = true
  for (const wrong of [await grantFor(placement.thread), await grantFor(viewer.thread, "run"), { ...grant, id: randomUUID() }]) {
    trust.grants = [wrong]
    await noHint()
  }
  trust.grants = [grant]
  trust.revokes = [revoked]
  await noHint()
  trust.revokes = []
  for (const after of [undefined, { ...caller, account: randomUUID() }, { ...caller, revision: 2 }, { ...caller, generation: 2 }]) {
    changeDuringRead = () => { current = after }
    await noHint()
    current = caller
  }
  changeDuringRead = () => { heard = false }
  await noHint()
  heard = true
  changeDuringRead = () => {}
  assert.match(await read(), /device matched/)
  const verified = checks
  const original = snapshot
  const base = {
    ref: { harness, nativeId: "fixture", path: join(root, "native"), title: "fixture", cwd: root, bytes: 1 },
    entries: original.blocks.slice(0, 2), start: 0, total: 2, hasEarlier: false,
  }
  snapshot = { ...original, base, baseCoveredBlocks: 2, baseLiveStart: 0 }
  assert.match(await read(), /device matched/, "a checkpoint merged with the retained opener")
  snapshot = { ...snapshot, baseLiveStart: 2 }
  assert.match(await read(), /dispatch unknown/, "a fork's inherited prefix")
  snapshot = { ...original, base, blocks: original.blocks.slice(2) }
  assert.match(await read(), /dispatch unknown/, "a copied opener is insufficient")
  const change = async (nativeDelivery = PromptDeliverySchema.parse({ ...first, origin: undefined })) => {
    snapshot = { ...original, requests: [{ ...original.requests[0]!, nativeDelivery }] }
    return read()
  }
  snapshot = { ...original, requests: original.requests.slice(0, 1), blocks: original.blocks.slice(0, 2) }
  const defaultRead = await tools.answer(viewerId, { action: "read", thread: placement.thread })
  assert.doesNotMatch(defaultRead, /control.devices/)
  assert.match(await change(), /dispatch unknown/)
  for (const fields of [
    { origin: { ...first.origin, session: randomUUID() } }, { origin: { ...first.origin, system: "untrusted" } },
    { ownerGeneration: undefined }, { gated: undefined }, { evidence: { kind: "prepared" } },
    { evidence: { kind: "not-accepted", source: "preflight", reason: "refused" } },
  ]) assert.match(await change(PromptDeliverySchema.parse({ ...first, ...fields })), /dispatch unknown/)
  assert.match(await change({ ...first, evidence: { kind: "uncertain", reason: "lost" } }), /generation 1, uncertain/)
  snapshot = { ...original, requests: [...original.requests, original.requests[0]!] }
  assert.match(await read(), /dispatch unknown/)
  snapshot = { ...original, blocks: [...original.blocks, original.blocks[0]!] }
  assert.match(await read(), /dispatch unknown/)
  snapshot = { ...original, sessionId: randomUUID() }
  assert.match(await read(), /dispatch unknown/)
  assert.equal(checks, verified + 1, "only the verified checkpoint was looked up")
  assert.equal(forbidden, 0)
  snapshot = original
  moveTo(windows, mac)
  record(mac, laptop, 7)
  assert.equal(snapshot.requests.at(-1)?.nativeDelivery?.origin?.deviceRef, first.origin.deviceRef)
  const another = randomUUID()
  mac.registerJournal({ conversationId: another, createdAt: 2, harness, bindings: [] }, mac.person())
  const next = captureDispatchOrigin({ threads: mac, dispatchHost: () => laptop }, another, 1)
  assert.ok(next?.deviceRef)
  assert.notEqual(next.deviceRef, first.origin.deviceRef, "the device reference is scoped to one Session")
  console.log(matched.split("\n")[0])
  console.log(output.split("\n").filter((line) => line.startsWith("## ")).join("\n"))
} finally {
  for (const store of [mac, cloud, windows]) store.close()
  rmSync(root, { recursive: true, force: true })
}
