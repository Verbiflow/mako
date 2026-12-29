import assert from "node:assert/strict"
import type { AutomationRun } from "@mako/host/contracts/automations"
import { previousResults, resultText, resultFilename } from "../src/lib/automation-results"

const run: AutomationRun = {
  automation: "weekly", project: "/project", occurrence: "now:2", clientKey: "example",
  cause: { kind: "person" }, status: "completed", at: 200,
  result: { status: "done", summary: "Full result" },
  report: { title: "Two changes", summary: "Review both", decision: "silent", outcome: "changed", at: 201 },
  gate: { context: { private: true } },
}
const account: AutomationRun = { ...run, occurrence: "now:1", cloud: { seq: 7 }, at: 100, report: undefined, thread: undefined }
const waiting: AutomationRun = { ...account, occurrence: "waiting", status: "queued", result: undefined }
const prior = previousResults([run, waiting, account])
assert.equal(prior.size, 1)
assert.equal(prior.get(run), account)
assert.equal(resultText({ ...run, report: { ...run.report!, items: ["One", "Two"] } }), "Two changes\nReview both\n• One\n• Two\n\nFull result")
assert.equal(resultText(waiting), undefined)
assert.equal(resultText(account), "Full result")
assert.equal(resultText(run), "Two changes\nReview both\n\nFull result")
assert.equal(resultText({ ...run, result: undefined }), "Two changes\nReview both")
assert.doesNotMatch(resultFilename(run), /[/:]/)
assert.notEqual(resultFilename(run), resultFilename(account))
console.log("Run review compares available results across sources and exports only result text.")

import { outputHistory, outputSource } from "../src/lib/automation-outputs"
import type { AutomationOutput } from "@mako/host/contracts/automations"

const file: AutomationOutput = { name: "Report", file: "report.html", series: "a".repeat(64), occurrence: run.occurrence, state: "kept", revision: 5, at: 200 }
const older = { ...file, occurrence: "past", at: 100, revision: 2 }
const history = outputHistory([{ ...run, outputs: [{ ...file, revision: undefined, state: "pending" }] }], [
  file, { ...older, name: "Notes", revision: 4 }, { ...older, series: "b".repeat(64), revision: 3 }, older,
])
assert.deepEqual(history.byRun.get(run.occurrence), [{ output: file, previous: older }])
assert.equal(history.other.length, 1)
assert.equal(outputSource(new Uint8Array([255])), undefined)
assert.equal(outputSource(new Uint8Array(131073)), undefined)
assert.equal(outputSource(new Uint8Array(1001).fill(10)), undefined)
assert.equal(outputSource(new TextEncoder().encode("<b>text</b>")), "<b>text</b>")
console.log("Account revisions reconcile with local receipts and compare only within their named series.")
