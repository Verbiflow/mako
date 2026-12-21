import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { ThreadIdSchema, type ThreadId } from "@mako/host/contracts/thread-identity"
import { WorkspaceMoves } from "@mako/host/workspaces/moves"
import { moveablePlace } from "@mako/host/workspaces/tools"
import { moveSource, ThreadWorktreeMoves } from "@mako/host/workspaces/thread-worktree-moves"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"

/**
 * No Fin stops without the Thread that started it knowing (`npm run test:silent-stops`). On 2026-12-21 a Fin that had
 * reported done and was sent back to work called `worktree_move` and ended its turn. The main checkout was
 * fast-forwarded while its worktree was made, the move was refused, and only the log said so: nothing continued the Fin,
 * and it read as done from its earlier report. Here the real Thread store, conversations, `Agents`, worktree service and
 * moves run on a scratch repository, wired as the host wires them.
 */
const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-silent-stops-")))
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "Fin", GIT_AUTHOR_EMAIL: "fin@example.invalid", GIT_COMMITTER_NAME: "Fin", GIT_COMMITTER_EMAIL: "fin@example.invalid" } }).trim()

async function until(what: string, done: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await pause(10)
  }
}

/** A repository the world works in: only `app/` is the project's, the world's own files are excluded. */
function repository(name: string): string {
  const repo = join(root, name)
  mkdirSync(join(repo, "app"), { recursive: true })
  git(repo, "init", "-q", "-b", "main")
  writeFileSync(join(repo, ".git", "info", "exclude"), "/*\n!/app/\n")
  writeFileSync(join(repo, "app", "index.ts"), "export const answer = 41\n")
  git(repo, "add", "-A")
  git(repo, "commit", "-q", "-m", "first")
  return repo
}

const MOVED = "You're on this Thread's own branch now"
const STAYED = "You weren't moved onto this Thread's own branch"
const REPORTED = "First part done."
const SECOND = "Second part done."

interface Options {
  /** Runs once the Fin's worktree is made, before the move goes on. */
  made?(repo: string): void | Promise<void>
  /** Refuses to make the worktree, as a full disk or a broken repository does. */
  refuses?: string
  /** What the Fin's word on its move waits on before it's sent: the moment a host can die in. */
  telling?(): Promise<void>
  /** The Fin can't be told that its move failed. */
  mute?: true
  /** The turn that does the second part ends without asking to move; the person moves the Thread meanwhile. */
  person?: true
}

/** A Fin that reports done, is sent back to work, calls `worktree_move` and ends its turn on it. */
async function movingFin(name: string, options: Options) {
  const repo = repository(name)
  const branch = `${name}-kept`
  let fin = ""
  let thread!: ThreadId
  let turns = 0
  let workspace: WorkspaceMoves | undefined
  let worktrees!: ThreadWorktreeService
  const script: Script = async (turn) => {
    if (turn.conversation !== fin && !turn.text.includes("You're fin:")) return "ok"
    turns += 1
    if (turns === 1) return REPORTED
    if (turn.text.includes("Do the second part")) {
      if (options.person) {
        await world.hold(turn.conversation)
        return SECOND
      }
      await worktrees.wantBranch(turn.conversation, repo, { branch })
      await workspace!.ask(turn.conversation)
      return "Not finished: I'll carry on in my own worktree."
    }
    return SECOND
  }
  const world = new AgentsWorld({ root: repo, script, elsewhere: true, inStartedFolder: true, movePending: (id) => workspace?.pending(id) })
  const failures: string[] = []
  /** The host's own movers (`openWorkspaceMovers`), made again after a restart as the host makes them. */
  const wire = () => {
    worktrees = new (class extends ThreadWorktreeService {
      override async prepareFork(...args: Parameters<ThreadWorktreeService["prepareFork"]>) {
        if (options.refuses) throw new Error(options.refuses)
        const made = await super.prepareFork(...args)
        await options.made?.(repo)
        return made
      }
    })({ git: new Git(), root: join(root, `${name}-worktrees`), threads: world.store })
    const threadMoves = new ThreadWorktreeMoves({
      conversations: world.live, worktrees,
      threadOf: (id) => world.store.journalPlacement(id)?.thread,
      archived: (id) => world.archived.has(id),
      archive: (id) => { world.archived.add(id) },
      moved: () => {},
      launch: async (_harness, _cwd, tuning) => {
        await options.telling?.()
        return tuning
      },
      warn: () => {},
    })
    workspace = new WorkspaceMoves({
      file: join(root, `${name}-moves.json`),
      asked: join(root, `${name}-asked.json`),
      source: (id) => moveSource(world.live, id),
      companions: (id) => threadMoves.companions(id),
      place: (id, cwd) => moveablePlace(new Git(), worktrees, id, threadMoves.project(id) ?? cwd),
      move: async (id, { tell }) => (await threadMoves.carry(id, { lead: true, tell, waitTurn: true })).session.id,
      follow: async (id, told, lead) => { await threadMoves.carry(id, { lead: false, tell: told, after: lead }) },
      takeUp: (id, at) => threadMoves.takeUp(id, at),
      announce: () => { world.agents.moveSettled() },
      tier: () => "full",
      failed: (id, message, asked) => {
        failures.push(message)
        if (asked && !options.mute) return threadMoves.stays(id, message)
      },
    })
  }
  wire()
  const apex = await world.apex("cursor", "full")
  const state = () => world.agents.roster(apex.conversation).find((each) => each.child?.name === "mover")?.child?.state
  // As the host's conversation changes reach `WorkspaceMoves.settled`.
  // Until its second report is written, however it reads on the way, it never reads as done.
  let sent = false
  let early: string | undefined
  // A host reads its Fins in as it starts, and answers for them from then.
  let starting = false
  const crashed = async () => {
    starting = true
    await world.crashed()
    starting = false
  }
  const settling = setInterval(() => {
    if (!fin || starting) return
    workspace?.settled(fin)
    const now = state()
    if (sent && now?.kind === "ended" && now.outcome === "done" && world.store.reportsOf(thread, 0).at(-1)?.summary === REPORTED) early ??= JSON.stringify(now)
  }, 20)
  const started = await world.agents.start(apex.caller, { brief: { objective: "Do the first part" }, harness: "claude", name: "mover", clientKey: "mover", cwd: repo })
  assert.ok(!("refused" in started) && started.conversation, JSON.stringify(started))
  fin = started.conversation!
  thread = ThreadIdSchema.parse(world.store.journalPlacement(fin)!.thread)
  await until("its first report", () => world.store.reportsOf(thread, 0).some((report) => report.status === "done"))
  return {
    repo, branch, world, apex, fin, thread, failures, state, wire,
    get worktrees() { return worktrees },
    get workspace() { return workspace! },
    prompts: () => world.prompts.filter((prompt) => prompt.conversation === fin).map((prompt) => prompt.text),
    async secondPart() {
      const message = await world.agents.send(apex.caller, { to: "fin:mover", text: "Do the second part.", clientKey: "second" })
      assert.ok(!("refused" in message), JSON.stringify(message))
      sent = true
    },
    /** The host dies as it stands and another opens on what it left, taking it up as the host does. */
    async crash() {
      await crashed()
      wire()
      workspace!.resume()
    },
    /** The same, from a build that kept its moves in memory alone: nothing is left of the one under way. */
    async crashForgetting() {
      workspace = undefined
      await crashed()
    },
    last: () => world.store.reportsOf(thread, 0).at(-1),
    async close() {
      clearInterval(settling)
      await world.close()
      assert.equal(early, undefined, "a Fin sent back to work never reads as done from its earlier report")
    },
  }
}

/** The race of 2026-12-21: the main checkout is fast-forwarded while the worktree is made. */
async function fastForwarded(): Promise<void> {
  let head = ""
  const w = await movingFin("fast-forward", {
    made: (repo) => {
      writeFileSync(join(repo, "app", "lead.ts"), "export const lead = true\n")
      git(repo, "add", "-A")
      git(repo, "commit", "-q", "-m", "the lead updates main")
      head = git(repo, "rev-parse", "HEAD")
    },
  })
  try {
    await w.secondPart()
    await until("the Fin to go on", () => w.prompts().some((text) => text.includes(MOVED)) || w.failures.length > 0)
    assert.deepEqual(w.failures, [], "a newer commit in the main checkout doesn't fail the move")
    await w.world.settle()
    const checkout = w.worktrees.threadCheckout(w.fin)!
    assert.equal(checkout.branch, w.branch)
    assert.equal(git(checkout.path, "rev-parse", "HEAD"), head, "its worktree starts at the commit the main checkout moved to")
    assert.equal(await w.worktrees.ahead(checkout.path), 0, "and the lead's commit doesn't read as its own work")
    assert.equal(readFileSync(join(checkout.path, "app", "lead.ts"), "utf8"), "export const lead = true\n")
    assert.equal(w.last()?.summary, SECOND, "it finished the work there")
  } finally {
    await w.close()
  }
}

/** A move that truly fails: the Fin is told why and what to do, goes on where it was, and its lead hears its result. */
async function refused(): Promise<void> {
  const w = await movingFin("refused", { refuses: "No space left on device." })
  try {
    await w.secondPart()
    await until("the Fin to hear that it stayed", () => w.prompts().some((text) => text.includes(STAYED)))
    await until("its result", () => w.last()?.summary === SECOND)
    assert.deepEqual(w.failures, ["No space left on device."])
    const word = w.prompts().filter((text) => text.includes(STAYED))
    assert.equal(word.length, 1, "told once")
    assert.match(word[0]!, /No space left on device\..*still in .*call worktree_move again/s)
    assert.equal(w.world.live.session(w.fin)?.cwd, w.repo)
  } finally {
    await w.close()
  }
}

/** A failed move whose Fin can't be told: it isn't at work and hasn't finished, and its lead hears that. */
async function untold(): Promise<void> {
  const w = await movingFin("untold", { refuses: "No space left on device.", mute: true })
  try {
    await w.secondPart()
    await until("the lead's word", () => w.last()?.unfinished === true)
    assert.match(w.last()!.summary, /move into its own worktree ended and nothing sent it on.*Not finished: I'll carry on/s)
    const state = w.state()
    assert.ok(state?.kind === "ended" && state.outcome === "failed" && state.unfinished, JSON.stringify(state))
    await until("the lead to be woken", () => w.world.prompts.some((prompt) => prompt.conversation === w.apex.conversation && prompt.text.includes("nothing sent it on")))
  } finally {
    await w.close()
  }
}

/** The host dies between the failure and the Fin's word on it, or while the move is made: the next host sends that word. */
const restarted = (name: string, dies: "telling" | "moving") => async (): Promise<void> => {
  let reached = false
  let dead = false
  const hang = () => {
    if (dead) return Promise.resolve()
    reached = true
    return new Promise<void>(() => {})
  }
  const w = await movingFin(name, dies === "telling" ? { refuses: "No space left on device.", telling: hang } : { made: hang })
  try {
    await w.secondPart()
    await until("the moment the host dies", () => reached)
    await until("the turn's end", () => w.world.live.held(w.fin)?.session.status === "ready")
    const waiting = w.state()
    assert.equal(waiting?.kind, "working", "until it's told, it waits on its move")
    dead = true
    await w.crash()
    await until("the Fin to go on", () => w.last()?.summary === SECOND)
    assert.equal(w.prompts().filter((text) => text.includes(STAYED)).length, 1, `${name}: told once, by the next host`)
    await w.crash()
    await w.world.settle()
    assert.equal(w.prompts().filter((text) => text.includes(STAYED)).length, 1, `${name}: and never again`)
  } finally {
    await w.close()
  }
}

/** A turn that ended on what only its host's memory knew of: the next host reads that end again, and the lead hears it. */
async function forgotten(): Promise<void> {
  const w = await movingFin("forgotten", { made: () => new Promise<void>(() => {}) })
  try {
    await w.secondPart()
    await until("the turn to end on its move", () => w.world.live.held(w.fin)?.requests.at(-1)?.status === "completed" && w.state()?.kind === "working" && w.last()?.summary === REPORTED)
    await w.crashForgetting()
    await until("the lead's word", () => w.last()?.summary.startsWith("Not finished") === true)
  } finally {
    await w.close()
  }
}

/** The person moves the Thread while its turn runs. The move tells its agent nothing, so that turn's end is its result. */
async function movedByThePerson(): Promise<void> {
  const w = await movingFin("person", { person: true })
  try {
    await w.secondPart()
    await until("its turn", () => w.world.live.held(w.fin)?.session.status === "running")
    const queued = await w.workspace.choose(w.fin, { id: randomUUID(), provider: "claude", point: { kind: "run", requestId: w.world.live.held(w.fin)!.requests[0]!.id }, thread: "parent", worktree: true, move: true }, () => { throw new Error("the move is queued") })
    assert.ok("queued" in queued)
    w.world.release(w.fin)
    await until("its result", () => w.last()?.summary === SECOND)
    assert.ok(w.worktrees.threadCheckout(w.fin), "and it moved")
  } finally {
    await w.close()
  }
}

/** Work sent before a done report, waiting or steered in, isn't what that report was about: its own end is said. */
const workBeforeTheReport = (deliver: "queue" | "steer") => async (): Promise<void> => {
  let fin = ""
  const world = new AgentsWorld({
    root: repository(`work-${deliver}`), elsewhere: true, inStartedFolder: true,
    script: async (turn) => {
      if (turn.conversation !== fin && !turn.text.includes("You're fin:")) return "ok"
      if (turn.text.includes("Do the second part")) return "I started on it and stopped."
      await world.hold(turn.conversation)
      return deliver === "steer" ? "I started on it and stopped." : "ok"
    },
  })
  try {
    const apex = await world.apex("cursor", "full")
    const started = await world.agents.start(apex.caller, { brief: { objective: "Do the first part" }, harness: "claude", name: "worker", clientKey: "worker" })
    assert.ok(!("refused" in started) && started.conversation, JSON.stringify(started))
    fin = started.conversation!
    const thread = ThreadIdSchema.parse(world.store.journalPlacement(fin)!.thread)
    await until("its turn", () => world.live.held(fin)?.session.status === "running")
    const send = async () => {
      const sent = await world.agents.send(apex.caller, { to: "fin:worker", text: "Do the second part.", clientKey: "second", deliver })
      assert.ok(!("refused" in sent), JSON.stringify(sent))
    }
    const report = async () => {
      await pause(5)
      const kept = await world.agents.report(world.caller(fin), { status: "done", summary: REPORTED, clientKey: "first" })
      assert.ok(!("refused" in kept), JSON.stringify(kept))
      await pause(5)
    }
    // Queued, it waits behind the turn that then reports; steered, it reaches the turn that has reported already.
    if (deliver === "queue") await send()
    await report()
    if (deliver === "steer") await send()
    world.release(fin)
    await until(`its own end of the work it was sent (${deliver})`, () => world.store.reportsOf(thread, 0).at(-1)?.summary === "I started on it and stopped.")
  } finally {
    await world.close()
  }
}

/** A harness that can't start: its lead hears why, from the Fin's report for its brief, and where it was sent for a later message. */
async function unstarted(): Promise<void> {
  let refuses = true
  const world = new AgentsWorld({
    root: repository("unstarted"), elsewhere: true, inStartedFolder: true,
    script: () => "First part done.",
    starting: (_conversation, harness) => { if (refuses && harness === "claude") throw new Error("auto mode unavailable for this model") },
  })
  try {
    const apex = await world.apex("cursor", "full")
    const start = async (name: string) => {
      const started = await world.agents.start(apex.caller, { brief: { objective: "Do the first part" }, harness: "claude", name, clientKey: name })
      assert.ok(!("refused" in started) && started.conversation, JSON.stringify(started))
      return ThreadIdSchema.parse(world.store.journalPlacement(started.conversation!)!.thread)
    }
    const last = (thread: ThreadId) => world.store.reportsOf(thread, 0).at(-1)
    const heard = (words: string) => world.prompts.some((prompt) => prompt.conversation === apex.conversation && prompt.text.includes(words))
    const dead = await start("dead")
    await until("the lead's word of a brief that never started", () => last(dead)?.status === "failed")
    assert.match(last(dead)!.summary, /auto mode unavailable/)
    await until("the lead to be woken", () => heard("auto mode unavailable"))

    refuses = false
    const later = await start("later")
    await until("its result", () => last(later)?.status === "done")
    await world.restart()
    refuses = true
    const sent = await world.agents.send(apex.caller, { to: "fin:later", text: "Do the second part.", clientKey: "second" })
    assert.ok("refused" in sent && sent.why.includes("auto mode unavailable"), "a message that can't start it is refused where it was sent")
    await world.settle()
    assert.deepEqual([dead, later].map((thread) => world.store.reportsOf(thread, 0).length), [1, 1], "and each end is said once")
  } finally {
    await world.close()
  }
}

const cases = {
  "fast-forward": fastForwarded,
  refused,
  untold,
  "restarted-telling": restarted("restarted-telling", "telling"),
  "restarted-moving": restarted("restarted-moving", "moving"),
  forgotten,
  unstarted,
  person: movedByThePerson,
  "queued-work": workBeforeTheReport("queue"),
  "steered-work": workBeforeTheReport("steer"),
}
/** Naming a case runs it alone; together they run side by side, each in a world of its own. */
const only = process.argv[2]
try {
  await Promise.all(Object.entries(cases).filter(([name]) => !only || only === name).map(async ([name, run]) => {
    await run()
    console.log(`${name}: ok`)
  }))
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log("silent stops: ok")
