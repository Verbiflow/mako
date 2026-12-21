import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentRefused } from "@mako/host/contracts/agents"
import type { PullReading } from "@mako/host/contracts/pull-waits"
import { CONFLICT_UNSETTLED_MS, PULL_UPKEEP_EVERY_MS, type PullUpkeepGit } from "@mako/host/conversations/pull-upkeep"
import { AgentsWorld } from "./lib/agents-world.ts"
import { PullRepos, sh } from "./lib/pull-repos.ts"

/*
 * What a base does to an approved landing and to a pull request somebody waits on, through the whole engine
 * (`npm run test:pull-landings`): real repositories, GitHub a script that reads them, and agents that are scripts too.
 * What Git makes of each case is `test-pull-upkeep.ts`; this is who hears of it, and what lands.
 */

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-pull-landings-base-")))
const MINUTE = 60_000
const passed: PullReading["checks"] = [{ name: "unit", state: "passed" }]
const running: PullReading["checks"] = [{ name: "unit", state: "running" }]

function kept<T extends object>(value: T | AgentRefused): T {
  assert.ok(!("refused" in value), JSON.stringify(value))
  return value
}

/** One pull request of `acme/app<number>`, and what a merge of it at GitHub does. */
class Pull extends PullRepos {
  readonly merges: string[] = []
  reads = 0
  land = async (head: string): Promise<{ queued: boolean }> => {
    this.merges.push(head)
    this.patch = { ...this.patch, state: "merged", head }
    return { queued: false }
  }
}

let offset = 0
const pulls = new Map<number, Pull>()
/** Each pull request has repositories of its own here: whichever `repo` names is asked. */
const of = (repo: string) => [...pulls.values()].find((each) => repo.startsWith(each.home))!.bases
const bases: PullUpkeepGit["bases"] = {
  repo: async (folder) => [...pulls.values()].find((each) => folder.startsWith(each.worktree))?.bases.repo(folder),
  tips: (pull) => of(pull.repo).tips(pull),
  fetch: (pull) => of(pull.repo).fetch(pull),
  standing: (pull) => of(pull.repo).standing(pull),
  take: (pull, head) => of(pull.repo).take(pull, head),
  onlyBaseSince: (pull, from, to) => of(pull.repo).onlyBaseSince(pull, from, to),
  follow: (pull, folder, head) => of(pull.repo).follow(pull, folder, head),
  hasOut: (repo, branch, folder) => of(repo).hasOut(repo, branch, folder),
  unpushed: (pull) => of(pull.repo).unpushed(pull),
  changesTo: (pull, at, files) => of(pull.repo).changesTo(pull, at, files),
}
const world = new AgentsWorld({
  root,
  now: () => Date.now() + offset,
  script: () => "ok",
  readPull: async ({ number }) => {
    const pull = pulls.get(number)
    if (pull) pull.reads += 1
    return pull?.reading() ?? null
  },
  landing: { land: async (pull, head) => pulls.get(pull.number)!.land(head), unqueue: async () => "out" },
  pullBases: {
    bases,
    checkoutOf: async ({ number }) => pulls.get(number)!.worktree,
  },
})

/** Time passes and both watches look: the pull requests', then Mako's own over their bases. */
async function tick(ms = 9 * MINUTE): Promise<void> {
  offset += ms
  await world.agents.pulls.tick()
  await world.settle(100)
  await world.agents.upkeep.tick()
  await world.settle(100)
}

async function until(what: string, met: () => boolean): Promise<void> {
  const deadline = Date.now() + 15_000
  while (!met()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** A lead on full access whose Fin finished with a pull request ready at its head, its branch out in the Fin's checkout. */
async function lead(number: number, files: Record<string, string> = { "b.txt": "fin\n" }) {
  const pull = new Pull(join(root, `p${number}`), "acme/app", number)
  pulls.set(number, pull)
  const head = pull.work(files)
  const name = `f${number}`
  const apex = await world.apex("claude", "full")
  const fin = kept(await world.agents.start(apex.caller, { name, clientKey: name, brief: { objective: `Ship #${number}` }, harness: "claude", cwd: pull.worktree }))
  await world.settle(100)
  const report = async (version: string, key: string) =>
    kept(await world.agents.report(world.caller(fin.conversation!), { clientKey: key, status: "done", summary: "Ready.", action: `Merge #${number}.`, followUp: { ref: `acme/app#${number}`, version } }))
  const said = (conversation: string, has: RegExp) => world.prompts.filter((each) => each.conversation === conversation && has.test(each.text)).map((each) => each.text)
  let latest = await report(head, name)
  await world.settle(100)
  return {
    pull, head, apex, fin: fin.conversation!,
    land: async () => {
      kept(await world.agents.settle(apex.caller, { to: name, report: latest.id, version: 1, target: { ref: `acme/app#${number}`, version: head }, disposition: { kind: "land" }, clientKey: `land-${name}` }))
      await world.settle(100)
    },
    again: async (version: string) => { latest = await report(version, `${name}-${version}`) },
    turns: (conversation = apex.conversation) => world.prompts.filter((each) => each.conversation === conversation).length,
    /** Mako's notes to the lead, and to the Fin, about this pull request. */
    toLead: () => said(apex.conversation, new RegExp(`Mako: .*#${number}\\b`)),
    toFin: () => said(fin.conversation!, new RegExp(`Mako: .*#${number} conflicts`)),
    action: () => world.store.reportAction(latest.id)!,
  }
}

try {
  // The base moves twice while it waits: Mako takes it in each time, and what was approved lands at what Mako pushed.
  {
    const led = await lead(1)
    const { pull } = led
    pull.strict = true
    pull.commit("Elsewhere (#90)", { "c.txt": "c\n" })
    writeFileSync(join(pull.worktree, "b.txt"), "the fin's next idea\n")
    const before = led.turns()
    await led.land()
    await until("the base to be in", () => pull.pushes.length === 1)
    pull.checks = running
    const next = () => world.agents.frontDoor(led.fin, {}).filter((line) => line.startsWith("Mako merged main into fin/work"))
    assert.equal(next().length, 1, "its Fin reads of it with its next turn, whoever starts that")
    assert.equal(next().length, 0)
    await tick(MINUTE + 1)
    assert.equal(pull.merges.length, 0, "its checks run again first")
    pull.commit("Elsewhere again (#91)", { "d.txt": "d\n" })
    pull.checks = passed
    await tick()
    assert.equal(pull.pushes.length, 2)
    await tick()
    assert.deepEqual(pull.merges, [pull.pushes[1]])
    assert.equal(led.action().disposition.kind, "resolve")
    assert.match(JSON.stringify(led.action().disposition), new RegExp(`Mako landed acme/app#1 at ${led.head} with main merged in \\(${pull.pushes[1]}\\)`))
    assert.equal(led.turns(), before, "its lead isn't woken for any of it")
    assert.equal(led.turns(led.fin), 1, "nor its Fin, whose one turn was its brief")
    assert.equal(readFileSync(join(pull.worktree, "b.txt"), "utf8"), "the fin's next idea\n")
    console.log("PASS: an approved landing takes its base in as often as it must, and lands without a turn")
  }

  // Not asked for: it lands as it is.
  {
    const led = await lead(2)
    led.pull.commit("Elsewhere (#90)", { "c.txt": "c\n" })
    await led.land()
    await until("it to land", () => led.pull.merges.length === 1)
    assert.deepEqual([led.pull.merges, led.pull.pushes], [[led.head], []])
    console.log("PASS: where nobody asks for the base's latest, a landing adds no commit")
  }

  // The Fin takes the base in itself, cleanly: that's still what was approved. One more commit isn't.
  {
    const led = await lead(3)
    const { pull } = led
    pull.checks = running
    await led.land()
    pull.commit("Elsewhere (#90)", { "c.txt": "c\n" })
    const merged = pull.takeIn()
    await tick()
    pull.checks = passed
    await tick()
    assert.deepEqual(pull.merges, [merged])
    const other = await lead(4)
    other.pull.checks = running
    await other.land()
    other.pull.commit("Elsewhere (#90)", { "c.txt": "c\n" })
    other.pull.takeIn()
    const newer = other.pull.work({ "b.txt": "and one more thing\n" })
    other.pull.checks = passed
    await tick()
    assert.deepEqual(other.pull.merges, [])
    assert.match(other.toLead()[0] ?? "", new RegExp(`didn't land: it has a newer commit, ${newer}`))
    console.log("PASS: a clean merge of the base keeps an approval, whoever made it; any other commit goes back")
  }

  // A conflict: its Fin hears once, and the landing waits. What the Fin makes of it is its lead's to read.
  {
    const led = await lead(5, { "a.txt": "one\nfin\nthree\n" })
    const { pull } = led
    const before = led.turns()
    pull.commit("Rework a (#92)", { "a.txt": "one\ntheirs\nthree\n" })
    pull.checks = []
    await led.land()
    await until("the Fin to hear", () => led.toFin().length === 1)
    assert.match(led.toFin()[0]!, /Mako: your acme\/app#5 conflicts with main in a\.txt, changed there by #92 Rework a \([a-f0-9]+\)\. Merge it in with worktree_update/)
    for (let n = 0; n < 4; n += 1) {
      pull.commit(`More of a ${n}`, { "a.txt": `one\ntheirs ${n}\nthree\n` })
      await tick()
    }
    assert.deepEqual([led.toFin().length, led.turns() - before, pull.merges.length], [1, 0, 0], "once, and its lead not at all")
    const settled = pull.takeIn({ "a.txt": "one\nboth\nthree\n" })
    pull.checks = passed
    await tick()
    assert.match(led.toLead()[0] ?? "", new RegExp(`didn't land: it has a newer commit, ${settled}`))
    assert.equal(led.toFin().length, 1)
    console.log("PASS: a landing's conflict goes to its Fin once; what the Fin makes of it goes to its lead")
  }

  // One that hears and does nothing more, and a base that can't be read: neither keeps an approval waiting for good.
  {
    const quiet = await lead(12, { "a.txt": "one\nfin\nthree\n" })
    quiet.pull.commit("Rework a (#92)", { "a.txt": "one\ntheirs\nthree\n" })
    await quiet.land()
    await until("the Fin to hear", () => quiet.toFin().length === 1)
    await tick(CONFLICT_UNSETTLED_MS)
    await until("its lead to hear", () => quiet.toLead().length === 1)
    assert.match(quiet.toLead()[0]!, /didn't land: it conflicts with main in a\.txt, changed there by #92 .*, and its Fin, told of it, hasn't settled it\./)
    const cut = await lead(13)
    cut.pull.strict = true
    cut.pull.commit("Elsewhere (#90)", { "c.txt": "c\n" })
    cut.pull.bases.offline = true
    await cut.land()
    await tick()
    assert.equal(cut.toLead().length, 0, "a while is given to it")
    await tick(31 * MINUTE)
    await until("its lead to hear", () => cut.toLead().length === 1)
    assert.match(cut.toLead()[0]!, /didn't land: main has to be merged into it first, and Mako couldn't do that for 30 minutes\./)
    console.log("PASS: a landing never waits for good on a Fin that went quiet or a base that can't be read")
  }

  // The Fin was stopped: its lead hears instead, once, with the files.
  {
    const led = await lead(6, { "a.txt": "one\nfin\nthree\n" })
    led.pull.commit("Rework a (#92)", { "a.txt": "one\ntheirs\nthree\n" })
    kept(await world.agents.stop(led.apex.caller, { child: "f6", reason: "Enough." }))
    await world.settle(100)
    await led.land()
    await tick()
    await tick()
    assert.equal(led.toFin().length, 0)
    assert.equal(led.toLead().length, 1, led.toLead().join("\n---\n"))
    assert.match(led.toLead()[0]!, /didn't land: it conflicts with main in a\.txt, changed there by #92 Rework a \([a-f0-9]+\), and it was stopped\./)
    console.log("PASS: a Fin that can't take it leaves it to the Thread that started it, once")
  }

  // The merge queue takes it out for a conflict with the one ahead of it, which reaches the base a little later.
  {
    const led = await lead(7, { "a.txt": "one\nfin\nthree\n" })
    const { pull } = led
    pull.land = async (head) => {
      pull.merges.push(head)
      pull.patch = { mergeQueue: { queued: true } }
      return { queued: true }
    }
    await led.land()
    await until("it to be queued", () => pull.merges.length === 1)
    pull.commit("Unrelated (#93)", { "c.txt": "c\n" })
    await tick()
    assert.deepEqual([pull.pushes.length, led.toLead().length], [0, 0], "a queue tests its own merges: nothing is pushed under it")
    pull.patch = { mergeQueue: { queued: false, removed: { at: Date.now() + offset, reason: "merge_conflict" } } }
    await tick(2 * MINUTE)
    assert.equal(led.toLead().length, 0)
    pull.commit("The one ahead (#94)", { "a.txt": "one\nahead\nthree\n" })
    await tick()
    assert.equal(led.toFin().length, 1)
    assert.match(led.toFin()[0]!, /in a\.txt, changed there by #94 The one ahead/)
    assert.deepEqual([led.toLead().length, pull.merges.length, pull.pushes.length], [0, 1, 0])
    console.log("PASS: a conflict met in the merge queue goes to its Fin, and nothing is pushed to a queued branch")
  }

  // The host stops with the merge pushed and not yet written down: the next one finds it proven, and lands it.
  {
    const led = await lead(8)
    const { pull } = led
    pull.strict = true
    pull.commit("Elsewhere (#90)", { "c.txt": "c\n" })
    pull.afterPush = () => new Promise(() => {})
    await led.land()
    await until("the push", () => pull.pushes.length === 1)
    await world.restart()
    await tick()
    await until("the next host to land it", () => pull.merges.length === 1)
    assert.deepEqual([pull.pushes.length, pull.merges], [1, [pull.pushes[0]]])
    assert.equal(led.toLead().length, 0)
    console.log("PASS: a host that stopped as it pushed pushes nothing twice, and the next one lands it")
  }

  // The lead waits on the checks of a pull request that conflicts: its Fin has it, so the wait goes on.
  {
    const led = await lead(9, { "a.txt": "one\nfin\nthree\n" })
    const { pull } = led
    pull.checks = running
    const armed = kept(await world.agents.turnWait(led.apex.caller, { on: [{ pull: "acme/app#9", until: "merge" }], description: "Waiting for #9 to merge", clientKey: "w9" }))
    assert.ok(armed)
    const before = led.turns()
    await tick()
    pull.commit("Rework a (#92)", { "a.txt": "one\ntheirs\nthree\n" })
    pull.checks = []
    await tick()
    await tick()
    assert.deepEqual([led.toFin().length, led.turns() - before], [1, 0])
    pull.takeIn({ "a.txt": "one\nboth\nthree\n" })
    pull.checks = passed
    pull.patch = { state: "merged", head: pull.head() }
    await tick()
    assert.equal(led.turns() - before, 1, "and ends when what it waits for comes")
    console.log("PASS: a wait on a pull request that conflicts wakes its Fin, not whoever started it")
  }

  // What this costs GitHub: a Fin's pull request whose base keeps moving is read as often as one Mako doesn't keep.
  {
    const led = await lead(10)
    const { pull } = led
    const person = new Pull(join(root, "p11"), "acme/app", 11)
    person.work({ "b.txt": "a person's\n" })
    pulls.set(11, person)
    kept(await world.agents.turnWait(led.apex.caller, { on: [{ pull: "acme/app#10", until: "merge" }, { pull: "acme/app#11", until: "merge" }], returnWhen: "all", description: "Waiting for both to merge", clientKey: "w10" }))
    await tick()
    await until("Mako to keep the Fin's alone", () => world.store.finPulls().some((each) => each.pull === "acme/app#10"))
    const before = [pull.reads, person.reads, pull.bases.fetches]
    for (let minute = 1; minute <= 120; minute += 1) {
      if (minute % 20 === 0) {
        pull.commit(`Elsewhere ${minute}`, { [`e${minute}.txt`]: "e\n" })
        sh(pull.home, "fetch", "-q", "origin")
      }
      offset += PULL_UPKEEP_EVERY_MS
      await world.agents.pulls.tick()
      await world.agents.upkeep.tick()
    }
    const [reads, others, fetches] = [pull.reads, person.reads, pull.bases.fetches].map((now, index) => now - before[index]!)
    assert.ok(others! > 10)
    assert.equal(reads, others, "GitHub is asked no more often")
    assert.deepEqual([fetches, pull.pushes.length, led.toFin().length], [0, 0, 0])
    assert.ok(!world.store.finPulls().some((each) => each.pull === "acme/app#11"), "a person's pull request isn't kept")
    console.log(`PASS: in two hours, its base moving six times, a Fin's pull request is read ${reads} times, one Mako doesn't keep ${others}`)
  }
  await world.close()
} finally {
  rmSync(root, { recursive: true, force: true })
}
