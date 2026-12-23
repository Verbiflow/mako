import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentsReportInput, AgentsStartInput } from "@mako/host/contracts/agent-tools"
import type { Report } from "@mako/host/contracts/agents"
import { fullFinNote, goesOnFrom, handoffLines, type HandoffFacts } from "@mako/host/conversations/fin-handoff"
import { unlandedWork } from "@mako/host/conversations/fin-unlanded"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { Git } from "@mako/git"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"

/*
 * New work goes to a fresh Fin, which starts from what Mako holds of the one before it (`npm run test:fin-handoff`,
 * docs/access-and-steering.md "A fresh Fin or the one that did it").
 */

const now = Date.parse("2026-12-20T10:00:00Z")
const FIN = ThreadIdSchema.parse("6f1c2b1e-0d3a-4c55-9a51-2b7f7c1f0a11")
const report = (id: string, status: "done" | "progress", summary: string, more: Partial<Report> = {}): Report => ({ id, child: FIN, status, summary, at: now - 3_600_000, ownerGeneration: 1, ...more })
const facts = (more: Partial<HandoffFacts> = {}): HandoffFacts => ({
  name: "parser", asked: { brief: { objective: "Port the parser" } }, working: false,
  reports: [report("r1", "done", "Ported.")], answerOf: () => undefined, pulls: [], onIt: false, readable: true, ...more,
})

// Everything it's told is a fact Mako holds: a Fin with only a result leaves only that, and where the rest is.
assert.deepEqual(handoffLines(facts(), now), [
  "- fin:parser did the work before yours. Go on from what it found and settled: don't redo it. It was asked: Port the parser",
  "- It reported done 1h ago: Ported.",
  "- For more, thread_history with thread \"fin:parser\" searches what it read, did and said: search for what you need, never read it whole.",
])
// Its answered questions, its brief's decisions and what it noted are settled; the change that hasn't landed is named.
const whole = handoffLines(facts({
  asked: { brief: { objective: "Port the parser", packet: { decisions: ["Keep the old names"], rejected: ["A generated parser"] } } },
  reports: [report("r0", "done", "Read the grammar."), report("r1", "done", "Ported.", { question: "Drop tabs?", note: "Tabs are two columns wide" })],
  answerOf: (id) => (id === "r1" ? { answer: "Keep them" } : undefined),
  branch: "parser", pulls: [{ url: "https://github.com/acme/app/pull/12", state: "open" }], files: ["src/parse.ts", "src/lex.ts"],
}), now).join("\n")
for (const line of ["- Before that, 1h ago: Read the grammar.", "- Settled with it: Drop tabs? → Keep them", "- Settled with it: Keep the old names", "- Settled with it: Rejected: A generated parser", "- Settled with it: Tabs are two columns wide", "- Its pull requests: https://github.com/acme/app/pull/12 (open)", "- Its change is on branch parser, not landed yet: if your work uses it, merge that branch into yours first. It changed src/parse.ts, src/lex.ts."])
  assert.ok(whole.includes(line), `${line}\n--\n${whole}`)
// One that landed is in main: its branch no longer matters. One the new Fin starts from is said to be there.
assert.ok(!handoffLines(facts({ branch: "parser", pulls: [{ url: "https://github.com/acme/app/pull/12", state: "merged" }] }), now).join("\n").includes("on branch"))
assert.match(handoffLines(facts({ branch: "parser", onIt: true, files: ["a.ts"] }), now).join("\n"), /Its change is on branch parser, not landed yet, which you start from\. It changed a\.ts\./)
// One that changed nothing on its branch has none to merge; where that isn't known, only the branch is said.
assert.ok(!handoffLines(facts({ branch: "parser", files: [] }), now).join("\n").includes("on branch"))
assert.match(handoffLines(facts({ branch: "parser", readable: false }), now).join("\n"), /It worked on branch parser: if your work uses it, merge origin\/parser into yours first\.\n/)
assert.match(handoffLines(facts({ working: true, readable: false }), now).join("\n"), /still at it[\s\S]*ask your lead/)
// What it never committed is on no branch, so merging doesn't bring it: the files are named with where to copy them from,
// and that worktree is left as it is. One that's gone, or on another device, is said to be: no path that wouldn't work.
const at = (more: Partial<HandoffFacts>) => handoffLines(facts({ branch: "parser", files: [], ...more }), now).slice(2, -1)
const here = (uncommitted?: string[]): HandoffFacts["worktree"] => ({ at: "here", path: "/trees/parser", ...(uncommitted && { uncommitted }) })
const COPY = "If your work uses them, read or copy them from its worktree, /trees/parser. Never commit, move or clean them there."
const BRANCH = "- Its change is on branch parser, not landed yet: if your work uses it, merge that branch into yours first. It changed a.ts."
assert.deepEqual(at({ worktree: here(["b.ts", "c.ts (deleted)"]) }), [`- It left files uncommitted, so no branch has them: b.ts, c.ts (deleted). ${COPY}`], "uncommitted only: no branch to merge")
assert.deepEqual(at({ files: ["a.ts"], worktree: here(["b.ts"]) }), [BRANCH, `- It left files uncommitted, so no branch has them: b.ts. ${COPY}`])
assert.deepEqual(at({ worktree: here([]) }), [], "clean")
assert.deepEqual(at({ files: ["a.ts"], worktree: here([]) }), [BRANCH])
const GONE = "- Its worktree is gone, so what it may have left uncommitted can't be read there. If a file it names is missing, ask your lead."
assert.deepEqual(at({ files: ["a.ts"], worktree: { at: "gone" } }), [BRANCH, GONE])
const landedPull = { url: "https://github.com/acme/app/pull/12", state: "merged" } as const
assert.deepEqual(at({ pulls: [landedPull], worktree: { at: "gone" } }), [`- Its pull requests: ${landedPull.url} (merged)`], "a worktree cleared after its change landed is no news")
assert.match(at({ pulls: [landedPull], worktree: here(["b.ts"]) }).join("\n"), /uncommitted, so no branch has them: b\.ts/, "but what it left out of the change is")
for (const where of ["on Studio", "in the cloud"]) assert.ok(at({ readable: false, worktree: { at: "away", where } }).includes(`- It ran ${where}: what it didn't commit and push is only there. If your work needs that, ask your lead.`))
assert.deepEqual(at({ readable: false, worktree: here(["b.ts"]) }), ["- It left files uncommitted, so no branch has them: b.ts. They're on your lead's device, where you can't read them: if your work uses them, ask your lead."])
assert.match(at({ worktree: here() }).join("\n"), /couldn't read its worktree, \/trees\/parser, which may hold uncommitted files/, "never taken for clean")

// A result that asks or leaves work says so, until it's answered; only one cut short is worth reading whole.
const asks = facts({ reports: [report("r1", "done", "Found two faults.", { question: "Fix them?", options: [{ label: "Yes", detail: "both, in lex.ts" }, { label: "No" }], action: "Merge it" })] })
assert.match(handoffLines(asks, now).join("\n"), /- It left open: Fix them\? · Yes \(both, in lex\.ts\) · No\n- It left to do: Merge it/)
assert.ok(!handoffLines({ ...asks, answerOf: () => ({ answer: "Yes" }) }, now).join("\n").includes("left open"))
assert.match(handoffLines(facts({ reports: [report("r1", "done", "word ".repeat(400))] }), now).join("\n"), /agents_read child parser gives its whole report, and thread_history/)
// However much it said and settled, a new Fin reads about 900 tokens at most.
const long = "word ".repeat(4_000)
const many = Array.from({ length: 40 }, (_, i) => report(`r${i}`, "done", long, { question: long, note: "n".repeat(400) }))
assert.ok(handoffLines(facts({ asked: { brief: { objective: long } }, reports: many, answerOf: () => ({ answer: long }), branch: "b", files: Array.from({ length: 90 }, (_, i) => `src/file-${i}.ts`), worktree: here(Array.from({ length: 90 }, (_, i) => `src/left-${i}.ts`)) }), now).join("\n").length < 4_800)
assert.equal(fullFinNote("parser", undefined), "")
assert.equal(fullFinNote("parser", 60_000), "")
assert.match(fullFinNote("parser", 171_900), /172k tokens.*agents_start with context fin:parser/)

// A brief goes on from a Fin when it names that Fin, its branch, its pull request or a file of its own.
const marks = { name: "parser-fix", branch: "fix/parser", pulls: ["https://github.com/acme/app/pull/12"], touches: ["src/parse.ts", "src"], reported: "Fixed src/tokens/read.ts and package.json" }
for (const brief of ["Build on fin:parser-fix.", "parser-fix left the rest", "Start from `fix/parser`", "Review https://github.com/acme/app/pull/12.", "Speed up src/parse.ts, please", "Use (src/tokens/read.ts)", "Open /work/app/src/parse.ts"]) assert.ok(goesOnFrom(brief, marks), brief)
for (const brief of ["Write a parser fix guide", "Change src/other.ts in src", "Move lib/src/parse.ts", "Bump package.json", "See https://github.com/acme/app/pull/123", ""]) assert.ok(!goesOnFrom(brief, marks), brief)
// A name or branch that is a plain word says nothing.
assert.ok(!goesOnFrom("Measure main and the parser", { name: "parser", branch: "main", pulls: [], touches: [], reported: "" }))
assert.ok(goesOnFrom("Ask fin:parser", { name: "parser", pulls: [], touches: [], reported: "" }))

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-fin-handoff-")))
try {
  // A worktree as Git holds it: what's committed apart from what isn't, and nothing changed by reading it.
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" })
  const tree = (name: string, repository = "app", project = join(root, repository)) => {
    const repoRoot = join(root, repository)
    mkdirSync(join(repoRoot, "src"), { recursive: true })
    git(repoRoot, "init", "-q", "-b", "main")
    // A runner has no identity of its own to commit with.
    git(repoRoot, "config", "user.name", "Fixture")
    git(repoRoot, "config", "user.email", "fixture@example.com")
    for (const file of ["src/a.ts", "src/b.ts", "src/c.ts"]) writeFileSync(join(repoRoot, file), "one\n")
    git(repoRoot, "add", "-A")
    git(repoRoot, "commit", "-qm", "Start")
    const base = git(repoRoot, "rev-parse", "HEAD").trim()
    const path = join(root, "trees", name)
    git(repoRoot, "worktree", "add", "-q", "-b", "work", path)
    return { path, thread: FIN, repoRoot, project, branch: "work", base, createdAt: now }
  }
  const app = tree("app")
  const read = () => unlandedWork(new Git(), [app])
  assert.equal(await unlandedWork(new Git(), []), undefined, "one that had none")
  assert.deepEqual(await read(), { folder: app.path, gone: false, committed: [], uncommitted: [] })
  writeFileSync(join(app.path, "src/a.ts"), "two\n")
  assert.deepEqual((await read())!.uncommitted, ["src/a.ts"], "the first name whole, where Git starts its line with a space")
  git(app.path, "commit", "-qam", "Change a")
  writeFileSync(join(app.path, "src/b.ts"), "two\n")
  writeFileSync(join(app.path, "src/new file é.ts"), "new\n")
  git(app.path, "add", "src/b.ts")
  rmSync(join(app.path, "src/c.ts"))
  const status = git(app.path, "status", "--porcelain")
  const left = { folder: app.path, gone: false, committed: ["src/a.ts"], uncommitted: ["src/b.ts", "src/c.ts (deleted)", "src/new file é.ts"] }
  assert.deepEqual(await read(), left)
  assert.equal(git(app.path, "status", "--porcelain"), status)
  // A project folder of several repositories: each file by its place in the folder that holds them all.
  const inShop = (name: string) => tree(join("shop", name), join("shop", name), join(root, "shop"))
  const [web, api] = [inShop("web"), inShop("api")]
  writeFileSync(join(api.path, "src/a.ts"), "two\n")
  assert.deepEqual(await unlandedWork(new Git(), [web, api]), { folder: join(root, "trees", "shop"), gone: false, committed: [], uncommitted: ["api/src/a.ts"] })
  // Broken, it isn't read as clean.
  rmSync(join(api.path, ".git"))
  assert.equal((await unlandedWork(new Git(), [api]))!.uncommitted, undefined)

  const reports = new Map<string, AgentsReportInput[]>()
  const script: Script = async (turn) => {
    const mine = [...reports].find(([objective]) => turn.text.includes(objective))
    if (mine) for (const each of mine[1].splice(0)) assert.ok(!("refused" in await world.agents.report(world.caller(turn.conversation), each)))
    return "ok"
  }
  const own = new Map<string, typeof app>()
  const world: AgentsWorld = new AgentsWorld({ root, script, unlanded: (child) => unlandedWork(new Git(), [own.get(child) ?? []].flat()) })
  const lead = await world.apex("claude", "full")
  const start = async (harness: string, name: string, brief: AgentsStartInput["brief"], more: Partial<AgentsStartInput> = {}) => {
    const started = await world.agents.start(lead.caller, { brief, harness, name, clientKey: name, cwd: world.root, ...more })
    assert.ok(!("refused" in started) && started.conversation, JSON.stringify(started))
    await world.settle(300, 20_000, "ignore")
    return world.prompts.find((prompt) => prompt.conversation === started.conversation)!.text
  }
  reports.set("Measure the gateway", [{ status: "done", summary: "The idle timer is 30s.", artifacts: [{ kind: "pull-request", ref: "https://github.com/acme/app/pull/7" }], note: "Restart it with the drain flag", clientKey: "r1" }])
  await start("codex", "measure", { objective: "Measure the gateway", packet: { decisions: ["The gateway keeps one timer"], rejected: ["Polling the socket"] } })

  // Named in `context` on any harness, the old Fin's work is summed up beneath the brief, once, with no transcript.
  for (const [harness, thread] of [["claude", "fin:measure"], ["codex", "measure"], ["opencode", "@fin:measure"]] as const) {
    const brief = await start(harness, `tune-${harness}`, { objective: "Tune the gateway" }, { context: [{ thread }] })
    assert.match(brief, /- fin:measure did the work before yours\. .*It was asked: Measure the gateway/)
    for (const words of ["The idle timer is 30s.", "Rejected: Polling the socket", "Restart it with the drain flag", "https://github.com/acme/app/pull/7", "thread_history with thread \"fin:measure\""]) assert.ok(brief.includes(words), `${words}\n--\n${brief}`)
    assert.equal(brief.split("The gateway keeps one timer").length, 2, "a decision the notes keep too is said once")
    assert.ok(!brief.includes("finished before you"), "and not once more among its siblings")
    assert.ok(!/<conversation|transcript bundle/i.test(brief), brief)
  }
  // Nor does the lead have to say so: a brief that names what it reported gets the same.
  reports.set("Find the drain flag", [{ status: "done", summary: "It's read in src/gateway/drain.ts, once.", clientKey: "r2" }])
  await start("codex", "drain", { objective: "Find the drain flag" })
  assert.match(await start("claude", "drop-flag", { objective: "Drop the flag src/gateway/drain.ts reads" }), /- fin:drain did the work before yours\. [\s\S]*It's read in src\/gateway\/drain\.ts, once\./)
  // The next one gets what that Fin left uncommitted, and hears it once the worktree is gone.
  const drain = world.store.edges().children(world.store.journalPlacement(lead.conversation)!.thread).find(({ name }) => name === "drain")!
  own.set(drain.child, app)
  const use = (name: string) => start("codex", name, { objective: "Use the drain flag" }, { context: [{ thread: "drain" }] })
  assert.ok((await use("use-it")).includes(`- It left files uncommitted, so no branch has them: ${left.uncommitted.join(", ")}. If your work uses them, read or copy them from its worktree, ${app.path}. Never commit, move or clean them there.`))
  rmSync(app.path, { recursive: true })
  const after = await use("use-it-later")
  assert.ok(after.includes(GONE) && !after.includes(app.path), after)
  // As it does of one whose worktree Mako made and has since taken off its list.
  reports.set("Fix the drain flag", [{ status: "done", summary: "Fixed.", clientKey: "r3" }])
  await start("codex", "fixer", { objective: "Fix the drain flag" }, { workspace: { branch: "fix-drain" } })
  assert.ok((await start("codex", "after-fixer", { objective: "Go on" }, { context: [{ thread: "fixer" }] })).includes(GONE))

  // Not named, only what bears on the brief is said of it, as before.
  assert.ok(!(await start("codex", "icons", { objective: "Draw the icons" })).includes("fin:measure did the work"))
  assert.ok("refused" in await world.agents.start(lead.caller, { brief: { objective: "Tune it" }, clientKey: "none", cwd: world.root, context: [{ thread: "nobody" }] }))

  // A finished Fin that still holds a lot of its work takes what it's sent, and the answer says once that the next
  // different task does better on a fresh one; never when the person's own words went to it, nor for one with room.
  const holds = (name: string, used: number) => {
    const edge = world.store.edges().children(world.store.journalPlacement(lead.conversation)!.thread).find((each) => each.name === name)!
    const conversation = world.prompts.find((prompt) => prompt.text.includes(`You're fin:${name}`))!.conversation
    world.live.observe({ type: "live-session", session: { ...world.live.session(conversation)!, usage: { used, size: 1_000_000 } } })
    return edge
  }
  const send = async (name: string, clientKey: string) => {
    const sent = await world.agents.send(lead.caller, { to: `fin:${name}`, text: "One more thing.", clientKey })
    assert.ok(!("refused" in sent), JSON.stringify(sent))
    await world.settle(300, 20_000, "ignore")
    return sent.hears
  }
  // A Fin is found by fin:<its Thread ID> too: a lead that wrote that was refused, and started another for a correction.
  const byId = await world.agents.send(lead.caller, { to: `fin:${holds("measure", 30_000).child}`, text: "By its ID.", clientKey: "s0" })
  assert.ok(!("refused" in byId) && byId.name === "measure", JSON.stringify(byId))
  await world.settle(300, 20_000, "ignore")
  holds("measure", 30_000)
  assert.ok(!(await send("measure", "s1")).includes("fresh one"))
  holds("measure", 172_000)
  assert.match(await send("measure", "s2"), /172k tokens of the work it finished.*context fin:measure/)
  holds("measure", 180_000)
  assert.ok(!(await send("measure", "s3")).includes("fresh one"), "once")
  await world.close()
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log("fin handoff: what Mako holds of a Fin goes to the one started from it, on every harness, within its size")
process.exit(0)
