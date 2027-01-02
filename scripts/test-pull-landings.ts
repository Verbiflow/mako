import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AccessTier } from "@mako/host/contracts/access"
import type { AgentsSettleInput } from "@mako/host/contracts/agent-tools"
import type { AgentRefused } from "@mako/host/contracts/agents"
import type { MergeMethod } from "@mako/host/contracts/git-actions"
import { NO_CHECKS_MS, type PullReading } from "@mako/host/contracts/pull-waits"
import { finDelivery } from "@mako/host/conversations/fin-delivery"
import { ReportActionSchema, ReportDispositionSchema, type Landing } from "@mako/host/contracts/report-actions"
import { LANDING_UNSURE_MS, landable, landingStep } from "@mako/host/conversations/pull-landings"
import { LandWaitError } from "@mako/host/git/index"
import { AgentsWorld, STARTABLE } from "./lib/agents-world.ts"

/*
 * A lead says `land` and Mako merges the pull request at that head once its checks pass, waking nobody
 * (`npm run test:pull-landings`): what each reading of GitHub means for it (`landingStep`), then through the engine:
 * asked once and never twice, across a lost answer and a restart; handed back at once with why; the person's Cancel;
 * and the same from every harness. GitHub is a script here: nothing is read or merged on the network.
 */

const HEAD = "a".repeat(40)
const NEWER = "b".repeat(40)
const SINCE = 1_000_000_000
const check = (name: string, state: PullReading["checks"][number]["state"]) => ({ name, state })
const green = [check("lint", "passed"), check("unit", "passed")]
const reading = (patch: Partial<PullReading> = {}): PullReading => ({ state: "open", url: "https://github.com/acme/app/pull/12", head: HEAD, author: "fin-bot", checks: green, reviews: [], ...patch })

function kept<T extends object>(value: T | AgentRefused): T {
  assert.ok(!("refused" in value), JSON.stringify(value))
  return value
}

// What one reading means.
{
  const landing = (phase: Landing["phase"] = "waiting", at = SINCE): Landing => ({ phase, since: SINCE, at })
  const step = (patch: Partial<PullReading> | null, phase?: Landing["phase"], now = SINCE + 60_000) => landingStep(landing(phase), HEAD, patch && reading(patch), now)
  const why = (patch: Partial<PullReading> | null, phase?: Landing["phase"], now?: number) => {
    const said = step(patch, phase, now)
    assert.equal(said.do, "return", JSON.stringify(said))
    return said.do === "return" ? said.why : ""
  }
  assert.deepEqual(step({}), { do: "merge" }, "every check passed at the head that was read")
  assert.match(why({ draft: true }), /draft/)
  assert.match(why({ draft: true, merge: "conflicts" }), /draft/, "a draft takes no base update")
  assert.deepEqual(step({ draft: true }, "merging"), { do: "wait" }, "a draft cannot settle an uncertain request")
  assert.deepEqual(step({ checks: [check("lint", "running"), check("unit", "passed")] }), { do: "wait" })
  assert.deepEqual(step({ checks: [] }), { do: "wait" }, "checks GitHub hasn't started yet")
  assert.deepEqual(step({ required: ["ci"] }), { do: "wait" }, "a required check that hasn't started")
  assert.match(why({ checks: [] }, "waiting", SINCE + NO_CHECKS_MS), /checks: none after 15m/, "no check at all is never a pass")
  assert.match(why({ required: ["ci"] }, "waiting", SINCE + NO_CHECKS_MS), /ci/, "nor is a required one that never ran")
  assert.match(why({ checks: [check("lint", "failed"), check("unit", "running")] }), /check failed: lint/, "the first failure is said at once")
  assert.match(why({ checks: [check("lint", "passed"), check("unit", "cancelled")] }), /1 cancelled \(unit\)/)
  assert.match(why({ checks: [{ ...check("lint", "passed"), skipped: true }] }), /none ran/, "all skipped tested nothing")
  assert.match(why({ reviews: [{ login: "ana", state: "changes", at: 1 }] }), /^ana requested changes$/)
  assert.deepEqual(step({ reviews: [{ login: "ana", state: "changes", at: 1 }, { login: "ana", state: "approved", at: 2 }, { login: "bo", state: "commented", at: 3 }] }), { do: "merge" }, "a reviewer's last word stands")
  assert.equal(why({ state: "closed" }), "it was closed without merging")
  for (const phase of ["waiting", "merging", "queued"] as const) {
    assert.match(why({ head: NEWER }, phase), /newer commit, b{40}/, `a moved head goes back, while ${phase}`)
    assert.deepEqual(step({ state: "merged" }, phase), { do: "landed" }, `merged at that head is landed, while ${phase}`)
    assert.match(why({ state: "merged", head: NEWER }, phase), /merged at another commit, b{40}/, "a merge of something else is never called this landing")
  }
  // What its base keeps it from: a conflict at once, the base's latest only once it's green.
  assert.deepEqual(step({ merge: "conflicts", checks: [] }), { do: "base" }, "GitHub starts no checks on one that conflicts")
  assert.deepEqual(step({ merge: "behind" }), { do: "base" })
  assert.deepEqual(step({ merge: "behind", checks: [check("lint", "running")] }), { do: "wait" })
  assert.match(why({ merge: "behind", checks: [check("lint", "failed")] }), /1 failed \(lint\)/)
  assert.match(why({ state: "merged", head: undefined }), /confirm the merged head/)
  assert.match(why({ head: undefined }), /doesn't say which commit/, "an unknown head is never the right one")
  assert.match(why(null), /couldn't be read for 15 minutes/)
  for (const phase of ["merging", "queued"] as const) assert.deepEqual(step(null, phase), { do: "wait" }, "once asked, silence says nothing of what GitHub did")
  // The merge queue: GitHub tests a combined commit after the pull request's own checks.
  assert.deepEqual(step({ mergeQueue: { queued: true } }, "merging"), { do: "queued" })
  assert.deepEqual(step({ mergeQueue: { queued: true } }, "queued"), { do: "wait" })
  assert.deepEqual(step({ mergeQueue: { queued: true }, checks: [check("lint", "failed")] }, "queued"), { do: "wait" }, "in the queue, the queue decides")
  assert.match(why({ mergeQueue: { queued: false, removed: { at: SINCE + 10, reason: "failed_checks", failed: ["e2e"] } } }, "queued"), /queue.*e2e/, "left the queue unmerged: its reason and what failed")
  const conflicted: Partial<PullReading> = { mergeQueue: { queued: false, removed: { at: SINCE + 10, reason: "merge_conflict" } } }
  assert.deepEqual(step(conflicted, "queued"), { do: "base", dropped: "it left the merge queue without merging: merge conflict" }, "a conflict in the queue is the base's to show first")
  assert.match(why(conflicted, "queued", SINCE + 31 * 60_000), /conflict/, "one the base never shows goes back")
  assert.deepEqual(step({ mergeQueue: { queued: false, removed: { at: SINCE - 3_600_000, reason: "failed_checks" } } }, "merging"), { do: "wait" }, "an hour-old removal isn't this landing's")
  assert.deepEqual(step({ mergeQueue: { queued: false } }, "queued"), { do: "wait" }, "GitHub may say it left before it says it merged")
  assert.match(why({ mergeQueue: { queued: false } }, "queued", SINCE + LANDING_UNSURE_MS), /isn't in the merge queue any more/)
  assert.match(why({}, "merging", SINCE + LANDING_UNSURE_MS), /never heard what came of it; it's still open/, "asked once: a green, still open pull request isn't asked again")

  assert.deepEqual(landable({ ref: "acme/app#12", version: HEAD }), { repository: "acme/app", number: 12, head: HEAD })
  assert.deepEqual(landable({ ref: "https://github.com/acme/app/pull/12", version: HEAD }), { repository: "acme/app", number: 12, head: HEAD })
  for (const target of [{ ref: "#12", version: HEAD }, { ref: "docs/plan.md", version: HEAD }, { ref: "acme/app#12", version: HEAD.slice(0, 7) }, { ref: "acme/app#12", version: "2" }])
    assert.ok("why" in landable(target), `${target.ref} at ${target.version} names no exact pull request`)
  console.log("PASS: a landing merges only on every check passed at its own head, and says why it goes back otherwise")
}

async function until(what: string, met: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!met()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

interface FakePull { pull: PullReading | null; land: (head: string) => Promise<{ queued: boolean }>; leave: () => "out" | "queued" | "merged" | "unknown" }

/** GitHub as a script: each pull request by number, what merging it does, and every write asked of it. */
class FakeGitHub {
  readonly pulls = new Map<number, FakePull>()
  readonly merges: { number: number; head: string; method?: MergeMethod; lander: string }[] = []
  readonly leaves: number[] = []

  put(number: number, patch: Partial<PullReading> = {}): FakePull {
    const made: FakePull = {
      pull: reading({ url: `https://github.com/acme/app/pull/${number}`, ...patch }),
      land: async () => { this.set(number, { state: "merged" }); return { queued: false } },
      leave: () => "out",
    }
    this.pulls.set(number, made)
    return made
  }

  set(number: number, patch: Partial<PullReading>): void {
    const kept = this.pulls.get(number)!
    kept.pull = { ...kept.pull!, ...patch }
  }

  times(number: number): number {
    return this.merges.filter((each) => each.number === number).length
  }
}

const root = mkdtempSync(join(tmpdir(), "mako-pull-landings-"))
try {
  let offset = 0
  const github = new FakeGitHub()
  const world = new AgentsWorld({
    root,
    now: () => Date.now() + offset,
    script: () => "ok",
    readPull: async ({ number }) => github.pulls.get(number)?.pull ?? null,
    landing: {
      land: async (pull, head, method) => {
        github.merges.push({ number: pull.number, head, lander: pull.lander, ...(method && { method }) })
        return github.pulls.get(pull.number)!.land(head)
      },
      unqueue: async (pull) => {
        github.leaves.push(pull.number)
        return github.pulls.get(pull.number)!.leave()
      },
    },
  })
  const tick = async (ms = 9 * 60_000) => {
    offset += ms
    await world.agents.pulls.tick()
    await world.settle(100)
  }
  interface Led { conversation: string; child: string; report: string; number: number; settle: (input?: Partial<AgentsSettleInput>) => ReturnType<AgentsWorld["agents"]["settle"]>; notes: () => string[]; turns: () => number; row: () => { pull: string; phase: string } | undefined; nativeId: () => string; again: (key: string) => Promise<void> }
  let seq = 0
  /** A lead on `harness` with one Fin, which finished with pull request `number` ready at `HEAD`. */
  const lead = async (number: number, harness = "claude", access: AccessTier = "full"): Promise<Led> => {
    const key = `n${seq++}`
    const apex = await world.apex(harness, access)
    const fin = kept(await world.agents.start(apex.caller, { name: key, clientKey: key, brief: { objective: `Ship #${number}` }, harness: "claude", cwd: root }))
    await world.settle(100)
    const target = { ref: `acme/app#${number}`, version: HEAD }
    const reported = kept(await world.agents.report(world.caller(fin.conversation!), { clientKey: key, status: "done", summary: "Ready.", action: `Merge #${number}.`, followUp: target }))
    await world.settle(100)
    const child = world.store.edges().all.find((edge) => edge.name === key)!.child
    const selected = kept(await world.agents.read(apex.caller, { child: key, report: reported.id }))
    const wake = world.prompts.filter(item => item.conversation === apex.conversation).map(item => item.text).join("\n")
    for (const text of [selected.next, wake]) {
      assert.match(text ?? "", access === "full" ? /agents_settle .*"kind":"land"/ : /ask the person whether to merge this head or hold/, harness)
      assert.ok(text?.includes(HEAD))
      if (access !== "full") assert.doesNotMatch(text ?? "", /"kind":"land"/)
    }
    const entry = () => world.agents.roster(apex.conversation).find((each) => each.child?.name === key)
    return {
      conversation: apex.conversation, child, report: reported.id, number,
      settle: (input = {}) => world.agents.settle(apex.caller, { to: key, report: reported.id, version: 1, target, disposition: { kind: "land" }, clientKey: `land-${key}`, ...input }),
      notes: () => world.prompts.filter((each) => each.conversation === apex.conversation && each.text.includes("didn't land")).map((each) => each.text.slice(each.text.indexOf("Mako: acme/app"))),
      turns: () => world.prompts.filter((each) => each.conversation === apex.conversation).length,
      row: () => entry()?.child?.landing,
      nativeId: () => entry()!.nativeId,
      again: async (next) => { kept(await world.agents.report(world.caller(fin.conversation!), { clientKey: next, status: "done", summary: "One more commit.", action: `Merge #${number} again.`, followUp: { ref: target.ref, version: NEWER } })) },
    }
  }
  const delivery = (led: Led) => world.agents.roster(led.conversation).find(agent => agent.nativeId === led.nativeId())?.child?.delivery
  const action = (led: Led) => world.store.reportAction(led.report)!

  // From every harness: one call, one answer, a merge at the head that was read, and no turn of the lead's.
  await Promise.all(STARTABLE.map(async (harness, index) => {
    const number = 100 + index
    github.put(number, { checks: [check("lint", "running")] })
    const led = await lead(number, harness)
    const before = led.turns()
    const answer = kept(await led.settle(index === 0 ? { disposition: { kind: "land", method: "merge" } } : {}))
    assert.match(answer.landing ?? "", new RegExp(`^Mako merges acme/app#${number} at a{40} once its checks pass, then resolves this without waking you\\. It takes the base in first where that's needed, and its Fin settles a conflict\\. You hear at once if it can't`), `${harness} hears what happens next`)
    assert.ok(!(answer.landing ?? "").includes("\n"), "in one line")
    assert.deepEqual([answer.action.disposition.kind, answer.action.landing?.phase], ["pending", "waiting"], "an older build reads it as pending")
    assert.deepEqual(led.row(), { pull: `#${number}`, phase: "waiting" }, "its Fin's row says so")
    assert.equal(kept(await led.settle(index === 0 ? { disposition: { kind: "land", method: "merge" } } : {})).deduped, true, "a repeat is the same landing")
    github.set(number, { checks: green })
    return { led, before, number, harness }
  })).then(async (all) => {
    await world.settle(100)
    await tick()
    for (const { led, before, number, harness } of all) {
      assert.equal(github.times(number), 1, `${harness}: GitHub is asked once`)
      assert.equal(action(led).disposition.kind, "resolve", `${harness}: its action is settled`)
      assert.match(JSON.stringify(action(led).disposition), new RegExp(`Mako landed acme/app#${number} at a{40}`))
      assert.equal(action(led).landing, undefined)
      assert.equal(led.turns(), before, `${harness}: the lead isn't woken`)
      assert.equal(led.row(), undefined, "the row is as it was")
      assert.equal(github.merges.find((each) => each.number === number)!.lander, led.conversation, "the merge is its lead's")
    }
    assert.deepEqual(github.merges.filter((each) => each.method).map((each) => [each.number, each.method]), [[100, "merge"]], "the method it named, or the repository's own")
    const front = (led: Led) => world.agents.frontDoor(led.conversation, { actor: { kind: "service", name: "auto-continue" } }).join("\n")
    assert.match(front(all[0]!.led), /Mako landed acme\/app#100 at a{40} and resolved its action\./, "the lead reads it with its next turn")
  })
  console.log(`PASS: every harness lands with one call and no wake (${STARTABLE.length})`)

  // Green already: it's read and merged at once, not at the watch's next minute.
  {
    github.put(200)
    const led = await lead(200)
    kept(await led.settle())
    await world.settle(100)
    assert.equal(github.times(200), 1)
    assert.equal(action(led).disposition.kind, "resolve")
  }

  // Refused before anything is kept.
  {
    github.put(209, { draft: true })
    const draft = await lead(209)
    kept(await draft.settle())
    await world.settle(100)
    assert.equal(github.times(209), 0)
    assert.match(draft.notes()[0] ?? "", /draft.*"kind":"defer"/)
    for (const [index, harness] of STARTABLE.entries()) {
      github.put(300 + index)
      const asks = await lead(300 + index, harness, "ask")
      const refused = await asks.settle()
      assert.ok("refused" in refused)
      assert.match(refused.why, /only full access lands without the person/)
      assert.equal(action(asks).landing, undefined)
      assert.equal(github.times(asks.number), 0)
    }
  }

  // An agent's assertion cannot turn a report into a person-authorized write.
  for (const route of ["ready-merge", "direct-main"]) {
    assert.equal(ReportDispositionSchema.safeParse({ kind: "deliver", route, requestedByPerson: true }).success, false)
    assert.equal(ReportDispositionSchema.safeParse({ kind: "land", route, requestedByPerson: true }).success, false)
  }

  // The report and the Fin's own pull request have independent lifetimes.
  {
    const closed = await lead(313)
    const reviewed = await lead(314)
    const dismissed = await lead(315)
    const separate = await lead(316)
    const observe = (fin: Led, stage: "closed" | "open", head = HEAD) =>
      world.agents.observeDelivery(fin.child, `https://github.com/acme/app/pull/${fin.number}`, head, stage, true)
    observe(closed, "closed")
    observe(reviewed, "open")
    observe(dismissed, "open")
    kept(await reviewed.settle({ disposition: { kind: "resolve", evidence: "Review complete" } }))
    kept(await dismissed.settle({ disposition: { kind: "dismiss", reason: "Abandoned revision" } }))
    await separate.again("independent")
    observe(separate, "open", NEWER)
    const before = world.prompts.length
    const rows = () => [delivery(closed), delivery(reviewed)?.pulls[0]?.stage, delivery(dismissed), delivery(separate)?.actions]
    assert.deepEqual(rows(), [undefined, "open", undefined, 1])
    assert.equal(delivery(separate)?.pulls.length, 1)
    assert.equal(world.prompts.length, before)
    await world.restart()
    assert.deepEqual(rows(), [undefined, "open", undefined, 1])
    const beforeReopen = closed.turns()
    assert.equal(action(closed).disposition.kind, "pending")
    const at = Date.now() + offset
    const url = "https://github.com/acme/app/pull/313"
    world.agents.observeDelivery(closed.child, url, HEAD, "open", true, at + 2, true)
    world.agents.observeDelivery(closed.child, url, HEAD, "closed", true, at + 1, true)
    assert.equal(delivery(closed)?.pulls[0]?.stage, "open")
    world.agents.observeDelivery(closed.child, "https://github.com/other/app/pull/313", HEAD, "draft", true)
    world.agents.observeDelivery(closed.child, url, NEWER, "closed", true, at + 3, true)
    assert.deepEqual(delivery(closed)?.pulls.map(pull => pull.repository), ["other/app"])
    assert.equal(closed.turns(), beforeReopen)
    const successor = world.store.reportActions(action(separate).parent, separate.child).items.find(item => item.report !== separate.report)!
    kept(await separate.settle({ disposition: { kind: "supersede", report: successor.report, reason: "Replaced" } }))
    assert.equal(delivery(separate)?.actions, 0)
    assert.equal(delivery(separate)?.pulls[0]?.stage, "open")
    observe(dismissed, "open", NEWER)
    assert.equal(delivery(dismissed)?.pulls[0]?.stage, "open")
    console.log("PASS: closed and reopened PR, reviewed open pull, exact dismissal and separate pending action across restart")
  }

  // Old delivery records are evidence only. A route or a successful-looking state grants no authority.
  {
    const prior = action(await lead(312))
    const receipt = { repository: "acme/app", number: 312, stage: "queued", head: HEAD, at: prior.at, own: true } as const
    const task = { ...prior, report: "separate", target: { ref: "measurements", version: HEAD } }
    for (const stage of ["closed", "merged"] as const) {
      assert.deepEqual(finDelivery([{ ...prior, returned: true }, task], [{ ...receipt, stage }]), { pulls: [], actions: 1 })
    }
    for (const route of ["direct-main", "ready-merge"]) {
      const target = route === "direct-main" ? { ref: "acme/app:main", version: HEAD } : prior.target
      for (const state of ["sending", "uncertain", "blocked", "ready", "delivered"]) {
        const record = ReportActionSchema.parse({ ...prior, target, delivery: { route, state, detail: "Private diagnostic" } })
        const evidence = route === "direct-main" ? [] : [receipt]
        const open = finDelivery([record], evidence)
        assert.equal(open?.handoff, state === "ready" || state === "delivered" ? "unresolved" : state)
        assert.doesNotMatch(JSON.stringify(open), /Private diagnostic|queued|:main/)
        const resolved = finDelivery([{ ...record, disposition: { kind: "resolve", evidence: "Verified" } }], evidence)
        assert.equal(resolved?.pulls[0]?.stage, route === "direct-main" ? undefined : "queued")
        assert.equal(resolved?.handoff, undefined)
        if (route === "ready-merge") {
          for (const stage of ["closed", "merged"] as const) {
            assert.equal(finDelivery([record], [{ ...receipt, stage }]), undefined)
          }
        }
      }
    }
  }

  // Handed back at once, once, with why and what settles it now; then it can be landed again or settled any other way.
  {
    github.put(220, { checks: [check("lint", "failed")] })
    const led = await lead(220)
    kept(await led.settle())
    await world.settle(100)
    assert.equal(led.notes().length, 1)
    assert.match(led.notes()[0]!, /^Mako: acme\/app#220 didn't land: .*lint.*\. Its action is pending with you again: Merge #220\. Verify the head and queue before acting\. For a hold use agents_settle \{"to":"n\d+","report":".*","version":2,/s)
    assert.deepEqual([action(led).disposition.kind, action(led).landing, led.row(), github.times(220)], ["pending", undefined, undefined, 0])
    assert.equal(delivery(led)?.pulls[0]?.stage, "returned", "the handoff stays visible after its notice arrived")
    await tick()
    assert.equal(led.notes().length, 1, "said once")
    github.set(220, { checks: green })
    kept(await led.settle({ version: 2, clientKey: "again" }))
    await world.settle(100)
    assert.equal(github.times(220), 1, "the lead's own next word lands it")
  }

  // A push while it waits is the lead's to read: the newer commit never lands.
  {
    github.put(230, { checks: [check("lint", "running")] })
    const led = await lead(230)
    kept(await led.settle())
    await world.settle(100)
    github.set(230, { head: NEWER, checks: green })
    await tick()
    assert.match(led.notes()[0] ?? "", /didn't land: it has a newer commit, b{40}/)
    assert.equal(github.times(230), 0)
    assert.equal(delivery(led)?.pulls[0]?.stage, "changed", "the approved head cannot label a newer head")
  }

  // Its Fin reports again: what the lead read isn't its last word, so the landing ends, said with that report.
  {
    github.put(231, { checks: [check("lint", "running")] })
    const led = await lead(231)
    kept(await led.settle())
    await led.again("more")
    await world.settle(400)
    assert.equal(action(led).landing, undefined)
    assert.ok(world.prompts.some((each) => each.conversation === led.conversation && /Mako stopped landing acme\/app#231 because its Fin reported again/.test(each.text)))
    github.set(231, { checks: green })
    await tick()
    assert.equal(github.times(231), 0)
  }

  // Another lander has the base: nothing was asked of GitHub, so its turn comes by itself.
  {
    const pull = github.put(240)
    const merged = pull.land
    pull.land = async () => { throw new LandWaitError("Waits to land: Web is landing #9 into this base.") }
    const led = await lead(240)
    kept(await led.settle())
    await world.settle(100)
    assert.deepEqual([action(led).landing?.phase, led.notes().length], ["waiting", 0])
    pull.land = merged
    await tick(61_000)
    await until("its turn at the base", () => action(led).disposition.kind === "resolve")
    assert.equal(led.notes().length, 0)
  }

  // GitHub refuses: why, in its words. An answer that was lost: what the pull request then is decides.
  {
    github.put(250).land = async () => { throw new Error("#250 can't merge yet. Resolve its conflicts first.") }
    const refused = await lead(250)
    kept(await refused.settle())
    await world.settle(100)
    assert.match(refused.notes()[0] ?? "", /didn't land: #250 can't merge yet\. Resolve its conflicts first\. Its action/)
    github.put(251).land = async () => { github.set(251, { state: "merged" }); throw new Error("HTTP 502") }
    const lost = await lead(251)
    kept(await lost.settle())
    await world.settle(100)
    assert.deepEqual([action(lost).disposition.kind, github.times(251), lost.notes().length], ["resolve", 1, 0], "it merged, whatever the answer said")
  }

  // A merge queue: joined once, then the queue's word. Taken out unmerged wakes the lead with its reason.
  {
    const join = (number: number) => { github.put(number).land = async () => { github.set(number, { mergeQueue: { queued: true } }); return { queued: true } } }
    join(260)
    const lands = await lead(260)
    kept(await lands.settle())
    await world.settle(100)
    assert.deepEqual(lands.row(), { pull: "#260", phase: "queued" })
    assert.deepEqual(delivery(lands), { pulls: [{ repository: "acme/app", number: 260, stage: "queued", at: action(lands).landing!.at }], actions: 0 })
    await tick()
    github.set(260, { state: "merged", mergeQueue: undefined })
    await tick()
    assert.deepEqual([action(lands).disposition.kind, github.times(260), lands.notes().length], ["resolve", 1, 0])
    assert.equal(delivery(lands), undefined, "the queue's next reading retires the merged pull")

    join(261)
    const dropped = await lead(261)
    kept(await dropped.settle())
    await world.settle(100)
    github.set(261, { mergeQueue: { queued: false, removed: { at: Date.now() + offset, reason: "failed_checks", failed: ["e2e"], run: "https://github.com/acme/app/actions/runs/1" } } })
    await tick()
    assert.match(dropped.notes()[0] ?? "", /didn't land: .*queue.*e2e/)
    assert.equal(github.times(261), 1, "never put back by itself")

    // Cancel in the queue takes it out, or says it's too late.
    join(262)
    const late = await lead(262)
    kept(await late.settle())
    await world.settle(100)
    github.pulls.get(262)!.leave = () => "queued"
    assert.deepEqual(await world.agents.cancelLanding(late.conversation, late.nativeId()), { late: "GitHub is already merging its group, so it can't be taken out of the queue." })
    assert.equal(late.row()?.phase, "queued", "it's still landing, and still says so")
    github.pulls.get(262)!.leave = () => { github.set(262, { mergeQueue: { queued: false } }); return "out" }
    assert.deepEqual(await world.agents.cancelLanding(late.conversation, late.nativeId()), { stopped: true })
    await world.settle(100)
    assert.match(late.notes()[0] ?? "", /didn't land: the person stopped it, and it left the merge queue\./)
    assert.deepEqual(github.leaves, [262, 262])

    join(263)
    const merged = await lead(263)
    kept(await merged.settle())
    await world.settle(100)
    github.pulls.get(263)!.leave = () => { github.set(263, { state: "merged" }); return "merged" }
    assert.deepEqual(await world.agents.cancelLanding(merged.conversation, merged.nativeId()), { late: "It merged before it could be taken out of the queue." })
    assert.equal(action(merged).disposition.kind, "resolve")

    join(264)
    const changed = await lead(264)
    kept(await changed.settle())
    await world.settle(100)
    github.pulls.get(264)!.leave = () => { github.set(264, { state: "merged", head: NEWER }); return "merged" }
    assert.deepEqual(await world.agents.cancelLanding(changed.conversation, changed.nativeId()), { late: "GitHub reported a merge. Mako is checking which revision landed." })
    assert.equal(action(changed).disposition.kind, "pending")
    await tick()
    assert.equal(action(changed).disposition.kind, "pending")
    assert.match(changed.notes()[0] ?? "", /merged at another commit/)
  }

  // Cancel while it waits; twice changes nothing more. Cancel while GitHub is asked is too late, and says so.
  {
    github.put(270, { checks: [check("lint", "running")] })
    const led = await lead(270)
    kept(await led.settle())
    assert.deepEqual(await world.agents.cancelLanding(led.conversation, led.nativeId()), { stopped: true })
    assert.deepEqual(await world.agents.cancelLanding(led.conversation, led.nativeId()), { late: "It isn't landing any more." })
    await world.settle(100)
    assert.match(led.notes()[0] ?? "", /didn't land: the person stopped it\. Its action is pending with you again/)
    github.set(270, { checks: green })
    await tick()
    assert.equal(github.times(270), 0)

    let answer = () => {}
    github.put(271).land = () => new Promise((resolve) => { answer = () => { github.set(271, { state: "merged" }); resolve({ queued: false }) } })
    const asked = await lead(271)
    kept(await asked.settle())
    await until("GitHub to be asked", () => asked.row()?.phase === "merging")
    assert.deepEqual(await world.agents.cancelLanding(asked.conversation, asked.nativeId()), { late: "GitHub is merging it now, so it's too late to stop it." })
    const other = await asked.settle({ version: 2, disposition: { kind: "dismiss", reason: "Changed my mind." }, clientKey: "mind" })
    assert.ok("refused" in other && /too late/.test(other.why), "nor can its lead settle it away mid-merge")
    answer()
    await world.settle(100)
    assert.equal(action(asked).disposition.kind, "resolve")
  }

  // Its lead settles it another way: the landing ends with it, silently.
  {
    github.put(280, { checks: [check("lint", "running")] })
    const led = await lead(280)
    kept(await led.settle())
    kept(await led.settle({ version: 2, disposition: { kind: "defer", reason: "Wait for the release.", resume: "The release is out." }, clientKey: "later" }))
    github.set(280, { checks: green })
    await tick()
    assert.deepEqual([action(led).disposition.kind, action(led).landing, github.times(280), led.notes().length], ["defer", undefined, 0, 0])
  }

  // A host that stops: waiting goes on, and one that had asked GitHub never asks again.
  {
    github.put(290, { checks: [check("lint", "running")] })
    const waits = await lead(290)
    kept(await waits.settle())
    github.put(291).land = () => new Promise(() => {})
    const asked = await lead(291)
    kept(await asked.settle())
    await until("GitHub to be asked", () => asked.row()?.phase === "merging")
    await world.restart()
    assert.deepEqual([waits.row()?.phase, asked.row()?.phase], ["waiting", "merging"], "the next host has both")
    github.set(290, { checks: green })
    await tick(61_000)
    await until("the next host to land it", () => action(waits).disposition.kind === "resolve")
    assert.deepEqual([action(waits).disposition.kind, github.times(290)], ["resolve", 1])
    assert.deepEqual([github.times(291), action(asked).landing?.phase, asked.notes().length], [1, "merging", 0], "GitHub may still say it merged")
    await tick()
    await until("its lead to hear", () => asked.notes().length > 0)
    assert.equal(github.times(291), 1, "never a second time")
    assert.match(asked.notes()[0] ?? "", /never heard what came of it; it's still open/)
    await world.restart()
    await world.settle(100)
    assert.equal(asked.notes().length, 1, "told once, across restarts")
  }
  {
    github.put(309, { checks: [check("lint", "running")] })
    const fin = await lead(309)
    kept(await fin.settle())
    await world.settle(100)
    assert.equal(delivery(fin)?.pulls[0]?.stage, "checks")
    github.set(309, { state: "merged" })
    await tick()
    assert.equal(delivery(fin), undefined, "a merge elsewhere disappears on the existing watch's next refresh")
    assert.equal(github.times(309), 0)
  }

  // A branch merge and a report can refer to the same PR. Only an exact receipt closes that handoff.
  {
    const fin = await lead(310)
    const url = "https://github.com/acme/app/pull/310"
    const read = (stage: "draft" | "queued" | "open" | "merged", head = HEAD) =>
      world.agents.observeDelivery(fin.child, url, head, stage, true)
    assert.equal(delivery(fin)?.pulls[0]?.stage, "unknown")
    read("draft")
    assert.equal(delivery(fin)?.pulls[0]?.stage, "draft")
    read("queued")
    read("open")
    await world.restart()
    assert.equal(delivery(fin)?.pulls[0]?.stage, "queued")
    world.agents.observeDelivery(fin.child, "https://github.com/third/app/pull/310", HEAD, "merged", false)
    assert.equal(delivery(fin)?.pulls[0]?.stage, "queued")
    const at = Date.now() + offset
    world.agents.observeDelivery(fin.child, url, HEAD, "queued", false, at + 1, true)
    assert.equal(delivery(fin)?.pulls[0]?.at, at + 1)
    world.agents.observeDelivery(fin.child, url, HEAD, "open", false, at + 3, true)
    world.agents.observeDelivery(fin.child, url, HEAD, "queued", true, at + 2, true)
    assert.equal(delivery(fin)?.pulls[0]?.stage, "open", "an older reply cannot restore queue membership")
    world.agents.observeDelivery(fin.child, "https://github.com/other/app/pull/310", HEAD, "draft", true, at + 4)
    assert.deepEqual(delivery(fin)?.pulls.map(pull => pull.repository), ["acme/app", "other/app"])
    world.agents.observeDelivery(fin.child, "https://github.com/other/app/pull/310", HEAD, "closed", true, at + 5)
    assert.equal(delivery(fin)?.pulls.length, 1)
    offset += 100
    read("open", NEWER)
    assert.equal(delivery(fin)?.pulls[0]?.stage, "changed")
    await fin.again("next-head")
    assert.equal(delivery(fin)?.pulls[0]?.stage, "open")
    world.agents.observeDelivery(fin.child, url, NEWER, "merged", false)
    world.agents.observeDelivery(fin.child, url, NEWER, "queued", true, at + 6)
    assert.equal(delivery(fin), undefined)
    await world.restart()
    assert.equal(delivery(fin), undefined, "older requests cannot pin a merged PR")
    assert.equal(action(fin).disposition.kind, "pending", "projection never grants settlement authority")
  }
  console.log("PASS: asked once and never twice; back with why at once; cancelled, or too late; the same after a restart")
  await world.close()
} finally {
  rmSync(root, { recursive: true, force: true })
}
