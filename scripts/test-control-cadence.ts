// How often Mako's note goes, through LiveConversations with an injected
// driver: its standing lines whole on a transcript's first prompt, then only
// what changed, nothing when nothing did, also in a new process resuming the
// same native session; whole again after a compaction or a rewind, in a new
// native session, another binding or folder; notices once each.
import assert from "node:assert/strict"
import { mock } from "node:test"
import { setImmediate as turn } from "node:timers/promises"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import { InstructionTiming } from "@mako/host/conversations/send-timing"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { makoNote } from "@mako/host/conversations/mako-note"
import { agentWords, FROM_AGENTS, YOUR_FINS } from "@mako/host/contracts/children"
import { noteLineMark } from "@mako/host/base/control-launch"
import { CHANGED_LINE, heardBy, noteHeard, REPLACED_LINE, standingLines } from "@mako/host/conversations/control-cadence"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { CONTEXT_COMPACTED } from "@mako/host/contracts/native-activity"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const FIXTURE = "Injected driver fixture"
const CONTROL = "Browser and computer use: fixture."
const ENVIRONMENT = "This Thread's own values: ports 21150-21159."
const MEDIA = "To show the person media you made, embed it."

const waitFor = async (predicate: () => boolean, message: string) => {
  const timeout = Date.now() + 3_000
  while (!predicate()) {
    if (Date.now() >= timeout) throw new Error(message)
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
  }
}

const noted = (lines: string[], text: string) => `<mako-local-control>\n${lines.join("\n")}\n</mako-local-control>\n\n${text}`

/** The fixture's standing lines, which a test changes between prompts. */
interface Standing {
  control: string
  environment: string
  media?: string
}

/** `idleMs`: the process hibernates once idle that long, and the next message resumes its session in a new one. */
function cadenceHost(options: { idleMs?: number; slot?(): ReadonlyMap<string, string>; beforeInstructions?(): Promise<void> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "mako-control-cadence-"))
  const id = randomUUID()
  const sent: string[] = []
  const standing: Standing = { control: CONTROL, environment: ENVIRONMENT, media: MEDIA }
  const notices: string[] = []
  const native = { id }
  let starts = 0
  let refuse = false
  let interrupt = false
  let rewind = false
  let account = "first"
  let owner: LiveConversations
  const state = (status: LiveSessionState["status"], connection: LiveSessionState["connection"] = "connected"): LiveSessionState => ({
    executionContext: {
      transport: FIXTURE, runtime: { kind: "unavailable", reason: FIXTURE }, store: { kind: "unavailable", reason: FIXTURE },
      account: { kind: "configured", name: account, managed: false }, identity: { kind: "pending" },
    },
    id, nativeId: native.id, nativePath: join(root, "native-session", native.id), harness: "test-provider", cwd: root, status, connection, modes: [], currentMode: null, configOptions: [],
  })
  const driver: ProviderLiveDriver = {
    ...noCapabilities,
    approvalEvidence: { kind: "submission-only", reason: FIXTURE },
    launchEnvironment: { kind: "unavailable", reason: FIXTURE },
    nativeIdentity: { kind: "unavailable", reason: FIXTURE },
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    planning: { via: "setting", option: "plan", proposal: FIXTURE, feedback: { kind: "next-message", reason: FIXTURE } },
    backgroundStop: { kind: "ends-with-turn", evidence: FIXTURE },
    turnRecovery: { kind: "manual", reason: FIXTURE },
    resume: fixtureResume(),
    provider: "test-provider",
    available: () => true,
    start: async () => {
      starts += 1
      return state("ready")
    },
    prompt: async (_id, text, _attachments, _settings, dispatch) => {
      if (refuse) {
        refuse = false
        throw new Error("The harness refused the message")
      }
      dispatch.report({ kind: "submitted", source: "transport-call" })
      sent.push(text)
      owner.observe({ type: "live-session", session: state("running") })
      if (rewind) {
        rewind = false
        owner.observe({ type: "live-rewound", id, run: "previous" })
      }
      if (!interrupt) owner.observe({ type: "live-update", id, update: { kind: "text", text: "Done." } })
      interrupt = false
      // The turn ends after the send returns, as a harness's does, so an idle process can hibernate.
      setTimeout(() => owner.observe({ type: "live-session", session: state("ready") }), 0)
    },
    permission: async () => {},
    cancel: async () => {},
    close: () => {},
    setMode: async () => {},
  }
  const note = makoNote({
    cloudMachine: false, launchedWith: () => undefined, controlLine: () => undefined, ownSlot: () => true,
    notices: async () => { await options.beforeInstructions?.(); return notices.splice(0) },
  })
  owner = new LiveConversations({
    appPath: root,
    root: join(root, "journals"),
    driver: () => driver,
    history: async () => null,
    emit: () => {},
    controlInstructions: async (_binding, _conversation, thread, timing) => ({ ...await note("fixture-binding", id, thread, timing), standing: { ...standing } }),
    slotHeld: () => options.slot?.(),
    ...options.idleMs !== undefined && {
      providerIdleMs: options.idleMs,
      resumeVerdict: async () => ({ kind: "resumable" as const, record: "same" as const }),
    },
  })
  const settled = () => (owner.snapshot(id)?.requests ?? []).every((request) => request.status === "completed" || request.status === "failed")
  return {
    id,
    owner,
    standing,
    notices,
    native,
    sent: () => [...sent],
    starts: () => starts,
    interrupt: () => { interrupt = true },
    rewindBeforeAnswer: () => { rewind = true },
    switchAccount: () => {
      account = "second"
      owner.observe({ type: "live-session", session: state("ready") })
    },
    hibernated: () => owner.snapshot(id)?.session.connection === "hibernated",
    start: () => owner.start("test-provider", root, { conversationId: id }),
    /** The text the harness got for `text`. */
    send: async (text: string) => {
      const before = sent.length
      owner.submit(id, randomUUID(), text)
      await waitFor(() => sent.length === before + 1 && settled(), `"${text}" never went`)
      return sent.at(-1)!
    },
    /** A send the harness refuses; the person's next message retries. */
    refused: async (text: string) => {
      refuse = true
      owner.submit(id, randomUUID(), text)
      await waitFor(() => owner.snapshot(id)?.session.status === "failed", `"${text}" was never refused`)
    },
    observe: (event: Parameters<LiveConversations["observe"]>[0]) => owner.observe(event),
    cleanup: async () => {
      await owner.stop()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

function theRule() {
  const at = { bindingId: "binding", generation: 1, nativeId: "native-1" }
  const first = standingLines(undefined, at, { control: CONTROL, environment: ENVIRONMENT, absent: undefined })
  assert.deepEqual(first.lines, [CONTROL, ENVIRONMENT], "a transcript that holds nothing hears every line that applies")
  assert.deepEqual(standingLines(first.said, at, { control: CONTROL, environment: ENVIRONMENT }).lines, [], "nothing changed, nothing said")
  assert.deepEqual(standingLines(first.said, at, { control: CONTROL, environment: "Moved." }).lines, [CHANGED_LINE, "Moved."], "a changed line goes alone")
  assert.deepEqual(standingLines(first.said, at, { control: CONTROL, environment: ENVIRONMENT, media: MEDIA }).lines, [CHANGED_LINE, MEDIA], "a new line goes alone")
  const base = { control: CONTROL, environment: ENVIRONMENT, policy: "Retain every rule." }
  const listed = standingLines(undefined, at, { ...base, skills: "Extra skills" })
  assert.deepEqual(listed.lines, [base.policy, "Extra skills", CONTROL, ENVIRONMENT])
  const cleared = standingLines(listed.said, at, { ...base, control: "New socket" })
  assert.deepEqual(cleared.lines.slice(0, 2), [CHANGED_LINE, "New socket"])
  assert.match(cleared.lines[2]!, /earlier list of additional skills no longer applies/)
  assert.equal(cleared.lines.length, 3)
  assert.deepEqual(standingLines(cleared.said, at, { ...base, control: "New socket" }).lines, [])
  assert.deepEqual(standingLines(cleared.said, at, { ...base, control: "New socket", skills: "Extra skills" }).lines, [CHANGED_LINE, "Extra skills"])
  assert.deepEqual(standingLines(listed.said, at, { control: CONTROL }).lines, [REPLACED_LINE, CONTROL])
  assert.deepEqual(standingLines(first.said, at, { control: CONTROL }).lines, [REPLACED_LINE, CONTROL], "a line gone sends the rest whole, replacing what was said")

  // Which record a prompt reads (`heardBy`): the process's own, else the journal's for the same native session.
  const target = { ...at, nativeId: "native-1", cwd: "/work" }
  const kept = noteHeard(first.said, "native-1", "/work")
  assert.equal(heardBy(first.said, kept, { ...target, scope: "versioned" }), undefined, "an unversioned receipt cannot silence a new note")
  assert.deepEqual(standingLines(undefined, at, { control: CONTROL }, first.said.lines).lines, [REPLACED_LINE, CONTROL], "a rule removed after launch is withdrawn on the first turn")
  assert.equal(heardBy(first.said, undefined, target), first.said, "the same start of the same binding reads its own record")
  const resumed = heardBy(undefined, kept, { ...target, generation: 2 })
  assert.deepEqual(resumed?.lines, first.said.lines, "a new process in the same native session reads what the transcript holds")
  assert.deepEqual(standingLines(resumed, { ...at, generation: 2 }, { control: CONTROL, environment: ENVIRONMENT }).lines, [], "and hears nothing again")
  assert.deepEqual(heardBy(first.said, kept, { ...target, generation: 2 })?.lines, first.said.lines, "an older process's record yields to the journal's")
  assert.equal(heardBy(undefined, kept, { ...target, generation: 2, nativeId: "native-2" }), undefined, "a new native session holds nothing")
  assert.equal(heardBy(undefined, kept, { ...target, generation: 2, nativeId: undefined }), undefined, "a session not yet named holds nothing")
  assert.equal(heardBy({ ...first.said, nativeId: "native-1" }, undefined, { ...target, nativeId: "native-2" }), undefined, "a new native session in the same process holds nothing")
  assert.equal(heardBy(undefined, kept, { ...target, bindingId: "other" }), undefined, "another binding (a harness switch) holds nothing")
  assert.equal(heardBy(undefined, kept, { ...target, generation: 2, cwd: "/moved" }), undefined, "a moved folder hears it whole")
  assert.ok(!JSON.stringify(kept).includes(CONTROL), "the journal keeps fingerprints, never the lines")
}

async function throughTheConversation() {
  const host = cadenceHost()
  const full = [MEDIA, CONTROL, ENVIRONMENT]
  try {
    await host.start()
    assert.equal(await host.send("First"), noted(full, "First"), "the first prompt carries the whole note")
    assert.equal(await host.send("Second"), "Second", "an unchanged note isn't sent again")

    host.standing.environment = "This Thread's own values: ports 21160-21169."
    assert.equal(await host.send("Third"), noted([CHANGED_LINE, host.standing.environment], "Third"), "a changed line goes as a delta")
    assert.equal(await host.send("Fourth"), "Fourth")

    host.standing.media = "Use B."
    await host.refused("Refused B")
    assert.equal(await host.send("Retry B"), noted([CHANGED_LINE, "Use B."], "Retry B"))
    host.interrupt()
    host.standing.media = "Use C."
    assert.equal(await host.send("Unanswered"), noted([CHANGED_LINE, "Use C."], "Unanswered"))
    const afterCut = await host.send("After cut")
    assert.ok(afterCut.includes("Use C."), "an unanswered turn cannot confirm a changed rule")
    assert.equal(await host.send("Stable"), "Stable")
    host.interrupt()
    host.standing.media = "Use B."
    await host.send("Unanswered again")
    host.standing.media = "Use C."
    assert.ok((await host.send("Revert")).includes("Use C."), "an uncertain change may have replaced the earlier rule")
    host.standing.media = MEDIA
    await host.send("Restore media")

    // A Fin's wake that goes behind a changed line: the harness gets the note first, and the transcript draws the wake
    // from its request, as from the Fins. Saved history takes the note off too (`test-mako-prompts-saved.ts`).
    host.standing.environment = "This Thread's own values: ports 21170-21179."
    const wake = `${FROM_AGENTS}\n1 finished:\n  • "docs" (Antigravity) done: It finished.`
    assert.equal(await host.send(wake), noted([CHANGED_LINE, host.standing.environment], wake), "the wake goes behind the changed line")
    const drawn = host.owner.snapshot(host.id)?.blocks.findLast((block) => block.type === "user")
    assert.equal(drawn?.type === "user" ? drawn.text : undefined, wake, "the wake is drawn without the note")
    assert.equal(agentWords(wake)?.from, YOUR_FINS, "and reads as from the Fins")

    host.notices.push("Moved to its own worktree.")
    assert.equal(await host.send("Fifth"), noted(["Moved to its own worktree."], "Fifth"), "a notice goes when it happens")
    assert.equal(await host.send("Sixth"), "Sixth", "and once")

    const now = [MEDIA, CONTROL, host.standing.environment]
    host.observe({ type: "live-update", id: host.id, update: { kind: "event", label: CONTEXT_COMPACTED } })
    assert.equal(await host.send("After compacting"), noted(now, "After compacting"), "after a compaction the whole note again")
    assert.equal(await host.send("Then"), "Then")

    host.observe({ type: "live-session", session: { ...host.owner.snapshot(host.id)!.session, status: "running" } })
    host.observe({ type: "live-activity", id: host.id, activity: { kind: "compacting" } })
    host.observe({ type: "live-session", session: { ...host.owner.snapshot(host.id)!.session, status: "ready" } })
    assert.equal(await host.send("After its own compaction"), noted(now, "After its own compaction"), "a compaction the harness starts counts too")

    host.observe({ type: "live-rewound", id: host.id, run: "run-1" })
    assert.equal(await host.send("After a rewind"), noted(now, "After a rewind"), "a rewound history may have dropped the note")

    await host.refused("Refused")
    assert.equal(await host.send("After a refusal"), "After a refusal", "a refused send changes nothing the transcript holds")

    host.observe({ type: "live-update", id: host.id, update: { kind: "event", label: CONTEXT_COMPACTED } })
    await host.refused("Refused after compacting")
    assert.equal(await host.send("Retried"), noted(now, "Retried"), "a note a refused send carried goes again, whole")

    host.standing.media = "A correction."
    host.rewindBeforeAnswer()
    await host.send("Turn rewound before the model answered")
    assert.equal(host.owner.snapshot(host.id)?.control?.noteHeard, undefined, "the old answer cannot acknowledge the rewound context")
    const corrected = ["A correction.", CONTROL, host.standing.environment!]
    assert.equal(await host.send("After late answer"), noted(corrected, "After late answer"))
    assert.equal(await host.send("Stable again"), "Stable again")
    host.switchAccount()
    assert.equal(await host.send("Other account"), noted(corrected, "Other account"), "the same native id on a different account cannot reuse a receipt")
    assert.equal(await host.send("Stable here"), "Stable here")

    host.standing.media = undefined
    assert.equal(await host.send("Without media"), noted([REPLACED_LINE, CONTROL, host.standing.environment!], "Without media"), "a line that stops applying sends the rest whole")
  } finally {
    await host.cleanup()
  }
}

async function afterARelaunch() {
  const host = cadenceHost({ idleMs: 15 })
  const full = [MEDIA, CONTROL, ENVIRONMENT]
  const relaunch = async (text: string) => {
    await waitFor(host.hibernated, "the idle provider never hibernated")
    const starts = host.starts()
    const sent = await host.send(text)
    assert.equal(host.starts(), starts + 1, "the harness was started again")
    return sent
  }
  try {
    await host.start()
    assert.equal(await host.send("First"), noted(full, "First"))
    assert.equal(await relaunch("Resumed"), "Resumed", "a new process resuming the same native session hears nothing again")
    assert.equal(await relaunch("Again"), "Again", "nor on the next")

    host.notices.push("Moved to its own worktree.")
    assert.equal(await relaunch("With a notice"), noted(["Moved to its own worktree."], "With a notice"), "a new notice still arrives in a new process")

    host.standing.environment = "This Thread's own values: ports 21160-21169."
    assert.equal(await relaunch("Changed"), noted([CHANGED_LINE, host.standing.environment], "Changed"), "a line that changed goes as a delta in a new process")
    const now = [MEDIA, CONTROL, host.standing.environment]

    host.observe({ type: "live-update", id: host.id, update: { kind: "event", label: CONTEXT_COMPACTED } })
    assert.equal(await relaunch("After compacting"), noted(now, "After compacting"), "a compaction before the new process sends it whole")

    // The harness started a new native session under the binding (a /clear, a session it couldn't resume).
    host.native.id = randomUUID()
    host.observe({ type: "live-session", session: { ...host.owner.snapshot(host.id)!.session, nativeId: host.native.id, nativePath: join(host.owner.snapshot(host.id)!.session.cwd, "native-session", host.native.id) } })
    host.observe({ type: "live-session", session: { ...host.owner.snapshot(host.id)!.session, status: "ready" } })
    assert.equal(await host.send("New session"), noted(now, "New session"), "a new native session hears it whole, in the same process too")
    assert.equal(await relaunch("Resumed again"), "Resumed again", "and once heard there, a new process resuming it hears nothing again")
    assert.equal(await host.send("Then"), "Then")
  } finally {
    await host.cleanup()
  }
}

/** A harness whose own slot stands after a compaction (`LayerCapabilities.instructionsStay`), and holds the media line. */
async function withASlotThatStays() {
  let slot = MEDIA
  const host = cadenceHost({ idleMs: 15, slot: () => new Map([["media", noteLineMark(slot)]]) })
  const compact = () => host.observe({ type: "live-update", id: host.id, update: { kind: "event", label: CONTEXT_COMPACTED } })
  const relaunched = () => waitFor(host.hibernated, "the idle provider never hibernated")
  try {
    await host.start()
    assert.equal(await host.send("First"), noted([MEDIA, CONTROL, ENVIRONMENT], "First"))
    compact()
    await host.refused("Refused after compacting")
    assert.equal(await host.send("Compacted"), noted([CONTROL, ENVIRONMENT], "Compacted"), "only what the compaction dropped, after a refused send too")
    assert.equal(await host.send("Then"), "Then")

    // Compacted under the slot's old text, then unloaded. The new process is launched with new text, which the session
    // doesn't hold until it compacts again: said, or the agent goes on with the old rule and nobody knows.
    compact()
    await relaunched()
    slot = host.standing.media = "Use B."
    assert.equal(await host.send("Changed between"), noted(["Use B.", CONTROL, ENVIRONMENT], "Changed between"), "what changed since that compaction is said")
    compact()
    assert.equal(await host.send("Compacted again"), noted([CONTROL, ENVIRONMENT], "Compacted again"), "and the next compaction takes the new text up")
    compact()
    await relaunched()
    assert.equal(await host.send("Unchanged between"), noted([CONTROL, ENVIRONMENT], "Unchanged between"), "a compaction before an unload is remembered")
    host.observe({ type: "live-rewound", id: host.id, run: "run-1" })
    assert.equal(await host.send("Rewound"), noted(["Use B.", CONTROL, ENVIRONMENT], "Rewound"), "a rewind says it whole")
  } finally {
    await host.cleanup()
  }
}

async function awaitedNotice() {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const host = cadenceHost({ beforeInstructions: () => { entered.resolve(); return release.promise } })
  const sends: HostLogLine[] = []
  const stop = followHostLog(line => {
    if (line.scope === "live" && line.message === "a message's send ended" && line.fields?.conversation === host.id) sends.push(line)
  })
  try {
    await host.start()
    host.notices.push("Returned with a conflict.")
    const sent = host.send("After return")
    await entered.promise
    assert.deepEqual(host.sent(), [], "the provider is not called while a notice's receipt is pending")
    release.resolve()
    assert.equal(await sent, noted([MEDIA, CONTROL, ENVIRONMENT, "Returned with a conflict."], "After return"))
    assert.equal(await host.send("Next"), "Next", "the acknowledged notice goes once")
    assert.equal(sends.length, 2)
    for (const { fields } of sends) {
      for (const key of ["instructionsMs", "noticesMs", "noticeGroupMs"]) assert.ok(Number.isSafeInteger(fields?.[key]))
      assert.equal(fields?.projectFilesMs, undefined)
      assert.equal(fields?.skillsMs, undefined)
    }
  } finally { stop(); release.resolve(); await host.cleanup() }

  let fail = true
  const failing = cadenceHost({ beforeInstructions: async () => { if (fail) throw false } })
  try {
    await failing.start()
    failing.notices.push("Returned with a conflict.")
    assert.equal(await failing.send("Receipt failed"), noted([MEDIA, CONTROL, ENVIRONMENT], "Receipt failed"), "a failed acknowledgement must not cost the person their message")
    fail = false
    assert.equal(await failing.send("Retry"), noted(["Returned with a conflict."], "Retry"))
    assert.equal(await failing.send("Then"), "Then", "the retained notice goes once after the write succeeds")
  } finally { await failing.cleanup() }
}

async function instructionWaits() {
  const source = { cloudMachine: false, launchedWith: () => undefined, controlLine: () => undefined, ownSlot: () => false }
  const thread = { role: "thread" } as const
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() })
  const clock = mock.method(performance, "now", () => Date.now())
  try {
    const receipt = Promise.withResolvers<string[]>()
    const mail = Promise.withResolvers<undefined>()
    const files = Promise.withResolvers<undefined>()
    const skills = Promise.withResolvers<undefined>()
    const timing = new InstructionTiming()
    const note = makoNote({
      ...source, notices: () => receipt.promise, projectNotice: () => mail.promise,
      projectFiles: () => files.promise, skills: () => skills.promise,
    })("binding", "thread", thread, timing)
    mock.timers.tick(5)
    receipt.resolve(["heard"])
    await turn()
    mock.timers.tick(7)
    mail.resolve(undefined)
    await turn()
    mock.timers.tick(3)
    skills.resolve(undefined)
    await turn()
    mock.timers.tick(8)
    files.resolve(undefined)
    assert.deepEqual((await note).notices, ["heard"])
    assert.deepEqual(timing.fields, { noticesMs: 5, projectMailMs: 12, noticeGroupMs: 12, skillsMs: 3, projectFilesMs: 11, instructionSourcesMs: 11 })

    const timeout = new InstructionTiming()
    const late = Promise.withResolvers<undefined>()
    const partial = makoNote({ ...source, notices: () => ["kept"], projectNotice: () => late.promise })("b", "c", thread, timeout)
    await turn()
    mock.timers.tick(2_000)
    assert.deepEqual((await partial).notices, ["kept"])
    late.resolve(undefined)
    await turn()
    assert.deepEqual(timeout.fields, { noticesMs: 0, projectMailTimeoutMs: 2_000, noticeGroupMs: 2_000 })

    const aborted = new InstructionTiming()
    const waiting = Promise.withResolvers<string[]>()
    let cancelled = false
    const lateNotice = makoNote({
      ...source,
      notices: (_id, signal) => {
        signal.addEventListener("abort", () => { cancelled = true })
        return waiting.promise
      },
    })("b", "c", thread, aborted)
    await turn()
    mock.timers.tick(2_000)
    assert.deepEqual((await lateNotice).notices, [])
    assert.equal(cancelled, true)
    waiting.resolve(["late"])
    await turn()
    assert.deepEqual(aborted.fields, { noticesTimeoutMs: 2_000, projectMailMs: 0, noticeGroupMs: 2_000 })

    const failure = new InstructionTiming()
    const pending = Promise.withResolvers<undefined>()
    const failed = makoNote({
      ...source, notices: () => [], projectNotice: async () => { throw new Error("mail") },
      skills: () => pending.promise, projectFiles: async () => { throw new Error("files") },
    })("b", "c", thread, failure)
    await assert.rejects(failed, /files/)
    pending.resolve(undefined)
    await turn()
    assert.deepEqual(failure.fields, { noticesMs: 0, projectMailFailedMs: 0, noticeGroupMs: 0, skillsStoppedMs: 0, projectFilesFailedMs: 0, instructionSourcesMs: 0 })
    const synchronous = new InstructionTiming()
    let asked = false
    await assert.rejects(makoNote({
      ...source, notices: () => [], projectFiles: () => { throw new Error("synchronous") },
      skills: async () => { asked = true; return undefined },
    })("b", "c", thread, synchronous), /synchronous/)
    assert.equal(asked, false)
    assert.equal(synchronous.fields.projectFilesFailedMs, 0)
    assert.equal(synchronous.fields.skillsMs, undefined)
  } finally {
    clock.mock.restore()
    mock.timers.reset()
  }
}

await instructionWaits()
theRule()
await throughTheConversation()
await afterARelaunch()
await withASlotThatStays()
await awaitedNotice()
console.log("control cadence: the note goes whole once per native session, then only what changed, across new processes too; whole again after a compaction, a rewind, a refused send that carried it, a new native session, another binding or folder; notices once each")
