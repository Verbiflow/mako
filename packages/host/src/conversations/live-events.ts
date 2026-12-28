import { carriedUsage } from "../harnesses/index.js"
import { limitKind } from "../contracts/limit-cooldown.js"
import type { LiveBatch, LiveDriverEvent, LiveRequest, LiveSnapshot } from "../contracts/live-conversations.js"
import { GoalObservationSchema } from "../contracts/live-goals.js"
import { CONTEXT_COMPACTED, type NativeActivity, type NativeActivityObservation } from "../contracts/native-activity.js"
import { disconnectNativeAgents, endWithTurns, isActiveNativeAgent, NativeAgentObservationSchema, observeNativeAgent, type TurnEnd } from "../contracts/native-agents.js"
import type { LivePermissionRequest, LiveSessionState } from "../contracts/providers-acp.js"
import { holdForSignIn } from "../contracts/sign-in-hold.js"
import { hostWarn } from "../base/host-log.js"
import { redactHeld } from "../base/variable-values.js"
import { errorMessage } from "../base/error-message.js"
import { drawnWhileOpening, liveUpdateWeight, queueLiveUpdate } from "@mako/sessions/live-content"
import type { LiveCompactions } from "./live-compactions.js"
import type { LiveActions } from "./live-actions.js"
import type { LiveApprovals } from "./live-approvals.js"
import type { LiveAssets } from "./live-assets.js"
import { recordCutOff } from "./live-auto-continue.js"
import type { LiveCheckpoints } from "./live-checkpoints.js"
import { JournalWriteError } from "./live-journal.js"
import { releaseExited } from "./live-launches.js"
import { textStartsWith } from "./paged-entries.js"
import type { LiveQuestions } from "./live-questions.js"
import { activeBinding, atRest, revokeTools, type LiveAccess, type Resident } from "./live-runtime.js"
import { observedDriverEvents } from "./live-stages.js"
import { requestTurnEnd, sessionTurnEnd, settleRequest, turnSpendAt, usageMark } from "./live-settlement.js"
import { updateBinding } from "./live-sources.js"
import { noteHeard, noteTarget, sameNoteHeard } from "./control-cadence.js"
import { turnReply } from "./live-goals.js"

type EventsAccess = Pick<LiveAccess,
  "dependencies" | "moves" | "bindingOwners" | "resident" | "control" | "flush" | "noteWork" | "keep" | "schedule" | "drain" | "storageFailed" | "signInHold" |
  "scheduleAutoContinue" | "goalSettled" | "turnSettled" | "goalObserved" | "goalSpent" | "nativeRewound" | "scheduleHibernation" | "clearHibernationTimer">

/** The parts a driver's events land in. */
interface EventParts {
  compactions: LiveCompactions
  actions: LiveActions
  approvals: LiveApprovals
  questions: LiveQuestions
  checkpoints: LiveCheckpoints
  assets: LiveAssets
}

/** What only a model taking its turn produces, unlike a harness's own failure. */
function modelAnswered(update: LiveBatch["updates"][number]): boolean {
  return update.kind === "tool" || update.kind === "thinking" || update.kind === "proposed-plan" || (update.kind === "text" && update.text.trim().length > 0)
}

/** A digest on its way to a model that hasn't shown it heard (`LiveRequest.digest.heard`). */
function unheardDigest(request: LiveRequest): boolean {
  return request.status === "dispatching" && request.digest !== undefined && !request.digest.heard
}

/** Fins' news that went folded into the turn on its way (`joinedInto`), which its model hasn't shown it heard. */
function unheardFolded(request: LiveRequest, requests: readonly LiveRequest[]): boolean {
  return request.digest !== undefined && !request.digest.heard && request.joinedInto !== undefined &&
    requests.some((carrier) => carrier.id === request.joinedInto && carrier.status === "dispatching")
}

/** When the person last asked for a compaction, from Mako's own button or as a message that is the harness's command. */
function compactionAskedAt({ control, requests }: LiveSnapshot): number | undefined {
  const asked: number[] = [
    ...(control?.actions ?? []).flatMap((action) => action.input.kind === "compact" ? [action.createdAt] : []),
    // Read from each request's opening, which a paged request keeps: its whole text only where that's the command.
    ...requests.flatMap((request) => textStartsWith(request, "/compact") && /^\/compact\b/.test(request.text) ? [request.dispatchedAt ?? request.createdAt ?? 0] : []),
  ]
  return asked.length ? Math.max(...asked) : undefined
}

/** What drivers report, taken into the conversation each binding belongs to. */
export class LiveEvents {
  private readonly access: EventsAccess
  private readonly parts: EventParts

  /**
   * Its harness compacted or rewound its history, which may have dropped Mako's note: the next prompt carries the note
   * whole (`controlSaid`, `noteHeard`) and an Apex's roster again (`rosterForgotten`). `compacted`: it's done, and its
   * harness's own slot stands as this process was launched with it where the harness says so, kept in the journal
   * since the session may be unloaded before that prompt.
   */
  private forgotNote(resident: Resident, compacted = false): void {
    resident.controlSaid = undefined
    resident.pendingNote = undefined
    const control = this.access.control(resident)
    const at = noteTarget(resident, control, this.access.moves.generation(resident))
    const slot = compacted ? this.access.dependencies.slotHeld?.(at.bindingId) : undefined
    if (!control.rosterForgotten || control.noteHeard || slot) {
      const next = { ...control, rosterForgotten: true as const }
      delete next.noteHeard
      if (slot && at.nativeId !== undefined) next.noteHeard = { ...noteHeard({ ...at, lines: slot }, at.nativeId, at.cwd), slot: true }
      resident.snapshot = { ...resident.snapshot, control: next }
    }
  }

  /**
   * The model answered the prompt under way: the note that prompt carried is in its session's transcript, kept in the
   * journal (`noteHeard`) so a later process resuming that session hears only what changed.
   */
  private noteAnswered(resident: Resident, request: LiveRequest): void {
    const pending = resident.pendingNote
    if (!pending || pending.generation !== resident.generation) return
    if (request.nativeDelivery?.attemptId !== pending.attemptId || !handedOver(request)) return
    const { said } = pending
    const control = this.access.control(resident)
    const at = noteTarget(resident, control, this.access.moves.generation(resident))
    if (said.scope !== at.scope || said.bindingId !== at.bindingId || said.generation !== at.generation) return
    const nativeId = at.nativeId
    if (said.nativeId !== undefined && said.nativeId !== nativeId) return
    resident.pendingNote = undefined
    resident.controlSaid = { ...said, nativeId }
    if (nativeId === undefined) return
    const kept = noteHeard(said, nativeId, resident.snapshot.session.cwd)
    if (!sameNoteHeard(control.noteHeard, kept)) resident.snapshot = { ...resident.snapshot, control: { ...control, noteHeard: kept } }
  }

  constructor(access: EventsAccess, parts: EventParts) {
    this.access = access
    this.parts = parts
  }

  /**
   * Takes one event in. Only a journal write that fails stops the turn, as a conversation Mako can't save
   * (`storageFailed`); an event Mako can't read or take in is said in the host log and left out, and the turn goes on:
   * stopping it would cost the person the agent's work for a fault of Mako's, and the next event is saved as usual.
   */
  observe(given: LiveDriverEvent): void {
    // What else a harness says of a conversation (an approval's command, a question, a roster entry's command line and
    // output, its activity, its goal, its session) hides the held values too; its updates are hidden as they're taken.
    const held = given.type === "live-update" || given.type === "live-updates" ? null : this.access.dependencies.heldRedaction?.()
    const event = redactHeld(given, held)
    observedDriverEvents.publish(event)
    try {
      this.accept(event)
    } catch (error) {
      const id =
        event.type === "live-session"
          ? event.session.id
          : event.type === "live-permission"
            ? event.request.sessionId
            : event.id
      const resident = this.access.resident(this.access.bindingOwners.get(id) ?? id)
      if (!resident) return
      if (error instanceof JournalWriteError) this.access.storageFailed(resident, { error })
      else hostWarn("live", "an event from the provider couldn't be taken in", { conversation: resident.snapshot.session.id, event: event.type, error: errorMessage({ error }) })
    }
  }

  private accept(raw: LiveDriverEvent): void {
    const { dependencies } = this.access
    const { actions, approvals, questions, checkpoints } = this.parts
    const bindingId =
      raw.type === "live-session"
        ? raw.session.id
        : raw.type === "live-permission"
          ? raw.request.sessionId
          : raw.id
    const owner = this.access.bindingOwners.get(bindingId) ?? bindingId
    const bound = this.access.resident(owner)
    if (!bound) return
    // Everything else it says opening is the history it replays, which the conversation already shows.
    const opening = bound.transferOpening
    if (opening?.bindingId === bindingId && (raw.type === "live-update" || raw.type === "live-updates")) {
      opening.said.push(...(raw.type === "live-update" ? [raw.update] : raw.updates).filter(drawnWhileOpening))
      return
    }
    if (this.access.control(bound).activeBindingId !== bindingId) {
      const connection = bound.connections.get(bindingId)
      if (connection && raw.type === "live-session") {
        connection.session = raw.session
        if (raw.session.connection === "disconnected") {
          bound.connections.delete(bindingId)
          void revokeTools(dependencies, bindingId, owner)
          if (!bound.closing && !bound.hibernating) releaseExited(bound, connection.driver, owner, bindingId)
        }
      }
      return
    }
    const event: LiveDriverEvent =
      raw.type === "live-session"
        ? { ...raw, session: { ...raw.session, id: owner } }
        : raw.type === "live-permission"
          ? { ...raw, request: { ...raw.request, sessionId: owner } }
          : { ...raw, id: owner }
    const id =
      event.type === "live-session"
        ? event.session.id
        : event.type === "live-permission"
          ? event.request.sessionId
          : event.id
    const resident = this.access.resident(id)
    // A reconnect may recover retained evidence before the new driver is ready.
    // Its generation-fenced callback and exact saved native occurrence own admission.
    if (!resident || (!resident.driver && !pendingCompactSuccess(resident, raw) && event.type !== "live-approval-decision" && event.type !== "live-question" && event.type !== "live-question-answered")) return
    // Opening streams the provider's saved history back; it is not new work.
    const replaying = resident.opening && Boolean(resident.snapshot.base || resident.snapshot.baseSource || resident.snapshot.blocks.length)
    let progressOnly = false
    if (showsActivity(event, resident.snapshot.session.status, replaying)) {
      resident.activityAt = Date.now()
      dependencies.agents?.()?.active?.(id)
    }
    if (event.type === "live-session") {
      if (!replaying && dependencies.contextRoom?.observe(id, event.session, () => compactionAskedAt(resident.snapshot))) dependencies.agents?.()?.compacted?.(id, "seen")
      const previousStatus = resident.snapshot.session.status
      const usageBefore = usageMark(resident.snapshot.session.usage)
      const finishedRequest = resident.snapshot.requests.find(
        (request) => request.status === "dispatching"
      )
      // A driver ends the process of a start that failed, and says its session closed, before the start rejects with
      // why (`nativeStart` still waits on it). That isn't the conversation closing: the start's end says what it is,
      // failed with its reason or waiting to go again. Said closed in between, a window drops the session's notices and
      // reads it as ended with no error, and a signed-out first start flashes "closed" before its Sign in.
      const startFailing = event.session.status === "closed" && resident.starting?.bindingId === bindingId && !resident.closing
      // A fresh driver can announce its native ID before its start is admitted. Publishing it
      // before the journal owns that binding would withdraw the whole Session from other devices.
      const unbound = resident.opening && resident.starting?.bindingId === bindingId && !activeBinding(resident)?.nativeId
      resident.snapshot = {
        ...resident.snapshot,
        session: {
          ...event.session,
          ...unbound && { nativeId: undefined, nativePath: undefined },
          ...startFailing && { status: previousStatus },
          title: event.session.title ?? resident.snapshot.session.title,
          usage: carriedUsage(resident.snapshot.session, event.session),
          configOptions: carriedOptions(resident.snapshot.session, event.session),
        },
        nativeActivity: event.session.status === "running" ? resident.snapshot.nativeActivity : undefined,
      }
      if (event.session.nativeRunId && event.session.status === "running") {
        const runId = event.session.nativeRunId
        resident.snapshot = {
          ...resident.snapshot,
          requests: resident.snapshot.requests.map((request) =>
            request.status === "dispatching" && !request.nativeRun
              ? { ...request, nativeRun: { bindingId, runId } }
              : request
          ),
        }
      }
      // Startup reports are observations, not permission to replace an admitted
      // source. Wake validates the returned session before committing its binding.
      if (!resident.opening) updateBinding(dependencies, resident, event.session)
      const connection = resident.connections.get(bindingId)
      if (connection) connection.session = { ...event.session, id: bindingId }
      if (event.session.connection === "disconnected") {
        const exited = connection?.driver ?? resident.driver
        resident.snapshot = {
          ...resident.snapshot,
          nativeAgents: disconnectNativeAgents(
            resident.snapshot.nativeAgents,
            bindingId
          ),
        }
        resident.driver = null
        this.access.noteWork(resident)
        resident.connections.delete(bindingId)
        // A request this process asked and nobody answered stays on screen, said to be unanswerable.
        const askedHere = (permission: LivePermissionRequest) => (permission.origin?.bindingId ?? permission.sessionId) === bindingId
        if (resident.snapshot.permissions.some((permission) => askedHere(permission) && !permission.gone))
          resident.snapshot = {
            ...resident.snapshot,
            permissions: resident.snapshot.permissions.map((permission) => askedHere(permission) ? { ...permission, gone: true } : permission),
          }
        void revokeTools(dependencies, bindingId, id)
        if (exited && !resident.closing && !resident.hibernating) releaseExited(resident, exited, id, bindingId)
      }
      // A turn the harness starts on its own counts from the last turn's end in this process, else from the meter before it.
      if (previousStatus !== "running" && event.session.status === "running" && !finishedRequest && resident.snapshot.spentThrough?.bindingId !== bindingId)
        resident.snapshot = { ...resident.snapshot, spentThrough: { bindingId, usage: usageBefore ?? {} } }
      if (event.session.status === "running") this.access.goalSpent(resident)
      const gone = event.session.connection === "disconnected" || event.session.status === "closed"
      // The request this turn's end settles: only one the harness was given (`handedOver`), unless its process went.
      const settling = finishedRequest && (gone || handedOver(finishedRequest)) ? finishedRequest : undefined
      if ((previousStatus === "running" && event.session.status !== "running") || gone) {
        if (settling && resident.pendingNote?.attemptId === settling.nativeDelivery?.attemptId) resident.pendingNote = undefined
        actions.settle(resident, bindingId)
        approvals.settle(resident, bindingId)
      }
      // Once the process is gone nothing reports a request it was handed, so
      // it settles here even if its turn never showed as running.
      if ((previousStatus === "running" && event.session.status !== "running") || (gone && settling)) {
        let outcome = previousStatus === "running" || event.session.status !== "ready"
          ? event.session
          : { ...event.session, status: "failed" as const, error: event.session.error ?? "The provider stopped before the turn started" }
        // Some providers finish their transport successfully after refusing work on a usage limit.
        const limit = settling && turnReply(resident, settling.id).limit
        if (limit && (outcome.status === "ready" || outcome.status === "failed" && (!outcome.failureEvidence || outcome.failureEvidence.kind === "unknown"))) {
          const error = outcome.error ?? "Usage limit reached"
          // A per-minute quota, or a reset only minutes off, is a throttle (agy's Gemini 429 with `…PerMinute`): it's waited
          // out on the delivery steps with no other account offered, and the plan's once it outlives them (`limitKind`).
          const throttle = (limit.window === undefined || /per-minute/i.test(limit.window)) && limitKind(error, Date.now(), limit.resetsAt) === "throttle"
          outcome = { ...outcome, status: "failed", error, failureEvidence: { kind: "rate-limited", source: throttle ? "native-error" : "native-limit" } }
        }
        if (previousStatus !== "running" && settling)
          hostWarn("live", "a request's provider went away before its turn ran", {
            conversation: resident.snapshot.session.id, request: settling.id,
            delivery: settling.nativeDelivery?.evidence.kind ?? "none", status: event.session.status,
          })
        resident.snapshot = {
          ...resident.snapshot,
          permissions: [],
          requests: resident.snapshot.requests.map((request) =>
            request.status === "dispatching" && (gone || handedOver(request))
              ? settleRequest(
                  request,
                  // A stop of Mako's own keeps why as the turn's error: a conversation it couldn't save says what failed.
                  resident.stopping === request.id && resident.stoppingError ? { ...outcome, error: resident.stoppingError } : outcome,
                  resident.closing || resident.stopping === request.id,
                  resident.stopping === request.id ? resident.stoppingFor : undefined,
                  resident.stopping === request.id ? resident.stoppingWork : undefined
                )
              : request
          ),
        }
        if (settling && !replaying && !gone) {
          const settled = resident.snapshot.requests.find(request => request.id === settling.id)
          if (settled) this.parts.compactions.automatic(resident, settled)
        }
        if (previousStatus === "running" && !gone) {
          const settled = finishedRequest && resident.snapshot.requests.find((request) => request.id === finishedRequest.id)
          endWithTurn(resident, bindingId, connection?.driver ?? resident.driver, (settled && requestTurnEnd(settled)) || sessionTurnEnd(event.session))
        }
        resident.stopping = undefined
        resident.stoppingFor = undefined
        resident.stoppingWork = undefined
        resident.stoppingError = undefined
        if (previousStatus === "running")
          resident.snapshot = { ...resident.snapshot, ...turnSpendAt(resident.snapshot, bindingId, { ended: true, ownTurn: !finishedRequest, gone }) }
        if (settling) {
          if (resident.snapshot.requests.find((request) => request.id === settling.id)?.failure === "auth")
            resident.snapshot = {
              ...resident.snapshot,
              requests: holdForSignIn(resident.snapshot.requests, this.access.signInHold(resident), settling.id),
            }
          recordCutOff(resident, settling.id, dependencies.root)
          if (resident.snapshot.requests.find((request) => request.id === settling.id)?.status === "held")
            checkpoints.unsent(resident, settling.id)
          else checkpoints.settle(resident, settling.id)
          this.access.scheduleAutoContinue(resident, settling.id)
          this.access.goalSettled(resident, settling.id)
          this.access.turnSettled(resident, settling.id)
        }
      }
      // The process went between turns: what it spent after the last one is kept, and its meter is counted no more.
      if (gone && previousStatus !== "running")
        resident.snapshot = { ...resident.snapshot, ...turnSpendAt(resident.snapshot, bindingId, { ended: false, ownTurn: false, gone }) }
    } else if (event.type === "live-rewound") {
      this.forgotNote(resident)
      dependencies.contextRoom?.forget(id)
      this.access.nativeRewound(resident, event.run)
    } else if (event.type === "live-goal") {
      this.access.goalObserved(resident, event.goal === null ? null : GoalObservationSchema.parse(event.goal))
    } else if (event.type === "live-prompt-suggestion") {
      // Taken only after the turn it follows has settled here, and offered only while that turn stands.
      if (!replaying) dependencies.promptSuggestions?.()?.harnessSuggested(resident.snapshot.session.id, event.text)
    } else if (event.type === "live-action-result") {
      actions.result(resident, bindingId, event.actionId, event.result)
    } else if (event.type === "live-agent") {
      const agent = NativeAgentObservationSchema.parse(event.agent)
      const dispatching = resident.snapshot.requests.find((request) => request.status === "dispatching")
      if (dispatching && !replaying) checkpoints.acted(resident, dispatching.id)
      const before = resident.snapshot.nativeAgents?.agents.find((current) => current.bindingId === bindingId && current.nativeId === agent.nativeId)
      progressOnly = before?.state.kind === "working" && agent.state.kind === "working" && before.nativeRunId === agent.nativeRunId
      resident.snapshot = {
        ...resident.snapshot,
        nativeAgents: observeNativeAgent(resident.snapshot.nativeAgents, {
          ...agent,
          bindingId,
          provider: resident.snapshot.session.harness,
          requestId: dispatching?.id,
          observedAt: Date.now(),
        }),
      }
    } else if (event.type === "live-activity") {
      if (event.activity?.kind === "compacting") this.forgotNote(resident)
      const nativeActivity = observeNativeActivity(
        resident.snapshot.nativeActivity,
        resident.snapshot.session.status === "running" && !replaying ? event.activity : null
      )
      if (nativeActivity !== resident.snapshot.nativeActivity)
        resident.snapshot = { ...resident.snapshot, nativeActivity }
    } else if (event.type === "live-question-answered") {
      questions.observeAnswer(resident, bindingId, event.answer)
    } else if (event.type === "live-question") {
      questions.observe(resident, bindingId, event.question)
    } else if (event.type === "live-approval-decision") {
      approvals.decision(resident, bindingId, event.decision)
    } else if (event.type === "live-permission-ended") {
      approvals.end(resident, bindingId, event)
    } else if (event.type === "live-permission") {
      approvals.observe(resident, event.request)
    } else {
      this.take(resident, (event.type === "live-update" ? [event.update] : event.updates)
        .filter((update) => !replaying || drawnWhileOpening(update)))
    }
    // Control and terminal changes flush ahead of the next turn. Text bursts share one frame.
    // A roster entry's progress (a tool count, a status line) shares the frame too; its start and end flush.
    if (event.type === "live-session" || event.type === "live-question-answered" || event.type === "live-question" || event.type === "live-permission" || event.type === "live-permission-ended" || event.type === "live-approval-decision" || (event.type === "live-agent" && !progressOnly) || event.type === "live-activity" || event.type === "live-goal")
      this.access.keep(resident)
    else this.access.schedule(resident)
    if (event.type === "live-session" || event.type === "live-agent") {
      if (atRest(resident.snapshot.session) && resident.snapshot.session.connection === "connected")
        this.access.scheduleHibernation(resident)
      else this.access.clearHibernationTimer(resident)
    }
    if (!resident.opening && resident.snapshot.session.status === "ready")
      this.access.drain(resident)
  }

  /** The conversation's updates, queued for its next flush. */
  take(resident: Resident, given: LiveBatch["updates"]): void {
    const dispatching = resident.snapshot.requests.find(
      (request) => request.status === "dispatching"
    )
    // The person's variables this host holds are hidden in everything a conversation records and shows: what its
    // agent printed of one reads as its name. Every harness's updates come through here.
    const updates = redactHeld(given, this.access.dependencies.heldRedaction?.())
    const prepared = updates.flatMap((item) => {
      try {
        return this.parts.assets.prepare(item)
      } catch (error) {
        // Mako's copy of a file or a long output failed to write: the update keeps them as the agent gave them, and
        // the journal saves that, so the conversation is saved and the turn goes on.
        hostWarn("live", "an update's file or long output couldn't be copied into Mako's store; kept as the agent gave it", {
          conversation: resident.snapshot.session.id, kind: item.kind, error: errorMessage({ error }),
        })
        return [item]
      }
    })
    // The model answering again is the end of a retry's wait.
    if (resident.snapshot.nativeActivity?.kind === "retrying" && prepared.some((update) => update.kind !== "user"))
      resident.snapshot = { ...resident.snapshot, nativeActivity: undefined }
    if (dispatching && prepared.some(modelAnswered)) {
      this.noteAnswered(resident, dispatching)
      // A hook can offer a reminder mid-turn, long after the standing note was answered.
      // Late output from the previous turn can arrive after submission but before this run starts.
      const { nativeDelivery, nativeRun } = dispatching
      const { session } = resident.snapshot
      if (nativeDelivery && (nativeDelivery.evidence.kind === "submitted" || nativeDelivery.evidence.kind === "accepted") &&
          nativeRun && nativeRun.bindingId === nativeDelivery.bindingId && session.status === "running" && nativeRun.runId === session.nativeRunId)
        this.access.dependencies.agents?.()?.keptNotesAnswered?.(session.id, nativeDelivery.attemptId)
    }
    // Where nothing holds the turn's writes, its first tool is the earliest Mako knows it may have written.
    if (dispatching && prepared.some((update) => update.kind === "tool" || update.kind === "tool-update")) this.parts.checkpoints.acted(resident, dispatching.id)
    const { requests } = resident.snapshot
    const unheard = (request: LiveRequest): boolean => unheardDigest(request) || unheardFolded(request, requests)
    if (prepared.some(modelAnswered) && requests.some(unheard))
      resident.snapshot = { ...resident.snapshot, requests: requests.map((request) => (unheard(request) ? { ...request, digest: { ...request.digest!, heard: true as const } } : request)) }
    for (const update of prepared) {
      if (dispatching && update.kind === "user") continue
      // What the harness kept of its history may have dropped Mako's note.
      if (update.kind === "event" && update.label === CONTEXT_COMPACTED) {
        this.forgotNote(resident, true)
        this.access.dependencies.agents?.()?.compacted?.(resident.snapshot.session.id, "said")
      }
      resident.steps?.observe(update)
      if (queueLiveUpdate(resident, update) === "full") {
        this.access.keep(resident)
        // Unsaved, the batch stays whole in memory and this update joins it.
        if (queueLiveUpdate(resident, update) === "full") {
          resident.updates.push(update)
          resident.pendingCharacters += liveUpdateWeight(update)
        }
      }
    }
  }
}

/**
 * A turn ended on a harness that lets nothing outlive the turn that started
 * it (`ends-with-turn`): what the roster still shows at work in that process
 * ended with it, as the turn ended, whatever end the harness's messages missed.
 */
function endWithTurn(resident: Resident, bindingId: string, driver: Resident["driver"], end: TurnEnd): void {
  if (driver?.backgroundStop.kind !== "ends-with-turn") return
  const before = resident.snapshot.nativeAgents
  const ended = before?.agents.filter((agent) => agent.bindingId === bindingId && isActiveNativeAgent(agent)).length ?? 0
  if (!ended) return
  resident.snapshot = {
    ...resident.snapshot,
    nativeAgents: endWithTurns(before, (agent) => agent.bindingId === bindingId && isActiveNativeAgent(agent) ? end : undefined, Date.now()),
  }
  hostWarn("live", "work the harness didn't end ended with its turn", {
    conversation: resident.snapshot.session.id, harness: driver.provider, ended, turn: end.kind,
  })
}

/** A binding's events, while it is still the one its conversation listens to; a later start of either fences them off. */
export function driverEvents(
  resident: Resident,
  bindingId: string,
  observe: (event: LiveDriverEvent) => void
): (event: LiveDriverEvent) => void {
  const bindingGeneration =
    (resident.bindingGenerations.get(bindingId) ?? 0) + 1
  const residentGeneration = resident.generation
  resident.bindingGenerations.set(bindingId, bindingGeneration)
  return (event) => {
    if (pendingCompactSuccess(resident, event)) { observe(event); return }
    if (
      resident.generation === residentGeneration &&
      resident.bindingGenerations.get(bindingId) === bindingGeneration
    )
      observe(event)
  }
}

/** Only an exact native completion may cross cleanup's fence, until its still-owned source is replaced. */
function pendingCompactSuccess(resident: Resident, event: LiveDriverEvent): boolean {
  if (event.type !== "live-action-result" || event.result.kind !== "completed") return false
  const control = resident.snapshot.control, episode = control?.compactionRecovery
  return Boolean(episode && episode.origin !== "native" && episode.bindingId === event.id && control?.activeBindingId === event.id &&
    (episode.state.kind === "reconcile" || episode.state.kind === "replace") &&
    control.actions?.some(action => action.bindingId === event.id && action.input.id === event.actionId &&
      action.state.kind === "uncertain" && (episode.actionId === action.input.id || episode.retryActionId === action.input.id)))
}

/**
 * A process still starting has reported no options; the list the last one
 * reported stands until it does, so the composer keeps its choices and an
 * unchanged list is not sent to the window again.
 */
function carriedOptions(previous: LiveSessionState, next: LiveSessionState): LiveSessionState["configOptions"] {
  return next.connection === "starting" && !next.configOptions.length && next.harness === previous.harness
    ? previous.configOptions
    : next.configOptions
}

/** Whether the event shows the provider working, for `LiveSnapshot.activityAt`. */
function showsActivity(event: LiveDriverEvent, status: LiveSessionState["status"], replaying: boolean): boolean {
  switch (event.type) {
    case "live-session":
      return event.session.status === "running" && status !== "running"
    case "live-update":
      return !replaying
    case "live-updates":
      return event.updates.length > 0 && !replaying
    case "live-permission":
    case "live-question":
    case "live-agent":
      return true
    case "live-activity":
      return event.activity !== null && !replaying
    default:
      return false
  }
}

/**
 * The running turn's activity after `observation`: the same object when
 * nothing changed, so a repeated report publishes nothing, and the first
 * `since` while the provider keeps doing the same kind of thing.
 */
function observeNativeActivity(
  current: NativeActivity | undefined,
  observation: NativeActivityObservation | null
): NativeActivity | undefined {
  if (!observation) return undefined
  const next = { ...observation, since: current?.kind === observation.kind ? current.since : Date.now() }
  return current && JSON.stringify(current) === JSON.stringify(next) ? current : next
}

/**
 * Whether the harness was given a request, so a turn that ends is its turn: not one still being prepared, nor one
 * it refused before taking it. A turn the harness started itself (Claude Code's notice of background work it found
 * stopped, as a handed-off session reopens) can begin and end while a message is prepared; that message's own send
 * or refusal settles it, never the end of a turn it wasn't in. A process that's gone settles everything regardless.
 */
function handedOver(request: LiveRequest): boolean {
  const evidence = request.nativeDelivery?.evidence.kind
  return evidence !== "prepared" && evidence !== "not-accepted"
}
