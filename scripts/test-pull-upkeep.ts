import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { PullOutcome, PullReading } from "@mako/host/contracts/pull-waits"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { BASE_SETTLES_MOST_MS, BASE_SETTLES_MS, CONFLICT_AGAIN_MS, PullUpkeep, UPDATE_AGAIN_MS, type FinStanding } from "@mako/host/conversations/pull-upkeep"
import type { PullWait } from "@mako/host/conversations/pull-watch"
import type { FinPull } from "@mako/host/threads/index"
import { ThreadStore } from "@mako/host/threads/store"
import { PullRepos, sh, succeeds } from "./lib/pull-repos.ts"

/*
 * Fins' pull requests kept current with their bases (`npm run test:pull-landings`), on real repositories: an `origin`,
 * the clone a Fin's worktree is made from, and someone else's clone that moves the base. GitHub is a script that says
 * of that `origin` what GitHub would: heads, whether they merge, and whether the repository asks for the base's latest.
 */

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-pull-upkeep-")))
const MINUTE = 60_000
const REPOSITORY = "acme/app"
const FIN = ThreadIdSchema.parse("f0000001-0000-4000-8000-000000000001")
const LEAD = "1ead0001-0000-4000-8000-000000000001"

const CONFLICT: PullOutcome = { kind: "blocked", reasons: ["it conflicts with main"] }

let worlds = 0
class World extends PullRepos {
  readonly store: ThreadStore
  now = 1_000_000_000_000
  standing: FinStanding = { name: "maker", kind: "idle" }
  gone = false
  waits: PullWait[] = []
  named: string[] = []
  reads = 0
  readonly toFin: { request: string; text: string }[] = []
  readonly toLead: { request: string; text: string }[] = []
  /** What stops the host, once: before a push is written down, or as a note is sent, before or after it went. */
  stop: "after-push" | "before-send" | "after-send" | undefined
  upkeep: PullUpkeep

  constructor(files?: Record<string, string>) {
    const dir = join(root, `w${worlds++}`)
    super(dir, REPOSITORY, 12, files)
    this.store = new ThreadStore(join(dir, "threads.sqlite"))
    this.upkeep = this.made()
  }

  private stops(at: World["stop"]): boolean {
    if (this.stop !== at) return false
    this.stop = undefined
    return true
  }

  private made(): PullUpkeep {
    const store = {
      finPulls: () => this.store.finPulls(),
      forgetFinPull: (pull: string) => this.store.forgetFinPull(pull),
      keepFinPull: (row: FinPull) => {
        if (this.stops("after-push")) throw new Error("the host stopped")
        this.store.keepFinPull(row)
      },
    }
    return new PullUpkeep({
      store: () => store,
      now: () => this.now,
      git: { bases: this.bases, checkoutOf: async () => existsSync(this.worktree) ? this.worktree : Promise.reject(new Error("no checkout")) },
      read: async () => {
        this.reads += 1
        return this.reading()
      },
      waits: () => this.waits,
      finOf: (conversation) => conversation === "fin-conversation" ? FIN : undefined,
      leadOf: () => LEAD,
      namedBy: () => this.named,
      fin: async () => this.gone ? undefined : this.standing,
      conversationOf: () => "fin-conversation",
      folder: () => this.worktree,
      tellFin: async (_child, request, text) => this.send(this.toFin, request, text),
      tellLead: async (_child, request, text) => {
        this.send(this.toLead, request, text)
        return true
      },
    })
  }

  /** A note goes once by its request, as a conversation takes it. */
  private send(to: { request: string; text: string }[], request: string, text: string): void {
    if (this.stops("before-send")) throw new Error("the host stopped")
    if (!to.some((each) => each.request === request)) to.push({ request, text })
    if (this.stops("after-send")) throw new Error("the host stopped")
  }

  restart(): void {
    this.upkeep = this.made()
    this.upkeep.refresh()
  }

  /** The Fin commits, pushes, and opens (or updates) its pull request with Mako's tool. */
  async opens(files: Record<string, string>, { base = "main", draft = false } = {}): Promise<string> {
    const head = this.work(files)
    await this.upkeep.opened("fin-conversation", { url: `https://github.com/${REPOSITORY}/pull/12`, state: "open", head: "fin/work", base, draft }, this.worktree)
    return head
  }

  /** Any Thread of this repository fetched, as its tools do many times an hour. */
  fetched(): void {
    sh(this.home, "fetch", "-q", "origin")
  }

  async tick(ms = MINUTE): Promise<void> {
    this.now += ms
    await this.upkeep.tick()
  }

  /** Long enough for a base to have settled and been acted on. */
  async settle(): Promise<void> {
    await this.tick(0)
    await this.tick(BASE_SETTLES_MS + 1)
  }

  wait(child: string): PullWait {
    return { key: `wait:${child}`, child, report: "r1", pullKey: `${REPOSITORY}#12`, since: this.now, pull: `${REPOSITORY}#12`, target: { key: `${REPOSITORY}#12`, repository: REPOSITORY, number: 12, cwd: this.home } }
  }

  close(): void {
    this.store.close()
  }
}

async function using(name: string, work: (world: World) => Promise<void>, files?: Record<string, string>): Promise<void> {
  const world = new World(files)
  try {
    await work(world)
    console.log(`PASS: ${name}`)
  } catch (error) {
    console.error(`FAIL: ${name}`)
    throw error
  } finally {
    world.close()
  }
}

const bring = (world: World, head: string, dropped = false) =>
  world.upkeep.bring(FIN, { repository: REPOSITORY, number: 12, lander: LEAD, near: ["fin-conversation"] }, head, world.reading(), dropped)
const proof = (world: World, from: string, to = world.head()) =>
  world.upkeep.onlyBaseSince(FIN, { repository: REPOSITORY, number: 12, lander: LEAD, near: ["fin-conversation"] }, from, to, world.reading())

try {
  await using("a base that moves where nobody asks for it costs nothing: no commit, no read, no fetch", async (world) => {
    const head = await world.opens({ "b.txt": "the fin's\n" })
    for (let n = 0; n < 6; n += 1) {
      world.commit(`Change ${n}`, { [`c${n}.txt`]: "c\n" })
      world.fetched()
      await world.tick()
    }
    await world.settle()
    assert.equal(world.head(), head)
    assert.deepEqual([world.reads, world.bases.fetches, world.pushes.length, world.toFin.length + world.toLead.length], [0, 0, 0, 0])
  })

  await using("several moves of a base the repository asks for are one merge and one push, and wake nobody", async (world) => {
    world.strict = true
    const head = await world.opens({ "b.txt": "the fin's\n" })
    // What the Fin leaves uncommitted stays as it is, beside the merge.
    writeFileSync(join(world.worktree, "notes.txt"), "mine\n")
    writeFileSync(join(world.worktree, "b.txt"), "the fin's, half done\n")
    for (let n = 0; n < 4; n += 1) {
      world.commit(`Change ${n}`, { [`c${n}.txt`]: "c\n" })
      world.fetched()
      await world.upkeep.saw(world.reading())
      await world.tick()
      assert.equal(world.head(), head, "a base still moving is left to settle")
    }
    await world.settle()
    assert.equal(world.pushes.length, 1)
    assert.deepEqual(sh(world.origin, "show", "-s", "--format=%P", "fin/work").split(" "), [head, world.head("main")], "an ordinary merge commit: the branch, then the base")
    assert.equal(sh(world.origin, "show", "-s", "--format=%s", "fin/work"), "Merge main into fin/work")
    assert.equal(sh(world.worktree, "rev-parse", "HEAD"), world.head(), "the Fin's checkout has it")
    assert.equal(readFileSync(join(world.worktree, "b.txt"), "utf8"), "the fin's, half done\n")
    assert.equal(sh(world.worktree, "status", "--porcelain"), "M b.txt\n?? notes.txt")
    assert.equal(world.toFin.length + world.toLead.length, 0)
    assert.equal(world.upkeep.news("fin-conversation").length, 1, "the Fin reads one line with its next turn")
    assert.deepEqual(world.upkeep.news("fin-conversation"), [])
    // A base that moves again soon waits its time: every push is a CI run.
    world.commit("Again", { "d.txt": "d\n" })
    world.fetched()
    await world.upkeep.saw(world.reading())
    await world.settle()
    assert.equal(world.pushes.length, 1)
    await world.tick(UPDATE_AGAIN_MS)
    assert.equal(world.pushes.length, 2)
  })

  await using("a base that never rests is taken in anyway, once", async (world) => {
    world.strict = true
    await world.opens({ "b.txt": "the fin's\n" })
    for (let n = 0; n * MINUTE <= BASE_SETTLES_MOST_MS; n += 1) {
      world.commit(`Change ${n}`, { [`c${n}.txt`]: "c\n" })
      world.fetched()
      await world.upkeep.saw(world.reading())
      await world.tick()
    }
    assert.equal(world.pushes.length, 1)
  })

  await using("only a green, unasked, ready pull request is updated before anyone lands it", async (world) => {
    world.strict = true
    const head = await world.opens({ "b.txt": "the fin's\n" })
    world.commit("Move", { "c.txt": "c\n" })
    const left = async (why: string, patch: Partial<PullReading>, checks = world.checks) => {
      const kept = world.checks
      world.patch = patch
      world.checks = checks
      await world.upkeep.saw(world.reading())
      await world.settle()
      assert.equal(world.head(), head, why)
      world.patch = {}
      world.checks = kept
    }
    await left("checks still running", {}, [{ name: "unit", state: "running" }])
    await left("a failed check", {}, [{ name: "unit", state: "failed" }])
    await left("no checks at all", {}, [])
    await left("changes requested", { reviews: [{ login: "ana", state: "changes", at: 1 }] })
    await left("in the merge queue", { mergeQueue: { queued: true } })
    await left("a draft", { draft: true })
    world.standing = { name: "maker", kind: "working" }
    await left("its Fin is mid-turn", {})
    world.standing = { name: "maker", kind: "idle" }
    // Commits the Fin hasn't pushed would meet the merge on the way out: its own push takes the base in.
    writeFileSync(join(world.worktree, "b.txt"), "more\n")
    sh(world.worktree, "commit", "-qam", "Not pushed yet")
    await left("the Fin has commits to push", {})
    assert.equal(world.pushes.length, 0)
    sh(world.worktree, "reset", "-q", "--hard", head)
    await world.upkeep.saw(world.reading())
    await world.settle()
    assert.equal(world.pushes.length, 1, "and one with nothing against it is")
  })

  await using("a conflict is its Fin's: said once, when it's at rest, with the files and what changed them", async (world) => {
    await world.opens({ "a.txt": "one\nfin\nthree\n", "b.txt": "fin\n" })
    world.standing = { name: "maker", kind: "working" }
    sh(world.other, "checkout", "-q", "-b", "add-flag")
    writeFileSync(join(world.other, "a.txt"), "one\nflag\nthree\n")
    sh(world.other, "commit", "-qam", "wip")
    sh(world.other, "checkout", "-q", "main")
    sh(world.other, "merge", "-q", "--no-ff", "-m", "Merge pull request #31 from acme/add-flag\n\nAdd a flag", "add-flag")
    world.commit("Rename b (#32)", { "b.txt": "theirs\n" })
    world.commit("Unrelated (#33)", { "c.txt": "c\n" })
    world.fetched()
    await world.settle()
    await world.tick(BASE_SETTLES_MOST_MS)
    assert.equal(world.toFin.length, 0, "nothing interrupts its turn")
    world.standing = { name: "maker", kind: "idle" }
    await world.tick()
    assert.equal(world.toFin.length, 1)
    assert.match(world.toFin[0]!.text, /^Mako: your acme\/app#12 conflicts with main in a\.txt, b\.txt, changed there by #32 Rename b \([a-f0-9]+\); #31 Add a flag \([a-f0-9]+\)\. Merge it in with worktree_update \{"base": "main"\}/)
    assert.ok(!world.toFin[0]!.text.includes("#33"), "only what touched those files")
    assert.equal(world.reads, 1, "GitHub is read once, before it's said")
    for (let n = 0; n < 5; n += 1) {
      world.commit(`More ${n}`, { "a.txt": `one\nflag ${n}\nthree\n` })
      world.fetched()
      await world.tick(30 * MINUTE)
    }
    await world.tick(CONFLICT_AGAIN_MS * 2)
    assert.equal(world.toFin.length, 1, "while it stands it's said once, however often the base moves")
    assert.equal(world.toLead.length, 0, "and the Thread that started it isn't told")
    assert.equal(world.reads, 1)
    // It's settled, and much later the base conflicts again: that's news.
    sh(world.worktree, "fetch", "-q", "origin")
    succeeds(world.worktree, "merge", "-q", "origin/main")
    await world.opens({ "a.txt": "one\nboth\nthree\n", "b.txt": "both\n" })
    await world.tick()
    world.commit("Another (#40)", { "a.txt": "one\nyet another\nthree\n" })
    world.fetched()
    await world.settle()
    assert.equal(world.toFin.length, 2)
    assert.match(world.toFin[1]!.text, /in a\.txt, changed there by #40 Another/)
  })

  await using("a Fin that can't take it leaves it to the Thread that started it, once", async (world) => {
    world.standing = { name: "maker", kind: "cannot", why: "it was stopped" }
    await world.opens({ "a.txt": "one\nfin\nthree\n" })
    world.commit("Theirs (#31)", { "a.txt": "one\ntheirs\nthree\n" })
    world.fetched()
    await world.settle()
    await world.tick(CONFLICT_AGAIN_MS)
    world.restart()
    await world.settle()
    assert.deepEqual([world.toFin.length, world.toLead.length], [0, 1])
    assert.match(world.toLead[0]!.text, /^Mako: fin:maker's acme\/app#12 conflicts with main in a\.txt, changed there by #31 Theirs \([a-f0-9]+\)\. .*it was stopped\. Settle it here or give it to another Fin\.$/)
  })

  await using("a Fin that's gone is let go of, and nothing more is done with its pull request", async (world) => {
    world.strict = true
    await world.opens({ "b.txt": "fin\n" })
    world.gone = true
    world.commit("Move", { "c.txt": "c\n" })
    world.fetched()
    await world.settle()
    assert.deepEqual([world.store.finPulls().length, world.pushes.length, world.toLead.length], [0, 0, 0])
  })

  await using("a wait that ends on a conflict wakes the Fin with the files, and the Thread that started it not at all", async (world) => {
    await world.opens({ "a.txt": "one\nfin\nthree\n" })
    world.commit("Theirs (#31)", { "a.txt": "one\ntheirs\nthree\n" })
    await world.upkeep.saw(world.reading())
    const note = "Mako: PR acme/app#12 is blocked."
    assert.equal(await world.upkeep.outcome(world.wait(LEAD), CONFLICT, note), undefined, "its Fin has it")
    assert.equal(world.toFin.length, 1)
    world.standing = { name: "maker", kind: "cannot", why: "its harness has no room" }
    assert.match(await world.upkeep.outcome(world.wait(LEAD), CONFLICT, note) ?? "", /It couldn't go to the Fin: it conflicts with main in a\.txt.*its harness has no room\.$/)
    assert.equal(await world.upkeep.outcome(world.wait("someone-else"), CONFLICT, note), note, "anyone else who waits hears as they did")
    assert.equal(await world.upkeep.outcome(world.wait(LEAD), { kind: "settled", passed: 0, failed: ["unit"] }, note), note, "and a failed check is said as it was")
  })

  await using("a Fin's own wait carries the files, and isn't followed by a second note", async (world) => {
    await world.opens({ "a.txt": "one\nfin\nthree\n" })
    world.commit("Theirs (#31)", { "a.txt": "one\ntheirs\nthree\n" })
    await world.upkeep.saw(world.reading())
    assert.match(await world.upkeep.outcome(world.wait(FIN), CONFLICT, "Mako: PR acme/app#12 is blocked.") ?? "",
      /^Mako: PR acme\/app#12 is blocked\. Merge it in with worktree_update .* It conflicts with main in a\.txt, changed there by #31 Theirs/)
    await world.settle()
    assert.equal(world.toFin.length, 0)
  })

  await using("a landing takes its base in at once, whatever its Fin is at, and leaves the Fin's files alone", async (world) => {
    world.strict = true
    const head = await world.opens({ "b.txt": "fin\n" })
    world.commit("Move", { "a.txt": "one\ntwo\nmoved\n" })
    world.standing = { name: "maker", kind: "working" }
    writeFileSync(join(world.worktree, "a.txt"), "one\nhalf\nthree\n")
    const brought = await bring(world, head)
    assert.equal(brought.do, "pushed")
    assert.equal(sh(world.worktree, "rev-parse", "HEAD"), head, "a Fin mid-turn keeps the checkout it has")
    assert.match(world.upkeep.news("fin-conversation")[0]!, /^Mako merged main into fin\/work \(acme\/app#12, now [a-f0-9]{10}\)\. Take it in before you push: git pull --no-rebase origin fin\/work\.$/)
    assert.ok(await proof(world, head), "and what was approved is still all it changes")
    // Once at rest: Git refuses a fast-forward over an uncommitted change, and nothing forces it.
    world.standing = { name: "maker", kind: "idle" }
    await world.tick()
    assert.equal(sh(world.worktree, "rev-parse", "HEAD"), head)
    assert.equal(readFileSync(join(world.worktree, "a.txt"), "utf8"), "one\nhalf\nthree\n")
    assert.deepEqual(await bring(world, world.head()), { do: "wait" }, "with the base in there's nothing to bring")
  })

  await using("a landing's conflict is its Fin's; one its Fin can't take goes back with why", async (world) => {
    const head = await world.opens({ "a.txt": "one\nfin\nthree\n" })
    world.commit("Theirs (#31)", { "a.txt": "one\ntheirs\nthree\n" })
    assert.deepEqual(await bring(world, head), { do: "told" })
    assert.deepEqual(await bring(world, head), { do: "told" })
    assert.equal(world.toFin.length, 1)
    assert.ok(world.upkeep.held(`${REPOSITORY}#12`, head), "the landing leaves it alone meanwhile")
    world.standing = { name: "maker", kind: "cannot", why: "it was stopped" }
    const back = await bring(world, head)
    assert.ok(back.do === "return" && /^it conflicts with main in a\.txt.*, and it was stopped$/.test(back.why), JSON.stringify(back))
    assert.equal(world.toLead.length, 0, "said with the landing, not beside it")
  })

  await using("what the merge queue says conflicts waits for the base to show it", async (world) => {
    const head = await world.opens({ "a.txt": "one\nfin\nthree\n" })
    world.commit("Elsewhere", { "c.txt": "c\n" })
    assert.deepEqual(await bring(world, head, true), { do: "wait" }, "nothing is merged in for one that merges cleanly")
    assert.equal(world.pushes.length, 0)
    world.commit("The one ahead (#31)", { "a.txt": "one\nahead\nthree\n" })
    assert.deepEqual(await bring(world, head, true), { do: "told" })
  })

  await using("only clean merges of the base prove a newer head, whoever made them", async (world) => {
    const head = await world.opens({ "b.txt": "fin\n" })
    world.commit("Move", { "c.txt": "c\n" })
    const taken = await bring(world, head)
    assert.equal(taken.do, "pushed")
    assert.ok(await proof(world, head))
    // The same by hand, by someone else, twice over.
    world.commit("Move again", { "d.txt": "d\n" })
    sh(world.other, "checkout", "-q", "fin/work")
    sh(world.other, "merge", "-q", "--no-edit", "main")
    const byHand = world.head()
    assert.ok(await proof(world, head), "every merge on the way is one")
    // A line slipped into a merge, a plain commit, a merge of another branch and a changed parent order aren't.
    const never = async (why: string, make: () => void) => {
      sh(world.other, "checkout", "-q", "-B", "fin/work", byHand)
      make()
      assert.equal(await proof(world, head), false, why)
    }
    world.commit("Move once more", { "e.txt": "e\n" })
    await never("a merge that also changes a file", () => {
      sh(world.other, "merge", "-q", "--no-commit", "main")
      writeFileSync(join(world.other, "b.txt"), "slipped in\n")
      sh(world.other, "commit", "-qam", "Merge main into fin/work")
    })
    await never("a commit after the merge", () => {
      sh(world.other, "commit", "-q", "--allow-empty", "-m", "Merge main into fin/work")
    })
    await never("a merge of a branch that isn't the base", () => {
      sh(world.other, "branch", "-f", "side", "main")
      sh(world.other, "checkout", "-q", "side")
      sh(world.other, "commit", "-q", "--allow-empty", "-m", "Side")
      sh(world.other, "checkout", "-q", "fin/work")
      sh(world.other, "merge", "-q", "--no-edit", "side")
    })
    await never("the branch merged into the base, rather than the base into it", () => {
      const tree = sh(world.other, "merge-tree", "--write-tree", byHand, "main")
      sh(world.other, "reset", "-q", "--hard", sh(world.other, "commit-tree", tree, "-p", "main", "-p", byHand, "-m", "Merge main into fin/work"))
    })
  })

  await using("a merge that settles a conflict is never proven", async (world) => {
    const head = await world.opens({ "a.txt": "one\nfin\nthree\n" })
    world.commit("Theirs", { "a.txt": "one\ntheirs\nthree\n" })
    sh(world.worktree, "fetch", "-q", "origin")
    assert.ok(!succeeds(world.worktree, "merge", "-q", "origin/main"))
    await world.opens({ "a.txt": "one\nboth\nthree\n" })
    assert.equal(await proof(world, head), false)
  })

  await using("a branch pushed from elsewhere is never written over", async (world) => {
    world.strict = true
    const head = await world.opens({ "b.txt": "fin\n" })
    world.commit("Move", { "c.txt": "c\n" })
    world.beforePush = () => world.commit("From another computer", { "d.txt": "d\n" }, "fin/work")
    assert.deepEqual(await bring(world, head), { do: "wait" })
    assert.equal(sh(world.origin, "show", "-s", "--format=%s", "fin/work"), "From another computer")
    assert.equal(world.pushes.length, 0)
    // The next look goes by what's there now, and puts the base in beside it.
    await world.upkeep.saw(world.reading())
    await world.settle()
    assert.equal(world.pushes.length, 1)
    assert.ok(succeeds(world.origin, "cat-file", "-e", "fin/work:d.txt"))
  })

  await using("a deleted worktree doesn't matter: nothing is done in a checkout", async (world) => {
    world.strict = true
    await world.opens({ "b.txt": "fin\n" })
    sh(world.home, "worktree", "remove", "--force", world.worktree)
    world.commit("Move", { "c.txt": "c\n" })
    await world.upkeep.saw(world.reading())
    await world.settle()
    assert.equal(world.pushes.length, 1)
    assert.ok(!existsSync(world.worktree))
  })

  await using("a fork's, a person's and another branch's pull requests are left alone", async (world) => {
    world.strict = true
    const head = await world.opens({ "b.txt": "fin\n" })
    world.commit("Move", { "c.txt": "c\n" })
    world.patch = { cross: true }
    await world.upkeep.saw(world.reading())
    await world.settle()
    assert.equal(world.store.finPulls().length, 0, "a fork's branch isn't this repository's to push")
    world.patch = {}
    await world.upkeep.opened("a-person's-thread", { url: `https://github.com/${REPOSITORY}/pull/12`, state: "open", head: "fin/work", base: "main", draft: false }, world.worktree)
    await world.upkeep.saw(world.reading())
    assert.equal(world.store.finPulls().length, 0, "no Fin opened it or waits on it")
    // One a Fin only waits on: its branch isn't the one the Fin has out.
    world.commit("Someone's", { "p.txt": "p\n" })
    sh(world.origin, "branch", "persons", "main~1")
    world.named = [FIN]
    world.patch = { branch: "persons" }
    await world.upkeep.saw(world.reading())
    assert.equal(world.store.finPulls().length, 0)
    world.patch = {}
    await world.upkeep.saw(world.reading())
    assert.equal(world.store.finPulls().length, 1, "its own, opened without Mako's tools, is")
    await world.settle()
    assert.notEqual(world.head(), head)
  })

  await using("a pull request on another's branch follows that branch, and its new base once it's landed", async (world) => {
    sh(world.origin, "branch", "below", "main")
    world.commit("Below", { "a.txt": "one\nbelow\nthree\n" }, "below")
    sh(world.worktree, "fetch", "-q", "origin")
    sh(world.worktree, "reset", "-q", "--hard", "origin/below")
    await world.opens({ "b.txt": "fin\n", "a.txt": "one\nbelow and fin\nthree\n" }, { base: "below" })
    world.commit("Main moves (#30)", { "a.txt": "one\nmain\nthree\n" })
    world.fetched()
    await world.settle()
    assert.equal(world.toFin.length, 0, "the default branch isn't its base")
    world.commit("Below changes its mind (#31)", { "a.txt": "one\nbelow again\nthree\n" }, "below")
    world.fetched()
    world.patch = { base: "below" }
    await world.settle()
    assert.match(world.toFin[0]?.text ?? "", /conflicts with below in a\.txt, changed there by #31 .*worktree_update \{"base": "below"\}/)
    // Below landed, and GitHub moved this one on to main.
    world.patch = { base: "main" }
    world.waits = [world.wait(LEAD)]
    await world.upkeep.saw(world.reading())
    assert.equal(world.store.finPulls()[0]!.base, "main")
  })

  await using("a base that moves while Mako merges it is taken in by the next look, not lost", async (world) => {
    world.strict = true
    const head = await world.opens({ "b.txt": "fin\n" })
    world.commit("Move", { "c.txt": "c\n" })
    world.beforePush = () => world.commit("Meanwhile", { "d.txt": "d\n" })
    const first = await bring(world, head)
    assert.equal(first.do, "pushed")
    assert.equal(world.reading().merge, "behind")
    assert.equal((await bring(world, world.head())).do, "pushed")
    assert.equal(world.reading().merge, undefined)
    assert.ok(await proof(world, head))
  })

  await using("a repository's own merge drivers are used", async (world) => {
    world.strict = true
    const head = await world.opens({ "log.md": "start\nfin\n" })
    world.commit("Log", { "log.md": "start\ntheirs\n" })
    // GitHub doesn't run them, so it says this conflicts; the merge that takes the base in settles it for GitHub too.
    world.patch = { merge: "conflicts" }
    const brought = await bring(world, head)
    assert.equal(brought.do, "pushed")
    assert.equal(sh(world.origin, "show", "fin/work:log.md"), "start\nfin\ntheirs")
    assert.ok(await proof(world, head))
  }, { "log.md": "start\n", ".gitattributes": "log.md merge=union\n" })

  await using("a host that stops at any step pushes once and says it once", async () => {
    for (const stop of ["before-push", "after-push"] as const) {
      const world = new World()
      world.strict = true
      const head = await world.opens({ "b.txt": "fin\n" })
      world.commit("Move", { "c.txt": "c\n" })
      await world.upkeep.saw(world.reading())
      if (stop === "before-push") world.beforePush = () => { throw new Error("the host stopped") }
      else world.afterPush = () => { world.stop = "after-push" }
      await world.settle()
      assert.deepEqual([world.stop, world.pushes.length], [undefined, stop === "before-push" ? 0 : 1], `it stopped ${stop}`)
      world.restart()
      await world.upkeep.saw(world.reading())
      await world.settle()
      assert.equal(world.pushes.length, 1, stop)
      assert.equal(sh(world.origin, "rev-list", "--count", "--merges", "fin/work"), "1", stop)
      assert.ok(await proof(world, head), "a landing finds it proven, whoever wrote it down")
      world.close()
    }
    for (const stop of ["before-send", "after-send"] as const) {
      const world = new World()
      await world.opens({ "a.txt": "one\nfin\nthree\n" })
      world.commit("Theirs", { "a.txt": "one\ntheirs\nthree\n" })
      world.fetched()
      world.stop = stop
      await world.settle()
      assert.equal(world.stop, undefined, `it stopped ${stop}`)
      world.restart()
      await world.settle()
      await world.tick(CONFLICT_AGAIN_MS)
      assert.equal(world.toFin.length, 1, stop)
      assert.equal(world.toLead.length, 0, stop)
      world.close()
    }
  })
} finally {
  rmSync(root, { recursive: true, force: true })
}
