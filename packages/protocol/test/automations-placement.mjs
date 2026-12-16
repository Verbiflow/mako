import assert from "node:assert/strict"
import {
  AUTOMATIONS_RUNS_VERSION,
  CloudAutomationSchema,
  CloudRunSchema,
  DEFAULT_AWAY_ORDER,
  automationGraceMs,
  awayOrder,
  graceWords,
  registeredOrder,
  runForReader,
  waitGraceMs,
  whenAwayWord,
} from "../dist/automations-cloud.js"

// Where an account-held occurrence goes: its preferred place, then its away order, read the same by every Mac and
// account, and readable by one from before the order.
const MINUTE = 60_000
const HOUR = 60 * MINUTE

// The first words are orders, and every order has a nearest word for an account that reads only the word.
assert.deepEqual(awayOrder("queue"), ["wait"])
assert.deepEqual(awayOrder("cloud"), ["cloud"])
assert.deepEqual(awayOrder("skip"), [])
assert.deepEqual(DEFAULT_AWAY_ORDER, ["devices", "cloud", "wait"])
assert.equal(whenAwayWord(["devices", "cloud", "wait"]), "cloud")
assert.equal(whenAwayWord(["devices", "wait"]), "queue")
assert.equal(whenAwayWord(["wait"]), "queue")
assert.equal(whenAwayWord(["devices"]), "skip")
assert.equal(whenAwayWord([]), "skip")
for (const word of ["queue", "cloud", "skip"]) assert.equal(whenAwayWord(awayOrder(word)), word, `${word} goes there and back`)

// The grace scales with cadence, measured as lateness.
assert.equal(waitGraceMs(15 * MINUTE), 30 * MINUTE)
assert.equal(waitGraceMs(HOUR), 30 * MINUTE)
assert.equal(waitGraceMs(24 * HOUR), 12 * HOUR)
assert.equal(waitGraceMs(7 * 24 * HOUR), 24 * HOUR)
assert.equal(waitGraceMs(undefined), 12 * HOUR, "an event's")
const at = Date.parse("2026-11-19T00:00:00Z")
assert.equal(automationGraceMs([{ kind: "schedule", cron: "0 * * * *", timezone: "UTC" }], at), 30 * MINUTE)
assert.equal(automationGraceMs([{ kind: "schedule", cron: "0 9 * * 1-5", timezone: "Europe/London" }], at), 12 * HOUR, "weekdays, the weekend's gap aside")
assert.equal(automationGraceMs([{ kind: "schedule", cron: "0 9 * * 1", timezone: "UTC" }, { kind: "github" }], at), 24 * HOUR)
assert.equal(automationGraceMs([{ kind: "schedule", cron: "0 9 * * 1", timezone: "UTC" }, { kind: "schedule", cron: "*/30 * * * *", timezone: "UTC" }], at), 30 * MINUTE, "its most frequent schedule")
assert.equal(automationGraceMs([{ kind: "manual" }], at), 12 * HOUR)
assert.equal(graceWords(30 * MINUTE), "30 min")
assert.equal(graceWords(12 * HOUR), "12 h")

// A registration from a Mac before the order, and one after it, both read; the order is the list, else the word's.
const registration = {
  project: "github.com/acme/app",
  id: "nightly",
  name: "Nightly",
  fingerprint: "f",
  brief: "Triage.",
  start: { place: "here", whenAway: "queue" },
  triggers: [{ kind: "schedule", cron: "0 6 * * *", timezone: "UTC" }],
  enabledAt: 1,
}
const older = CloudAutomationSchema.parse(registration)
assert.deepEqual(registeredOrder(older), ["wait"])
assert.equal(older.device, undefined)
const newer = CloudAutomationSchema.parse({ ...registration, start: { place: "device:Studio", whenAway: "cloud", away: ["devices", "cloud", "wait"] }, device: { id: "d1", name: "MacBook" }, waitGraceMs: 12 * HOUR })
assert.deepEqual(registeredOrder(newer), ["devices", "cloud", "wait"])
assert.deepEqual(newer.device, { id: "d1", name: "MacBook" })
assert.equal(CloudAutomationSchema.safeParse({ ...registration, start: { whenAway: "queue", away: ["wait", "wait"] } }).success, false, "each step once")

// A run says where it went and why; a reason a later account adds reads as none, never the run lost.
const run = { seq: 1, project: "github.com/acme/app", automation: "nightly", occurrence: "o", clientKey: "automation:nightly:o", fingerprint: "f", cause: { kind: "schedule", at: 1 }, at: 1 }
const placed = CloudRunSchema.parse({ ...run, status: "device", place: "d1", placeName: "MacBook", placedBecause: { step: "devices", preferred: "Studio", reason: "offline" } })
assert.deepEqual(placed.placedBecause, { step: "devices", preferred: "Studio", reason: "offline" })
assert.equal(CloudRunSchema.parse({ ...run, status: "device", placedBecause: { step: "devices", preferred: "Studio", reason: "a-later-reason" } }).placedBecause.reason, undefined)

// `missed` reaches only a reader of the runs feed's version 2: an older Mac reads skipped, saying why.
assert.equal(AUTOMATIONS_RUNS_VERSION, 3)
const missed = CloudRunSchema.parse({ ...run, status: "missed", placedBecause: { step: "missed", preferred: "Studio", graceMs: 12 * HOUR } })
assert.equal(runForReader(missed, 2), missed)
const forOlder = runForReader(missed, undefined)
assert.equal(forOlder.status, "skipped")
assert.equal(forOlder.placedBecause, undefined)
assert.match(forOlder.why, /away past 12 h/)
const OLDER_STATUSES = ["offered", "device", "queued", "starting", "fired", "completed", "failed", "skipped", "failed-to-start"]
assert.ok(OLDER_STATUSES.includes(forOlder.status), "a status every older Mac reads")
assert.equal(runForReader({ ...missed, why: "Studio was away." }, 1).why, "Studio was away.")
assert.equal(runForReader(placed, 1), placed, "anything but missed goes as it is")

// No installed reader can accidentally handle a request as an ordinary automation.
const external = { account: crypto.randomUUID(), id: crypto.randomUUID(), service: "linear", installation: "org", scope: "team", actor: "person", destination: "issue", owner: crypto.randomUUID(), work: "accepted", reply: { state: "owed" } }
const offered = CloudRunSchema.parse({ ...run, status: "offered", event: { comment: "work" }, external })
assert.equal(runForReader(offered, 3), offered)
for (const version of [undefined, 1, 2]) {
  const legacy = runForReader(offered, version)
  assert.equal(legacy.status, "skipped")
  assert.equal(legacy.event, undefined)
  assert.equal(legacy.external, undefined)
}
assert.equal(CloudRunSchema.safeParse({ ...offered, external: { ...external, actor: "" } }).success, false)
console.log("automations placement: ok")
