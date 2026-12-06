// An Apex moving with its tree (`npm run test:apex-tree-move`): which of its Fins go with it, what its carry takes of
// them, and how the host it arrives at keeps them. A Fin in the cloud, or one elsewhere the account keeps a record of,
// reports wherever its Apex runs (`TreePlace.reports`), so it's carried (`Agents.carriedTree`); one on this host isn't.
// Where the Apex arrives, the records are read again and kept once its Thread is in the store (`Agents.adoptTree`),
// and one whose Apex isn't there waits. Real Thread store and engine; no network, provider or account.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { treeCut } from "@mako/protocol/moves"
import { ThreadParentSchema, type ThreadParent } from "@mako/host/contracts/agents"
import { SessionIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { AgentsWorld } from "./lib/agents-world.ts"

const root = mkdtempSync(join(tmpdir(), "mako-apex-tree-move-"))

async function until(what: string, done: () => boolean, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

async function main(): Promise<void> {
  const world = new AgentsWorld({ root: join(root, "mac"), script: () => "Done.", noRoomWatch: true })
  try {
    const apex = await world.apex("claude")
    const thread = world.store.journalPlacement(apex.conversation)!.thread
    const started = await world.agents.start(apex.caller, { brief: { objective: "Keep working on the parser." }, harness: "claude", name: "local", clientKey: "local", cwd: world.root })
    assert.ok(!("refused" in started), JSON.stringify(started))
    await until("the local Fin's edge", () => world.store.edges().children(thread).length === 1)
    const local = world.store.edges().children(thread)[0]!

    // A Fin on this host keeps its Apex here, whether or not the move could carry a tree.
    assert.deepEqual(world.agents.treePlace(thread).fins?.map((fin) => fin.reports), [undefined])
    assert.equal(world.agents.carriedTree(thread), undefined, "nothing to carry: its reports reach its Apex only here")

    // Records of Fins elsewhere, as a placement leaves them: one on another device the account keeps a record of, one
    // in the cloud, and one the account knows nothing of.
    const elsewhere = (name: string, placed: ThreadParent["placed"]): ThreadParent => ({ ...local, child: ThreadIdSchema.parse(randomUUID()), name, op: `start:${local.parentSession}:${name}`, placed, createdAt: Date.now() })
    const studio = elsewhere("studio", { target: { kind: "device", device: randomUUID(), name: "Studio" }, recorded: true, working: true })
    const cloud = elsewhere("cloud", { target: { kind: "cloud", thread: "t-00000000000000c1" }, working: true })
    const unrecorded = elsewhere("unrecorded", { target: { kind: "device", device: randomUUID(), name: "Air" }, working: true })
    assert.equal(world.agents.adoptTree({ fins: [studio, cloud, unrecorded] }), 3, "the records are kept where their Apex's Thread is")
    assert.equal(world.agents.adoptTree({ fins: [studio] }), 1, "again, the same record")
    const reports = Object.fromEntries((world.store.edges().children(thread)).map((edge) => [edge.name, edge.placed?.recorded === true || edge.placed?.target.kind === "cloud"]))
    assert.deepEqual(reports, { local: false, studio: true, cloud: true, unrecorded: false })
    const place = world.agents.treePlace(thread)
    assert.deepEqual(place.fins?.map((fin) => fin.reports ?? "here").sort(), ["account", "account", "here", "here"])
    assert.deepEqual(world.agents.carriedTree(thread)?.fins.map((fin) => ThreadParentSchema.parse(fin).name).sort(), ["cloud", "studio"], "its carry takes the Fins that report through the account")
    assert.deepEqual(treeCut(place, true), { kind: "open-fins", open: 2, elsewhere: 2 }, "the local and the unrecorded Fins keep it here; the other two would go")

    // A record whose Apex isn't in this store waits, and none of a Fin that ended or isn't placed is kept at all.
    const orphan = { ...studio, child: ThreadIdSchema.parse(randomUUID()), parent: ThreadIdSchema.parse(randomUUID()), op: `start:${randomUUID()}:orphan` }
    assert.equal(world.agents.adoptTree({ fins: [orphan, { ...studio, child: randomUUID(), closedAt: 1 }, { ...local, child: randomUUID() }, { not: "an edge" }] }), 0)
    assert.equal(world.store.edges().of(orphan.child), undefined, "kept once its Apex's Thread comes")

    // An Apex that comes to the device its Fin runs on: the Fin's edge here named its Apex's device (`remote`), and from
    // now the tree is whole here, so it's this device's own Fin, as one started here, and the carried record isn't kept
    // over it. Before, the old edge stood: the Fin's reports went to the device the Apex had left, and the account's
    // delivery of them here was refused as no Fin this device placed.
    const finHere = await world.apex("claude")
    const finThread = world.store.journalPlacement(finHere.conversation)!.thread
    const away = { apex: ThreadIdSchema.parse(randomUUID()), session: SessionIdSchema.parse(randomUUID()), device: randomUUID() }
    const op = `start:${away.session}:joined`
    world.store.keepEdge({ ...local, child: finThread, parent: away.apex, parentSession: away.session, name: "joined", op, createdAt: Date.now(), remote: { device: away.device, access: "auto", account: true } })
    assert.ok(world.store.edges().of(finThread)?.remote, "its Apex is on another device")
    const carried: ThreadParent = { ...local, child: finThread, parent: away.apex, parentSession: away.session, name: "joined", op, createdAt: Date.now(), placed: { target: { kind: "device", device: randomUUID(), name: "this one" }, recorded: true, working: true } }
    assert.equal(world.agents.adoptTree({ fins: [carried] }), 1)
    const joined = world.store.edges().of(finThread)
    assert.equal(joined?.remote, undefined, "its Apex is here now")
    assert.equal(joined?.placed, undefined, "and it runs here: nothing placed it elsewhere")
    assert.equal(joined?.parent, away.apex)
    console.log("apex tree move: Fins elsewhere go with their Apex and are kept where it arrives; Fins here keep it; a Fin where its Apex arrives is that device's own again")
  } finally {
    await world.close()
    rmSync(root, { recursive: true, force: true })
  }
}

await main()
