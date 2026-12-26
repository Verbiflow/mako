import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { test } from "node:test"
import { z } from "zod"
import type { Actor, ClientSession } from "@mako/protocol"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { gatewayHostCalls, sendWithRepeats } from "@mako/host/contracts/gateway-host-calls"
import { decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import type { PlaceDevice, PlaceLink } from "@mako/host/conversations/agent-places"
import { declareAgentMethods } from "@mako/host/conversations/agent-tools"
import { remoteKey } from "@mako/host/conversations/placed-checkouts"
import { serveHostThroughGateway } from "@mako/host/transport/gateway"
import { HostMethods } from "@mako/host/transport/methods"
import { AutomationDefinitionSchema } from "@mako/host/contracts/automations"
import { BRIEF_ITEM_LIMIT, BRIEF_LIST_LIMIT, BRIEF_OBJECTIVE_LIMIT, BriefSchema } from "@mako/host/contracts/agents"
import { BRIEF_TOTAL_LIMIT, EARLIER_BRIEF_LIMITS, fitBrief } from "@mako/host/contracts/brief-fit"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"
import { testScratch } from "./lib/test-scratch.mjs"

/*
 * A brief's limits are the same where a start is taken and where its Fin's record is kept: a long item starts its Fin
 * and reaches it whole, what's over a limit is carried into the objective and said, and a start refused for its brief
 * is refused before anything is created. No start is accepted and then fails on its record's schema.
 */

const root = testScratch("mako-brief-limits-")
/** A host call's answer read as an object, so an earlier host's capabilities can be told without `longBriefs`. */
const JsonObjectSchema = z.record(z.string(), z.json())
const long = (n: number, tag: string) => `${tag} ${"x".repeat(n - tag.length - 2)}.`

async function until(what: string, done: () => boolean, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test("a brief within the limits is kept as written", () => {
  const boundary = long(5_000, "BOUNDARY-5K")
  const fitted = fitBrief({ objective: "Do it", boundaries: [boundary], output: long(BRIEF_ITEM_LIMIT, "OUT"), packet: { decisions: [long(BRIEF_ITEM_LIMIT, "DEC")] } })
  assert.ok(!("refused" in fitted), JSON.stringify(fitted))
  assert.equal(fitted.carried, undefined)
  assert.deepEqual(fitted.brief.boundaries, [boundary])
  assert.equal(fitted.brief.objective, "Do it")
  assert.ok(BriefSchema.safeParse(fitted.brief).success)
})

test("an item or list over its limit is carried whole into the objective, and said", () => {
  const huge = long(BRIEF_ITEM_LIMIT + 1, "HUGE-BOUNDARY")
  const many = Array.from({ length: BRIEF_LIST_LIMIT + 3 }, (_, at) => `done ${at}`)
  const fitted = fitBrief({ objective: "Do it", boundaries: ["keep", huge, "  "], doneWhen: many, output: long(BRIEF_ITEM_LIMIT + 5, "OUTPUT"), packet: { sourceRef: long(600, "REF") } })
  assert.ok(!("refused" in fitted), JSON.stringify(fitted))
  assert.deepEqual(fitted.brief.boundaries, ["keep"], "the blank item goes, the long one moves")
  assert.equal(fitted.brief.doneWhen?.length, BRIEF_LIST_LIMIT)
  assert.equal(fitted.brief.output, undefined)
  assert.equal(fitted.brief.packet, undefined)
  assert.ok(fitted.brief.objective.startsWith("Do it\n\n"))
  assert.ok(fitted.brief.objective.includes(huge), "the long boundary is in the objective whole")
  for (const at of [32, 33, 34]) assert.ok(fitted.brief.objective.includes(`- done ${at}`), `done ${at} carried`)
  assert.ok(fitted.brief.objective.includes(long(BRIEF_ITEM_LIMIT + 5, "OUTPUT")))
  assert.ok(fitted.brief.objective.includes(long(600, "REF")))
  assert.match(fitted.carried ?? "", /boundaries \(an item over 20,000 characters\)/)
  assert.match(fitted.carried ?? "", /doneWhen \(3 past its 32 items\)/)
  assert.match(fitted.carried ?? "", /output/)
  assert.match(fitted.carried ?? "", /packet\.sourceRef \(over 512 characters\)/)
  assert.ok(BriefSchema.safeParse(fitted.brief).success)
})

test("only a brief too long in all, an objective over its limit or an empty one is refused, naming field and limit", () => {
  const empty = fitBrief({ objective: "   " })
  assert.ok("refused" in empty && /brief\.objective is empty/.test(empty.refused))
  const objective = fitBrief({ objective: long(BRIEF_OBJECTIVE_LIMIT + 1, "OBJ") })
  assert.ok("refused" in objective && /brief\.objective is 200,001 characters; it holds at most 200,000/.test(objective.refused), JSON.stringify(objective))
  const total = fitBrief({ objective: "x", boundaries: Array.from({ length: BRIEF_LIST_LIMIT }, () => long(BRIEF_ITEM_LIMIT, "B")), doneWhen: Array.from({ length: BRIEF_LIST_LIMIT }, () => long(BRIEF_ITEM_LIMIT, "D")) })
  assert.ok("refused" in total && total.refused.includes(`at most ${BRIEF_TOTAL_LIMIT.toLocaleString("en-US")}`), JSON.stringify(total).slice(0, 300))
})

test("every brief the earlier limits allowed still reads", () => {
  const most = {
    objective: "o".repeat(200_000),
    doneWhen: Array.from({ length: 32 }, () => "d".repeat(2_000)),
    boundaries: Array.from({ length: 32 }, () => "b".repeat(2_000)),
    output: "r".repeat(2_000),
    packet: { goal: "g".repeat(4_000), decisions: Array.from({ length: 32 }, () => "c".repeat(2_000)), rejected: Array.from({ length: 32 }, () => "j".repeat(2_000)), patterns: Array.from({ length: 32 }, () => "p".repeat(2_000)), sourceRef: "s".repeat(512) },
  }
  assert.ok(BriefSchema.safeParse(most).success)
})

test("an automation's prompt takes the same long items", () => {
  const parsed = AutomationDefinitionSchema.safeParse({ id: "long-brief", name: "Long brief", prompt: { objective: "Check it", boundaries: [long(5_000, "AUTO")] } })
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues))
  // A run sends it as one message, so all of it fits one objective, and is refused when it's saved, never cut in a run.
  const whole = AutomationDefinitionSchema.safeParse({ id: "too-long", name: "Too long", prompt: { objective: long(BRIEF_OBJECTIVE_LIMIT - 10, "AUTO"), boundaries: ["one more line"] } })
  assert.ok(!whole.success && whole.error.issues.some((issue) => /at most 200,000 characters in all/.test(issue.message)), JSON.stringify(whole.error?.issues))
})

test("a 5,000-character boundary starts its Fin, now and after another, and reaches it intact", async () => {
  const boundary = long(5_000, "BOUNDARY-INTACT")
  const huge = long(BRIEF_ITEM_LIMIT + 100, "BOUNDARY-HUGE")
  const opened = new Map<string, string>()
  const script: Script = async (turn) => {
    if (turn.text.includes("Hold the first")) await new Promise<void>((resolve) => { opened.set("first", turn.text); held = resolve })
    else for (const name of ["Long now", "Long after", "Huge one"]) if (turn.text.includes(name)) opened.set(name, turn.text)
    return "ok"
  }
  let held: (() => void) | undefined
  const w = new AgentsWorld({ root: join(root, "world"), script })
  try {
    const apex = await w.apex("claude", "full")
    const thread = () => w.store.journalPlacement(apex.conversation)!.thread
    const edge = (name: string) => w.store.edges().children(thread()).find((each) => each.name === name)

    const now = await w.agents.start(apex.caller, { brief: { objective: "Long now", boundaries: [boundary] }, name: "now", clientKey: "now", cwd: w.root })
    assert.ok(!("refused" in now), JSON.stringify(now))
    await until("the Fin's first prompt", () => opened.has("Long now"))
    assert.ok(opened.get("Long now")!.includes(`- ${boundary}`), "the boundary reaches the Fin whole, as a boundary")
    assert.deepEqual(edge("now")?.asked.brief.boundaries, [boundary], "and its record keeps it")

    // The start that failed: taken while it waited on another, and refused by its record once that one finished.
    const first = await w.agents.start(apex.caller, { brief: { objective: "Hold the first" }, name: "first", clientKey: "first", cwd: w.root })
    assert.ok(!("refused" in first), JSON.stringify(first))
    await until("the first Fin at work", () => held !== undefined)
    const after = await w.agents.start(apex.caller, { brief: { objective: "Long after", boundaries: [boundary] }, name: "after", after: ["first"], clientKey: "after", cwd: w.root })
    assert.ok(!("refused" in after) && after.state === "queued", JSON.stringify(after))
    held!()
    await until("the queued Fin's first prompt", () => opened.has("Long after"))
    assert.ok(opened.get("Long after")!.includes(`- ${boundary}`))
    assert.deepEqual(edge("after")?.asked.brief.boundaries, [boundary])

    const over = await w.agents.start(apex.caller, { brief: { objective: "Huge one", boundaries: ["short", huge] }, name: "huge", clientKey: "huge", cwd: w.root })
    assert.ok(!("refused" in over), JSON.stringify(over))
    assert.match(over.note ?? "", /went whole into the objective.*boundaries \(an item over 20,000 characters\)/, "the answer says what moved")
    await until("the over-limit Fin's first prompt", () => opened.has("Huge one"))
    assert.ok(opened.get("Huge one")!.includes(huge), "every word reaches the Fin")
    assert.deepEqual(edge("huge")?.asked.brief.boundaries, ["short"])

    const edges = w.store.edges().children(thread()).length
    const queued = w.store.queuedSpawns().length
    const tooLong = await w.agents.start(apex.caller, { brief: { objective: long(BRIEF_OBJECTIVE_LIMIT + 1, "OBJ") }, name: "too-long", after: ["now"], clientKey: "too-long", cwd: w.root })
    assert.ok("refused" in tooLong && /brief\.objective is 200,001 characters/.test(tooLong.why), JSON.stringify(tooLong).slice(0, 300))
    const proceed = await w.agents.start(apex.caller, { brief: { objective: "Proceed" }, proceed: "p".repeat(301), name: "proceed", after: ["now"], clientKey: "proceed", cwd: w.root })
    assert.ok("refused" in proceed && /^proceed is over its limit of 300 characters\.$/.test(proceed.why), JSON.stringify(proceed))
    assert.equal(w.store.edges().children(thread()).length, edges, "a refused start made no Fin")
    assert.equal(w.store.queuedSpawns().length, queued, "and queued nothing")
  } finally {
    held?.()
    await w.close()
  }
})

test("to an earlier host the brief fits what it keeps, so its start can't fail there", () => {
  const boundary = long(5_000, "BOUNDARY-EARLIER")
  const fitted = fitBrief({ objective: "Do it", boundaries: [boundary, "short"], packet: { goal: long(3_000, "GOAL") } }, EARLIER_BRIEF_LIMITS)
  assert.ok(!("refused" in fitted), JSON.stringify(fitted))
  assert.deepEqual(fitted.brief.boundaries, ["short"])
  assert.ok(fitted.brief.objective.includes(boundary))
  assert.equal(fitted.brief.packet?.goal, long(3_000, "GOAL"), "a goal of 3,000 fits the earlier 4,000")
})

test("a placed Fin gets a long boundary whole: as a boundary where it's kept, in its objective on an earlier host", async () => {
  const REMOTE = "git@github.com:acme/brief-limits.git"
  const gateway = createFakeGateway()
  const devices: { id: string; name: string; world: AgentsWorld; close(): Promise<void> }[] = []
  // The second device answers as a host from before long briefs: its capabilities leave `longBriefs` out.
  const earlier = new Set<string>()
  const linkOf = (self: string): PlaceLink => {
    let session: Promise<ClientSession> | undefined
    const actor: Actor = { kind: "client", client: "desktop", deviceId: self }
    return {
      self: async () => self,
      devices: async (): Promise<PlaceDevice[]> => devices.map((d) => ({ id: d.id, name: d.name, platform: "Linux" })),
      call: async (target, channel, args) => {
        assert.equal(target.kind, "device")
        session ??= gateway.connectClient(actor)
        const send = gatewayHostCalls(await session, { runtimeId: `d-${target.device}`, actor }).call(channel, args)
        const value = decodeRuntimeValue(await sendWithRepeats(channel, send, { runtime: `d-${target.device}` }))
        const offers = channel === "mako:agents-capabilities" && earlier.has(target.device) ? JsonObjectSchema.safeParse(value) : undefined
        if (!offers?.success) return value
        const { longBriefs: _, ...older } = offers.data
        return older
      },
    }
  }
  const opened = new Map<string, string>()
  const makeDevice = async (name: string) => {
    const id = randomUUID()
    const world: AgentsWorld = new AgentsWorld({
      root: join(root, `placed-${name}`),
      script: async (turn) => {
        for (const tag of ["Placed now", "Placed earlier"]) if (turn.text.includes(tag)) opened.set(tag, turn.text)
        return "ok"
      },
      noRoomWatch: true,
      away: linkOf(id),
      remoteOf: async () => REMOTE,
      checkoutOf: async (remote) => (remoteKey(remote) === remoteKey(REMOTE) ? { folder: world.root } : { refused: "not found" }),
    })
    const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (v) => v, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
    // Each device grants the others' Apexes, as a paired device's trust does: an Apex call without one is refused.
    declareAgentMethods(methods, () => world.agents, async () => undefined)
    const served = await serveHostThroughGateway(await gateway.connectRuntime(), { runtimeId: `d-${id}`, build: "test", invoke: (channel, args, client, history, correlationId) => methods.invoke(channel, args, client, history, correlationId) })
    const entry = { id, name, world, close: async () => { served.close(); await world.close() } }
    devices.push(entry)
    return entry
  }
  const mac = await makeDevice("mac")
  const box = await makeDevice("box")
  const old = await makeDevice("old-box")
  earlier.add(old.id)
  const boundary = long(5_000, "BOUNDARY-PLACED")
  const edgeOn = (world: AgentsWorld, name: string) => world.store.edges().all.find((edge) => edge.name === name)
  try {
    const apex = await mac.world.apex("claude", "full")
    const now = await mac.world.agents.start(apex.caller, { brief: { objective: "Placed now", boundaries: [boundary] }, name: "placed-now", place: "device:box", cwd: mac.world.root, clientKey: "placed-now" })
    assert.ok(!("refused" in now), JSON.stringify(now))
    assert.doesNotMatch(now.note ?? "", /went whole into the objective/, "nothing moved for a host that keeps long items")
    await until("the placed Fin's first prompt", () => opened.has("Placed now"))
    assert.ok(opened.get("Placed now")!.includes(`- ${boundary}`), "it reads the boundary as a boundary")
    assert.deepEqual(edgeOn(box.world, "placed-now")?.asked.brief.boundaries, [boundary])

    const then = await mac.world.agents.start(apex.caller, { brief: { objective: "Placed earlier", boundaries: [boundary, "short"] }, name: "placed-earlier", place: "device:old-box", cwd: mac.world.root, clientKey: "placed-earlier" })
    assert.ok(!("refused" in then), JSON.stringify(then))
    assert.match(then.note ?? "", /boundaries \(an item over 2,000 characters\)/, "the answer says what moved for the earlier host")
    await until("the earlier host's Fin's first prompt", () => opened.has("Placed earlier"))
    assert.ok(opened.get("Placed earlier")!.includes(boundary), "every word reaches it")
    const kept = edgeOn(old.world, "placed-earlier")?.asked.brief
    assert.deepEqual(kept?.boundaries, ["short"])
    assert.ok([...kept?.boundaries ?? [], ...kept?.doneWhen ?? []].every((item) => item.length <= EARLIER_BRIEF_LIMITS.item), "nothing over what an earlier host keeps")
  } finally {
    for (const device of devices) await device.close()
  }
})
