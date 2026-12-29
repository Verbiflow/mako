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
assert.equal(resultText(waiting), undefined)
assert.equal(resultText(account), "Full result")
assert.equal(resultText(run), "Two changes\nReview both\n\nFull result")
assert.equal(resultText({ ...run, result: undefined }), "Two changes\nReview both")
assert.doesNotMatch(resultFilename(run), /[/:]/)
assert.notEqual(resultFilename(run), resultFilename(account))
console.log("Run review compares available results across sources and exports only result text.")
