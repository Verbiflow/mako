import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { edgeStopped } from "../contracts/agents.js"
import { disconnectNativeAgents } from "../contracts/native-agents.js"
import { autoContinueCandidate } from "../contracts/turn-continuation.js"
import type { LiveRequest } from "../contracts/live-conversations.js"
import { stoppedWork } from "./interrupted-turn.js"
import { answersAnotherThread } from "./thread-replies.js"
import type { LiveActions } from "./live-actions.js"
import type { LiveApprovals } from "./live-approvals.js"
import { recordCutOff } from "./live-auto-continue.js"
import { releaseHold } from "./live-ledger.js"
import type { LiveRecords } from "./live-records.js"
import type { LiveRestarts } from "./live-restarts.js"
import { revokeTools, type LiveAccess, type Resident } from "./live-runtime.js"
import { interruptRequests, unhandedRequest } from "./live-settlement.js"
import type { LiveTransfers } from "./live-transfers.js"

type ClosingAccess = Pick<LiveAccess,
  "dependencies" | "reclaims" | "require" | "resident" | "control" | "flush" | "noteWork" | "drain" | "clearHibernationTimer" | "declineAutoContinue">

/** The parts closing a conversation settles. */
export interface ClosingParts {
  records: LiveRecords
  actions: LiveActions
  approvals: LiveApprovals
  transfers: LiveTransfers
  restarts: LiveRestarts
}

/** How long journals close in one go as the host stops, before the loop turns (`stop`). */
const CLOSE_SLICE_MS = 8

/** Conversations closing: one at a time on Close, all of them when the host leaves. */
export class LiveClosing {
  private readonly access: ClosingAccess
  private readonly parts: ClosingParts
  private shutdown?: Promise<void>

  constructor(access: ClosingAccess, parts: ClosingParts) {
    this.access = access
    this.parts = parts
  }

  close(id: string, forExit = false): Promise<void> {
    const resident = this.access.require(id)
    // A Close under way answers for one asked meanwhile, and no longer: what opened since is the next Close's to close.
    if (resident.closeOperation) return resident.closeOperation
    const operation = this.closeResident(resident, id, forExit)
    resident.closeOperation = operation
    const done = () => {
      if (resident.closeOperation === operation)
        resident.closeOperation = undefined
    }
    void operation.then(done, done)
    return operation
  }

  async closeForExit(ids = this.parts.records.ids()): Promise<void> {
    const results = await Promise.allSettled(ids.map(async (id) => {
      const resident = this.access.resident(id)
      if (!resident) return
      const closed = resident.snapshot.session.status === "closed" &&
        !resident.driver &&
        !resident.connections.size &&
        !resident.opening &&
        !resident.hibernating &&
        !resident.waking &&
        !resident.transferOperation
      if (!closed) {
        resident.snapshot = { ...resident.snapshot, requests: resident.snapshot.requests.map((request) => request.status === "queued" ? { ...request, status: "held" } : request) }
        // The next host continues ordinary Threads by default, and Fins/Apexes regardless of that setting.
        this.cutForNextHost(resident)
        this.access.flush(resident)
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        // A process whose close failed is waited for too: the next host knows nothing of it, and would start its
        // session beside it. Its admission closes it again by itself meanwhile (`AdmittedLiveDriver.lingering`).
        const done = (closed ? Promise.resolve() : this.close(id, true)).then(() => this.lingering(resident))
        await Promise.race([done, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("A provider did not finish closing. Mako stayed open; wait for it to settle before trying again.")), 30_000) })])
      } finally { clearTimeout(timer) }
    }))
    const failure = results.find((result) => result.status === "rejected")
    if (failure?.status === "rejected") throw failure.reason
  }

  /** Settles once no process of the conversation's bindings lingers after a close of it failed. */
  private async lingering(resident: Resident): Promise<void> {
    const { dependencies } = this.access
    await Promise.all(this.access.control(resident).bindings.map((binding) => dependencies.driver(binding.provider)?.lingering?.(binding.id)))
  }

  /**
   * A turn still running now is cut short by this host, on purpose. The
   * journal says so, with the moment, so the next host does not read it as a
   * crash and the transcript can offer to continue the turn; what's returned
   * is the turn to leave for that host. An idle conversation is left as it
   * is, so stopping writes nothing for it. The background work it had sent off
   * ends with the harness's process, and the request names it, as the
   * continuation will tell the agent.
   */
  private cutForNextHost(resident: Resident): void {
    // One never handed its harness is no turn to continue: it waits, as those queued do, to be sent again.
    resident.snapshot = { ...resident.snapshot, requests: resident.snapshot.requests.map(unhandedRequest) }
    const running = resident.snapshot.requests.find((request) => request.status === "dispatching")
    if (!running) return undefined
    const stopped = stoppedWork(resident.snapshot, true)
    resident.snapshot = {
      ...resident.snapshot,
      requests: interruptRequests(
        resident.snapshot.requests,
        "host-quit",
        "Mako closed while this turn was running"
      ).map((request) => request.id === running.id && request.interruption && stopped.length ? { ...request, interruption: { ...request.interruption, stopped } } : request),
    }
    recordCutOff(resident, running.id, this.access.dependencies.root)
    if (autoContinueCandidate(resident.snapshot.requests.filter((request) => request.status !== "queued"), true)?.id !== running.id) return undefined
    const waiting = resident.snapshot.requests.flatMap((request) =>
      (request.status === "queued" || request.status === "held") && request.inputDigest && !request.pause && !request.editing && !request.signIn && !request.retry && !request.wake
        ? [{ id: request.id, inputDigest: request.inputDigest }] : [])
    // Publish intent before the healed journal or a slow provider close can outlive this host.
    const always = this.inTree(resident) || answersAnotherThread(this.access.dependencies.threads, resident.snapshot.session.id, resident.snapshot.requests, running.id)
    this.parts.restarts.leave([{ conversationId: resident.snapshot.session.id, requestId: running.id, waiting, ...(always && { always: true as const }) }])
  }

  /**
   * Whether Mako's exit now would cut this conversation's running turn and the next start continue it by itself, as
   * `cutForNextHost` decides it: a Fin's or an Apex's always, a Thread answering another's always, any other Thread's
   * while the person keeps continuing on, and never past three continuations in a row. A safe-point install hands off
   * only such turns (`AutoUpdateLifecycle.handsOff`).
   */
  continuesAfterExit(resident: Resident): boolean {
    const running = resident.snapshot.requests.find((request) => request.status === "dispatching")
    if (!running) return false
    // Judged as the exit would leave it: cut short by Mako's exit, then the next start's own rule.
    const cut = resident.snapshot.requests.map((request): LiveRequest => request.id === running.id ? { ...request, status: "interrupted", interruption: { reason: "host-quit", at: Date.now() } } : request)
    if (autoContinueCandidate(cut.filter((request) => request.status !== "queued"), true)?.id !== running.id) return false
    return this.parts.restarts.settings().continueAfterRestart || this.inTree(resident) ||
      answersAnotherThread(this.access.dependencies.threads, resident.snapshot.session.id, resident.snapshot.requests, running.id)
  }

  /** Whether a conversation's Thread is a Fin, or an Apex with Fins still open (`ThreadStore.edges`). */
  private inTree(resident: Resident): boolean {
    const threads = this.access.dependencies.threads
    const placed = threads?.journalPlacement(resident.snapshot.session.id)
    if (!placed || !threads) return false
    const edges = threads.edges()
    // A Fin closed as finished counts as before it closed: only a stop takes its Apex out of the tree.
    return edges.of(placed.thread) !== undefined || edges.children(placed.thread).some((edge) => !edgeStopped(edge))
  }

  private async closeResident(
    resident: Resident,
    id: string,
    forExit: boolean
  ): Promise<void> {
    const { dependencies } = this.access
    const { transfers } = this.parts
    this.access.clearHibernationTimer(resident)
    resident.generation += 1
    const pending = transfers.pending(resident)
    // A switch that only waits (behind another, or for its time) did nothing yet: Mako's exit leaves it for the next
    // host, as it leaves queued messages; one under way, or any the person's close finds, fails.
    if (pending && !(forExit && pending.state.kind === "queued"))
      transfers.save(resident, {
        ...pending,
        state: {
          kind: "failed",
          error: "The conversation was closed before the switch completed",
        },
      })
    const idle = resident.snapshot.session.status === "ready"
    const generation = resident.generation
    resident.closing = true
    this.access.declineAutoContinue(resident, forExit)
    const starting = resident.starting
    if (starting) {
      hostLog("live", "Close cancels a native setup in progress", { conversation: id, harness: starting.driver.provider })
      await Promise.resolve()
        .then(() => starting.driver.close(starting.bindingId))
        .catch((error) => hostWarn("live", "a native setup did not cancel on Close", { conversation: id, harness: starting.driver.provider, error: errorMessage({ error }) }))
    }
    const openingOperation = resident.openingOperation
    if (openingOperation) await openingOperation
    const hibernationOperation = resident.hibernating
    if (hibernationOperation) await hibernationOperation
    const wakeOperation = resident.waking
    if (wakeOperation) await wakeOperation
    const transferOperation = resident.transferOperation
    if (transferOperation) await transferOperation
    const bindingIds = [...resident.connections.keys()]
    const activeBindingId = this.access.control(resident).activeBindingId
    // A hibernated binding has no connection but can still hold its Local Control session.
    if (!bindingIds.includes(activeBindingId))
      bindingIds.push(activeBindingId)
    const closings = [...resident.connections].map(
      ([bindingId, connection]) => ({
        bindingId,
        driver: connection.driver,
        close: Promise.resolve().then(() =>
          connection.driver.close(bindingId)
        ),
      })
    )
    if (
      resident.opening &&
      resident.driver &&
      !resident.connections.has(activeBindingId)
    ) {
      const openingDriver = resident.driver
      closings.push({
        bindingId: activeBindingId,
        driver: openingDriver,
        close: Promise.resolve().then(() =>
          openingDriver.close(activeBindingId)
        ),
      })
    }
    resident.opening = false
    this.access.noteWork(resident)
    resident.snapshot = {
      ...resident.snapshot,
      session: {
        ...resident.snapshot.session,
        status: "closed",
        connection:
          closings.length > 0 ? "connected" : "disconnected",
      },
      nativeAgents: disconnectNativeAgents(resident.snapshot.nativeAgents),
      permissions: [],
      requests: resident.snapshot.requests.map((request) =>
        request.status === "dispatching"
          ? {
              ...request,
              status: "uncertain",
              error: "The connection closed before completion",
            }
          : request
      ),
    }
    this.parts.approvals.settle(resident, activeBindingId)
    this.access.flush(resident)
    try {
      await Promise.all(
        bindingIds.map((bindingId) =>
          revokeTools(dependencies, bindingId, id)
        )
      )
      const closeResults = await Promise.allSettled(
        closings.map((closing) => closing.close)
      )
      const failedBindings = new Set(
        closeResults.flatMap((result, index) => {
          const closing = closings[index]
          return result.status === "rejected" && closing
            ? [closing.bindingId]
            : []
        })
      )
      // A process whose close failed is let go as a closed one is: its admission closes it again until it's gone, and a
      // message that reopens the conversation starts once it is (`AdmittedLiveDriver.lingering`). Kept, the conversation stayed closed
      // with its process, and every message to it was refused as "still closing" (2026-12-10).
      const lingering = closings.flatMap((closing) => {
        const gone = failedBindings.has(closing.bindingId) ? closing.driver.lingering?.(closing.bindingId) : undefined
        return gone ? [{ bindingId: closing.bindingId, gone }] : []
      })
      const kept = new Set([...failedBindings].filter((bindingId) => !lingering.some((each) => each.bindingId === bindingId)))
      for (const closing of closings)
        if (!kept.has(closing.bindingId))
          resident.connections.delete(closing.bindingId)
      const retainedConnection =
        resident.connections.get(activeBindingId) ??
        resident.connections.values().next().value
      resident.driver = retainedConnection?.driver ?? null
      // A session closed while still opening never reported its native id, so
      // the hold taken before its start is let go through the binding. A
      // binding whose process did not confirm exit keeps its hold until it's
      // gone, unless the conversation opened again on it meanwhile.
      for (const binding of this.access.control(resident).bindings)
        if (binding.nativeId && !failedBindings.has(binding.id))
          releaseHold(
            dependencies.memory,
            binding.provider,
            binding.nativeId,
            id
          )
      for (const { bindingId, gone } of lingering) {
        const binding = this.access.control(resident).bindings.find((candidate) => candidate.id === bindingId)
        const nativeId = binding?.nativeId
        if (binding && nativeId)
          void gone.then(() => {
            if (resident.snapshot.session.status === "closed" && !resident.driver)
              releaseHold(dependencies.memory, binding.provider, nativeId, id)
          })
      }
      if (lingering.length)
        hostWarn("live", "a conversation closed while a provider's close failed; Mako closes its process again by itself", { conversation: id, bindings: lingering.length })
      const failures = closeResults.flatMap((result, index) =>
        result.status === "rejected" && kept.has(closings[index]?.bindingId ?? "") ? [result.reason] : []
      )
      if (failures.length) {
        resident.snapshot = {
          ...resident.snapshot,
          session: {
            ...resident.snapshot.session,
            connection: resident.connections.size
              ? "connected"
              : "disconnected",
            error: "A provider process did not confirm that it closed",
          },
        }
        this.access.flush(resident)
        throw new AggregateError(
          failures,
          "One or more provider processes did not close"
        )
      }
      resident.snapshot = {
        ...resident.snapshot,
        session: {
          ...resident.snapshot.session,
          connection: "disconnected",
        },
      }
      this.access.flush(resident)
      if (
        idle &&
        dependencies.checkpoint &&
        resident.generation === generation
      ) {
        const control = this.access.control(resident)
        const bindings = await Promise.all(
          control.bindings.map(async (binding) => {
            if (!binding.path || binding.id !== control.activeBindingId)
              return binding
            const checkpoint = await dependencies.checkpoint?.(
              binding.path, binding.provider
            )
            return {
              ...binding,
              checkpoint,
              coveredBlocks: resident.snapshot.blocks.length,
            }
          })
        )
        if (
          resident.generation === generation &&
          this.access.resident(id) === resident
        ) {
          resident.snapshot = {
            ...resident.snapshot,
            control: { ...this.access.control(resident), bindings },
          }
          this.access.flush(resident)
        }
      }
    } finally {
      resident.closing = false
      // Mako's exit starts nothing: what still waits is the next host's.
      if (!forExit) this.access.drain(resident)
      this.parts.records.scheduleSweep()
    }
  }

  stop(): Promise<void> {
    if (this.shutdown) return this.shutdown
    const { dependencies } = this.access
    const { records } = this.parts
    const closing: Promise<unknown>[] = []
    const releases: Promise<void>[] = []
    const journals: Resident["journal"][] = []
    releases.push(records.stop())
    this.parts.actions.stop()
    for (const resident of records.values()) {
      for (const pending of [resident.hibernating, resident.waking, resident.openingOperation, resident.transferOperation])
        if (pending) closing.push(pending)
      this.access.clearHibernationTimer(resident)
      resident.generation += 1
      const driver = resident.driver
      resident.driver = null
      this.access.noteWork(resident)
      for (const [bindingId, connection] of resident.connections) {
        closing.push(Promise.resolve().then(() => connection.driver.close(bindingId)).then(
          () => {
            const binding = this.access.control(resident).bindings.find(
              (candidate) => candidate.id === bindingId
            )
            if (binding?.nativeId)
              releaseHold(
                dependencies.memory,
                binding.provider,
                binding.nativeId,
                resident.snapshot.session.id
              )
          },
          () => undefined
        ))
        closing.push(revokeTools(dependencies, bindingId, resident.snapshot.session.id))
      }
      if (
        resident.opening &&
        !resident.connections.has(
          this.access.control(resident).activeBindingId
        )
      ) {
        const bindingId = this.access.control(resident).activeBindingId
        const binding = this.access.control(resident).bindings.find(
          (candidate) => candidate.id === bindingId
        )
        closing.push(Promise.resolve().then(() => driver?.close(bindingId)).then(
          () => {
            if (binding?.nativeId)
              releaseHold(
                dependencies.memory,
                binding.provider,
                binding.nativeId,
                resident.snapshot.session.id
              )
          },
          () => undefined
        ))
        closing.push(revokeTools(dependencies, bindingId, resident.snapshot.session.id))
      }
      // In-memory continuation promises go with this host. A provider wait is already journaled with its due time,
      // so the next host owns it; stopping this host must not silently cancel the pending work.
      this.access.declineAutoContinue(resident, true)
      this.cutForNextHost(resident)
      // One conversation Mako can't save doesn't keep the others from saving how this host left them.
      try {
        this.access.flush(resident)
      } catch (error) {
        hostWarn("live", "a conversation couldn't be saved as Mako stopped", { conversation: resident.snapshot.session.id, error: errorMessage({ error }) })
      }
      journals.push(resident.journal)
    }
    records.clear()
    // Every conversation is saved as this host left it, above, in one go. Their journals close after, a few
    // milliseconds' worth at a time: each close of a file's last connection checkpoints and syncs it, and a few hundred
    // closed in one go held the loop 2.5 s, through which nothing else that stops could run.
    const closed = (async () => {
      const settled: Promise<void>[] = []
      const failed: Error[] = []
      // What the writer still holds of them is written first, awaited, and its side of each closed: a journal's
      // close then waits for nothing of the writer's on this thread.
      await records.closeWrites().catch((error) => hostWarn("live", "the journal writer didn't close its writes; each journal waits for its own", { error: errorMessage({ error }) }))
      let since = performance.now()
      for (const journal of journals) {
        // Open questions keep a conversation loaded until the host stops, so its dropped copy's space is reclaimed here.
        try {
          const done = journal.close((path) => this.access.reclaims.reclaim(path), true)
          // Joined below, once every journal has begun closing: one that fails before then is reported there.
          done.catch(() => undefined)
          settled.push(done)
        } catch (error) {
          failed.push(error instanceof Error ? error : new Error(String(error)))
        }
        if (performance.now() - since < CLOSE_SLICE_MS) continue
        await new Promise<void>((resolve) => setImmediate(resolve))
        since = performance.now()
      }
      // All resident journals closed: their checkpoint handles and what reclaims were queued are joined after.
      return Promise.allSettled([...releases, ...settled, ...failed.map((error) => Promise.reject(error)), records.stopCheckpoints(), this.access.reclaims.stop()])
    })()
    return this.shutdown = Promise.all([Promise.allSettled(closing), closed]).then(([, released]) => {
      const failed = released.flatMap(result => result.status === "rejected" ? [result.reason] : [])
      if (failed.length) throw new AggregateError(failed, "Journal ownership could not be released as Mako stopped")
    })
  }
}
