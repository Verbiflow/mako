import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { SURFACE_NAMES, liveSurfaces, nextRecord, readRecorded, surfaceOf, surfaceVerdict, versionsMoved, type LiveSurface, type RecordedSurface, type SurfaceName, type Versions } from "./lib/protocol-fingerprint.ts"
import { EXPERIMENTAL, publicApiNames, readStable, stableVerdict } from "./lib/public-api-names.ts"

// Every wire surface stands as `protocol-fingerprint.json` recorded it, under the versions it was recorded with, and
// the public API offers every name v1 promised and nothing new without `experimental_` (`scripts/lib/`).
const root = fileURLToPath(new URL("..", import.meta.url))

const promisesOf = (promised: Record<string, string>) => new Map(Object.entries(promised))
const recordOf = (versions: Versions, promised: Record<string, string>): RecordedSurface => ({ ...surfaceOf(versions, promisesOf(promised)), compatibleChanges: [] })

// The rules, on surfaces made here.
{
  assert.equal(versionsMoved({ LINK_VERSION: 39, PROTOCOL_VERSION: 1 }, { LINK_VERSION: 40, PROTOCOL_VERSION: 1 }), "up")
  assert.equal(versionsMoved({ LINK_VERSION: 39 }, { LINK_VERSION: 39 }), "same")
  assert.equal(versionsMoved({ LINK_VERSION: 40, PROTOCOL_VERSION: 1 }, { LINK_VERSION: 41, PROTOCOL_VERSION: 0 }), "down", "one falling is down, whatever rose")

  // 2026-12-07: #1587 let a link's authorization grow from 4,096 characters to 8,192 under the same daemon protocol.
  const link = (max: number) => ({ "daemon-wire:frames.requests.records": JSON.stringify({ properties: { link: { properties: { authorization: { maxLength: max, type: "string" } } } } }) })
  const recorded = recordOf({ PROTOCOL_VERSION: 34 }, link(4_096))
  assert.equal(surfaceVerdict("syncd", recorded, surfaceOf({ PROTOCOL_VERSION: 34 }, promisesOf(link(4_096)))), undefined, "nothing changed")
  const unbumped = surfaceVerdict("syncd", recorded, surfaceOf({ PROTOCOL_VERSION: 34 }, promisesOf(link(8_192))))
  assert.match(unbumped ?? "", /changed but its version didn't/, "a limit that moved under the same version is refused")
  assert.match(unbumped ?? "", /PROTOCOL_VERSION in packages\/sessions\/src\/daemon\.ts/, "and names the version to raise")
  assert.match(surfaceVerdict("syncd", recorded, surfaceOf({ PROTOCOL_VERSION: 35 }, promisesOf(link(8_192)))) ?? "", /record it/, "raised, it asks only to be recorded")
  assert.match(surfaceVerdict("syncd", recorded, surfaceOf({ PROTOCOL_VERSION: 35 }, promisesOf(link(4_096)))) ?? "", /moved with no change/)
  assert.match(surfaceVerdict("syncd", undefined, surfaceOf({ PROTOCOL_VERSION: 34 }, promisesOf(link(4_096)))) ?? "", /no recorded fingerprint/)
  assert.match(unbumped ?? "", /daemon-wire:frames\.requests\.records/, "and names the key that changed")
  // A schema or a constant that's only new is read by no installed build: it needs recording, no bump and no reason.
  const added = surfaceVerdict("syncd", recorded, surfaceOf({ PROTOCOL_VERSION: 34 }, promisesOf({ ...link(4_096), "daemon-wire:frames.ops[23]": "\"new-op\"" })))
  assert.match(added ?? "", /new keys \(daemon-wire:frames\.ops\[23\]\).*record them/)
  assert.match(surfaceVerdict("syncd", recorded, surfaceOf({ PROTOCOL_VERSION: 34 }, new Map())) ?? "", /records \(gone\)/, "one that went is a change")

  // Recording: refused without a bump or a reason; taken with either, and a bump starts the compatible list again.
  const one = (name: SurfaceName, promised: Record<string, string> = { [name]: "1" }, versions: Versions = { V: 1 }): LiveSurface => surfaceOf(versions, promisesOf(promised))
  const live = { link: one("link"), "public-api": one("public-api"), "run-events": one("run-events"), syncd: one("syncd"), terminal: one("terminal") } satisfies Record<SurfaceName, LiveSurface>
  const first = nextRecord({}, live, undefined)
  assert.deepEqual(first.refused, [])
  const grown = nextRecord(first.record, { ...live, syncd: one("syncd", { syncd: "1", more: "1" }) }, undefined)
  assert.deepEqual(grown.refused, [], "new keys alone are taken without a reason")
  assert.ok("more" in (grown.record.syncd?.keys ?? {}))
  const changed = { ...live, syncd: one("syncd", { syncd: "2" }) }
  assert.deepEqual(nextRecord(first.record, changed, undefined).refused, ["syncd"])
  assert.deepEqual(nextRecord(first.record, changed, "  ").refused, ["syncd"], "a blank reason is no reason")
  const compatible = nextRecord(first.record, changed, "an older daemon ignores the field; test-daemon-vintage reads it")
  assert.deepEqual(compatible.refused, [])
  assert.equal(compatible.record.syncd?.compatibleChanges.length, 1)
  assert.equal(surfaceVerdict("syncd", compatible.record.syncd, changed.syncd), undefined, "a recorded compatible change stands")
  const bumped = nextRecord(compatible.record, { ...changed, syncd: one("syncd", { syncd: "3" }, { V: 2 }) }, undefined)
  assert.deepEqual(bumped.record.syncd?.compatibleChanges, [])
  assert.deepEqual(bumped.record.syncd?.versions, { V: 2 })
  assert.deepEqual(nextRecord(bumped.record, { ...changed, syncd: one("syncd", { syncd: "3" }) }, "why").refused, ["syncd"], "a version never goes down")
}

// The public API's names: new ones are experimental_ until promoted, promised ones stay.
{
  assert.ok(EXPERIMENTAL.test("Run.experimental_cost"))
  assert.ok(EXPERIMENTAL.test("RunEvent<experimental_run.paused>"))
  assert.ok(EXPERIMENTAL.test("Run.experimental_cost.cents"), "and everything under one")
  assert.ok(EXPERIMENTAL.test("scope:experimental_runs:admin"))
  assert.ok(!EXPERIMENTAL.test("Run.cost_experimental"))
  const verdict = stableVerdict(["Run.id", "Run.status"], ["Run.id", "Run.cost", "Run.experimental_spend"])
  assert.deepEqual(verdict.unmarked, ["Run.cost"])
  assert.deepEqual(verdict.removed, ["Run.status"])
  const names = publicApiNames()
  for (const name of ["POST /v1/runs", "GET /v1/runs/{run}/events", "Run.status", "Run.waiting.on", "RunStart.prompt", "RunEvent<fin.asked>.decides", "scope:runs:read", "webhook:run.completed", "event:message.delta"]) {
    assert.ok(names.includes(name), `the public API names ${name}`)
  }
}

// This checkout, as recorded.
{
  const recorded = readRecorded(root)
  const live = await liveSurfaces(root)
  const said = SURFACE_NAMES.flatMap((name) => surfaceVerdict(name, recorded[name], live[name]) ?? [])
  assert.deepEqual(said, [], said.join("\n\n"))
  const { unmarked, removed } = stableVerdict(readStable(root), publicApiNames())
  assert.deepEqual(removed, [], "v1 promised these names, and a promised name stays for v1")
  assert.deepEqual(unmarked, [], "A new public API name ships as experimental_<name> until it's promoted: npm run protocol:record -- --promote")
}

console.log("protocol fingerprint: every surface as recorded, the public API as promised")
