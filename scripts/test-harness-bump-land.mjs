import assert from "node:assert/strict"
import { decide, harnessOf, isBump, plan, queued, redMarker, RED_LABEL, regenerate, requiredFor, summaryRow, supersede, superseded, supersededMarker } from "./harness-bump-land.mjs"

/** The lander's decisions on planted pull requests and checks: what lands, what stays red, what waits. */

const BOT = "mako-by-verbiflow[bot]"
const REQUIRED = ["harness-bump/drift", "harness-bump/macos", "public-text"]
const repo = { full_name: "Verbiflow/mako" }
const pull = (overrides = {}) => ({
  number: 7, title: "Move codex to 0.175.0", html_url: "https://github.com/Verbiflow/mako/pull/7", state: "open", draft: false,
  user: { login: BOT, type: "Bot" }, head: { ref: "harness-versions/codex-0.175.0", sha: "a".repeat(40), repo }, base: { ref: "main", repo },
  labels: [], ...overrides,
})
let id = 0
const run = (name, conclusion, status = "completed", suite = 1) => ({ id: ++id, name, status, conclusion, check_suite: { id: suite }, details_url: `https://example.com/${name}` })
const status = (context, state) => ({ context, state, description: `${context} ${state}`, target_url: `https://example.com/${context}` })
const green = () => ({
  checkRuns: [run("public-text", "success"), run("gate (1)", "success"), run("suites", "skipped"), run("CodeQL", "neutral", "completed", 2)],
  statuses: [status("harness-bump/drift", "success"), status("harness-bump/macos", "success")],
  required: REQUIRED, mergeable: true,
})

// Which pull requests are the bot's bumps.
assert.ok(isBump(pull(), BOT))
assert.ok(isBump(pull({ base: { ref: "harness-bump-proof/123", repo } }), BOT), "a proof run's scratch base")
assert.ok(!isBump(pull({ user: { login: "someone", type: "User" } }), BOT), "a person's pull request on a bump-like branch")
assert.ok(!isBump(pull({ user: { login: BOT, type: "User" } }), BOT), "a user named like the bot")
assert.ok(!isBump(pull({ head: { ref: "fix/codex", sha: "b", repo } }), BOT), "the bot's other pull requests")
assert.ok(!isBump(pull({ base: { ref: "release", repo } }), BOT), "a base other than main or a proof base")
assert.ok(!isBump(pull({ head: { ref: "harness-versions/codex-1", sha: "c", repo: { full_name: "fork/mako" } } }), BOT), "a fork's branch")
assert.ok(!isBump(pull({ draft: true }), BOT))
console.log("PASS: only the bot's own open harness-versions/* pull requests on main (or a proof base) are bumps")

// Green: every check and status passed, skipped or neutral, each required one there, and it merges.
assert.equal(decide({ ...green(), checkRuns: [run("public-text", "success")] }).verdict, "merge", "a bump needs no build or typecheck on its pull request")
const merge = decide(green())
assert.equal(merge.verdict, "merge")
assert.deepEqual(plan(pull(), merge, { labels: [], comments: [] }), [{ kind: "merge", sha: "a".repeat(40), title: "Move codex to 0.175.0 (#7)" }])
assert.deepEqual(plan(pull(), merge, { labels: [RED_LABEL], comments: [] }).map((action) => action.kind), ["unlabel", "merge"], "a fixed bump drops its red label and lands")
console.log("PASS: a green bump squash-merges, pinned to its head and titled as the bump")

// Red: one failure anywhere is enough, whatever else is pending; never merged.
for (const [what, input] of [
  ["a failed check run", { ...green(), checkRuns: [...green().checkRuns, run("gate (24)", "failure")] }],
  ["a failed drift status", { ...green(), statuses: [status("harness-bump/drift", "failure"), status("harness-bump/macos", "pending")] }],
  ["an errored status", { ...green(), statuses: [status("harness-bump/drift", "success"), status("harness-bump/macos", "error")] }],
  ["a cancelled check run", { ...green(), checkRuns: [...green().checkRuns, run("mac-host (1)", "cancelled")] }],
  ["a timed-out check run, with others still running", { ...green(), checkRuns: [run("gate (2)", "timed_out"), run("public-text", null, "in_progress")] }],
  ["a red one that doesn't even merge", { ...green(), mergeable: false, checkRuns: [run("public-text", "failure")] }],
]) {
  const decision = decide(input)
  assert.equal(decision.verdict, "red", what)
  const actions = plan(pull(), decision, { labels: [], comments: [] })
  assert.deepEqual(actions.map((action) => action.kind), ["label", "comment"], what)
  assert.ok(actions[1].body.startsWith(redMarker("a".repeat(40))))
  for (const result of decision.failed) assert.ok(actions[1].body.includes(result.name), `${what}: the comment names ${result.name}`)
}
console.log("PASS: any failed, cancelled, timed-out or errored result makes a bump red: labelled and commented, never merged")

// Once per head: a red head already labelled and commented on gets nothing more; a new red head gets its own comment.
const red = decide({ ...green(), checkRuns: [run("gate (24)", "failure")] })
const said = plan(pull(), red, { labels: [], comments: [] })[1].body
assert.deepEqual(plan(pull(), red, { labels: [RED_LABEL], comments: ["Session flows on macOS: success", said] }), [])
assert.deepEqual(plan(pull({ head: { ref: "harness-versions/codex-0.175.0", sha: "b".repeat(40), repo } }), red, { labels: [RED_LABEL], comments: [said] }).map((action) => action.kind), ["comment"])
console.log("PASS: a red head is commented on once; a new red head once more")

// Waiting: anything pending, a required result not yet posted, or GitHub not yet sure it merges.
for (const [what, input] of [
  ["macOS still running", { ...green(), statuses: [status("harness-bump/drift", "success"), status("harness-bump/macos", "pending")] }],
  ["a check run queued", { ...green(), checkRuns: [...green().checkRuns, run("gate (3)", null, "queued")] }],
  ["the bump's own statuses not yet posted (a bump opened before the lander, or a person's pull request)", { ...green(), statuses: [] }],
  ["no checks at all yet", { checkRuns: [], statuses: [], required: REQUIRED, mergeable: true }],
  ["mergeability unknown", { ...green(), mergeable: null }],
]) {
  const decision = decide(input)
  assert.equal(decision.verdict, "wait", what)
  assert.deepEqual(plan(pull(), decision, { labels: [], comments: [] }), [], what)
}
assert.deepEqual(decide({ ...green(), statuses: [] }).missing, ["harness-bump/drift", "harness-bump/macos"])
console.log("PASS: a bump with anything pending, a required result missing or unknown mergeability waits")

// A person's fix pushed to a bump: their head carries no bump statuses, and its own checks decide.
assert.deepEqual(requiredFor(REQUIRED, BOT, BOT), REQUIRED)
assert.deepEqual(requiredFor(REQUIRED, "someone", BOT), ["public-text"])
assert.deepEqual(requiredFor(REQUIRED, undefined, BOT), ["public-text"])
assert.equal(decide({ ...green(), statuses: [], required: requiredFor(REQUIRED, "someone", BOT) }).verdict, "merge")
assert.equal(decide({ ...green(), statuses: [], checkRuns: [run("gate (1)", "success")], required: requiredFor(REQUIRED, "someone", BOT) }).verdict, "wait", "still waits for the privacy scan")
console.log("PASS: a person's fix on a bump lands once its own checks pass, without the bump's statuses")

// A rerun replaces the failure it reran: only the newest run of a name in its suite counts.
const rerun = decide({ ...green(), checkRuns: [run("gate (5)", "failure"), run("gate (5)", "success"), ...green().checkRuns] })
assert.equal(rerun.verdict, "merge")
console.log("PASS: a check run rerun green counts as green")

// A workflow that cancels in progress, started again on the same head (a pull request's edit after its push): the
// cancelled run was superseded, and the newer one decides. A cancellation nothing replaced is still red.
assert.equal(decide({ ...green(), checkRuns: [...green().checkRuns, run("public-text", "cancelled", "completed", 3), run("public-text", "success", "completed", 4)] }).verdict, "merge")
assert.equal(decide({ ...green(), checkRuns: [...green().checkRuns, run("public-text", "cancelled", "completed", 3), run("public-text", null, "in_progress", 4)] }).verdict, "wait")
assert.equal(decide({ ...green(), checkRuns: [...green().checkRuns, run("public-text", "success", "completed", 3), run("public-text", "cancelled", "completed", 4)] }).verdict, "red", "cancelled last is red")
console.log("PASS: a run cancelled for a newer one on the same head doesn't make a bump red")

// A conflicting green bump isn't merged; it waits for the bump run to regenerate it on main.
const conflict = decide({ ...green(), mergeable: false })
assert.equal(conflict.verdict, "conflict")
assert.deepEqual(plan(pull(), conflict, { labels: [], comments: [] }), [])
console.log("PASS: a green bump that conflicts with main isn't merged")

assert.match(summaryRow(pull(), red), /\| \[#7\]\(.+\) \| Move codex to 0\.175\.0 \| red \| failed: gate \(24\) \(failure\) \|/)
assert.match(summaryRow(pull(), decide({ ...green(), statuses: [] })), /not yet reported: harness-bump\/drift, harness-bump\/macos/)
console.log("PASS: the summary names each red bump's failures and what a waiting one waits on")

// On a base with GitHub's merge queue a green bump joins the queue at its head, and one already queued is left to it;
// a red one is labelled as anywhere. With no queue nothing changes.
const greenPlan = plan(pull(), decide(green()), { labels: [RED_LABEL], comments: [] })
assert.deepEqual(queued(greenPlan, { queue: false, inQueue: false }), greenPlan, "no queue: it merges as before")
assert.deepEqual(queued(greenPlan, { queue: true, inQueue: false }), [{ kind: "unlabel" }, { kind: "enqueue", sha: "a".repeat(40) }])
assert.deepEqual(queued(greenPlan, { queue: true, inQueue: true }), [{ kind: "unlabel" }], "already queued: nothing more")
const redPlan = plan(pull(), decide({ ...green(), checkRuns: [run("public-text", "failure")] }), { labels: [], comments: [] })
assert.deepEqual(queued(redPlan, { queue: true, inQueue: false }), redPlan, "a red bump is labelled and commented on, queue or not")
console.log("PASS: a green bump joins main's merge queue at its head, once")

// Regenerating the other bumps: at once after a merge; with a queue, once a queued bump has landed and left the rest
// conflicting, once per main commit.
const main = "m".repeat(40)
assert.equal(regenerate({ merged: 1, queue: false, inQueue: 0, conflicts: 0 }), true)
assert.equal(regenerate({ merged: 0, queue: false, inQueue: 0, conflicts: 2, lastRunOn: "x", main }), false, "no queue: conflicts wait for the daily run, as before")
assert.equal(regenerate({ merged: 0, queue: true, inQueue: 1, conflicts: 2, lastRunOn: "x", main }), false, "a queued bump lands first")
assert.equal(regenerate({ merged: 0, queue: true, inQueue: 0, conflicts: 2, lastRunOn: "x", main }), true)
assert.equal(regenerate({ merged: 0, queue: true, inQueue: 0, conflicts: 2, lastRunOn: main, main }), false, "the bump run already ran on this main")
assert.equal(regenerate({ merged: 0, queue: true, inQueue: 0, conflicts: 0, lastRunOn: "x", main }), false)
console.log("PASS: the other bumps are regenerated after a queued bump lands, once per main commit")

// An older open bump of a harness a newer one replaces is closed with "Superseded by #N" when every commit on it is the
// bot's; one someone pushed to stays open, said once. Other harnesses, other bases and unreadable branches are untouched.
const bump = (number, ref, base = "main") => pull({ number, head: { ref, sha: String(number).repeat(40).slice(0, 40), repo }, base: { ref: base, repo } })
assert.equal(harnessOf("harness-versions/codex-0.175.0"), "codex")
assert.equal(harnessOf("harness-versions/devin-3000.17.16"), "devin")
assert.equal(harnessOf("harness-versions/claude-0.3.341-proof-99"), "claude")
assert.equal(harnessOf("harness-versions/codex"), undefined, "a branch that names no version")
assert.equal(harnessOf("fix/codex-1.0"), undefined)
const open = [
  bump(2156, "harness-versions/codex-0.175.0"), bump(2210, "harness-versions/codex-0.176.0"),
  bump(2155, "harness-versions/antigravity-1.5.27"), bump(2209, "harness-versions/antigravity-1.5.28"),
  bump(2154, "harness-versions/devin-3000.17.16"), bump(2208, "harness-versions/cursor-1.5.7"),
  bump(2300, "harness-versions/devin-3000.17.16-proof-5", "harness-bump-proof/5"), bump(2140, "harness-versions/codex"),
]
assert.deepEqual(superseded(open).map(({ pull: older, by }) => [older.number, by.number]), [[2156, 2210], [2155, 2209]])
assert.deepEqual(superseded([bump(2210, "harness-versions/codex-0.176.0"), bump(2156, "harness-versions/codex-0.175.0")]).map(({ pull: older }) => older.number), [2156], "the order they're listed in doesn't matter")
assert.deepEqual(superseded([bump(2154, "harness-versions/devin-3000.17.16")]), [], "a lone bump is never superseded")

const pair = { pull: bump(2156, "harness-versions/codex-0.175.0"), by: bump(2210, "harness-versions/codex-0.176.0") }
const commit = (author, committer = author) => ({ author: author && { login: author }, committer: committer && { login: committer } })
assert.deepEqual(supersede(pair, { total_commits: 1, commits: [commit(BOT)] }, BOT, []), { kind: "close", body: "Superseded by #2210." })
for (const [what, compare] of [
  ["a person's fix on top of the bot's commit", { total_commits: 2, commits: [commit(BOT), commit("someone")] }],
  ["the bot's commit rebased by a person", { total_commits: 1, commits: [commit(BOT, "someone")] }],
  ["a commit GitHub ties to no account", { total_commits: 1, commits: [commit(null)] }],
  ["more commits than the compare lists", { total_commits: 300, commits: [commit(BOT)] }],
  ["no commits at all", { total_commits: 0, commits: [] }],
]) {
  const kept = supersede(pair, compare, BOT, [])
  assert.equal(kept.kind, "keep", what)
  assert.ok(kept.body.startsWith(supersededMarker(2210)) && kept.body.includes("Superseded by #2210"), what)
  assert.deepEqual(supersede(pair, compare, BOT, [kept.body]), { kind: "keep" }, `${what}: said once`)
}
console.log("PASS: an older bump a newer one of its harness replaces is closed as superseded, unless someone pushed to it")
