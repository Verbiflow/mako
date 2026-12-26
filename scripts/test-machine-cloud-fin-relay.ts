// A cloud machine's lead starts a Fin in the cloud and keeps it, through the account: two hosts, the lead's cloud
// machine (`machinePlaceLink`, which has no device of its own) and the Fin's (a cloud machine too), and between them the
// account stood in for as it relays a cloud call (`machineCloudFinCallPath`): it says where the lead runs, in the
// caller and in the start's `parent`, and delivers the call as its own (`mako:apex-cloud-fin-call`). The Fin starts
// on its machine, its lead stops it there, and a call from anyone but the account, on a device, or naming another lead
// as the start's parent, is refused. No network, provider, account or machine is used.

import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { RETURN_FENCE_TITLES } from "@mako/protocol/moves"
import { type ApexFinCallAnswer, ApexCloudFinCallSchema, CLOUD_FIN_CALL_READS_FENCED, apexCloudFinCallStamped, machineCloudFinCallPath, machineTreeEdgesPath } from "@mako/protocol/apex-cloud"
import type { CloudFinPlace, CloudFinPlaced, CloudFinReservation, CloudFinStart } from "@mako/protocol/cloud-fins"
import { unwatchedWork } from "@mako/host/base/event-loop"
import type { AgentsStartResult } from "@mako/host/contracts/agent-tools"
import { SessionIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { declareAgentMethods } from "@mako/host/conversations/agent-tools"
import type { CloudFins } from "@mako/host/conversations/agent-deps"
import { machinePlaceLink, machineTree } from "@mako/host/conversations/apex-cloud"
import { sealFinSource } from "@mako/host/conversations/fin-source"
import { HostMethods } from "@mako/host/transport/methods"
import { AgentsWorld } from "./lib/agents-world"

const REMOTE = "https://github.com/acme/app"
const SOURCE = sealFinSource({ version: 1, repository: { url: REMOTE, branch: "main" }, commit: "a".repeat(40), cwd: "." })
const STATUS = { at: 1, day: "2026-12-08", planSandboxes: 8, sandboxCentsPerHour: 17, runningSandboxes: 1, dailySpendCents: 2_000, spentTodayCents: 0, reservedTodayCents: 0 }
/** The lead's cloud Thread, which the account says its calls come from. */
const LEAD_CLOUD = "t-00000000000000a1"

const root = await realpath(await mkdtemp(join(tmpdir(), "mako-machine-cloud-fin-relay-")))
const folder = join(root, "fin-machine-clone")
await mkdir(folder, { recursive: true })

/** The account's cloud Fin steps, as the lead's machine asks them through `MachineCloudFins`. */
const reservations = new Map<string, CloudFinReservation>()
const fins: CloudFins = {
  harnesses: async () => ["codex"],
  capture: async () => SOURCE,
  reserve: async (start: CloudFinStart) => {
    if (!reservations.has(start.op)) reservations.set(start.op, { ...start, by: randomUUID(), at: 1, phase: "reserved", cancel: false, generation: 0, planRevision: 1, leaseUntil: 3_600_001, retireUntil: 3_900_001, reservedCents: 17 })
    return { ok: true, reservation: reservations.get(start.op)!, limits: STATUS }
  },
  start: async (place: CloudFinPlace): Promise<CloudFinPlaced> => ({ ok: true, thread: place.thread, machine: "m-00000000000000f1", folder, reservation: { ...reservations.get(place.op)!, phase: "running", generation: 1 } }),
  cancel: async (start: CloudFinStart) => ({ ok: true, reservation: reservations.get(start.op)!, limits: STATUS }),
}

// The Fin's cloud machine: it has no device of its own either, and takes a cloud lead's calls from the account alone.
const finMachine = new AgentsWorld({ root: join(root, "fin"), script: () => "Working on it.", noRoomWatch: true, away: machinePlaceLink(() => null), verifySource: async (at) => at, remoteOf: async () => REMOTE })
const finMethods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
declareAgentMethods(finMethods, () => finMachine.agents)

// The account: it reads the call, stamps where the lead runs, and delivers it as its own call for the lead's Thread.
const relayed: string[] = []
/** The cloud Thread each relayed call was for. */
const relayedTo: string[] = []
/** Whether each cloud call said its host reads `fenced`, which the account answers it with only then. */
const readsFenced: boolean[] = []
/** By cloud Thread: the refusal the account answers its calls with in place of its machine's answer. */
const refusing = new Map<string, { reason: string; why: string }>()
const fetching: typeof fetch = async (url, init) => {
  const asked = new URL(String(url))
  const path = asked.pathname
  // The lead's records of its Fins, kept by the account.
  if (path === machineTreeEdgesPath("m-00000000000000a1")) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })
  if (path !== new URL(machineCloudFinCallPath("m-00000000000000a1"), asked).pathname) return new Response("not found", { status: 404 })
  readsFenced.push(asked.searchParams.get(CLOUD_FIN_CALL_READS_FENCED) === "1")
  const call = ApexCloudFinCallSchema.parse(JSON.parse(String(init?.body)))
  relayed.push(call.channel)
  relayedTo.push(call.cloud)
  const refusal = refusing.get(call.cloud)
  if (refusal) return new Response(JSON.stringify({ ok: false, ...refusal }), { status: 200, headers: { "content-type": "application/json" } })
  const stamped = apexCloudFinCallStamped(call, LEAD_CLOUD)
  // The host's answer as its wire text, which the account decodes as it answers the lead's machine.
  const value = JSON.parse(String(await finMethods.invoke("mako:apex-cloud-fin-call", [stamped], `gateway:runtime:gateway:${call.caller?.thread ?? LEAD_CLOUD}`)))
  return new Response(JSON.stringify({ ok: true, value } satisfies ApexFinCallAnswer), { status: 200, headers: { "content-type": "application/json" } })
}
const link = () => ({ gatewayUrl: "http://gateway.test", machine: "m-00000000000000a1", credential: "mmc_0123456789abcdef0123" })
const leadMachine = new AgentsWorld({ root: join(root, "lead"), script: () => "Noted.", noRoomWatch: true, away: machinePlaceLink(link, fetching), tree: machineTree(link, fetching), cloudFins: fins, remoteOf: async () => REMOTE })

try {
  const apex = await leadMachine.apex("codex", "full")
  const started: AgentsStartResult = await leadMachine.agents.start(apex.caller, { brief: { objective: "Fix the parser." }, harness: "codex", name: "parser", place: "cloud", access: "full", clientKey: "k1" })
  assert.ok(!("refused" in started), `refused: ${"refused" in started ? started.why : ""}`)
  assert.deepEqual(relayed.slice(0, 2), ["mako:agents-capabilities", "mako:agents-place"], "what it offers, then the start, each through the account")
  assert.deepEqual(readsFenced.slice(0, 2), [true, true], "each saying its host reads a fence, so the account may answer with one")
  const child = ThreadIdSchema.parse(started.child)
  const edge = finMachine.store.edges().of(child)
  assert.ok(edge, "the Fin runs on its own cloud machine")
  assert.equal(edge.remote?.device, LEAD_CLOUD, "its lead is where the account said it runs")
  assert.equal(edge.remote?.account, true, "and its notices go through the account")
  // A machine the account made for this Fin alone: it keeps its lead's access, not a device's ceiling for Fins from elsewhere.
  assert.equal(edge.asked.access, "full", "a full lead's cloud Fin runs at full on its own machine")
  assert.equal(edge.remote?.access, "full", "and its lead answers for it at full, its approvals among it")

  // The person's own cloud Fin, placed by an Apex on their Mac (not relayed): the same, at most its lead's.
  const mac = randomUUID()
  const own = (key: string, lead: "full" | "edits") => finMachine.agents.place({ version: 1, op: `start:${macSession}:${key}`, clientKey: key, name: key, parent: { device: mac, thread: macThread, session: macSession, access: lead }, brief: { objective: "Fix the lexer." }, harness: "codex", access: lead, workspace: { folder, source: SOURCE } })
  const macSession = randomUUID()
  const macThread = randomUUID()
  const full = await own("mac-full", "full")
  assert.ok(!("refused" in full), JSON.stringify(full))
  assert.equal(finMachine.store.edges().of(ThreadIdSchema.parse(full.child))?.asked.access, "full", "a person's own cloud Fin from their Mac keeps its lead's full")
  const edits = await own("mac-edits", "edits")
  assert.ok(!("refused" in edits), JSON.stringify(edits))
  assert.equal(finMachine.store.edges().of(ThreadIdSchema.parse(edits.child))?.asked.access, "edits", "and an edits lead's Fin runs at edits")

  // Its lead stops it there, through the account.
  const stopped = await leadMachine.agents.stop(apex.caller, { child: "fin:parser", reason: "done with it" })
  assert.ok(!("refused" in stopped), JSON.stringify(stopped))
  assert.ok(relayed.includes("mako:agents-stop"))
  assert.ok(finMachine.store.edges().of(child)?.closedAt !== undefined, "stopped on its machine")

  // Refused: a call that isn't the account's, a start whose parent isn't its caller, and a device asked to take one.
  const session = SessionIdSchema.parse(apex.caller.kind === "agent" ? apex.caller.session : "")
  const thread = leadMachine.store.sessionPlacement(session)!.thread
  const place = (parent: { thread: string; session: string }) => apexCloudFinCallStamped({ cloud: "t-00000000000000f2", channel: "mako:agents-place", caller: { kind: "apex", thread, session, access: "auto" }, input: { version: 1, op: `start:${session}:k2`, clientKey: "k2", name: "other", parent: { ...parent, access: "auto" }, brief: { objective: "x" }, harness: "codex", access: "auto", workspace: { remote: REMOTE } } }, LEAD_CLOUD)
  const desktop = await finMethods.invoke("mako:apex-cloud-fin-call", [place({ thread, session })], `gateway:desktop:${randomUUID()}`)
  assert.match(JSON.stringify(desktop), /Only the account relays/, "a device's own call is refused")
  const other = await finMethods.invoke("mako:apex-cloud-fin-call", [place({ thread, session: randomUUID() })], `gateway:runtime:gateway:${thread}`)
  assert.match(JSON.stringify(other), /names its caller as its lead/, "a start for another lead is refused")
  const device = new AgentsWorld({ root: join(root, "device"), script: () => "x", noRoomWatch: true, remoteOf: async () => REMOTE })
  try {
    const deviceMethods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
    declareAgentMethods(deviceMethods, () => device.agents)
    const onDevice = await deviceMethods.invoke("mako:apex-cloud-fin-call", [place({ thread, session })], `gateway:runtime:gateway:${thread}`)
    assert.match(JSON.stringify(onDevice), /Only the account relays a cloud lead's call/, "a device takes no cloud call")
  } finally {
    await device.close()
  }
  // A reason this host doesn't know yet, as a host from before `fenced` reads that one: a call whose answer was lost.
  // Its stop is kept and its edge stays open, but a message to an idle Fin marks it at work, as a message that may
  // have landed does. That's why the account sends `fenced` only to a host whose call says it reads it.
  {
    const begun = await leadMachine.agents.start(apex.caller, { brief: { objective: "Fix the ledger." }, harness: "codex", name: "ledger", place: "cloud", access: "full", clientKey: "ledger" })
    assert.ok(!("refused" in begun), JSON.stringify(begun))
    const fin = ThreadIdSchema.parse(begun.child)
    const placed = leadMachine.store.edges().of(fin)?.placed
    assert.ok(placed?.target.kind === "cloud")
    refusing.set(placed.target.thread, { reason: "a-reason-from-later", why: RETURN_FENCE_TITLES.archived })
    leadMachine.store.keepPlaced(fin, { working: false })
    const sent = await leadMachine.agents.send(apex.caller, { to: fin, text: "Also the totals.", clientKey: "ledger-send" })
    assert.ok("refused" in sent && /same clientKey/.test(sent.why), `read as an answer that was lost: ${JSON.stringify(sent)}`)
    assert.equal(leadMachine.store.edges().of(fin)?.placed?.working, true, "so the idle Fin it messaged reads as at work")
    const told = await leadMachine.agents.stop(apex.caller, { child: fin, reason: "not needed" })
    assert.ok("pending" in told || ("refused" in told && /kept/.test(told.why)), JSON.stringify(told))
    assert.equal(leadMachine.store.edges().of(fin)?.closedAt, undefined, "an unknown refusal closes nothing")
    assert.ok(leadMachine.store.edges().of(fin)?.placed?.stop, "and the stop is kept, as for a lost answer")
    refusing.delete(placed.target.thread)
  }

  // A cloud Fin whose Thread went to the archive or back to a device: the account answers its calls with the fence at
  // once, and the lead closes its edge as a Mac's Apex does, asking nothing of it again.
  for (const [name, title] of [["lexer", RETURN_FENCE_TITLES.archived], ["tokens", RETURN_FENCE_TITLES.returned]] as const) {
    const begun = await leadMachine.agents.start(apex.caller, { brief: { objective: `Fix the ${name}.` }, harness: "codex", name, place: "cloud", access: "full", clientKey: name })
    assert.ok(!("refused" in begun), JSON.stringify(begun))
    const fin = ThreadIdSchema.parse(begun.child)
    const placed = leadMachine.store.edges().of(fin)?.placed
    assert.ok(placed?.target.kind === "cloud")
    const cloud = placed.target.thread
    refusing.set(cloud, { reason: "fenced", why: title })
    if (name === "lexer") {
      const listed = await leadMachine.agents.list(apex.caller, {})
      assert.ok(!("refused" in listed), JSON.stringify(listed))
    } else {
      const told = await leadMachine.agents.stop(apex.caller, { child: fin, reason: "not needed" })
      assert.ok("refused" in told && /can't reach it there/.test(told.why), JSON.stringify(told))
    }
    const shut = leadMachine.store.edges().of(fin)
    assert.notEqual(shut?.closedAt, undefined, `${name}: a fence relayed by the account closes its edge`)
    assert.equal(shut?.placed?.working, false)
    assert.equal(shut?.placed?.stop, undefined, `${name}: and keeps no stop to send again`)
    const asked = () => relayedTo.filter((each) => each === cloud).length
    const before = asked()
    leadMachine.agents.knock()
    await leadMachine.agents.list(apex.caller, {})
    assert.equal(asked(), before, `${name}: nothing asks it again`)
  }

  console.log("machine cloud Fin relay: a cloud lead starts its Fin on a cloud machine of its own and stops it there through the account; a Fin there keeps its lead's access, a cloud lead's or a Mac's; other callers, other leads and devices are refused; a fence the account relays closes a Fin's edge, and a refusal it can't read closes nothing")
} finally {
  await leadMachine.close()
  await finMachine.close()
  await rm(root, { recursive: true, force: true })
}
