import assert from "node:assert/strict"
import { z } from "zod"
import { accessLoweredWords, cronOf, nextRuns, presetOf, runDateTime } from "@/lib/automation-words"
import { automationForm, clockWords, compareItems, createApprovalWords, durationWords, paragraphs, scheduleWords, secondsWords } from "@/lib/automation-form"

/**
 * The read form of an automation (`src/lib/automation-form.ts`): schedules in the person's own time, the prompt as
 * paragraphs and lists, settings as fields, and a change marked on the field, paragraph or trigger it touches, with
 * what it was. `npm run test:automation-form`.
 */

const NOW = Date.UTC(2026, 11, 9, 12, 0) // a Wednesday
const LA = "America/Los_Angeles"
const harnessLabel = (id: string) => (id === "claude" ? "Claude Code" : id)
/** Fixtures read as the JSON a proposal carries. */
const JSON_VALUE = z.json()

// Berlin is nine hours ahead of Los Angeles in January, but eight after only the US changes clocks.
const berlin = "Europe/Berlin"
const morning = (month: number, day: number) => nextRuns("32 8 * * 1-5", berlin, 1, Date.UTC(2027, month, day))[0]!
assert.equal(morning(0, 4), Date.UTC(2027, 0, 4, 7, 32))
const dateAndTime = new Intl.DateTimeFormat(undefined, {
  timeZone: LA, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
})
assert.equal(runDateTime(morning(0, 4), LA), dateAndTime.format(Date.UTC(2027, 0, 4, 7, 32)))
assert.equal(runDateTime(morning(2, 15), LA), dateAndTime.format(Date.UTC(2027, 2, 15, 7, 32)))
assert.notEqual(runDateTime(Date.UTC(2027, 10, 7, 8, 30), LA), runDateTime(Date.UTC(2027, 10, 7, 9, 30), LA), "the repeated hour distinguishes daylight and standard time")

// Schedules: as written in the person's own zone, else in their time with the zone as written beside.
assert.deepEqual(scheduleWords("30 9 * * *", LA, NOW, LA), { text: `Every day at ${clockWords(9, 30)}` })
assert.deepEqual(scheduleWords("30 9 * * *", "UTC", NOW, LA), { text: `Every day at ${clockWords(1, 30)} your time`, note: `${clockWords(9, 30)} UTC` })
assert.deepEqual(scheduleWords("0 1 * * 1", "UTC", NOW, LA), { text: `Every Sunday at ${clockWords(17, 0)} your time`, note: `Monday ${clockWords(1, 0)} UTC` }, "a weekly schedule's day moves with it")
assert.deepEqual(scheduleWords("0 9 * * 1-5", "Europe/London", NOW, LA), { text: `Every weekday at ${clockWords(1, 0)} your time`, note: `${clockWords(9, 0)} in Europe/London` })
assert.deepEqual(scheduleWords("0 6 * * 1-5", "Europe/London", NOW, LA), { text: `Every weekday at ${clockWords(6, 0)} in Europe/London`, note: `${clockWords(22, 0)} the day before, your time` }, "every weekday can't move a day in words: its own zone leads")
assert.deepEqual(scheduleWords("*/15 * * * *", "UTC", NOW, LA), { text: "Every 15 minutes" })
assert.deepEqual(scheduleWords("5 * * * *", "Asia/Kolkata", NOW, "UTC"), { text: "Every hour at :35" }, "an hourly minute in a half-hour zone")
assert.match(scheduleWords("0 9 * * 1,3", "UTC", NOW, LA).text, /^On a custom schedule, 0 9 \* \* 1,3 UTC$/)
console.log("PASS: schedules in the person's own time, the zone as written beside")

// Antigravity lists Ask, Edits and Plan, and Full from Mako: an automation asking for Auto stops at each command there.
const AGY = [{ id: "default", name: "Default", access: "ask" }, { id: "accept-edits", name: "Accept edits", access: "edits" }, { id: "plan", name: "Plan", access: "plan" }, { id: "access:full", name: "Full access", access: "full" }] as const
assert.equal(accessLoweredWords("Antigravity", AGY, "auto"), "Antigravity has no Auto review, so its runs start on Accept edits. File edits run. Commands wait for approval.")
assert.equal(accessLoweredWords("Antigravity", AGY, "full"), undefined)
assert.equal(accessLoweredWords("Antigravity", [], "auto"), undefined, "modes not known yet say nothing")
assert.match(accessLoweredWords("Cursor", [{ id: "agent", name: "Agent", access: "full" }], "edits") ?? "", /can't start/)

assert.equal(durationWords(240), "4 hours")
assert.equal(durationWords(90), "1 hour 30 minutes")
assert.equal(durationWords(45), "45 minutes")
assert.equal(secondsWords(60), "1 minute")
assert.equal(secondsWords(45), "45 seconds")
assert.deepEqual(paragraphs("One.\nStill one.\n\n  Two.  \n\n\n"), ["One.\nStill one.", "Two."])

// Items: a removed one followed by an added one is the one changed, with what it was.
assert.deepEqual(compareItems(["a", "b", "c"], ["a", "B", "c", "d"]), [
  { text: "a", mark: "same" },
  { text: "B", was: "b", mark: "changed" },
  { text: "c", mark: "same" },
  { text: "d", mark: "added" },
])
assert.deepEqual(compareItems(["a", "b"], ["a"]), [{ text: "a", mark: "same" }, { text: "b", mark: "removed" }])

const BEFORE = {
  id: "triage",
  name: "Nightly triage",
  prompt: { objective: "Read the failures.\n\nFix ours.", doneWhen: ["Every failure has a cause"], boundaries: ["Don't touch release", "No new dependencies"], output: "Each cause" },
  start: { harness: "claude", model: "opus", reasoning: "high", access: "edits", place: "here", whenAway: "queue", workspace: { base: "main", branch: "auto/{date}" } },
  triggers: [{ kind: "schedule", cron: "0 7 * * 1-5", timezone: LA }, { kind: "manual" }],
  gate: { command: "gh run list --status failure", timeoutS: 60 },
  limits: { overlap: "skip", maxRunsPerDay: 2, timeoutMin: 90, tokenBudget: 2_000_000 },
  thread: "new",
  result: "pull-request",
}
const AFTER = {
  ...BEFORE,
  prompt: { ...BEFORE.prompt, objective: "Read the failures on main and release.\n\nFix ours.", doneWhen: [...BEFORE.prompt.doneWhen, "Flaky tests are named"], boundaries: ["No new dependencies"] },
  start: { ...BEFORE.start, model: "sonnet" },
  triggers: [{ kind: "schedule", cron: "0 6 * * 1-5", timezone: LA }, { kind: "manual" }],
  limits: { ...BEFORE.limits, timeoutMin: 240 },
}

// Whole: every field as it reads, nothing marked.
const whole = automationForm(JSON_VALUE.parse(AFTER), undefined, { harnessLabel, now: NOW, zone: LA })
assert.equal(whole.changed, false)
assert.deepEqual(whole.prompt.blocks.map((block) => [block.key, block.title ?? null, block.items.length, block.list]), [["objective", null, 2, false], ["doneWhen", "Done when", 2, true], ["boundaries", "Boundaries", 1, true], ["output", "Output", 1, false]])
assert.deepEqual(whole.sections.map((section) => section.title), ["Runs with", "Thread", "Limits", "Result"])
assert.deepEqual(whole.sections[0]!.fields.map((field) => [field.label, field.value]), [
  ["Harness", "Claude Code"],
  ["Model", "sonnet"],
  ["Reasoning", "High"],
  ["Access", "Accept edits"],
  ["Runs on", "This Mac"],
  ["If this Mac is off", "Wait for it"],
  ["Worktree", "Its own, on auto/{date} from main"],
])
assert.deepEqual(whole.triggers.items.map((item) => item.text), [`Every weekday at ${clockWords(6, 0)}`, "When you press Run now"])
assert.equal(whole.gate?.command?.text, "gh run list --status failure")
assert.ok(whole.sections.every((section) => section.fields.every((field) => field.mark === "same")))
// An away order reads as its steps, under the preferred device's own name.
const ordered = automationForm(JSON_VALUE.parse({ ...AFTER, start: { ...AFTER.start, place: "device:Studio", whenAway: ["devices", "cloud", "wait"] } }), undefined, { harnessLabel, now: NOW, zone: LA })
assert.deepEqual(ordered.sections[0]!.fields.filter((field) => field.label.startsWith("If ")).map((field) => [field.label, field.value]), [["If Studio is off", "Another device, then the cloud, then wait for it"]])
console.log("PASS: a definition reads as a filled-in form")

// Compared: only what changed is marked, each with what it was.
const change = automationForm(JSON_VALUE.parse(AFTER), JSON_VALUE.parse(BEFORE), { harnessLabel, now: NOW, zone: LA })
assert.equal(change.changed, true)
const objective = change.prompt.blocks.find((block) => block.key === "objective")!
assert.deepEqual(objective.items.map((item) => item.mark), ["changed", "same"], "only the paragraph that changed")
assert.equal(objective.items[0]!.was, "Read the failures.")
assert.deepEqual(change.prompt.blocks.find((block) => block.key === "doneWhen")!.items.map((item) => item.mark), ["same", "added"])
assert.deepEqual(change.prompt.blocks.find((block) => block.key === "boundaries")!.items.map((item) => [item.text, item.mark]), [["Don't touch release", "removed"], ["No new dependencies", "same"]])
assert.equal(change.prompt.blocks.find((block) => block.key === "output")!.changed, false)
assert.deepEqual(change.triggers.items.map((item) => [item.mark, item.was ?? null]), [["changed", `Every weekday at ${clockWords(7, 0)}`], ["same", null]], "a moved schedule is one trigger changed")
const marks = Object.fromEntries(change.sections.map((section) => [section.key, section.fields.filter((field) => field.mark !== "same").map((field) => [field.label, field.was, field.value])]))
assert.deepEqual(marks, { start: [["Model", "opus", "sonnet"]], thread: [], limits: [["Stops a run after", "1 hour 30 minutes", "4 hours"]], result: [] })
assert.deepEqual(change.sections.map((section) => section.changed), [true, false, true, false])
assert.equal(change.gate?.changed, false)
console.log("PASS: a change marks only the fields, paragraphs and triggers it touches, with what each was")

// A gate added, a setting removed, and a part that doesn't parse shown as written.
const { reasoning: _reasoning, ...plainStart } = BEFORE.start
const { gate: _gate, ...ungated } = BEFORE
const gated = automationForm(JSON_VALUE.parse({ ...BEFORE, gate: { command: "true", timeoutS: 30 }, start: plainStart }), JSON_VALUE.parse(ungated), { harnessLabel, now: NOW, zone: LA })
assert.equal(gated.gate?.command?.mark, "added")
assert.equal(gated.gate?.changed, true)
assert.deepEqual(gated.sections[0]!.fields.filter((field) => field.mark !== "same").map((field) => [field.label, field.mark, field.was]), [["Reasoning", "removed", "High"]])
const odd = automationForm(JSON_VALUE.parse({ ...BEFORE, limits: "whatever" }), undefined, { harnessLabel, now: NOW, zone: LA })
assert.deepEqual(odd.sections.find((section) => section.key === "limits")!.fields.map((field) => [field.label, field.value]), [["Limits", "whatever"]])
console.log("PASS: gates, removed settings and unreadable parts")

// An agent's create says, before the person decides, that approving turns it on and when it then runs, in the form's
// own words for its triggers; one proposed off says it stays off.
const daily = JSON_VALUE.parse({ id: "d", name: "D", prompt: { objective: "x" }, triggers: [{ kind: "schedule", cron: "30 9 * * *", timezone: "UTC" }, { kind: "manual" }] })
assert.equal(createApprovalWords(daily, false, { now: NOW, zone: "UTC" }), `Turns on when you approve: runs every day at ${clockWords(9, 30)}.`)
assert.equal(createApprovalWords(daily, false, { now: NOW, zone: LA }), `Turns on when you approve: runs every day at ${clockWords(1, 30)} your time.`, "in the person's own time, as the form says it")
const two = JSON_VALUE.parse({ id: "t", name: "T", prompt: { objective: "x" }, triggers: [{ kind: "schedule", cron: "0 6 * * 1", timezone: "UTC" }, { kind: "commit", branch: "main" }] })
assert.equal(createApprovalWords(two, false, { now: NOW, zone: "UTC" }), `Turns on when you approve: runs every Monday at ${clockWords(6, 0)}; when a commit lands on main.`)
const byHand = JSON_VALUE.parse({ id: "m", name: "M", prompt: { objective: "x" }, triggers: [{ kind: "manual" }] })
assert.equal(createApprovalWords(byHand, false, { now: NOW, zone: "UTC" }), "Turns on when you approve: runs when you press Run now.")
assert.equal(createApprovalWords(daily, true, { now: NOW, zone: "UTC" }), "Stays off when you approve, until you turn it on.")
console.log("PASS: a create's card says whether approving turns it on, and when it then runs")

const deliveryChange = automationForm(JSON_VALUE.parse({ ...AFTER, notificationDelivery: "desktop" }), JSON_VALUE.parse(AFTER), { harnessLabel, now: NOW, zone: LA })
assert.ok(deliveryChange.sections.some(section => section.fields.some(field => field.label === "Notifications" && field.value === "Inbox and desktop" && field.mark !== "same")))
assert.equal(cronOf(presetOf("23 */6 * * *")), "23 */6 * * *")
assert.deepEqual(scheduleWords("23 */6 * * *", LA, NOW, LA), { text: `Every 6 hours from ${clockWords(0, 23)}` })
const withFiles = automationForm(JSON_VALUE.parse({ ...AFTER, outputs: [{ name: "Summary", file: "report.txt" }] }), JSON_VALUE.parse(AFTER), { harnessLabel, now: NOW, zone: LA })
assert.ok(withFiles.sections.some(section => section.fields.some(field => field.label === "Private account files" && field.value === "Summary (report.txt)" && field.mark === "added")))
