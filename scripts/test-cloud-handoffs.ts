import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import type { MoveCheckpoint } from "@mako/protocol/moves"
import type { ThreadHandOff, ThreadMoveOutcome } from "@mako/host/contracts/cloud-threads"
import type { SessionExecution } from "@mako/host/contracts/thread-execution"
import { SessionIdSchema, ThreadIdSchema, type SessionId, type ThreadPlacement } from "@mako/host/contracts/thread-identity"
import { CloudHandOffs, machineLeaving, workingThreads, type WorkingSnapshot, type WorkingThread } from "@mako/host/conversations/cloud-handoffs"
import { CloudReadiness, type ReadinessAccount } from "@mako/host/conversations/cloud-readiness"
import type { CloudRepository } from "@mako/host/contracts/cloud-threads"
import type { LivePermissionRequest, LiveSessionState } from "@mako/host/contracts/providers-acp"
import { SleepHandOff } from "@mako/host/conversations/sleep-handoff"

/**
 * Handing agents at work to the cloud, all at once (`CloudHandOffs`), as this Mac sleeps (`SleepHandOff`, against a
 * stand-in for the native helper), and keeping Threads at work ready to move (`CloudReadiness`, against a real
 * checkout): which Threads are at work, one move per Thread named by the handoff, the sleep held until the handoff
 * answers or its deadline, and only what changed sent ahead, to a cloud Thread a move then takes once.
 */
const root = mkdtempSync(join(tmpdir(), "mako-handoffs-"))
/** A readiness whose checkout is in the temporary folder, which stands in for a person's. */
const readinessOf = (options: ConstructorParameters<typeof CloudReadiness>[0]) => new CloudReadiness({ ...options, folderRefusal: () => undefined })
const git = new Git()
const sh = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim()

/** A conversation as `workingThreads` reads it: its summary and snapshot, and where the Thread store places it. */
function conversation(id: string, thread: string, how: { status?: LiveSessionState["status"]; permissions?: number; background?: "subagent" | "server"; state?: SessionExecution["state"]; fin?: "working" | "waiting" } = {}) {
  const snapshot: WorkingSnapshot = {
    session: { harness: "codex", status: how.status ?? "ready", title: `Thread ${thread}` },
    permissions: Array.from({ length: how.permissions ?? 0 }, (_, index): LivePermissionRequest => ({ id: `p-${index}`, sessionId: id, title: "Run a command", options: [] })),
    requests: [],
    // A Fin open in its roster, as its Apex's snapshot holds it.
    // What its ended turn left running: a subagent at work, or a server, which is no work a handoff takes.
    ...how.background && { nativeAgents: { limited: false, agents: [{ nativeId: `bg:${id}`, title: how.background === "server" ? "npm run dev" : "Reviewer", bindingId: "binding", provider: "codex", observedAt: 1, state: { kind: "working" as const }, ...how.background === "server" && { work: "command" as const, background: true } }] } },
    ...how.fin && { nativeAgents: { limited: false, agents: [{ nativeId: `mako-child:${id}`, title: "Fin", bindingId: "mako:children", provider: "claude", observedAt: 1, state: { kind: how.fin }, child: { thread: randomUUID(), origin: "started" as const } }] } },
  }
  return {
    summary: { session: { id } },
    snapshot,
    placement: { thread: ThreadIdSchema.parse(thread), session: SessionIdSchema.parse(randomUUID()) } satisfies ThreadPlacement,
    state: how.state ?? "here",
  }
}

try {
  // Which Threads are at work here: a turn running, an approval waiting or a subagent left at work, one conversation
  // each, a running one first; never one already in the cloud, or owned elsewhere, or idle, or with only a server its
  // turn left running (a cloud machine runs no server for this Mac); and never an Apex for the Fins open
  // in its roster, idle or at work: each is a Thread of its own, and the Apex has nothing a handoff could take.
  {
    const threadA = randomUUID()
    const threadB = randomUUID()
    const threadC = randomUUID()
    const all = [
      conversation(randomUUID(), threadA, { status: "ready", permissions: 1 }),
      conversation(randomUUID(), threadA, { status: "running" }),
      conversation(randomUUID(), threadB, { background: "subagent" }),
      conversation(randomUUID(), threadC),
      conversation(randomUUID(), randomUUID(), { background: "server" }),
      conversation(randomUUID(), randomUUID(), { status: "running", state: "elsewhere" }),
      conversation(randomUUID(), randomUUID(), { fin: "waiting" }),
      conversation(randomUUID(), randomUUID(), { fin: "working" }),
    ]
    const inCloud = conversation(randomUUID(), randomUUID(), { status: "running" })
    // Only on disk: at rest, and never read back in to find out.
    const unloaded = conversation(randomUUID(), randomUUID(), { status: "running" })
    const byId = new Map([...all, inCloud, unloaded].map((each) => [each.summary.session.id, each]))
    const read: string[] = []
    const working = workingThreads({
      live: {
        listed: () => [...byId.values()].map((each) => each.summary),
        held: (id) => (read.push(id), id === unloaded.summary.session.id ? undefined : byId.get(id)?.snapshot),
      },
      threads: {
        journalPlacement: (id) => byId.get(id)?.placement,
        execution: (session: SessionId) => {
          const found = [...byId.values()].find((each) => each.placement.session === session)
          return found ? { state: found.state } : undefined
        },
      },
      cloud: (id) => id === inCloud.summary.session.id,
    })
    assert.deepEqual(working.map((each) => each.thread).sort(), [threadA, threadB].sort(), "Threads at work, each once")
    assert.equal(working.find((each) => each.thread === threadA)?.conversationId, all[1]?.summary.session.id, "the running conversation is the one asked from")
    assert.ok(read.includes(unloaded.summary.session.id), "the resident lookup sees an unloaded conversation without loading its journal")
  }

  // A handoff: one move per Thread, named by the handoff and the Thread (asked again, the same moves); a Thread that
  // can't go says why before anything moves; signed out, nothing goes.
  {
    const working: WorkingThread[] = [{ conversationId: "c-1", thread: "t-1", harness: "codex" }, { conversationId: "c-2", thread: "t-2", harness: "claude" }]
    const moves: Array<[string, string, ThreadHandOff | undefined, { answer?: "released" | "handed" } | undefined]> = []
    const leaving = new Set<string>()
    const settledBy: number[] = []
    let unavailable: string | undefined
    const changed: unknown[] = []
    const handOffs = new CloudHandOffs({
      file: join(root, "handoff.json"),
      working: () => working,
      moves: {
        move: async (conversationId, move, handOff, options): Promise<ThreadMoveOutcome> => {
          moves.push([conversationId, move, handOff, options])
          if (conversationId === "c-2") return { kind: "kept-here", reason: "It works in the project folder." }
          return options?.answer === "released" ? { kind: "released", cloudThread: "t-cloud" } : { kind: "moved", cloudThread: "t-cloud" }
        },
        refusal: async (conversationId) => (conversationId === "c-2" ? "It works in the project folder." : undefined),
        leaving: (thread) => leaving.has(thread),
        settled: async (deadline) => (settledBy.push(deadline), 0),
      },
      unavailable: async () => unavailable,
      changed: (settings) => void changed.push(settings),
    })
    assert.deepEqual((await handOffs.candidates()).map((each) => [each.conversationId, each.refusal]), [["c-1", undefined], ["c-2", "It works in the project folder."]])
    const handOff = randomUUID()
    const results = await handOffs.handOff(handOff, "quit")
    assert.deepEqual(results.map((each) => [each.conversationId, each.outcome.kind]), [["c-1", "released"], ["c-2", "kept-here"]], "a quit hears each Thread once this Mac let go of it")
    assert.deepEqual(moves.map(([, , how, options]) => [how, options]), [[{ why: "quit" }, { answer: "released" }], [{ why: "quit" }, { answer: "released" }]])
    await handOffs.handOff(handOff, "quit")
    assert.equal(moves[2]?.[1], moves[0]?.[1], "asked again, the same move for the same Thread")
    assert.notEqual(moves[0]?.[1], moves[1]?.[1], "each Thread its own move")
    await handOffs.handOff(randomUUID(), "sleep", 12345)
    assert.deepEqual(moves.at(-1)?.[2], { why: "sleep", releaseBy: 12345 }, "a sleeping Mac's deadline goes with each move")
    assert.deepEqual(moves.at(-1)?.[3], { answer: "handed" }, "a sleep waits for each Thread only until the cloud has it")
    assert.deepEqual(settledBy, [12345], "and for every move already running here, until its deadline")
    // A Thread a quit's move still carries isn't moved again as the Mac sleeps: the sleep waits for that move instead.
    leaving.add("t-1")
    const counted = moves.length
    await handOffs.handOff(randomUUID(), "sleep", 23456)
    assert.deepEqual(moves.slice(counted).map(([conversationId]) => conversationId), ["c-2"], "the moving Thread isn't moved twice")
    assert.deepEqual(settledBy, [12345, 23456])
    leaving.clear()
    unavailable = "Sign in to Mako Cloud to hand agents to the cloud."
    const before = moves.length
    assert.deepEqual((await handOffs.handOff(randomUUID(), "quit")).map((each) => each.outcome), [{ kind: "kept-here", reason: unavailable }, { kind: "kept-here", reason: unavailable }])
    assert.equal(moves.length, before, "signed out, nothing moves")
    assert.equal((await handOffs.candidates())[0]?.refusal, unavailable)
    // The person's choice for sleep: on by default, kept across a restart.
    unavailable = undefined
    assert.deepEqual(await handOffs.settings(), { onSleep: true, checkpoints: false }, "with no account to say its default, no cloud checkpoints")
    await handOffs.setOnSleep(false)
    assert.deepEqual(changed, [{ onSleep: false, checkpoints: false }], "windows hear the change")
    // Cloud checkpoints follow the account's default until the person sets them; moving when offline is the account's switch.
    let offline = false
    const account = { checkpointPolicy: async () => true, autoContinue: async () => offline, setAutoContinue: async (on: boolean) => (offline = on) }
    const withAccount = new CloudHandOffs({ file: join(root, "handoff-account.json"), working: () => [], moves: { move: async () => ({ kind: "moved", cloudThread: "" }), refusal: async () => undefined, leaving: () => false, settled: async () => 0 }, unavailable: async () => undefined, changed: () => {}, account: () => account })
    assert.deepEqual(await withAccount.settings(), { onSleep: true, checkpoints: true, offline: false }, "the account's default: on")
    assert.deepEqual(await withAccount.change({ checkpoints: false, offline: true, project: { folder: "/work/api", checkpoints: false } }), { onSleep: true, checkpoints: false, checkpointsChosen: true, checkpointsOff: ["/work/api"], offline: true })
    assert.equal(await withAccount.checkpointsOff("/work/api"), true)
    const again = new CloudHandOffs({ file: join(root, "handoff.json"), working: () => [], moves: { move: async () => ({ kind: "moved", cloudThread: "" }), refusal: async () => undefined, leaving: () => false, settled: async () => 0 }, unavailable: async () => undefined, changed: () => {} })
    assert.equal(await again.onSleep(), false, "kept across a restart")
    const kept = new CloudHandOffs({ file: join(root, "handoff-account.json"), working: () => [], moves: { move: async () => ({ kind: "moved", cloudThread: "" }), refusal: async () => undefined, leaving: () => false, settled: async () => 0 }, unavailable: async () => undefined, changed: () => {}, account: () => account })
    assert.equal((await kept.settings()).checkpoints, false, "the person's choice outlasts a restart, over the account's default")
    // The first checkpoint kept is said once, until answered; a Thread an unpushed commit's secret keeps out is said
    // while it lasts; neither while checkpoints are off.
    let told = { anyKept: true, held: [{ thread: "t-1", project: "/work/api", path: ".env.production" }] }
    const telling = new CloudHandOffs({ file: join(root, "handoff-told.json"), working: () => [], moves: { move: async () => ({ kind: "moved", cloudThread: "" }), refusal: async () => undefined, leaving: () => false, settled: async () => 0 }, unavailable: async () => undefined, changed: () => {}, account: () => account, checkpoints: async () => told })
    assert.deepEqual(await telling.settings(), { onSleep: true, checkpoints: true, offline: true, checkpointsNotice: true, checkpointsHeld: told.held })
    assert.equal((await telling.change({ noticed: true })).checkpointsNotice, undefined, "answered")
    told = { anyKept: true, held: [] }
    assert.deepEqual(await telling.settings(), { onSleep: true, checkpoints: true, offline: true }, "answered for good, and the hold gone with the commit")
    told = { anyKept: true, held: [{ thread: "t-1", project: "/work/api", path: ".env" }] }
    assert.deepEqual(await telling.change({ checkpoints: false }), { onSleep: true, checkpoints: false, checkpointsChosen: true, offline: true }, "off: nothing said")
  }

  // This Mac shutting down hands every Thread at work to the cloud, as a sleep does, within its hold, and the cloud hears
  // it go quiet only once that handoff answered: a quiet Mac's link carries no move. A sleep's quiet waits for the
  // sleep's handoff under way the same way. With the person's choice off, nothing moves and the Mac goes quiet at once.
  {
    const order: string[] = []
    const asked: Array<ThreadHandOff | undefined> = []
    let answers = true
    let finish: () => void = () => undefined
    const handOffs = new CloudHandOffs({
      file: join(root, "shutdown.json"),
      working: () => [{ conversationId: "c-1", thread: "t-1", harness: "codex" }],
      moves: {
        move: async (_conversationId, _move, handOff, options): Promise<ThreadMoveOutcome> => {
          asked.push(handOff)
          order.push(`move ${handOff?.why ?? ""} ${options?.answer ?? ""}`)
          if (answers) await new Promise<void>((resolve) => { finish = resolve })
          else await new Promise(() => undefined)
          return { kind: "moved", cloudThread: "t-cloud" }
        },
        refusal: async () => undefined,
        leaving: () => false,
        settled: async () => (order.push("settled"), 0),
      },
      unavailable: async () => undefined,
      changed: () => {},
    })
    const quiet = (why: "sleep" | "quit") => void order.push(`quiet ${why}`)
    const until = async (done: () => boolean) => {
      for (let tries = 0; !done() && tries < 500; tries++) await new Promise((resolve) => setTimeout(resolve, 5))
      assert.ok(done())
    }
    const began = Date.now()
    const shutdown = machineLeaving("shutdown", { handOffs, enabled: async () => true, quiet, holdMs: 5_000 })
    await until(() => order.length > 0)
    assert.deepEqual(order, ["move shutdown handed"], "each Thread at work moves, waited for until the cloud has it, before the Mac goes quiet")
    const releaseBy = asked[0]?.releaseBy ?? 0
    assert.ok(releaseBy > began && releaseBy <= began + 5_000, "released within the hold")
    finish()
    await shutdown
    assert.deepEqual(order, ["move shutdown handed", "settled", "quiet quit"], "then every move in flight, then quiet")
    // A move that never answers holds the shutdown no longer than its hold.
    order.splice(0)
    answers = false
    const held = Date.now()
    await machineLeaving("shutdown", { handOffs, enabled: async () => true, quiet, holdMs: 300 })
    assert.deepEqual(order, ["move shutdown handed", "quiet quit"])
    assert.ok(Date.now() - held < 2_000, "held no longer than its hold")
    // A sleep's handoff under way: the cloud hears the Mac go quiet once it answered.
    order.splice(0)
    answers = true
    const sleeping = handOffs.handOff(randomUUID(), "sleep", Date.now() + 5_000)
    await until(() => order.length > 0)
    const suspend = machineLeaving("suspend", { handOffs, enabled: async () => true, quiet, holdMs: 5_000 })
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(order, ["move sleep handed"], "not quiet while the sleep's handoff runs")
    finish()
    await Promise.all([sleeping, suspend])
    assert.deepEqual(order, ["move sleep handed", "settled", "quiet sleep"])
    // The person's choice off: nothing moves.
    order.splice(0)
    await machineLeaving("shutdown", { handOffs, enabled: async () => false, quiet, holdMs: 5_000 })
    assert.deepEqual(order, ["quiet quit"])
  }

  // The sleep watch, against a stand-in for the native helper: told the Mac will sleep, it hands off with a deadline
  // inside the hold, and lets the Mac sleep once the handoff answers; a handoff that doesn't answer in time is let go.
  {
    const helper = join(root, "fake-helper.mjs")
    writeFileSync(helper, `
      import { createInterface } from "node:readline"
      console.log("ready")
      const lines = createInterface({ input: process.stdin })
      let id = 0
      const sleep = () => { id += 1; console.log("will-sleep " + id) }
      lines.on("line", (line) => {
        if (line.startsWith("allow ")) { console.log("slept " + line.slice(6) + " answer"); if (id < 2) sleep(); else process.exit(0) }
      })
      sleep()
    `)
    const handOffs: Array<{ at: number; releaseBy: number }> = []
    const allowedAfter: number[] = []
    let calls = 0
    const hold = 5_000
    const done = new Promise<void>((resolve) => {
      const watch = new SleepHandOff({
        helper: async () => helper,
        enabled: async () => true,
        handOff: async (_handOff, releaseBy) => {
          calls += 1
          const at = Date.now()
          handOffs.push({ at, releaseBy })
          // The first handoff answers at once; the second never does, and the hold lets the Mac sleep anyway.
          if (calls === 1) return
          await new Promise(() => {})
        },
        woke: () => {},
        holdMs: hold,
        spawn: (path, args) => {
          const child = spawn(process.execPath, [path, ...args], { stdio: ["pipe", "pipe", "pipe"] })
          child.stdout.on("data", (chunk: Buffer) => {
            for (const line of chunk.toString("utf8").split("\n")) if (line.startsWith("slept ")) allowedAfter.push(Date.now())
          })
          child.once("exit", () => resolve())
          return child
        },
      })
      void watch.refresh()
    })
    await done
    assert.equal(handOffs.length, 2)
    for (const each of handOffs) assert.ok(each.releaseBy > each.at && each.releaseBy <= each.at + hold, `a deadline inside the hold: ${each.releaseBy - each.at} ms`)
    assert.ok((allowedAfter[0] ?? 0) - (handOffs[0]?.at ?? 0) < 500, "answered as soon as the handoff did")
    const waited = (allowedAfter[1] ?? 0) - (handOffs[1]?.at ?? 0)
    assert.ok(waited >= hold - 2_000 && waited < hold, `a hung handoff is let go before the hold ends: ${waited} ms`)
  }

  // Readiness, against a real checkout: a cloud Thread stands by, made once; the checkout goes when it changes, never
  // twice the same; records go each round; a move takes it once, and the Thread rests before standing by again.
  {
    const folder = join(root, "ready", "Users", "ada", "worktrees", "fix")
    sh(root, "init", "--quiet", folder)
    writeFileSync(join(folder, "a.txt"), "one\n")
    sh(folder, "add", ".")
    sh(folder, "commit", "--quiet", "-m", "base")
    const made: Array<{ threadId: string; standby?: boolean; standsByFor?: string }> = []
    const checkpoints: string[] = []
    const records: string[][] = []
    /** Cloud Threads the cloud ended unused, as it says when one is made again. */
    const ended = new Set<string>()
    const account: ReadinessAccount = {
      createThread: async (threadId: string, _repository: CloudRepository, making?: { standby?: boolean; standsByFor?: string }) => {
        made.push({ threadId, ...making?.standby && { standby: true }, ...making?.standsByFor && { standsByFor: making.standsByFor } })
        return ended.has(threadId) ? { ready: false, ended: true as const } : { ready: false }
      },
      sendCheckpoint: async (_threadId: string, checkpoint: MoveCheckpoint) => {
        checkpoints.push(checkpoint.sha256)
        return { sent: true }
      },
      threadRecords: async (threadId: string) => ({ id: threadId, base: `https://gateway.test/v1/threads/${threadId}/records`, authorization: "Bearer t" }),
    }
    let enabled = true
    const repository = { url: "https://github.com/octocat/Hello-World" }
    const moving = new Set<string>()
    const readiness = readinessOf({
      file: join(root, "ready.json"),
      git,
      scratch: join(root, "ready-scratch"),
      account: () => account,
      enabled: async () => enabled,
      working: () => [{ conversationId: "c-1", thread: "local-1", harness: "codex" }],
      leaving: (thread) => moving.has(thread),
      plan: async () => ({ thread: "local-1", folder, repository, paths: ["/codex/n-1.jsonl"], harness: "codex" }),
      sendRecords: async (_link, paths) => {
        records.push(paths)
        return [{ harness: "codex", nativeId: "n-1", versions: 1, held: 0, chunks: 1, bytes: 10, requests: 1, ms: 1, holdings: {} }]
      },
      newCloudThread: () => `t-${randomUUID().slice(0, 8)}`,
    })
    // A Thread on its way to the cloud isn't kept ready meanwhile: its move makes or takes the cloud Thread.
    moving.add("local-1")
    await readiness.refresh()
    assert.equal(made.length, 0, "nothing stands by for a Thread whose move runs")
    moving.delete("local-1")
    await readiness.refresh()
    await readiness.refresh()
    assert.equal(new Set(made.map((each) => each.threadId)).size, 1, "one cloud Thread stands by")
    // What a going-away names for it: the worktree's checkpoint the cloud acknowledged, whole, on that cloud Thread.
    const named = await readiness.noteCheckpoint("local-1")
    assert.equal(named?.sha256, checkpoints.at(-1), "the last checkpoint the cloud acknowledged")
    assert.ok(named?.head && named.work && named.standby === made[0]!.threadId, "whole, on the cloud Thread standing by")
    assert.ok(made.every((each) => each.standsByFor === "local-1"), "made naming the Thread of this Mac's it stands by for, so the account can trust it")
    assert.ok(made.every((each) => each.standby), "standing by: no machine until a move")
    assert.equal(checkpoints.length, 1, "the checkout goes once while it's unchanged")
    assert.equal(records.length, 2, "records each round, only what's new")
    writeFileSync(join(folder, "a.txt"), "one, changed\n")
    await readiness.refresh()
    assert.equal(checkpoints.length, 2, "changed, it goes again")
    assert.equal(await readiness.take("local-1", folder, { url: "https://github.com/someone/else" }), undefined, "another repository's move doesn't take it")
    assert.equal(await readiness.take("local-1", folder, { ...repository, branch: "another-branch" }), undefined, "nor another branch's: the cloud would refuse it")
    // The cloud ended it unused (nobody kept it ready for a while): the next round stands by with a new one.
    const first = made.at(-1)!.threadId
    ended.add(first)
    await readiness.refresh()
    const replaced = made.at(-1)!.threadId
    assert.notEqual(replaced, first, "a new cloud Thread stands by in the ended one's place")
    assert.equal(JSON.parse(readFileSync(join(root, "ready.json"), "utf8")).threads["local-1"].cloudThread, replaced)
    writeFileSync(join(folder, "a.txt"), "one, changed again\n")
    await readiness.refresh()
    const standing = made.at(-1)?.threadId
    // One not kept ready lately (the Mac slept) may have ended in the cloud: a move doesn't take it.
    const kept = JSON.parse(readFileSync(join(root, "ready.json"), "utf8"))
    const stale = readinessOf({ file: join(root, "stale.json"), git, scratch: join(root, "stale-scratch"), account: () => account, enabled: async () => true, working: () => [], leaving: () => false, plan: async () => ({ thread: "local-1", folder, repository, paths: [], harness: "codex" }), sendRecords: async () => [], newCloudThread: () => "t-stale" })
    writeFileSync(join(root, "stale.json"), JSON.stringify({ version: 1, threads: { "local-1": { ...kept.threads["local-1"], at: Date.now() - 25 * 60_000 } } }))
    assert.equal(await stale.take("local-1", folder, repository), undefined, "not taken: the move makes its own")
    assert.equal(JSON.parse(readFileSync(join(root, "stale.json"), "utf8")).threads["local-1"], undefined, "and forgotten here")
    // A cloud Thread a build before `standsByFor` made stands by unnamed: the next round, a host's first included, names
    // that same one, rather than making another in its place.
    writeFileSync(join(root, "unnamed.json"), JSON.stringify({ version: 1, threads: { "local-1": { ...kept.threads["local-1"], cloudThread: "t-unnamed", at: Date.now() } } }))
    const unnamed = readinessOf({ file: join(root, "unnamed.json"), git, scratch: join(root, "unnamed-scratch"), account: () => account, enabled: async () => true, working: () => [{ conversationId: "c-1", thread: "local-1", harness: "codex" }], leaving: () => false, plan: async () => ({ thread: "local-1", folder, repository, paths: [], harness: "codex" }), sendRecords: async () => [], newCloudThread: () => "t-minted" })
    const asked = made.length
    await unnamed.refresh()
    assert.deepEqual(made.slice(asked), [{ threadId: "t-unnamed", standby: true, standsByFor: "local-1" }], "the standby there is named, and no other made")
    assert.equal(JSON.parse(readFileSync(join(root, "unnamed.json"), "utf8")).threads["local-1"].cloudThread, "t-unnamed")
    assert.equal(await unnamed.noteProject("local-1"), undefined, "a Thread in one repository's checkout names no project")
    // A project folder's Thread: kept ready at its first repository's worktree, its Sessions in the project worktree around
    // it, which a going-away names; once its plan names none, neither does the note.
    let projectFolder: string | undefined = join(root, "worktrees", "shop", "both-sides")
    const inProject = readinessOf({ file: join(root, "project.json"), git, scratch: join(root, "project-scratch"), account: () => account, enabled: async () => true, working: () => [{ conversationId: "c-2", thread: "local-2", harness: "codex" }], leaving: () => false, plan: async () => ({ thread: "local-2", folder, repository, paths: [], harness: "codex", ...projectFolder && { project: projectFolder, projectFrom: join(root, "shop") } }), sendRecords: async () => [], newCloudThread: () => "t-project" })
    await inProject.refresh()
    assert.equal(await inProject.noteProject("local-2"), projectFolder)
    assert.equal(await inProject.noteProjectFrom("local-2"), join(root, "shop"), "and the folder of this Mac's it mirrors")
    assert.equal(await inProject.noteProject("local-9"), undefined, "nothing for a Thread not kept ready")
    projectFolder = undefined
    await inProject.refresh()
    assert.equal(await inProject.noteProject("local-2"), undefined)
    assert.equal(await inProject.noteProjectFrom("local-2"), undefined)
    assert.deepEqual(await readiness.take("local-1", folder, repository), { cloudThread: standing, checkpoint: checkpoints.at(-1) }, "the move takes the cloud Thread standing by, with the checkpoint last sent, which the cloud keeps")
    assert.equal(await readiness.take("local-1", folder, repository), undefined, "once")
    const before = made.length
    await readiness.refresh()
    assert.equal(made.length, before, "taken, it rests: nothing stands by for it again yet")
    assert.ok(JSON.parse(readFileSync(join(root, "ready.json"), "utf8")).threads["local-1"] === undefined)
    enabled = false
    const quiet = readinessOf({ file: join(root, "quiet.json"), git, scratch: join(root, "quiet-scratch"), account: () => account, enabled: async () => enabled, working: () => [{ conversationId: "c-9", thread: "local-9", harness: "codex" }], leaving: () => false, plan: async () => ({ thread: "local-9", folder, repository, paths: [], harness: "codex" }), sendRecords: async () => [], newCloudThread: () => "t-quiet" })
    await quiet.refresh()
    assert.ok(!made.some((each) => each.threadId === "t-quiet"), "with handing off on sleep off, nothing of a Thread goes to the cloud")
    // A Thread whose conversation hasn't moved since its last round is passed over: no capture, no renewal, no send.
    let revision = 1
    let rounds = 0
    const still = readinessOf({ file: join(root, "still.json"), git, scratch: join(root, "still-scratch"), account: () => account, enabled: async () => true,
      working: () => [{ conversationId: "c-7", thread: "local-7", harness: "codex" }], revision: () => revision, leaving: () => false,
      plan: async () => { rounds += 1; return { thread: "local-7", folder, repository, paths: [], harness: "codex" } }, sendRecords: async () => [], newCloudThread: () => "t-still" })
    await still.refresh()
    assert.equal(rounds, 1, "its first round brings it up")
    await still.refresh()
    await still.refresh()
    assert.equal(rounds, 1, "unmoved, it isn't brought up again")
    revision = 2
    await still.refresh()
    assert.equal(rounds, 2, "moved, it is")
    // A round reuses its Thread's last plan while its conversation and this device's worktrees stand: a plan checks
    // every worktree of this device (`assertMovePlace`), for every Thread at work, every round.
    let places = 1
    let planned = 0
    let refuse = false
    const steadyWork = { conversationId: "c-8", thread: "local-8", harness: "codex" }
    const steady = readinessOf({ file: join(root, "steady.json"), git, scratch: join(root, "steady-scratch"), account: () => account, enabled: async () => true,
      working: () => [steadyWork], revision: () => revision, places: () => places, leaving: () => false,
      plan: async () => {
        planned += 1
        if (refuse) throw new Error("A tab in this Thread works outside its worktree.")
        return { thread: "local-8", folder, repository, paths: [], harness: "codex" }
      }, sendRecords: async () => [], newCloudThread: () => "t-steady" })
    const turnEnds = () => steady.flush([steadyWork], Date.now() + 5_000)
    await steady.refresh()
    assert.equal(planned, 1, "its first round plans")
    await turnEnds()
    await turnEnds()
    assert.equal(planned, 1, "rounds with nothing moved reuse that plan")
    places = 2
    await turnEnds()
    assert.equal(planned, 2, "a worktree of this device changed: planned again")
    await turnEnds()
    assert.equal(planned, 2)
    revision = 3
    await turnEnds()
    assert.equal(planned, 3, "its conversation moved: planned again")
    refuse = true
    places = 3
    await turnEnds()
    await turnEnds()
    assert.equal(planned, 5, "a plan that refused isn't kept: each round asks again")
  }
  console.log("PASS: agents at work are handed off one move per Thread, named by the handoff; the sleep is held until the handoff answers or its deadline; Threads at work stand by in the cloud with only what changed, taken once by their move")
} finally {
  await git.close()
  rmSync(root, { recursive: true, force: true })
}
