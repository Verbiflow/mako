import type {
  PromptResponse,
  SessionNotification,
} from "@agentclientprotocol/sdk"
import { COMPACTION_FAILED } from "@mako/sessions/events"
import { providerTextEvidence } from "../contracts/provider-failure.js"
import type { LiveActionResult } from "../contracts/live-actions.js"
import type { NativeNotice } from "../contracts/native-activity.js"
import { COMPACTION_CONFIRMATION_MS } from "../contracts/recovery.js"
import type { UsageObservation } from "./session-usage.js"

/** Protocol differences belong to the provider, not to the shared prompt loop. */
export type AcpCompactionSpec =
  | { kind: "unavailable"; reason: string }
  | {
      kind: "supported"
      command: string
      /**
       * A command reply can precede the work it starts, or its outcome: the provider's own notifications confirm it,
       * or, where it sends none, what it writes to the session's store. `watch` reads the store before the command
       * is sent, and the read it returns settles it from what was written since, once the reply has come.
       */
      completion:
        | {
            kind: "notification"
            observe(): (
              update: SessionNotification["update"]
            ) => LiveActionResult | undefined
          }
        | {
            kind: "store"
            watch(locate: () => string | undefined): () => LiveActionResult | undefined
          }
    }

/**
 * A compaction Mako confirmed from the harness's store, as the session's stream records it where it completed: the
 * harness says nothing of it on the wire, so this line is what a replay of the stream reads as the compaction.
 */
export const STORE_COMPACTED = { response: "store/compacted", result: { trigger: "manual" } } as const

/** How often a store-confirmed compaction reads the store once the command's reply has come. */
export const STORE_CONFIRMATION_POLL_MS = 50

/** How the harness's own decoded notices settle a compaction Mako asked for, when they do. */
export function compactionOutcome(notices: readonly NativeNotice[], usage: readonly UsageObservation[] = []): LiveActionResult | undefined {
  const failed = notices.find((notice) => notice.kind === "event" && notice.event.label === COMPACTION_FAILED)
  if (failed?.kind === "event") return { kind: "failed", reason: failed.event.detail ?? "Compaction failed", failureEvidence: providerTextEvidence(failed.event.detail) }
  if (notices.some((notice) => notice.kind === "compacted") || usage.some((observation) => observation.kind === "compacted"))
    return { kind: "completed" }
  return undefined
}

/**
 * One explicitly requested operation; notifications can precede the RPC reply.
 * A deadline or a lost reply reports the outcome as unknown but keeps
 * listening: a Devin compaction that outlived the deadline used to have its
 * own "Context compacted" ignored, and the session refused every message
 * until it was ended.
 */
export class AcpCompaction {
  private readonly settled: (result: LiveActionResult) => void
  private finished = false
  private reportedUncertain = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private polling: ReturnType<typeof setTimeout> | undefined
  private readonly observeUpdate: ((update: SessionNotification["update"]) => LiveActionResult | undefined) | undefined
  private readonly spec: Extract<AcpCompactionSpec, { kind: "supported" }>
  private readonly locate: () => string | undefined
  /** `locate` finds the session's store, for a provider that confirms a compaction there. */
  constructor(
    spec: Extract<AcpCompactionSpec, { kind: "supported" }>,
    settled: (result: LiveActionResult) => void,
    locate: () => string | undefined = () => undefined
  ) {
    this.settled = settled
    this.spec = spec
    this.locate = locate
    this.observeUpdate = spec.completion.kind === "notification" ? spec.completion.observe() : undefined
  }

  start(send: () => Promise<PromptResponse>): void {
    const read = this.spec.completion.kind === "store" ? this.spec.completion.watch(this.locate) : undefined
    this.timer = setTimeout(
      () =>
        this.uncertain(
          "The provider has not confirmed compaction yet. Its confirmation still completes it; Stop ends it."
        ),
      COMPACTION_CONFIRMATION_MS
    )
    this.timer.unref?.()
    void Promise.resolve()
      .then(send)
      .then(
        (response) => {
          if (response.stopReason !== "end_turn")
            this.finish({
              kind: "failed",
              reason: `Compaction stopped: ${response.stopReason}`,
              ...(response.stopReason === "cancelled" && { cancelled: true as const }),
            })
          else if (read) this.poll(read, Date.now() + COMPACTION_CONFIRMATION_MS)
        },
        (error) =>
          this.uncertain(error instanceof Error ? error.message : String(error))
      )
  }

  /** Reads the store until it settles the compaction, or its deadline has passed: the deadline's report stands then, and Stop ends it. */
  private poll(read: () => LiveActionResult | undefined, until: number): void {
    if (this.finished) return
    const result = read()
    if (result) return this.finish(result)
    if (Date.now() >= until) return
    this.polling = setTimeout(() => this.poll(read, until), STORE_CONFIRMATION_POLL_MS)
    this.polling.unref?.()
  }

  observe(update: SessionNotification["update"]): void {
    if (this.finished || !this.observeUpdate) return
    const result = this.observeUpdate(update)
    if (result) this.finish(result)
  }

  /** The harness's own compaction notice, decoded like any other, settles it too. */
  confirm(result: LiveActionResult): void {
    this.finish(result)
  }

  private uncertain(reason: string): void {
    if (this.finished || this.reportedUncertain) return
    this.reportedUncertain = true
    this.settled({ kind: "uncertain", reason })
  }

  private finish(result: LiveActionResult): void {
    if (this.finished) return
    this.finished = true
    clearTimeout(this.timer)
    clearTimeout(this.polling)
    this.settled(result)
  }

  dispose(): void {
    this.finished = true
    clearTimeout(this.timer)
    clearTimeout(this.polling)
  }
}
