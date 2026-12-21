import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import type { PullRequest } from "@mako/host/contracts/git-workspace-search"
import { GitHubRateLimitError } from "@mako/host/git/github-reads"
import { mergeQueueRequired, queuePull, unqueuePull } from "@mako/host/git/github"
import { AccountLandLeases, LAND_HOLD_MS, landing, LandLeases, LandWaitError, type LandAccount } from "@mako/host/git/land-lease"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import { LAND_RENEW_MS, LandLeaseAnswerSchema } from "@mako/protocol/land-lease"

/**
 * Landing on a base one at a time (`pull_request_merge`), raced by two landers on real Git: the second waits while the
 * first holds the base, then must bring the first's land in before it merges; a base with GitHub's merge queue is the
 * queue's, so the lease steps aside; a hold past `LAND_HOLD_MS` is taken back. On one host (`LandLeases`), and across
 * two devices through the account (`AccountLandLeases`, the protocol's fake gateway as the account): the same words,
 * renewed while a merge is under way, taken back past its hold, and this host's own lease where the account holds none.
 */

const root = mkdtempSync(join(tmpdir(), "mako-land-lease-"))
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim()
const pull = (number: number): PullRequest => ({ number, title: `#${number}`, body: "", state: "open", draft: false, url: `https://github.com/acme/app/pull/${number}`, head: `fin/${number}`, base: "main", additions: 1, deletions: 0, files: 1, mergeable: "clean", reviewDecision: "none", checks: [], reviews: [] })
const refused = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  throw new Error("it went ahead")
}

try {
  // An origin and two Threads' worktrees of one checkout of it, each on a branch of its own: Backend's and Mobile's.
  const origin = join(root, "origin.git")
  git(root, "init", "-q", "--bare", "-b", "main", origin)
  const seed = join(root, "seed")
  git(root, "clone", "-q", origin, seed)
  writeFileSync(join(seed, "README.md"), "hi\n")
  git(seed, "add", ".")
  git(seed, "commit", "-q", "-m", "first")
  git(seed, "push", "-q", "origin", "HEAD:main")
  git(seed, "fetch", "-q", "origin")
  // Worktrees of one checkout, as Mako makes each Thread's: they share its objects and refs.
  const checkout = (name: string, file: string) => {
    const path = join(root, name)
    git(seed, "worktree", "add", "-q", "-b", `fin/${name}`, path, "origin/main")
    writeFileSync(join(path, file), `${name}\n`)
    git(path, "add", ".")
    git(path, "commit", "-q", "-m", name)
    return path
  }
  const backend = checkout("backend", "api.ts")
  const mobile = checkout("mobile", "app.tsx")
  const gitRunner = new Git()
  const leases = new LandLeases()
  const noQueue = async () => false
  const backendLands = landing({ git: gitRunner, leases, conversation: "backend", label: "Backend", root: backend, queue: noQueue })
  const mobileLands = landing({ git: gitRunner, leases, conversation: "mobile", label: "Mobile", root: mobile, queue: noQueue })

  // The race: both call pull_request_merge at once. Backend takes the base; Mobile waits, told who has it.
  const [first, second] = await Promise.allSettled([backendLands.begin(pull(431), "acme/app"), mobileLands.begin(pull(88), "acme/app")])
  assert.equal(first.status, "fulfilled")
  assert.equal(second.status, "rejected")
  assert.match(second.status === "rejected" ? String(second.reason) : "", /Waits to land: Backend is landing #431 into this base \(since \d\d:\d\d UTC\)\. Call pull_request_merge again once it has landed/)
  // GitHub merges Backend's: its branch lands on main.
  git(backend, "push", "-q", "origin", "HEAD:main")
  await backendLands.end(pull(431), "acme/app", true)
  // Mobile again: the base is free, but its branch was green against a main that's gone.
  const behind = await refused(mobileLands.begin(pull(88), "acme/app"))
  assert.match(behind, /#88 doesn't have #431, which Backend landed into main since: its checks passed against a main that's gone\. Bring main in \(worktree_update\)/)
  assert.equal(leases.holder("acme/app#main"), undefined, "a refusal leaves the base free")
  // It brings main in, and goes.
  git(mobile, "fetch", "-q", "origin")
  git(mobile, "merge", "-q", "--no-edit", "origin/main")
  assert.deepEqual(await mobileLands.begin(pull(88), "acme/app"), { queue: false })
  assert.equal(leases.holder("acme/app#main")?.label, "Mobile")
  await mobileLands.end(pull(88), "acme/app", false)
  assert.equal(leases.holder("acme/app#main"), undefined, "a merge that didn't happen lets go too")
  console.log("two landers: the second waits for the first, then brings its land in before it merges")

  // Landed by its number from a checkout on another branch: the head to land answers for it, not what's checked out,
  // and one this checkout never had is fetched from the pull request.
  {
    const web = join(root, "web-clone")
    git(root, "clone", "-q", origin, web)
    const from = git(web, "rev-parse", "HEAD")
    const head = (name: string, base: string) => {
      const at = join(root, name)
      git(root, "clone", "-q", origin, at)
      git(at, "checkout", "-q", "-b", name, base)
      writeFileSync(join(at, `${name}.ts`), `${name}\n`)
      git(at, "add", ".")
      git(at, "commit", "-q", "-m", name)
      return { at, oid: git(at, "rev-parse", "HEAD") }
    }
    const stale = head("stale", from)
    git(stale.at, "push", "-q", "origin", "HEAD:refs/pull/501/head")
    const own = new LandLeases()
    const first = head("first", from)
    git(first.at, "push", "-q", "origin", "HEAD:main")
    const lander = (conversation: string, tip?: string) => landing({ git: gitRunner, leases: own, conversation, label: conversation, root: web, queue: noQueue, ...(tip && { tip }) })
    await lander("first", first.oid).begin(pull(500), "acme/app")
    const waits = await lander("later", stale.oid).begin(pull(501), "acme/app").catch((error: Error) => error)
    assert.ok(waits instanceof LandWaitError, "one that only waits its turn says so by its kind, so Mako tries again by itself")
    await lander("first", first.oid).end(pull(500), "acme/app", true)
    git(web, "pull", "-q", "origin", "main")
    const refusal = await lander("later", stale.oid).begin(pull(501), "acme/app").catch((error: Error) => error)
    assert.ok(refusal instanceof Error && !(refusal instanceof LandWaitError))
    assert.match(String(refusal), /#501 doesn't have #500/, "the checkout has what landed; the head to land doesn't")
    const fresh = head("fresh", git(web, "rev-parse", "HEAD"))
    git(fresh.at, "push", "-q", "origin", "HEAD:refs/pull/502/head")
    assert.deepEqual(await lander("later", fresh.oid).begin(pull(502), "acme/app"), { queue: false })
    console.log("landing by number: the named head answers for what landed before it")
  }

  // Out of the merge queue: asked once, and what GitHub then says is the answer, whatever the request came back with.
  {
    const leave = async ({ dequeue, after, state = ["OPEN", "OPEN"] }: { dequeue?: () => string; after?: { queued: boolean }; state?: [string, string] }) => {
      let asked = 0
      let views = 0
      const said = await unqueuePull(root, "acme/app", 7, undefined, async (_cwd, args) => {
        if (args[0] === "pr") return JSON.stringify({ id: "PR_1", state: state[Math.min(views++, 1)] })
        if (args.some((arg) => arg.includes("dequeuePullRequest"))) {
          asked += 1
          assert.ok(args.includes("id=PR_1"))
          return dequeue ? dequeue() : "{}"
        }
        if (!after) throw new Error("gh: HTTP 502")
        return JSON.stringify({ data: { repository: { pullRequest: { headRefOid: "a".repeat(40), isInMergeQueue: after.queued, timelineItems: { nodes: [] } } } } })
      })
      return [said, asked]
    }
    assert.deepEqual(await leave({ after: { queued: false } }), ["out", 1])
    assert.deepEqual(await leave({ dequeue: () => { throw new Error("gh: Pull request is being merged") }, after: { queued: true } }), ["queued", 1], "refused: still in, and it's too late")
    assert.deepEqual(await leave({ dequeue: () => { throw new Error("gh: HTTP 502") }, after: { queued: false } }), ["out", 1], "an answer that was lost isn't a refusal")
    assert.deepEqual(await leave({ state: ["MERGED", "MERGED"] }), ["merged", 0], "merged already: nothing is asked")
    assert.deepEqual(await leave({ state: ["OPEN", "MERGED"] }), ["merged", 1], "merged while it was asked")
    assert.deepEqual(await leave({}), ["unknown", 1], "unreadable is never called out")
    console.log("leaving the merge queue: out, too late, merged meanwhile, or not known")
  }

  // A base with GitHub's merge queue is the queue's: nothing is held, nothing is refused.
  const queued = landing({ git: gitRunner, leases, conversation: "web", label: "Web", root: mobile, queue: async () => true })
  assert.deepEqual(await queued.begin(pull(12), "acme/app"), { queue: true })
  assert.equal(leases.holder("acme/app#main"), undefined, "the queue lines landers up, not the lease")
  const rules = (body: readonly { type: string; parameters?: Record<string, never> }[]) => async () => JSON.stringify(body)
  assert.equal(await mergeQueueRequired(root, "acme/app", "main", rules([{ type: "pull_request" }, { type: "merge_queue", parameters: {} }])), true)
  assert.equal(await mergeQueueRequired(root, "acme/app", "main", rules([{ type: "required_status_checks" }])), false)
  assert.equal(await mergeQueueRequired(root, "acme/app", "main", async () => { throw new Error("HTTP 404") }), false, "unreadable rules: the lease holds")
  console.log("merge queue: read from the base's rules, and the lease defers to it")

  // Queued only with the queue's entry to show for it; otherwise refused naming what holds it back (#2206, 2026-12-11:
  // "added to the merge queue" while GitHub had only turned auto-merge on, blocked by two code scanning alerts).
  const target = { repository: "acme/app", base: "main", id: "PR_1", headRefOid: "a".repeat(40) }
  interface Facts { mergeable: string; reviewDecision: string | null; statusCheckRollup: { __typename: string; name: string; status: string; conclusion: string }[] }
  interface Alert { number: number; rule: { id: string; severity: string }; most_recent_instance: { location: { path: string; start_line: number } } }
  const github = (enqueue: () => string, facts: Facts, alerts: Alert[] = [], queued = false) => async (_cwd: string, args: string[]) => {
    if (args[0] === "pr") return JSON.stringify(facts)
    if (args[1] === "graphql" && args.some((arg) => arg.includes("enqueuePullRequest"))) return enqueue()
    if (args[1] === "graphql") return JSON.stringify({ data: { repository: { pullRequest: { headRefOid: target.headRefOid, isInMergeQueue: queued, timelineItems: { nodes: [] } } } } })
    if (args[1] === "repos/acme/app/rules/branches/main") return JSON.stringify([{ type: "merge_queue" }, { type: "required_status_checks", parameters: { required_status_checks: [{ context: "pr-gate" }, { context: "lint" }] } }])
    if (args[1]?.startsWith("repos/acme/app/code-scanning/alerts?pr=")) return JSON.stringify(alerts)
    if (args[1]?.startsWith("repos/acme/app/code-scanning/alerts/")) return "[]"
    throw new Error("gh: HTTP 404")
  }
  const green = { mergeable: "MERGEABLE", reviewDecision: null, statusCheckRollup: [{ __typename: "CheckRun", name: "pr-gate", status: "COMPLETED", conclusion: "SUCCESS" }, { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS" }] }
  for (const missing of [{ id: undefined }, { headRefOid: "short" }]) {
    const message = await refused(queuePull(root, 7, { ...target, ...missing }, undefined, async () => assert.fail("invalid target reached GitHub")))
    assert.match(message, "id" in missing ? /valid pull request ID/ : /valid head commit/)
    assert.match(message, /No queue request was sent.*pull_request_status/)
  }
  const emptyEntry = () => JSON.stringify({ data: { enqueuePullRequest: { mergeQueueEntry: null } } })
  const submit = async (runner: ReturnType<typeof github>, reads: number) => {
    let writes = 0
    let calls = 0
    try {
      return await queuePull(root, 7, target, undefined, async (cwd, args) => {
        if (args.some(arg => arg.includes("mutation("))) writes++
        else calls++
        return runner(cwd, args)
      })
    } finally {
      assert.equal(writes, 1, "never replay the mutation")
      assert.equal(calls, reads, "only read what can establish the outcome or its blockers")
    }
  }
  assert.deepEqual(await submit(github(() => JSON.stringify({ data: { enqueuePullRequest: { mergeQueueEntry: { position: 2 } } } }), green), 0), { position: 2 })
  assert.deepEqual(await submit(github(emptyEntry, green, [], true), 1), {}, "the checked head is queued")
  const uncertain = /didn't confirm.*Do not resubmit.*pull_request_status/
  await assert.rejects(submit(github(() => { throw new Error("connection lost") }, green), 0), uncertain)
  await assert.rejects(submit(github(() => "{", green), 1), uncertain, "a malformed answer proves no refusal")
  await assert.rejects(submit(async () => "{", 1), uncertain, "issue events cannot prove which head joined")
  await assert.rejects(submit(async (_cwd, args) => {
    if (args.some(arg => arg.includes("mutation("))) return emptyEntry()
    throw new GitHubRateLimitError(Date.now() + 60_000)
  }, 1), /didn't confirm.*Do not resubmit.*rate limiting/, "a limit reading back cannot undo a submission")
  await assert.rejects(queuePull(root, 7, { ...target, headRefOid: "b".repeat(40) }, undefined, github(emptyEntry, green, [], true)), uncertain, "a different head's queue entry proves nothing")
  const unknown = await refused(submit(github(emptyEntry, green), 5))
  assert.match(unknown, /isn't in main's merge queue.*didn't say why.*pull_request_status.*eligibility change/)
  assert.doesNotMatch(unknown, /push|try again|merge again/i)
  const alert = { number: 731, rule: { id: "js/bad-code-sanitization", severity: "error" }, most_recent_instance: { location: { path: "scripts/zoom.mjs", start_line: 136 } } }
  await assert.rejects(queuePull(root, 7, target, undefined, github(emptyEntry, green, [alert])),
    /^Error: #7 isn't in main's merge queue: code scanning alert #731 \(js\/bad-code-sanitization\) at scripts\/zoom\.mjs:136\. Use pull_request_status/, "no entry: not queued, and the alert says why")
  const notMergeable = () => { throw Object.assign(new Error("Command failed"), { stderr: "GraphQL: Pull request is not mergeable (enqueuePullRequest)" }) }
  await assert.rejects(queuePull(root, 7, target, undefined, github(notMergeable, { mergeable: "CONFLICTING", reviewDecision: "REVIEW_REQUIRED", statusCheckRollup: [{ __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE" }] })),
    /^Error: #7 isn't in main's merge queue: it conflicts with main; it needs an approving review; required check pr-gate hasn't run on its head; required check lint failed\. Use pull_request_status/)
  await assert.rejects(queuePull(root, 7, target, undefined, github(notMergeable, green)), /^Error: #7 isn't in main's merge queue: GitHub said: GraphQL: Pull request is not mergeable \(enqueuePullRequest\)\./, "nothing found: GitHub's own words")
  const inProgress = { ...green, statusCheckRollup: green.statusCheckRollup.map(check => ({ ...check, status: "IN_PROGRESS", conclusion: "" })) }
  await assert.rejects(submit(github(notMergeable, inProgress), 4), /wait.*acme\/app#7.*"until":"checks"/)
  console.log("merge queue: queued only with an entry; refused naming the alerts, checks, review or conflict that hold it back")

  // A hold past its limit (a host stopped mid-merge) is taken back by the next lander.
  let now = 0
  const clocked = new LandLeases(() => now)
  assert.equal(clocked.take("k", { conversation: "a", label: "A", pull: 1 }), undefined)
  assert.equal(clocked.take("k", { conversation: "b", label: "B", pull: 2 })?.label, "A")
  assert.equal(clocked.take("k", { conversation: "a", label: "A", pull: 1 }), undefined, "the holder taking it again keeps it")
  now = LAND_HOLD_MS + 1
  assert.equal(clocked.take("k", { conversation: "b", label: "B", pull: 2 }), undefined, "past its hold, it's taken back")
  assert.equal(clocked.holder("k")?.label, "B")
  console.log("a hold past its limit is taken back")

  // Across the account: Backend lands from the Studio, Mobile from the MacBook; each device keeps its own lease too.
  let clock = Date.parse("2026-11-28T10:04:00.000Z")
  const gateway = createFakeGateway({ now: () => new Date(clock) })
  const asks: string[] = []
  let served: "up" | "none" | "down" = "up"
  const account: LandAccount = {
    open: () => true,
    ask: async (ask) => {
      asks.push(ask.ask)
      if (served === "down") throw new Error("Mako's cloud didn't answer")
      if (served === "none") return "unserved"
      return LandLeaseAnswerSchema.parse(gateway.landLease(JSON.stringify(ask)))
    },
  }
  const renewals: Array<() => void> = []
  const deviceBook = () => new AccountLandLeases({ local: new LandLeases(() => clock), account: () => account, every: (_ms, run) => {
    renewals.push(run)
    return () => renewals.splice(renewals.indexOf(run), 1)
  } })
  const studio = deviceBook()
  const macbook = deviceBook()
  // Two fresh branches off main as it is now, one on each device.
  git(backend, "fetch", "-q", "origin")
  git(backend, "checkout", "-q", "-B", "fin/backend-2", "origin/main")
  writeFileSync(join(backend, "orders.ts"), "cents\n")
  git(backend, "add", ".")
  git(backend, "commit", "-q", "-m", "orders")
  git(mobile, "fetch", "-q", "origin")
  git(mobile, "checkout", "-q", "-B", "fin/mobile-2", "origin/main")
  writeFileSync(join(mobile, "widget.tsx"), "divide\n")
  git(mobile, "add", ".")
  git(mobile, "commit", "-q", "-m", "widget")
  const backendHere = landing({ git: gitRunner, leases: studio, conversation: "backend-thread", label: "Backend", root: backend, queue: noQueue })
  const mobileThere = landing({ git: gitRunner, leases: macbook, conversation: "mobile-thread", label: "Mobile", root: mobile, queue: noQueue })
  assert.deepEqual(await backendHere.begin(pull(431), "acme/app"), { queue: false })
  const waits = await refused(mobileThere.begin(pull(88), "acme/app"))
  assert.equal(waits, "Waits to land: Backend is landing #431 into this base (since 10:04 UTC). Call pull_request_merge again once it has landed; then bring its change into this branch first.", "the same words, from another device")
  // A merge that takes long: the holder takes the lease again before its hold runs out, so it isn't taken back.
  assert.equal(renewals.length, 1, "one renewal while Backend's merge is under way")
  clock += LAND_RENEW_MS
  renewals[0]!()
  await new Promise((resolve) => setImmediate(resolve))
  clock += LAND_HOLD_MS - LAND_RENEW_MS + 1_000
  assert.match(await refused(mobileThere.begin(pull(88), "acme/app")), /Waits to land: Backend is landing #431/, "renewed, it's still Backend's past the first hold")
  git(backend, "push", "-q", "origin", "HEAD:main")
  await backendHere.end(pull(431), "acme/app", true)
  assert.equal(renewals.length, 0, "the merge ended: nothing takes it again")
  // Mobile, on the other device, reads Backend's land from the account and must bring it in.
  assert.match(await refused(mobileThere.begin(pull(88), "acme/app")), /#88 doesn't have #431, which Backend landed into main since/)
  git(mobile, "fetch", "-q", "origin")
  git(mobile, "merge", "-q", "--no-edit", "origin/main")
  assert.deepEqual(await mobileThere.begin(pull(88), "acme/app"), { queue: false })
  // Mobile's host stops mid-merge: nothing takes the lease again, and past its hold Backend takes it back.
  renewals.splice(0)
  clock += LAND_HOLD_MS + 1
  const backendAgain = landing({ git: gitRunner, leases: studio, conversation: "backend-thread", label: "Backend", root: backend, queue: noQueue })
  git(backend, "fetch", "-q", "origin")
  git(backend, "merge", "-q", "--no-edit", "origin/main")
  assert.deepEqual(await backendAgain.begin(pull(432), "acme/app"), { queue: false }, "taken back past its hold")
  await backendAgain.end(pull(432), "acme/app", false)
  console.log("across the account: another device's lander waits with the same words, renewal keeps a long merge's hold, one past its hold is taken back")

  // An account without the lease, or one that can't be reached: each device lands by its own, as before.
  for (const how of ["none", "down"] as const) {
    served = how
    const alone = deviceBook()
    const first = landing({ git: gitRunner, leases: alone, conversation: "a", label: "A", root: backend, queue: noQueue })
    const second = landing({ git: gitRunner, leases: alone, conversation: "b", label: "B", root: mobile, queue: noQueue })
    assert.deepEqual(await first.begin(pull(500), "acme/app"), { queue: false })
    assert.match(await refused(second.begin(pull(501), "acme/app")), /Waits to land: A is landing #500/, `this device's own lease (${how})`)
    await first.end(pull(500), "acme/app", false)
  }
  assert.ok(asks.includes("release"))
  await gateway.close()
  console.log("an account without the lease, or out of reach: this device's own lease, as before")
} finally {
  rmSync(root, { recursive: true, force: true })
}
