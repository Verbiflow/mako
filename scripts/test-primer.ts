import assert from "node:assert/strict"
import { MAKO_SERVER_INSTRUCTIONS, POLICY, primerBlocks, primerText, ROUTES_LEAD, type PrimerThread } from "@mako/host/contracts/primer"
import { launchInstructions } from "@mako/host/harnesses/live-driver"
import { SHOW_MEDIA_LINE } from "@mako/sessions/turn-media"

const thread: PrimerThread = { role: "thread", noRecipe: false, computer: true }
const [routes, policy] = primerBlocks(thread)
assert.deepEqual([routes.id, policy.id], ["routes", "policy"])
assert.equal(routes.text.split("\n")[0], ROUTES_LEAD)
assert.equal(policy.text, POLICY)
assert.match(routes.text, /change this Thread's model, call thread with action model/)
assert.doesNotMatch(routes.text, /harness or model they ask for/)
for (const line of ["Prefer worktree_move", "Prefer pull_request_open", "app_status says whether it's up", "Prefer agents_start", "Prefer the js tool on mako-computer", "Prefer thread_search", "git worktree add", "pull_request_merge for this branch only"])
  assert.ok(routes.text.includes(line), line)
assert.equal(routes.text.includes("Not `"), false)
for (const rule of ["agents_settle with {kind:\"land\"}", "Respect holds", "only when the person asks", "Never put a token", "Say what wasn't run or verified"])
  assert.ok(policy.text.includes(rule), rule)
// A named tool remains subject to the same permission and routing rules.
for (const rule of ["Use the person's named tools", "within access", "agents_send for coordination", "explain the limit and offer a Fin"])
  assert.ok(policy.text.includes(rule), rule)
// No line reads as a rule the model could cite against the person.
for (const word of [/\bforbid/i, /\bprohibit/i, /\bnot allowed\b/i, /gh pr merge is refused/])
  assert.equal(word.test(primerText(thread)), false, String(word))
assert.match(policy.text, /Link files with ordinary Markdown links to their absolute path, optionally followed by :line, so the person can open them\./)

// A Fin shares the primer but has no appearance tools. Plain Git has no standalone Mako commit or push.
assert.match(routes.text, /Look up deferred tools by name/)
assert.match(routes.text, /appearance_set [^.]*when listed/)
assert.match(policy.text, /Use plain Git for commit, push, diff and log/)
assert.match(policy.text, /worktree_bring .*worktree_update/)
assert.doesNotMatch(MAKO_SERVER_INSTRUCTIONS, /plain Git|Each acts on this Thread only/)
assert.match(MAKO_SERVER_INSTRUCTIONS, /other Threads, the project or the account/)

// An Apex reads agents_send and agents_answer in the server's instructions (`ORCHESTRATION_INSTRUCTIONS`), not twice.
const apex = primerText({ ...thread, role: "lead" })
assert.equal(apex, primerText(thread))
for (const line of ["Only this Thread's edits follow", "a copy of the checkout goes unseen", "never a server started by hand", "app_check runs the recipe's checks", "recipe_save, then recipe_publish"])
  assert.ok(routes.text.includes(line), line)
const noRecipe = primerText({ ...thread, noRecipe: true })
assert.ok(noRecipe.includes("Prefer recipe_save with guide"))
assert.equal(noRecipe.includes("Prefer app_start"), false)
const noComputer = primerText({ ...thread, computer: false })
assert.equal(noComputer.includes("mako-computer"), false)

const tools = { token: "t", computerUrl: "http://127.0.0.1/computer", makoUrl: "http://127.0.0.1/mako" }
assert.equal(launchInstructions({ conversationTools: tools, primer: false }), SHOW_MEDIA_LINE)
assert.equal(launchInstructions({ conversationTools: tools }), primerText(thread))
assert.equal(launchInstructions({}), undefined)

const full = primerText(thread)
console.log(`primer: routes ${routes.text.length} chars, policy ${policy.text.length}, both ${full.length}`)
