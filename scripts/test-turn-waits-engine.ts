import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { withoutFinReports } from "@mako/host/contracts/fin-reports"
import type { PullReading } from "@mako/host/contracts/pull-waits"
import type { TurnWaitResult } from "@mako/host/contracts/thread-tools"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"

/*
 * `wait` through the agents engine (`npm run test:turn-waits`): an Apex waits on its Fin and is woken by Mako's note
 * when the Fin's result lands; a Thread waits on a time; a pull request is read by PullWatch until its outcome; waits
 * that could never end are refused; Stop and archive end the wait; and an armed wait survives a restart. GitHub is a
 * stub and time is moved by hand.
 */

const URL = "https://git.example.com/acme/app/pull/371"

function armed(result: TurnWaitResult): Extract<TurnWaitResult, { outcome: "armed" }> {
  assert.ok("outcome" in result && result.outcome === "armed", JSON.stringify(result))
  return result
}

const root = mkdtempSync(join(tmpdir(), "mako-turn-waits-"))
try {
  let offset = 0
  const now = () => Date.now() + offset
  let pull: PullReading | null = { state: "open", url: URL, author: "fin-bot", checks: [{ name: "lint", state: "running" }], reviews: [] }
  const apexTexts: string[] = []
  const fins = new Map<string, string>()
  let release: (() => void) | undefined
  const held = new Promise<void>((resolve) => { release = resolve })
  let releaseSlow: (() => void) | undefined
  const slowHeld = new Promise<void>((resolve) => { releaseSlow = resolve })
  let readGate: Promise<void> | undefined
  // An app check as the environment tools would hear it: running or not, and its end said when the test says so.
  let checkRunning = false
  const checkEnds: Array<(words: string) => void> = []
  const askEnds: Array<(words: string) => void> = []
  let askWaiting = false
  const script: Script = async (turn) => {
    const name = fins.get(turn.conversation)
    if (!name) {
      apexTexts.push(turn.text)
      return "ok"
    }
    if (name === "slow" && turn.text.includes("You're fin:")) {
      await slowHeld
      return "Stopped before it finished."
    }
    if (name === "docs" && turn.text.includes("You're fin:")) {
      await held
      return "Wrote the docs page; nothing left open."
    }
    return "ok"
  }
  const world = new AgentsWorld({ root, script, now, watchDeviceAsk: async (_conversation, device, ask, onEnd) => {
    if (!askWaiting || device !== "studio" || ask !== "ask-1") return false
    askEnds.push(onEnd)
    return true
  }, watchCheck: async (_conversation, _tier, onEnd, _signal, item) => {
    item.startedAt ??= now()
    if (!checkRunning) return false
    checkEnds.push(onEnd)
    return true
  }, readPull: async (target) => {
    if (target.number === 372) {
      await readGate
      return { state: "open", url: "https://git.example.com/acme/app/pull/372", author: "fin-bot", checks: [], reviews: [] }
    }
    return target.number === 371 ? pull : null
  } })
  const apex = await world.apex("claude", "full")
  const started = await world.agents.start(apex.caller, { brief: { objective: "Write the docs page" }, harness: "codex", name: "docs", clientKey: "docs", cwd: world.root })
  assert.ok(!("refused" in started) && started.conversation)
  fins.set(started.conversation!, "docs")
  // The Fin's turn is held open on purpose: let it start, without waiting for it to end.
  await new Promise((resolve) => setTimeout(resolve, 300))

  // Refusals: a Fin that doesn't exist, a time and both, nothing to wait on.
  const unknown = await world.agents.turnWait(apex.caller, { description: "Waiting for nobody", on: [{ fin: "ghost" }], clientKey: "ghost" })
  assert.ok("refused" in unknown && unknown.refused === "unknown-fin")
  const nothing = await world.agents.turnWait(apex.caller, { description: "Waiting", clientKey: "nothing" })
  assert.ok("refused" in nothing && nothing.refused === "never")
  const badTime = await world.agents.turnWait(apex.caller, { description: "Waiting", at: "tomorrow at nine", clientKey: "bad" })
  assert.ok("refused" in badTime && badTime.refused === "invalid")

  // An Apex waits on its Fin: the Fin's result meets the wait and Mako's note wakes the Apex, once.
  const onFin = armed(await world.agents.turnWait(apex.caller, { description: "Waiting for the docs Fin", on: [{ fin: "docs" }], clientKey: "docs" }))
  assert.deepEqual(onFin.waitsOn, ["fin:docs"])
  const listed = await world.agents.turnWait(apex.caller, { action: "list", clientKey: "list" })
  assert.ok("outcome" in listed && listed.outcome === "listed" && listed.wait?.description === "Waiting for the docs Fin")
  release!()
  await world.settle(400)
  const note = apexTexts.find((text) => text.startsWith("Mako: the wait \"Waiting for the docs Fin\" is over."))
  assert.ok(note, `the Apex hears the note: ${JSON.stringify(apexTexts)}`)
  assert.match(note!, /- fin:docs: done: Wrote the docs page; nothing left open\./)
  // The request keeps the folded digest's cards, which its harness isn't sent (`withoutFinReports`).
  const request = world.live.held(apex.conversation)?.requests.find((each) => withoutFinReports(each.text) === note)
  assert.deepEqual(request?.actor, { kind: "service", name: "turn-wait" }, "Mako's words, never the person's")
  await world.agents.turnWaits.settled()
  assert.equal(world.store.undeliveredTurnWaits().length, 0)

  // A Fin that has finished has no result coming: waiting on it is refused.
  const finished = await world.agents.turnWait(apex.caller, { description: "Waiting for docs again", on: [{ fin: "docs" }], clientKey: "again" })
  assert.ok("refused" in finished && finished.refused === "never", JSON.stringify(finished))
  assert.match(finished.why, /^docs isn't at work, so no result is coming: read its report with agents_read/)
  // Beside other things, it's left out and the wait goes on for them: the refusal log's most common wait refusal.
  const withDeadline = await world.agents.turnWait(apex.caller, { description: "Waiting for docs for a minute", on: [{ fin: "docs" }], seconds: 60, clientKey: "deadline" })
  assert.ok("refused" in withDeadline && withDeadline.refused === "never", "a deadline alone is no wait on the Fin")
  const withPull = armed(await world.agents.turnWait(apex.caller, { description: "Waiting for #371 and docs", on: [{ fin: "docs" }, { pull: "acme/app#371", until: "checks" }], clientKey: "with-pull" }))
  assert.ok(withPull.waitsOn.some((what) => what.includes("371")) && !withPull.waitsOn.includes("fin:docs"), JSON.stringify(withPull))
  assert.deepEqual(withPull.notWaitedOn, ["docs isn't at work, so no result is coming: read its report with agents_read, or send work with agents_send."])
  await world.agents.turnWait(apex.caller, { action: "cancel", clientKey: "cancel-with-pull" })

  // A wait without a clientKey arms as its own wait: the key only makes a retried call the same one.
  const keyless = armed(await world.agents.turnWait(apex.caller, { description: "Waiting without a key", seconds: 30 }))
  assert.ok(keyless.wait)
  await world.agents.turnWait(apex.caller, { action: "cancel" })

  // Retrying a cancelled wait must not promise another wake or replace a later wait.
  const cancelledInput = { description: "Cancelled timer", seconds: 30, clientKey: "cancelled-timer" }
  const cancelledTimer = armed(await world.agents.turnWait(apex.caller, cancelledInput))
  await world.agents.turnWait(apex.caller, { action: "cancel" })

  // A time: the Thread is woken when it comes.
  armed(await world.agents.turnWait(apex.caller, { description: "Checking the deploy in a minute", seconds: 60, clientKey: "minute" }))
  const retry = await world.agents.turnWait(apex.caller, cancelledInput)
  assert.deepEqual(retry, { outcome: "cancelled", wait: cancelledTimer.wait })
  assert.equal(world.store.armedTurnWaitOf(apex.conversation)?.description, "Checking the deploy in a minute")
  offset += 61_000
  world.agents.turnWaits.check()
  await world.settle(300)
  assert.ok(apexTexts.some((text) => text.startsWith("Mako: the time you waited for has come: \"Checking the deploy in a minute\"")), JSON.stringify(apexTexts.slice(-2)))

  const elapsed = await world.agents.turnWait(apex.caller, { description: "Checking the deploy in a minute", seconds: 60, clientKey: "minute" })
  assert.ok("outcome" in elapsed && elapsed.outcome === "already-done", JSON.stringify(elapsed))
  assert.match(elapsed.next, /continue/i)
  assert.equal(world.store.armedTurnWaitOf(apex.conversation), undefined)

  // A pull request: merged already is never for checks, done already for a merge; open is read until its outcome.
  pull = { ...pull!, state: "merged" }
  const mergedChecks = await world.agents.turnWait(apex.caller, { description: "Waiting for CI on #371", on: [{ pull: "acme/app#371", until: "checks" }], clientKey: "merged-checks" })
  assert.ok("refused" in mergedChecks && mergedChecks.refused === "never")
  const mergedMerge = await world.agents.turnWait(apex.caller, { description: "Waiting for #371 to merge", on: [{ pull: "acme/app#371", until: "merge" }], clientKey: "merged-merge" })
  assert.ok("outcome" in mergedMerge && mergedMerge.outcome === "already-done")
  pull = { state: "open", url: URL, author: "fin-bot", checks: [{ name: "lint", state: "running" }], reviews: [] }
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting for CI on #371", on: [{ pull: URL, until: "checks" }], seconds: 3600, clientKey: "ci" }))
  assert.ok(world.agents.pulls.keys().some((key) => key.includes("371")), `PullWatch reads it: ${world.agents.pulls.keys().join()}`)
  await world.agents.pulls.tick()
  assert.ok(!apexTexts.some((text) => text.includes("CI on #371\" is over")), "running checks wake no one")

  // An armed wait survives a restart, and is met after it.
  await world.restart()
  assert.equal(world.store.armedTurnWaitOf(apex.conversation)?.description, "Waiting for CI on #371")
  pull = { ...pull, checks: [{ name: "lint", state: "passed", at: now() - 1000 }] }
  offset += 8 * 60_000
  await world.agents.pulls.tick()
  await world.settle(300)
  const ci = apexTexts.find((text) => text.startsWith("Mako: the wait \"Waiting for CI on #371\" is over."))
  assert.ok(ci, JSON.stringify(apexTexts.slice(-2)))
  assert.equal(ci, `Mako: the wait "Waiting for CI on #371" is over.\n- acme/app#371 checks: checks settled: 1 passed. ${URL}`)
  assert.equal(apexTexts.filter((text) => text === ci).length, 1, "once")

  // A check that fails while others still run wakes the wait at once, naming them, and Mako waits on for the rest of
  // that run: GitHub reruns a failed job only once the whole run has finished.
  const failedHead = "1".repeat(40)
  const pushedHead = "2".repeat(40)
  const failing = (head: string, rest: PullReading["checks"]): PullReading => ({ state: "open", url: URL, head, author: "fin-bot", checks: [{ name: "lint", state: "failed", at: now() - 1000 }, ...rest], reviews: [] })
  const tick = async () => {
    offset += 8 * 60_000
    await world.agents.pulls.tick()
    await world.settle(300)
  }
  const over = (description: string) => apexTexts.filter((text) => text.startsWith(`Mako: the wait "${description}" is over.`))
  pull = failing(failedHead, [{ name: "e2e", state: "running" }, { name: "unit", state: "running" }])
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting for CI on #371's fix", on: [{ pull: "acme/app#371", until: "checks" }], clientKey: "mid-run" }))
  await tick()
  assert.deepEqual(over("Waiting for CI on #371's fix"), [`Mako: the wait "Waiting for CI on #371's fix" is over.\n- acme/app#371 checks: check failed: lint, 2 still running (e2e, unit); observed head ${failedHead}. ${URL} Mako wakes you again once they finish; a wait of your own replaces that.`], "the failure wakes at once, saying what still runs")
  const rest = world.store.armedTurnWaitOf(apex.conversation)
  assert.equal(rest?.description, "Waiting for the rest of acme/app#371's checks")
  assert.equal(rest?.failedOn, failedHead, "it waits on the head that failed")
  assert.deepEqual(rest?.items, [{ kind: "pull", pull: "acme/app#371", until: "checks" }])
  await tick()
  assert.deepEqual(over("Waiting for the rest of acme/app#371's checks"), [], "the failure heard already doesn't wake it again")
  // The agent's own wait on the same checks replaces it, and keeps its head: agents re-armed this wait and the same
  // failure woke them at once.
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting for #371's run to finish", on: [{ pull: "acme/app#371", until: "checks" }], clientKey: "re-armed" }))
  assert.equal(world.store.turnWait(rest!.id)?.cancelled?.by, "replaced")
  assert.equal(world.store.armedTurnWaitOf(apex.conversation)?.failedOn, failedHead)
  pull = failing(failedHead, [{ name: "e2e", state: "failed", at: now() - 500 }, { name: "unit", state: "running" }])
  await tick()
  assert.deepEqual(over("Waiting for #371's run to finish"), [], "nor does a second failure on that head while the run goes on")
  pull = failing(failedHead, [{ name: "e2e", state: "failed", at: now() - 500 }, { name: "unit", state: "passed", at: now() - 100 }])
  await tick()
  assert.deepEqual(over("Waiting for #371's run to finish"), [`Mako: the wait "Waiting for #371's run to finish" is over.\n- acme/app#371 checks: checks settled: 2 failed (lint, e2e); observed head ${failedHead}. ${URL}`], "once the run is over it wakes, when a failed job can be rerun")
  assert.equal(world.store.armedTurnWaitOf(apex.conversation), undefined, "a settled run leaves nothing armed")
  // A push starts over: a failure on the new head wakes at once, even while Mako waits on the old one's run.
  pull = failing(failedHead, [{ name: "e2e", state: "running" }])
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting for CI on #371 once more", on: [{ pull: "acme/app#371", until: "checks" }], clientKey: "once-more" }))
  await tick()
  assert.equal(over("Waiting for CI on #371 once more").length, 1)
  pull = failing(pushedHead, [{ name: "e2e", state: "running" }])
  await tick()
  assert.equal(over("Waiting for the rest of acme/app#371's checks").length, 1, "the pushedHead head's failure wakes the follow-up")
  assert.match(over("Waiting for the rest of acme/app#371's checks")[0]!, new RegExp(`check failed: lint, 1 still running \\(e2e\\); observed head ${pushedHead}`))
  assert.equal(world.store.armedTurnWaitOf(apex.conversation)?.failedOn, pushedHead, "and Mako waits on for that head's run")
  armed(await world.agents.turnWait(apex.caller, { description: "Checking the deploy instead", seconds: 60, clientKey: "instead" }))
  assert.equal(world.store.armedTurnWaitOf(apex.conversation)?.failedOn, undefined, "a wait on something else doesn't keep it")
  world.agents.turnWaits.cancel(world.store.armedTurnWaitOf(apex.conversation)!.id, "agent")

  // #2258 on 2026-12-11, replayed: queued, a wait armed for its merge, then the queue took it out because its merge
  // group's checks failed. The wait wakes with GitHub's reason, the failed check and its run, and nothing stays armed;
  // a wait armed for its merge afterwards is answered at once, since nothing would ever end it.
  const run = "https://git.example.com/acme/app/actions/runs/48737204237"
  const queueHead = "3".repeat(40)
  pull = { state: "open", url: URL, head: queueHead, author: "fin-bot", checks: [{ name: "pr-gate", state: "passed", at: now() - 60_000 }], reviews: [], mergeQueue: { queued: true } }
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting for #371 to land", on: [{ pull: "acme/app#371", until: "merge" }], clientKey: "land" }))
  await tick()
  assert.deepEqual(over("Waiting for #371 to land"), [], "queued: nothing to say")
  pull = { ...pull, mergeQueue: { queued: false, removed: { at: now(), reason: "failed_checks", failed: ["Lint and typecheck"], run } } }
  await tick()
  assert.deepEqual(over("Waiting for #371 to land"), [`Mako: the wait "Waiting for #371 to land" is over.\n- acme/app#371 merge: left the merge queue without merging: failed checks (Lint and typecheck); run ${run}; observed head ${queueHead}. ${URL}`], "the queue's removal wakes the wait, with its reason and run")
  assert.equal(world.store.armedTurnWaitOf(apex.conversation), undefined, "nothing stays armed on a pull request that won't merge by itself")
  offset += 60 * 60_000
  const afterwards = await world.agents.turnWait(apex.caller, { description: "Waiting for #371 to land again", on: [{ pull: "acme/app#371", until: "merge" }], clientKey: "land-again" })
  assert.ok("outcome" in afterwards && afterwards.outcome === "already-done", JSON.stringify(afterwards))
  assert.deepEqual(afterwards.met, [`left the merge queue without merging: failed checks (Lint and typecheck); run ${run}. ${URL}`], "answered at once, never armed")
  assert.equal(world.store.armedTurnWaitOf(apex.conversation), undefined)
  pull = { ...pull, mergeQueue: { queued: true } }
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting for #371 to land, queued again", on: [{ pull: "acme/app#371", until: "merge" }], clientKey: "land-requeued" }))
  pull = { ...pull, state: "merged" }
  await tick()
  assert.deepEqual(over("Waiting for #371 to land, queued again"), [`Mako: the wait "Waiting for #371 to land, queued again" is over.\n- acme/app#371 merge: merged; observed head ${queueHead}. ${URL}`], "queued again, it waits for the merge")

  // #2261 on 2026-12-11, replayed: a wait for checks armed while they run wakes when they finish, green or red.
  const checksHead = "4".repeat(40)
  pull = { state: "open", url: URL, head: checksHead, author: "fin-bot", checks: [{ name: "pr-gate", state: "running" }, { name: "Lint and typecheck", state: "running" }], reviews: [] }
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting for checks on #371", on: [{ pull: "acme/app#371", until: "checks" }], clientKey: "green" }))
  await tick()
  assert.deepEqual(over("Waiting for checks on #371"), [], "running: nothing to say")
  pull = { ...pull, checks: [{ name: "pr-gate", state: "passed", at: now() }, { name: "Lint and typecheck", state: "passed", at: now() }] }
  await tick()
  assert.deepEqual(over("Waiting for checks on #371"), [`Mako: the wait "Waiting for checks on #371" is over.\n- acme/app#371 checks: checks settled: all 2 passed; observed head ${checksHead}. ${URL}`], "green wakes it")
  pull = { ...pull, head: queueHead, checks: [{ name: "pr-gate", state: "running" }] }
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting for checks on #371 after a push", on: [{ pull: "acme/app#371", until: "checks" }], clientKey: "red" }))
  await tick()
  pull = { ...pull, checks: [{ name: "pr-gate", state: "failed", at: now() }] }
  await tick()
  assert.deepEqual(over("Waiting for checks on #371 after a push"), [`Mako: the wait "Waiting for checks on #371 after a push" is over.\n- acme/app#371 checks: checks settled: 1 failed (pr-gate); observed head ${queueHead}. ${URL}`], "red wakes it")
  assert.equal(world.store.armedTurnWaitOf(apex.conversation), undefined)

  // The host wakes from a sleep the timer slept through: the wait fires once, saying it's late.
  armed(await world.agents.turnWait(apex.caller, { description: "Checking in after lunch", seconds: 60, clientKey: "lunch" }))
  offset += 2 * 3600_000
  world.agents.woke()
  world.agents.woke()
  await world.settle(300)
  const late = apexTexts.filter((text) => text.startsWith("Mako: the time you waited for has come: \"Checking in after lunch\""))
  assert.equal(late.length, 1, "once")
  assert.match(late[0]!, /this host was asleep or off until .*, so this comes late\.$/)

  // A Fin that ends while the pull request read is pending: its check comes after the read, so it's left out and said.
  const slow = await world.agents.start(apex.caller, { brief: { objective: "Something slow" }, harness: "codex", name: "slow", clientKey: "slow", cwd: world.root })
  assert.ok(!("refused" in slow) && slow.conversation)
  fins.set(slow.conversation!, "slow")
  await new Promise((resolve) => setTimeout(resolve, 300))
  let openRead: (() => void) | undefined
  readGate = new Promise<void>((resolve) => { openRead = resolve })
  const racing = world.agents.turnWait(apex.caller, { description: "Waiting for #372 and slow", on: [{ fin: "slow" }, { pull: "acme/app#372", until: "checks" }], returnWhen: "all", clientKey: "race" })
  await new Promise((resolve) => setTimeout(resolve, 50))
  const stopped = await world.agents.stop(apex.caller, { child: "slow" })
  assert.ok(!("refused" in stopped))
  openRead!()
  const raced = await racing
  assert.ok("outcome" in raced && raced.outcome === "armed" && raced.notWaitedOn?.[0]?.startsWith("slow isn't at work"), `a Fin that ended during the read is left out: ${JSON.stringify(raced)}`)
  assert.deepEqual(world.store.armedTurnWaitOf(apex.conversation)?.items.map((item) => item.kind), ["pull"], "only what can still end is armed")
  await world.agents.turnWait(apex.caller, { action: "cancel", clientKey: "cancel-race" })
  releaseSlow!()
  readGate = undefined

  // The person's answer on a device: no such ask waiting is never; one waiting is heard once answered, and a restart
  // reads it again.
  const noAsk = await world.agents.turnWait(apex.caller, { description: "Waiting for the person on studio", on: [{ device: "studio", ask: "ask-1" }], clientKey: "no-ask" })
  assert.ok("refused" in noAsk && noAsk.refused === "never" && /Verify the outcome/.test(noAsk.why), JSON.stringify(noAsk))
  askWaiting = true
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting for the person on studio", on: [{ device: "studio", ask: "ask-1" }], clientKey: "ask" }))
  await world.restart()
  assert.equal(askEnds.length, 2, "a restarted host reads the armed wait's ask again")
  askEnds.at(-1)!("the person on studio allowed it: make the same call again")
  await world.settle(300)
  assert.ok(apexTexts.includes("Mako: the wait \"Waiting for the person on studio\" is over.\n- the person's answer on studio: the person on studio allowed it: make the same call again"), apexTexts.at(-1))
  askWaiting = false

  // An app check: none running is never; one running is heard as it ends, and a restart watches it again.
  const noCheck = await world.agents.turnWait(apex.caller, { description: "Waiting for the quick check", on: [{ check: "quick" }], clientKey: "no-check" })
  assert.ok("refused" in noCheck && noCheck.refused === "never" && noCheck.why.includes('app_check {"tier":"quick"}'), JSON.stringify(noCheck))
  checkRunning = true
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting for the quick check", on: [{ check: "quick" }], clientKey: "check" }))
  assert.equal(checkEnds.length, 1)
  await world.restart()
  assert.equal(checkEnds.length, 2, "a restarted host watches the armed wait's check again")
  checkEnds.at(-1)!("the quick check passed")
  await world.settle(300)
  const checked = apexTexts.find((text) => text.startsWith("Mako: the wait \"Waiting for the quick check\" is over."))
  assert.equal(checked, "Mako: the wait \"Waiting for the quick check\" is over.\n- the quick check: the quick check passed")
  checkRunning = false
  // One whose check ended while the host was stopped is met at the start, saying so.
  checkRunning = true
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting for the full check", on: [{ check: "full" }], clientKey: "full" }))
  checkRunning = false
  await world.restart()
  await world.settle(300)
  assert.ok(apexTexts.some((text) => text.includes("- the full check: the full check ended while Mako was stopped")), JSON.stringify(apexTexts.slice(-1)))

  // A move ends the wait, and its note says to arm it again there; asked again, the handover says the same.
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting overnight", seconds: 36_000, clientKey: "move" }))
  const since = now()
  const first = world.agents.waitsDeparting(apex.conversation, since)
  assert.deepEqual(first, ["Mako: your wait \"Waiting overnight\" ended when this Thread moved here. If you still need it, call wait again."])
  assert.equal(world.store.armedTurnWaitOf(apex.conversation), undefined)
  assert.deepEqual(world.agents.waitsDeparting(apex.conversation, since), first, "a handover asked again tells the same")
  // The move refused after its hand-over: the Thread stayed, so the wait is armed again here, and fires as it would have.
  world.agents.waitsStayed(apex.conversation, since)
  assert.equal(world.store.armedTurnWaitOf(apex.conversation)?.description, "Waiting overnight", "armed again")
  world.agents.waitsStayed(apex.conversation, since)
  assert.equal(world.store.turnWaitsOf(apex.conversation).filter((wait) => wait.state === "armed").length, 1, "once")
  // A check it waited on is watched again; one that ended meanwhile meets the wait, saying so.
  checkRunning = true
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting for the moved check", on: [{ check: "quick" }], clientKey: "move-check" }))
  const checkSince = now()
  world.agents.waitsDeparting(apex.conversation, checkSince)
  const watched = checkEnds.length
  world.agents.waitsStayed(apex.conversation, checkSince)
  await world.settle(50)
  assert.equal(checkEnds.length, watched + 1, "its check is watched again")
  world.agents.waitsDeparting(apex.conversation, checkSince)
  checkRunning = false
  world.agents.waitsStayed(apex.conversation, checkSince)
  await world.settle(300)
  assert.ok(apexTexts.some((text) => text.includes("- the quick check: the quick check ended while this Thread was moving")), JSON.stringify(apexTexts.slice(-1)))

  // The person's waiting line: the conversation's snapshot carries the armed wait, each item ticked off as it's met, and
  // its batch says so at once; Stop waiting ends the wait it names, waking no one, and the line clears by itself.
  checkRunning = true
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting for both checks", on: [{ check: "quick" }, { check: "full" }], returnWhen: "all", seconds: 3600, clientKey: "line" }))
  const lineWait = world.store.armedTurnWaitOf(apex.conversation)!
  const lineOf = () => world.live.snapshot(apex.conversation)?.turnWait
  assert.deepEqual(lineOf(), { wait: lineWait.id, description: "Waiting for both checks", items: [{ words: "the quick check", met: false }, { words: "the full check", met: false }], returnWhen: "all", endsBy: lineWait.endsBy })
  const batches = () => world.events.flatMap((event) => event.type === "live-batch" && event.batch.id === apex.conversation && event.batch.turnWait !== undefined ? [event.batch.turnWait] : [])
  const sent = batches().length
  checkEnds.at(-2)!("the quick check passed")
  await world.settle(50)
  assert.deepEqual(lineOf()?.items, [{ words: "the quick check", met: true }, { words: "the full check", met: false }], "ticked off as it's met")
  assert.deepEqual(batches().at(-1), lineOf(), "and a batch says so")
  assert.ok(batches().length > sent)
  const texts = apexTexts.length
  assert.equal(world.agents.stopWaiting(apex.conversation, "an-older-wait"), false, "a wait it doesn't name is left as it is")
  assert.ok(lineOf(), "still waiting")
  assert.equal(world.agents.stopWaiting(apex.conversation, lineWait.id), true)
  await world.settle(100)
  assert.equal(lineOf(), undefined, "the line clears by itself")
  assert.equal(batches().at(-1), null, "its batch says it ended")
  assert.equal(world.store.turnWaitsOf(apex.conversation).find((wait) => wait.id === lineWait.id)?.cancelled?.by, "person")
  assert.equal(apexTexts.length, texts, "waking no one")
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting an hour more", seconds: 3600, clientKey: "line-newer" }))
  assert.equal(world.agents.stopWaiting(apex.conversation, lineWait.id), true, "a repeat says it ended")
  assert.equal(lineOf()?.description, "Waiting an hour more", "and leaves a newer wait armed")
  checkRunning = false

  // Stop and archive end the wait without waking anyone.
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting an hour", seconds: 3600, clientKey: "stop" }))
  world.agents.threadStopped(apex.conversation, "stop")
  assert.equal(world.store.armedTurnWaitOf(apex.conversation), undefined)
  armed(await world.agents.turnWait(apex.caller, { description: "Waiting an hour", seconds: 3600, clientKey: "archive" }))
  await world.agents.archived(apex.conversation)
  assert.equal(world.store.armedTurnWaitOf(apex.conversation), undefined)
  offset += 2 * 3600_000
  world.agents.turnWaits.check()
  await world.settle(300)
  assert.ok(!apexTexts.some((text) => text.includes("\"Waiting an hour\"")), "a cancelled wait never fires")
  process.stdout.write("ok wait through the engine: a Fin, a time, a pull request, refusals, Stop, archive and a restart\n")
  await world.close()

  // Some drivers address a session and await its ownership before they actually send Stop.
  // The old turn ends during that wait. A new prompt must not reach the same driver yet.
  const firstTurn = Promise.withResolvers<void>()
  const secondTurn = Promise.withResolvers<void>()
  const interrupt = Promise.withResolvers<void>()
  const ack = Promise.withResolvers<void>()
  let stops = 0
  const race = new AgentsWorld({
    root: join(root, "stop-race"),
    script: async turn => {
      if (turn.text.endsWith("First turn")) firstTurn.resolve()
      else if (turn.text.endsWith("Second turn")) secondTurn.resolve()
      else return "ok"
      await turn.world.hold(turn.conversation)
      return "Done."
    },
    cancelling: async () => {
      stops++
      interrupt.resolve()
      await ack.promise
    },
  })
  try {
    const { conversation, caller } = await race.apex("claude", "full")
    const first = race.say(conversation, "First turn")
    await firstTurn.promise
    const arm = async (description: string) => armed(await race.agents.turnWait(caller, { description, seconds: 3600, clientKey: description }))
    await arm("first")
    const stop = () => race.live.cancelCurrent(conversation, first, id => race.agents.threadStopped(id, "stop"))
    const one = stop()
    await interrupt.promise
    assert.equal(race.store.armedTurnWaitOf(conversation), undefined)
    await arm("replacement")
    const duplicate = stop()
    race.release(conversation)
    await race.settle(100)
    const second = race.say(conversation, "Second turn")
    assert.equal(race.live.snapshot(conversation)?.requests.find(request => request.id === second)?.status, "queued")
    assert.equal(race.store.armedTurnWaitOf(conversation)?.description, "replacement")
    ack.resolve()
    assert.deepEqual(await Promise.all([one, duplicate]), [true, true])
    await secondTurn.promise
    assert.equal(await stop(), false)
    assert.equal(stops, 1)
    assert.equal(race.live.activeRequest(conversation), second)
    assert.equal(race.store.armedTurnWaitOf(conversation)?.description, "replacement")
    console.log("Stop targets one request across an asynchronous driver, duplicates and a newer wait")
  } finally {
    ack.resolve()
    await race.close()
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
