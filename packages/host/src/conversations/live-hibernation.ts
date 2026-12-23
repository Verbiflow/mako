import { classifyStartFailure, failureEvidenceOf, HostFailureError } from "../contracts/provider-failure.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { compareNativeCheckpoint, resumable, type ProviderBinding, type ResumeVerdict } from "../contracts/conversation-control.js"
import { retriesBegun } from "../contracts/delivery-retry.js"
import { folderHeld } from "../contracts/folder-hold.js"
import { goalWorking } from "../contracts/live-goals.js"
import { heldWork } from "../contracts/background-work.js"
import { disconnectNativeAgents, isActiveNativeAgent, isBusyProviderWork } from "../contracts/native-agents.js"
import type { ConversationMemory, ProviderHold, ProviderResidencyEntry, ProviderResidencySnapshot } from "../contracts/provider-residency.js"
import type { LiveSessionState } from "../contracts/providers-acp.js"
import { signInPause } from "../contracts/sign-in-hold.js"
import { resumes, restorableTotals, verifyRecoveredSession, type AdmittedLiveDriver } from "../harnesses/index.js"
import { knownApprovalOccurrences } from "./live-approvals.js"
import { nativeStart } from "./live-launches.js"
import { releaseHold } from "./live-ledger.js"
import { activeBinding, atRest, conversationControl, markSessionLost, ownProcessesGone, launchAccount, launchCalls, launchFinStop, launchKeptNotes, launchRouting, launchSuggestions, noteStartedWith, revokeTools, type LiveAccess, type Resident } from "./live-runtime.js"
import type { ThreadEnvironment } from "../contracts/thread-environments.js"
import { updateBinding } from "./live-sources.js"
import { reconnectError, transferGoesFirst } from "./live-transfers.js"
import { WARM_FLOOR } from "./warm-limit.js"
import { liveStep, stagedCall, stagedWait } from "../base/live-steps.js"

export const PROVIDER_IDLE_MS = 10 * 60_000
/** The idle providers kept warm where the host gives no number of its own (`Dependencies.warmLimit`): the rule's floor. */
export const PROVIDER_WARM_LIMIT = WARM_FLOOR

type HibernationAccess = Pick<LiveAccess,
  "dependencies" | "residents" | "resident" | "load" | "flush" | "noteWork" | "pending" | "drain" | "moves" | "retireFromAccount" | "locateNativePath" |
  "failedStart" | "returnFromRemovedWorktree" | "restoreRetiredWorktree" | "driverEvents" | "reconcileCut" | "restartContinued" | "reconnectQueued" | "stopMark">

/**
 * Which conversations keep a provider process: a ready one stays warm for its
 * harness's idle window (`idleWindow`, else `PROVIDER_IDLE_MS`), at most as many at once as the machine's memory keeps
 * (`warmLimit`, never fewer than `PROVIDER_WARM_LIMIT`), then hibernates on
 * its native session and wakes on the next prompt, or as one is on its way.
 */
export class LiveHibernation {
  private readonly access: HibernationAccess
  private readonly held: (resident: Resident) => ProviderHold | undefined

  /** `held`: work outside this class that keeps a provider up, and which (`LiveConversations.idleHold`). */
  constructor(access: HibernationAccess, held: (resident: Resident) => ProviderHold | undefined) {
    this.held = held
    this.access = access
  }

  snapshot(memory: ConversationMemory): ProviderResidencySnapshot {
    const entries: ProviderResidencyEntry[] = [...this.access.residents()]
      .filter(
        (resident) => resident.snapshot.session.status !== "closed"
      )
      .map(
      (resident) => {
        const { session } = resident.snapshot
        const down = session.connection === "hibernated" || session.connection === "disconnected"
        const work = down ? undefined : this.activeWork(resident)
        const hold = down ? undefined : work ?? this.holdOf(resident) ?? "idle"
        const state: ProviderResidencyEntry["state"] =
          session.connection === "hibernated"
            ? "hibernated"
            : session.connection === "disconnected"
              ? "disconnected"
              : work
                ? "active"
                : hold === "idle"
                  ? "warm"
                  : "protected"
        const active = (resident.snapshot.nativeAgents?.agents ?? []).filter(isActiveNativeAgent)
        return {
          conversationId: session.id,
          provider: session.harness,
          title: session.title || "Untitled conversation",
          state,
          ...(hold && { hold }),
          ...(hold && resident.idleSince !== undefined && { idleSince: resident.idleSince }),
          ...(state === "warm" && resident.idleTimer && resident.idleSince !== undefined && { hibernatesAt: resident.idleSince + this.idleMs(resident) }),
          ...((active.length || session.backgroundTasks) && {
            work: {
              level: session.backgroundTasks ?? 0,
              entries: active.slice(0, 64).map((agent) => ({
                nativeId: agent.nativeId,
                work: agent.work ?? "agent",
                title: agent.title,
                state: agent.state.kind,
                ambient: Boolean(agent.ambient),
                ...(agent.source && { source: agent.source }),
                ...(agent.startedAt !== undefined && { startedAt: agent.startedAt }),
              })),
            },
          }),
        }
      }
      )
    const count = (state: ProviderResidencyEntry["state"]) =>
      entries.filter((entry) => entry.state === state).length
    const idleMs = this.access.dependencies.providerIdleMs ?? PROVIDER_IDLE_MS
    const idleWindows: Record<string, number> = {}
    for (const resident of this.access.residents()) {
      const window = this.idleMs(resident)
      if (window !== idleMs) idleWindows[resident.snapshot.session.harness] = window
    }
    return {
      entries,
      active: count("active"),
      warm: count("warm"),
      protected: count("protected"),
      hibernated: count("hibernated"),
      disconnected: count("disconnected"),
      warmLimit: this.warmLimit(),
      idleMs,
      ...(Object.keys(idleWindows).length && { idleWindows }),
      memory,
    }
  }

  hibernateIfIdle(id: string, reason = "explicit"): boolean {
    const resident = this.access.resident(id)
    if (!resident || !this.idle(resident)) return false
    void this.hibernate(resident, reason, true)
    return true
  }

  /**
   * The user started writing to this conversation. A hibernated one wakes now,
   * so its two-second restart overlaps the typing instead of following Send;
   * a warm one restarts its idle window so it cannot hibernate under the draft, and has its account check begun.
   * `ahead`: Mako woke it for a message of its own on its way (`LiveConversations.expect`), which nobody watches, so a
   * failure of that wake with nothing yet queued leaves it asleep for the message's own wake to meet.
   */
  prewarm(id: string, ahead = false): "waking" | "kept-warm" | "unchanged" {
    const resident = this.access.load(id)
    if (!resident || resident.closing || resident.retireWhenIdle || resident.snapshot.session.status === "closed") return "unchanged"
    if (signInPause(resident.snapshot.requests)) return "unchanged"
    if (!ahead) resident.composing = true
    if (resident.hibernating || (!resident.driver && this.reopens(resident))) {
      if (!resident.waking) hostLog("residency", "prewarm waking", { conversation: id, harness: resident.snapshot.session.harness })
      void this.wake(resident, ahead)
      return "waking"
    }
    if (!this.canHibernate(resident)) return "unchanged"
    this.clearHibernationTimer(resident)
    this.scheduleHibernation(resident, false)
    // A message is coming to a warm provider: what its admission reads of the account (on Claude a Keychain read, a
    // process each time) is begun now, so a send inside the time such a read stands finds it done. It decides
    // nothing: the message's own admission reads again as it goes, and refuses there.
    const binding = activeBinding(resident)
    if (binding) resident.driver?.admitAhead?.(binding.id)
    return "kept-warm"
  }

  setArchived(id: string, archived: boolean): void {
    // One not in memory has no provider to retire or wake: archiving reads no journal in.
    const resident = this.access.resident(id)
    if (!resident) return
    resident.retireWhenIdle = archived
    if (archived) {
      if (this.idle(resident))
        void this.hibernate(resident, "thread-archived", true)
    } else if (this.canHibernate(resident)) {
      this.scheduleHibernation(resident)
    }
  }

  /**
   * How long `resident`'s provider rests warm before it hibernates: a test's fixed window, else the one its harness
   * declares (`ProviderLiveDriver.idleWindow`), else `PROVIDER_IDLE_MS`.
   */
  idleMs(resident: Resident): number {
    const { dependencies } = this.access
    if (dependencies.providerIdleMs !== undefined) return dependencies.providerIdleMs
    const binding = activeBinding(resident)
    return dependencies.driver(binding?.provider ?? "")?.idleWindow?.ms ?? PROVIDER_IDLE_MS
  }

  /** When the active binding's process is to be let go between turns, where its driver says (`ProviderLiveDriver.renewBy`). */
  private renewBy(resident: Resident): number | undefined {
    const binding = activeBinding(resident)
    return binding ? this.access.dependencies.driver(binding.provider)?.renewBy?.(binding.id) : undefined
  }

  clearHibernationTimer(resident: Resident, clearSince = true): void {
    if (resident.idleTimer) clearTimeout(resident.idleTimer)
    resident.idleTimer = undefined
    if (resident.holdRecheck) clearTimeout(resident.holdRecheck)
    resident.holdRecheck = undefined
    if (clearSince) resident.idleSince = undefined
  }

  /**
   * A resting provider kept up by a hold looks again after its idle window. Each hold's end is meant to say so
   * (`idleChanged`), and one that didn't kept its process up for hours: a draft whose window was cleared under a hold
   * that ended unheard sat "composing" with no timer while its CLI held 170 MB. A draft's protection lasts that one
   * window, as the idle timer gives it; the window shows it again at its next key (`prewarm`). A turn, a start or a
   * close isn't rest and has its own end, so nothing is armed for it.
   */
  private recheckHeld(resident: Resident): void {
    const { session } = resident.snapshot
    if (!resident.driver || resident.hibernating || !atRest(session) || session.connection !== "connected") return
    resident.holdRecheck = setTimeout(() => {
      resident.holdRecheck = undefined
      resident.composing = false
      const current = resident.snapshot.session
      if (resident.driver && !resident.hibernating && atRest(current) && current.connection === "connected") this.scheduleHibernation(resident)
    }, this.idleMs(resident))
    resident.holdRecheck.unref?.()
  }

  /** Idle cleanup requires a connection we can reopen. Coordinated changes have their own admission. */
  private idle(resident: Resident, owner?: number): boolean {
    if (this.holdOf(resident, owner !== undefined) !== undefined) return false
    const current = this.idleOwner(resident)
    return current !== undefined && (owner === undefined || current === owner)
  }

  /** The work that makes a connected provider active, as the diagnostics readout counts it; undefined when it rests. */
  private activeWork(resident: Resident): ProviderHold | undefined {
    const { session, nativeAgents, goal, requests } = resident.snapshot
    if (session.status === "running") return "turn"
    if (session.backgroundTasks) return "background-tasks"
    if (nativeAgents?.agents.some(isBusyProviderWork)) return "native-agents"
    if (goalWorking(goal)) return "goal"
    if (resident.opening || resident.transferring) return "changing"
    if (requests.some((request) => request.status === "queued" || request.status === "dispatching")) return "queued"
    return undefined
  }

  /** What keeps a resting provider out of idle cleanup, the first found; undefined when only its idle window does. */
  private holdOf(resident: Resident, preparing = false): ProviderHold | undefined {
    const binding = activeBinding(resident)
    if (!binding || binding.lost || !resident.connections.has(binding.id)) return "not-resumable"
    if (resident.composing) return "composing"
    const hold = this.hibernationBlock(resident, preparing) ?? this.held(resident)
    if (hold) return hold
    if (this.attentionUntil(resident)) return "watched"
    const { dependencies, moves } = this.access
    const { id, cwd } = resident.snapshot.session
    if (dependencies.workspaceBusy?.(id, cwd)) return "workspace-busy"
    if (moves.idleOwner(resident) === undefined || moves.ownerCheck(resident) !== undefined) return "owner-check"
    return undefined
  }

  private attentionUntil(resident: Resident): number {
    const { dependencies } = this.access
    const { id } = resident.snapshot.session
    return dependencies.agents?.()?.watchedUntil?.(id) ?? 0
  }

  private idleOwner(resident: Resident): number | undefined {
    const { dependencies, moves } = this.access
    const { id, cwd } = resident.snapshot.session
    const owner = moves.idleOwner(resident)
    if (owner === undefined || dependencies.workspaceBusy?.(id, cwd) || moves.ownerCheck(resident) !== undefined) return undefined
    return owner
  }

  canHibernate(resident: Resident, preparing = false, recoverAccount = false): boolean {
    return this.hibernationBlock(resident, preparing, recoverAccount) === undefined
  }

  /** What keeps the provider from hibernating now, the first found; undefined when it can. */
  private hibernationBlock(resident: Resident, preparing = false, recoverAccount = false): ProviderHold | undefined {
    const binding = activeBinding(resident)
    const driver = this.access.dependencies.driver(binding?.provider ?? "")
    const { session, permissions, control, requests, goal, nativeAgents } = resident.snapshot
    if (!resident.driver || !resumes(driver) || session.connection !== "connected") return "not-resumable"
    if (!atRest(session)) return "turn"
    if (session.backgroundTasks) return "background-tasks"
    if (!binding?.nativeId || !binding.path) return "no-record"
    if (resident.opening || resident.closing || (resident.hibernating && !preparing) || resident.waking || resident.transferring ||
      resident.checkpointing || resident.rewinding) return "changing"
    if (resident.autoContinue || resident.goalContinue || goalWorking(goal)) return "continuing"
    if (resident.sideAnswer) return "turn"
    if (permissions.length || control?.asks?.length) return "waiting-on-person"
    // A session needs a record to open again from: one a turn here wrote, or the one it resumed.
    if (!recoverAccount && !binding.resumed && !requests.some((request) => request.status === "completed" || request.status === "interrupted")) return "no-record"
    if (requests.some((request) =>
      request.status === "dispatching" ||
      (request.status === "queued" && !this.access.moves.holdsQueued(resident) &&
        !(recoverAccount && (!request.nativeDelivery || request.nativeDelivery.evidence.kind === "not-accepted"))))) return "queued"
    // A watcher it armed (Claude's Monitor) is ambient, so no level counts it, but it lives in the provider's process:
    // closing that ends the watcher, and then nothing wakes the session when what it watches happens. One past the
    // ceiling without word of it is no longer believed (`heldWork`).
    if (heldWork(nativeAgents, this.access.dependencies.now?.() ?? Date.now()).length) return "watcher"
    return undefined
  }

  scheduleHibernation(
    resident: Resident,
    enforceWarmLimit = true
  ): void {
    const { dependencies } = this.access
    if (resident.driver && dependencies.accountRemoving?.(conversationControl(resident).activeBindingId) &&
      this.canHibernate(resident, false, true)) {
      this.clearHibernationTimer(resident)
      void this.access.retireFromAccount(resident)
      return
    }
    if (!this.canHibernate(resident) || this.held(resident)) {
      this.clearHibernationTimer(resident)
      this.recheckHeld(resident)
      return
    }
    const now = dependencies.now?.() ?? Date.now()
    resident.idleSince ??= now
    if (this.idleOwner(resident) === undefined) {
      this.clearHibernationTimer(resident, false)
      this.recheckHeld(resident)
      return
    }
    if (resident.retireWhenIdle && enforceWarmLimit && this.idle(resident)) {
      void this.hibernate(resident, "thread-archived", true)
      return
    }
    if (resident.idleTimer) clearTimeout(resident.idleTimer)
    const idleMs = this.idleMs(resident)
    const idleAt = resident.idleSince + idleMs
    const renewBy = this.renewBy(resident)
    // After an unsuccessful retirement, an expired renewal must not start a loop of immediate checkpoint reads.
    const renews = !resident.composing && renewBy !== undefined && renewBy < idleAt && (enforceWarmLimit || renewBy > now)
    const deadline = Math.max(this.attentionUntil(resident), renews ? renewBy : idleAt)
    resident.idleTimer = setTimeout(() => {
      resident.idleTimer = undefined
      resident.composing = false
      if (this.attentionUntil(resident)) this.scheduleHibernation(resident, false)
      else if (this.idle(resident)) void this.hibernate(resident, renews ? "process-renewal" : "idle-timeout", true)
    }, Math.max(0, deadline - now))
    resident.idleTimer.unref?.()
    dependencies.cameToRest?.()
    if (enforceWarmLimit) this.enforceWarmLimit()
  }

  /** The idle providers kept warm now: a test's fixed number, else the machine's as it reads now, else the floor. */
  private warmLimit(): number {
    const { dependencies } = this.access
    return dependencies.providerWarmLimit ?? dependencies.warmLimit?.() ?? PROVIDER_WARM_LIMIT
  }

  /** The harnesses with a provider idle and warm now. */
  warmHarnesses(): Set<string> {
    const harnesses = new Set<string>()
    for (const resident of this.access.residents()) if (this.canHibernate(resident)) harnesses.add(resident.snapshot.session.harness)
    return harnesses
  }

  /** How many providers the pool can release now. */
  warmCount(): number {
    let count = 0
    for (const resident of this.access.residents()) if (this.idle(resident)) count += 1
    return count
  }

  /**
   * Hibernates the idle providers past the number kept warm, the longest idle first. Asked as a provider comes to
   * rest, and whenever the number may have dropped under them (memory pressure), so the excess doesn't wait for the
   * next turn's end. Only idle candidates count against the limit.
   */
  enforceWarmLimit(reason = "warm-pool-limit"): void {
    const warm = [...this.access.residents()]
      .filter((candidate) => this.idle(candidate))
      .sort(
        (left, right) =>
          (left.idleSince ?? Number.POSITIVE_INFINITY) -
          (right.idleSince ?? Number.POSITIVE_INFINITY)
      )
    const excess = warm.slice(0, Math.max(0, warm.length - this.warmLimit()))
    for (const candidate of excess) void this.hibernate(candidate, reason, true)
    this.access.dependencies.warmKept?.(warm.length - excess.length)
  }

  hibernate(resident: Resident, reason: string, idle = false): Promise<void> {
    if (resident.hibernating) return resident.hibernating
    const operation = this.hibernateNow(resident, reason, idle)
      .catch((error) => {
        hostWarn("residency", "hibernate failed", {
          conversation: resident.snapshot.session.id,
          harness: resident.snapshot.session.harness,
          error: errorMessage({ error }),
        })
      })
      .finally(() => {
        if (resident.hibernating === operation) {
          resident.hibernating = undefined
          if (this.canHibernate(resident))
            this.scheduleHibernation(resident, false)
        }
      })
    resident.hibernating = operation
    return operation
  }

  private async hibernateNow(
    resident: Resident,
    reason: string,
    idle: boolean
  ): Promise<void> {
    // Input that never reached the provider waits through these, for the provider that starts next (on the new account,
    // folder or values).
    const recoverAccount = reason === "account-change" || reason === "folder-removed" || reason === "environment" || reason === "access-change"
    if (!this.canHibernate(resident, false, recoverAccount)) return
    const binding = activeBinding(resident)
    if (!binding?.nativeId || !binding.path) return
    const { dependencies } = this.access
    const { snapshot, driver, generation, idleSince } = resident
    const id = snapshot.session.id
    const owner = idle ? this.idleOwner(resident) : undefined
    if (idle && owner === undefined) return
    const connections = [...resident.connections].map(([key, connection]) =>
      ({ key, connection, generation: resident.bindingGenerations.get(key) }))
    const sameRuntime = (expected: number) =>
      this.access.resident(id) === resident && resident.generation === expected && resident.driver === driver &&
      connections.length === resident.connections.size && connections.every(entry =>
        resident.connections.get(entry.key) === entry.connection && resident.bindingGenerations.get(entry.key) === entry.generation)
    const ready = () => {
      const current = activeBinding(resident)
      return sameRuntime(generation) && current?.id === binding.id && current.provider === binding.provider &&
        current.path === binding.path && current.nativeId === binding.nativeId && resident.snapshot.blocks === snapshot.blocks &&
        !resident.updates.length && (idle ? this.idle(resident, owner) : this.canHibernate(resident, true, recoverAccount))
    }
    this.clearHibernationTimer(resident)
    const checkpoint = await dependencies.checkpoint?.(binding.path, binding.provider)
    // Don't stamp a changed transcript with the old read. Flushing can itself notify a caller that brings new work.
    if (!ready()) return
    if (dependencies.checkpoint) {
      if (!checkpoint) return
      const control = conversationControl(resident)
      resident.snapshot = {
        ...resident.snapshot,
        control: {
          ...control,
          bindings: control.bindings.map(candidate => candidate.id === binding.id
            ? { ...candidate, checkpoint, coveredBlocks: snapshot.blocks.length }
            : candidate),
        },
      }
      this.access.flush(resident)
      if (!ready()) return
    }
    const retiringGeneration = ++resident.generation
    // Start closing in this turn. A deferred callback would leave a gap after the final check.
    const closes = await Promise.allSettled(connections.map(async ({ key, connection }) => connection.driver.close(key)))
    if (!sameRuntime(retiringGeneration)) return
    // A process whose close failed hibernates as a closed one does: its admission closes it again until it's gone, and
    // the wake that follows waits for that (`AdmittedLiveDriver.lingering`). Only one nothing closes again keeps the provider as it was.
    const kept = closes.find((result, index) => {
      const { key: bindingId, connection } = connections[index]
      return result.status === "rejected" && !connection.driver.lingering?.(bindingId)
    })
    if (kept?.status === "rejected") {
      if (resident.generation === retiringGeneration)
        resident.generation = generation
      throw kept.reason
    }
    const confirmed = !closes.some((result) => result.status === "rejected")
    if (!confirmed)
      hostWarn("residency", "a provider whose close failed hibernates; Mako closes its process again by itself", {
        conversation: resident.snapshot.session.id,
        harness: resident.snapshot.session.harness,
        reason,
      })
    // Read once the close is confirmed, so whatever the harness wrote as it closed is in it.
    const closedAt = confirmed ? await dependencies.checkpoint?.(binding.path, binding.provider) : undefined
    await Promise.all(
      connections.map(({ key: bindingId }) =>
        revokeTools(this.access.dependencies, bindingId, resident.snapshot.session.id, true)
      )
    )
    if (!sameRuntime(retiringGeneration)) return
    resident.connections.clear()
    resident.driver = null
    resident.closedCleanly = closedAt === undefined ? undefined : { bindingId: binding.id, checkpoint: closedAt }
    // Closed before its idle window ended, the process would still be running on what it started with until then.
    if (resident.startedWith)
      resident.startedWith.until = resident.startedWith.bindingId === binding.id && idleSince !== undefined
        ? idleSince + this.idleMs(resident)
        : undefined
    this.access.noteWork(resident)
    resident.snapshot = {
      ...resident.snapshot,
      nativeAgents: disconnectNativeAgents(resident.snapshot.nativeAgents),
      // A failed one keeps its failure to show: the process that held it is all that goes.
      session: resident.snapshot.session.status === "failed"
        ? { ...resident.snapshot.session, connection: "hibernated" }
        : { ...resident.snapshot.session, connection: "hibernated", status: "ready", error: undefined },
    }
    this.access.flush(resident)
    hostLog("residency", "provider hibernated", {
      conversation: resident.snapshot.session.id,
      harness: resident.snapshot.session.harness,
      nativeId: binding.nativeId,
      reason,
    })
  }

  /** Reconnect an idle conversation whose native session can resume, as a follow-up would. */
  async reopen(resident: Resident): Promise<void> {
    if (resident.driver || resident.snapshot.session.status === "closed") return
    await this.access.locateNativePath(resident)
    if (!resident.driver && this.reopens(resident)) await this.wake(resident)
  }

  /** Whether an unconnected conversation resumes on wake; a disconnected one with a recorded session becomes hibernated. */
  reopens(resident: Resident): boolean {
    // Waking resumes the session, and the ledger's rule may refuse that (`SessionMemory.resumeRefusal`): a send then goes on from the transcript through a transfer, as the plan said.
    if (this.access.dependencies.memory?.resumeRefusal()) return false
    const binding = activeBinding(resident)
    if (resident.snapshot.session.connection === "disconnected" && binding?.nativeId && binding.path) {
      resident.snapshot = { ...resident.snapshot, session: { ...resident.snapshot.session, connection: "hibernated" } }
      this.access.flush(resident)
    }
    return resident.snapshot.session.connection === "hibernated"
  }

  /**
   * The Thread's values the provider this wake replaces started with, when the wake may start with them unread: the
   * same binding in the same folder under the same title and placement, and woken before the idle window it was
   * hibernated inside has ended. Until then the closed process would itself still be running on them, so the wake is
   * no staler than staying warm was; past it, a successor would have read them again, and so does the wake.
   */
  private keptEnvironment(resident: Resident, bindingId: string): ThreadEnvironment | undefined {
    const kept = resident.startedWith
    const { session } = resident.snapshot
    const now = this.access.dependencies.now?.() ?? Date.now()
    if (!kept || kept.until === undefined || now >= kept.until || kept.bindingId !== bindingId || kept.cwd !== session.cwd || kept.title !== session.title) return undefined
    const placed = this.access.dependencies.threads?.journalPlacement(session.id)
    if (placed?.thread !== kept.environment.thread || (placed !== undefined && placed.session !== kept.environment.session)) return undefined
    return kept.environment
  }

  wake(resident: Resident, ahead = false): Promise<void> {
    if (resident.waking) {
      // A wake whose start waits for its binding's earlier process to close (`AdmittedLiveDriver.lingering`): asked
      // again now (the person typing, a message on its way), that process is closed again at once.
      const binding = activeBinding(resident)
      if (binding) void this.access.dependencies.driver(binding.provider)?.lingering?.(binding.id)
      return resident.waking
    }
    const hibernating = resident.hibernating
    const conversation = resident.snapshot.session.id
    liveStep(conversation, "wake", "begin")
    const operation = (async () => {
      if (hibernating) liveStep(conversation, "hibernation ending", "begin")
      await hibernating
      if (hibernating) liveStep(conversation, "hibernation ending", "end")
      await this.wakeNow(resident, ahead)
    })().finally(() => {
      liveStep(conversation, "wake", "end")
      if (resident.waking === operation) {
        resident.waking = undefined
        this.access.drain(resident)
        // A wake nothing was sent after (a draft given up, a message refused on its way) rests from now: while it was
        // waking nothing could arm its idle window, and without one it would stay warm, uncounted by age, for good.
        this.scheduleHibernation(resident)
      }
    })
    resident.waking = operation
    return operation
  }

  /**
   * Who may have `binding`'s session open, read once for a wake, once Mako's own process for it is gone
   * (`ownProcessesGone`).
   *
   * The probe is skipped when all three hold: this host closed the binding's process itself with every close confirmed
   * (`Resident.closedCleanly`, set only by hibernation, so never after a crash or a restart), the record is exactly as
   * that close left it, and the harness refuses a second writer on its own (`refusesSecondWriter`). Nothing has written
   * the session since Mako let go, and a program that opened it without writing makes the harness refuse Mako's resume,
   * which holds the message as busy. Without the refusal the probe still runs, beside the launch's preparation.
   */
  private async ownershipVerdict(resident: Resident, binding: ProviderBinding, driver: AdmittedLiveDriver): Promise<ResumeVerdict | undefined> {
    const { dependencies } = this.access
    const conversation = resident.snapshot.session.id
    await ownProcessesGone(dependencies, binding, conversation)
    const closed = resident.closedCleanly
    resident.closedCleanly = undefined
    if (closed?.bindingId === binding.id && binding.path && driver.resume.kind === "native" && driver.resume.refusesSecondWriter &&
      await dependencies.checkpoint?.(binding.path, binding.provider) === closed.checkpoint) {
      hostLog("residency", "ownership probe skipped: Mako closed the session and nothing has written it since", { conversation, harness: binding.provider })
      return { kind: "resumable", record: compareNativeCheckpoint(binding.checkpoint, closed.checkpoint) }
    }
    return dependencies.resumeVerdict?.(binding)
  }

  /** The tools a launch is granted and the Thread's values it starts with, read side by side. */
  private async prepareLaunch(resident: Resident, bindingId: string): Promise<{ conversationTools: Awaited<ReturnType<NonNullable<LiveAccess["dependencies"]["tools"]>>>; threadEnvironment: ThreadEnvironment | undefined; cwd: string; title: string | undefined }> {
    const { dependencies } = this.access
    const { id, title, cwd } = resident.snapshot.session
    liveStep(id, "launch tools and environment", "begin")
    const [conversationTools, threadEnvironment] = await Promise.all([
      dependencies.tools?.(bindingId, id),
      this.keptEnvironment(resident, bindingId) ?? dependencies.threadEnvironment?.(id, title, cwd),
    ])
    liveStep(id, "launch tools and environment", "end")
    return { conversationTools, threadEnvironment, cwd, title }
  }

  private async wakeNow(resident: Resident, ahead = false): Promise<void> {
    const { dependencies } = this.access
    // A finished Fin's retired worktree is made again first, where it was: awaited only when there is one, and what
    // the wake depends on is read after it.
    const restoring = this.access.restoreRetiredWorktree(resident)
    if (restoring) {
      await restoring
      // A worktree made again is not the folder the last start read its values in.
      if (resident.startedWith) resident.startedWith.until = undefined
    }
    if (
      !this.access.moves.executes(resident) ||
      this.access.moves.ownerCheck(resident) !== undefined ||
      resident.driver ||
      resident.snapshot.session.connection !== "hibernated" ||
      resident.snapshot.session.status === "closed"
    )
      return
    // The drain after this wake lets the transfer open its own session. Opening it here first would
    // make the crash check see our own process holding the native file on every retry.
    if (transferGoesFirst(this.access.pending(resident), resident.snapshot.requests)) return
    const binding = activeBinding(resident)
    const driver = dependencies.driver(binding?.provider ?? "")
    if (
      !binding?.nativeId ||
      !binding.path ||
      !driver ||
      !resumes(driver) ||
      !driver.available(dependencies.appPath)
    ) {
      const message =
        "The hibernated provider has no resumable native session"
      resident.snapshot = {
        ...resident.snapshot,
        session: {
          ...resident.snapshot.session,
          connection: "disconnected",
          status: "failed",
          error: message,
          failureEvidence: { kind: "resume-failed", source: "host" },
        },
        requests: this.access.failedStart(resident, { error: new HostFailureError("resume-failed", message) }, true),
      }
      this.access.flush(resident)
      return
    }
    this.access.returnFromRemovedWorktree(resident)
    const generation = ++resident.generation
    const stop = this.access.stopMark(resident.snapshot.session.id)
    resident.opening = true
    resident.driver = driver
    resident.snapshot = {
      ...resident.snapshot,
      session: {
        ...resident.snapshot.session,
        connection: "starting",
        status: "starting",
        error: undefined,
      },
    }
    this.access.flush(resident)
    let held = false
    let startedSession: LiveSessionState | undefined
    const conversation = resident.snapshot.session.id
    // Nothing below depends on another until the launch: who may have the session open is read (after Mako's own
    // process for it has gone) while the tools are granted and the Thread's values read. In series they took the probe's
    // time and then the preparation's on every wake (5–11 s for Codex).
    const verdict = this.ownershipVerdict(resident, binding, driver)
    const preparing = this.prepareLaunch(resident, binding.id)
    void verdict.catch(() => undefined)
    void preparing.catch(() => undefined)
    // A wake that stops before its launch hands back the tools it was granted, as hibernation does.
    const unprepared = () => preparing.then(() => revokeTools(dependencies, binding.id, conversation, true), () => undefined)
    try {
      const request = resident.snapshot.requests.find((request) => request.status === "queued")
      if (!await stagedWait(conversation, "cut reconciled", () => this.access.reconcileCut(resident, request?.continues, () => verdict))) {
        await unprepared()
        if (resident.generation === generation && !resident.closing && !resident.driver) {
          const completed = request && resident.snapshot.requests.find((candidate) => candidate.id === request.continues?.requestId)?.status === "completed"
          resident.snapshot = { ...resident.snapshot, session: { ...resident.snapshot.session, status: "ready", connection: "hibernated" },
            requests: completed ? resident.snapshot.requests.map((candidate) => candidate === request ? { ...candidate, status: "canceled" as const } : candidate) : resident.snapshot.requests }
          this.access.flush(resident)
          if (completed && request?.continues) {
            this.access.restartContinued(resident.snapshot.session.id, request.continues.requestId)
            if (resident.snapshot.requests.some((candidate) => candidate.status === "queued")) await this.wakeNow(resident)
          }
        }
        return
      }
      const verdictRead = await stagedWait(conversation, "resume verdict", () => verdict)
      // Inspection is awaited: Stop, close, or a different binding may have won while it read the record.
      if (resident.generation !== generation || resident.closing || activeBinding(resident)?.id !== binding.id) {
        await unprepared()
        return
      }
      if (!this.access.moves.executes(resident))
        throw new Error("Execution ownership changed while preparing native recovery.")
      // This Mac began asking its account who runs the Session while the record was read (back after being away): nothing
      // runs until it's heard, as dispatch waits (`holdForOwner`). The session goes back to sleep with its queue, each
      // message saying it waits for that, and `ownerChecked` wakes it again once it's heard.
      if (this.access.moves.ownerCheck(resident) !== undefined) {
        await unprepared()
        resident.driver = null
        resident.opening = false
        const since = Date.now()
        resident.snapshot = {
          ...resident.snapshot,
          session: { ...resident.snapshot.session, connection: "hibernated", status: "ready" },
          requests: resident.snapshot.requests.map((request) => (request.status === "queued" && !request.ownerCheck ? { ...request, ownerCheck: { since } } : request)),
        }
        this.access.flush(resident)
        return
      }
      if (verdictRead?.kind === "closed" || (verdictRead?.kind === "unavailable" && verdictRead.lost === true)) {
        await unprepared()
        // No process was opened. A confirmed closed/lost record goes on through the session's own reconnect transfer, on
        // the same harness and account. Merely unreadable records and unverified owners still refuse below.
        resident.driver = null
        resident.opening = false
        resident.snapshot = { ...resident.snapshot, session: { ...resident.snapshot.session, connection: "hibernated", status: "ready" } }
        this.access.flush(resident)
        const first = resident.snapshot.requests.find((request) => request.status === "queued")
        // A prewarm without a message starts no replacement. The next actual send can make this decision again.
        if (!first || this.access.stopMark(resident.snapshot.session.id) !== stop) return
        // It goes on as a resend would: the session's own reconnect, its record weighed again there (`reconnectQueued`).
        this.access.reconnectQueued(resident.snapshot.session.id, first.id, () => resident.generation === generation &&
          this.access.stopMark(resident.snapshot.session.id) === stop &&
          activeBinding(resident)?.id === binding.id &&
          resident.snapshot.requests.some((request) => request.id === first.id && request.status === "queued"))
        return
      }
      if (!verdictRead || !resumable(verdictRead, "moved"))
        throw reconnectError(verdictRead)
      if (resident.generation !== generation || resident.closing) {
        await unprepared()
        return
      }
      if (!this.access.moves.executes(resident)) throw new Error("Execution ownership changed while preparing native recovery.")
      dependencies.memory?.hold(
        binding.provider,
        binding.nativeId,
        resident.snapshot.session.id
      )
      held = true
      const modeId =
        resident.snapshot.session.currentMode ?? binding.modeId
      const tuning =
        resident.snapshot.requests.find(
          (request) => request.status === "queued"
        )?.tuning ??
        resident.snapshot.session.settings ??
        binding.tuning
      const { conversationTools, threadEnvironment, cwd, title } = await preparing
      noteStartedWith(resident, binding.id, cwd, title, threadEnvironment)
      // Close or an ownership move may have happened during asynchronous preparation.
      // Keep this check and start in the same event-loop turn.
      if (resident.generation !== generation || resident.closing) {
        if (held) releaseHold(dependencies.memory, binding.provider, binding.nativeId, resident.snapshot.session.id)
        held = false
        await unprepared()
        return
      }
      if (!this.access.moves.executes(resident)) throw new Error("Execution ownership changed while preparing native recovery.")
      const session = await stagedCall(resident.snapshot.session.id, "driver.start", () => nativeStart(resident, driver, binding.id, () => driver.start(resident.snapshot.session.cwd, {
        unattended: dependencies.unattended,
        conversationId: binding.id,
        resume: binding.nativeId,
        observedAgents: resident.snapshot.nativeAgents?.agents.filter((agent) => agent.bindingId === binding.id && agent.provider === binding.provider),
        observedApprovals: knownApprovalOccurrences(conversationControl(resident), binding.id),
        observedUsage: restorableTotals(resident.snapshot.session, binding),
        threadPath: binding.path,
        title: resident.snapshot.session.title,
        tuning,
        modeId,
        // The level the process launches at, else the one Plan returns to, which the driver can only learn here.
        launchModeId: resident.snapshot.session.launchMode ?? resident.snapshot.session.planReturn,
        emit: this.access.driverEvents(resident, binding.id),
        mcpSnapshot: dependencies.mcpSnapshot
          ? () =>
              dependencies.mcpSnapshot!(resident.snapshot.session.cwd, driver.provider)
          : undefined,
        conversationTools,
        threadEnvironment,
        nativeRouting: launchRouting(dependencies, resident.snapshot.session.id, conversationTools),
        finStop: launchFinStop(dependencies, resident.snapshot.session.id, conversationTools),
        keptNotes: launchKeptNotes(dependencies, resident.snapshot.session.id),
        promptSuggestions: launchSuggestions(dependencies, resident.snapshot.session.id),
        nativeCalls: launchCalls(dependencies, resident.snapshot.session.id, resident.snapshot.session.cwd, conversationTools, threadEnvironment),
        pinnedAccount: launchAccount(resident, binding.provider),
      })))
      startedSession = session
      if (resident.generation !== generation) {
        await driver.close(binding.id)
        await revokeTools(dependencies, binding.id, resident.snapshot.session.id)
        if (held)
          releaseHold(
            dependencies.memory,
            binding.provider,
            binding.nativeId,
            resident.snapshot.session.id
          )
        return
      }
      if (
        session.status !== "ready" ||
        session.connection !== "connected"
      )
        throw new Error("The provider did not become ready while waking")
      if (session.nativeId !== binding.nativeId)
        throw new Error(
          "The provider returned a different session while waking. The saved conversation was not replaced."
        )
      await stagedWait(resident.snapshot.session.id, "native verification", () => verifyRecoveredSession(binding, session, driver))
      if (
        modeId &&
        modeId !== session.currentMode &&
        !session.modes.some((mode) => mode.id === modeId)
      )
        throw new Error(
          "The saved agent mode is no longer available after waking"
        )
      if (modeId && modeId !== session.currentMode)
        await stagedCall(resident.snapshot.session.id, "driver.setMode", () => driver.setMode(binding.id, modeId))
      if (resident.generation !== generation) {
        await driver.close(binding.id)
        await revokeTools(dependencies, binding.id, resident.snapshot.session.id)
        if (held)
          releaseHold(
            dependencies.memory,
            binding.provider,
            binding.nativeId,
            resident.snapshot.session.id
          )
        return
      }
      const connected = {
        ...session,
        id: resident.snapshot.session.id,
        title: session.title ?? resident.snapshot.session.title,
        currentMode: modeId ?? session.currentMode,
      }
      resident.connections.set(binding.id, {
        driver,
        session: { ...connected, id: binding.id },
      })
      resident.snapshot = { ...resident.snapshot, session: connected }
      updateBinding(dependencies, resident, connected)
      const control = conversationControl(resident)
      resident.snapshot = {
        ...resident.snapshot,
        control: {
          ...control,
          bindings: control.bindings.map((candidate) =>
            candidate.id === binding.id
              ? {
                  ...candidate,
                  tuning: connected.settings ?? tuning,
                  modeId: connected.currentMode ?? modeId,
                }
              : candidate
          ),
        },
      }
      resident.opening = false
      this.access.flush(resident)
      hostLog("residency", "provider woke", {
        conversation: resident.snapshot.session.id,
        harness: binding.provider,
        nativeId: binding.nativeId,
      })
      this.access.drain(resident)
      this.scheduleHibernation(resident)
    } catch (error) {
      const closed = await Promise.resolve(driver.close(binding.id)).then(
        () => true,
        () => false
      )
      // A grant still on its way when the wake failed is revoked once it lands, not before.
      await preparing.catch(() => undefined)
      await revokeTools(dependencies, binding.id, resident.snapshot.session.id)
      if (closed && held)
        releaseHold(
          dependencies.memory,
          binding.provider,
          binding.nativeId,
          resident.snapshot.session.id
        )
      // A process whose close failed is let go as a closed one is, its hold kept: its admission closes it again until
      // it's gone, and the next wake's start waits for that (`AdmittedLiveDriver.lingering`). Held on to, the conversation stayed
      // opening for good: nothing drained, switched or woke it (2026-12-10).
      const letGo = closed || Boolean(driver.lingering?.(binding.id))
      if (!letGo) {
        resident.driver = driver
        resident.opening = true
        if (startedSession)
          resident.connections.set(binding.id, {
            driver,
            session: startedSession,
          })
      }
      if (resident.generation !== generation) return
      const message = errorMessage({ error })
      if (letGo) {
        resident.driver = null
        resident.connections.delete(binding.id)
        resident.opening = false
        this.access.noteWork(resident)
      }
      // Its harness said it has no such session (agy's "Session not found"): nothing reopens it, so the queue goes on in a
      // new session handed the whole conversation, through the session's own reconnect, which now reads it as lost.
      const first = resident.snapshot.requests.find((request) => request.status === "queued")
      if (letGo && first && this.access.stopMark(resident.snapshot.session.id) === stop &&
        classifyStartFailure(message, true, failureEvidenceOf({ error })) === "session-lost" && markSessionLost(resident)) {
        resident.snapshot = { ...resident.snapshot, session: { ...resident.snapshot.session, connection: "hibernated", status: "ready", error: undefined, failureEvidence: undefined } }
        this.access.flush(resident)
        hostWarn("residency", "the session its harness no longer has goes on in a new one with the conversation", {
          conversation: resident.snapshot.session.id, harness: binding.provider, nativeId: binding.nativeId, error: message,
        })
        this.access.reconnectQueued(resident.snapshot.session.id, first.id, () => resident.generation === generation &&
          this.access.stopMark(resident.snapshot.session.id) === stop &&
          activeBinding(resident)?.id === binding.id &&
          resident.snapshot.requests.some((request) => request.id === first.id && request.status === "queued"))
        return
      }
      const requests = this.access.failedStart(resident, { error }, true)
      // A message that goes again by itself leaves the session asleep, not failed: the next attempt wakes it. So does a
      // wake ahead of a message not yet queued: that message's own wake meets the same failure, and holds it to retry.
      const waits = retriesBegun(resident.snapshot.requests, requests) || folderHeld(resident.snapshot.requests, requests) ||
        (ahead && !resident.snapshot.requests.some((request) => request.status === "queued"))
      resident.snapshot = {
        ...resident.snapshot,
        session: {
          ...resident.snapshot.session,
          connection: letGo ? (waits ? "hibernated" : "disconnected") : "connected",
          nativeId: letGo ? binding.nativeId : resident.snapshot.session.nativeId,
          nativePath: letGo ? binding.path : resident.snapshot.session.nativePath,
          executionContext: letGo ? binding.executionContext : resident.snapshot.session.executionContext,
          status: waits ? "ready" : "failed",
          error: waits ? undefined : message,
          failureEvidence: waits ? undefined : failureEvidenceOf({ error }),
        },
        requests,
      }
      this.access.flush(resident)
      hostWarn("residency", "provider wake failed", {
        conversation: resident.snapshot.session.id,
        harness: binding.provider,
        nativeId: binding.nativeId,
        error: message,
        ...waits && { retries: true },
        ...ahead && { ahead: true },
      })
    }
  }
}
