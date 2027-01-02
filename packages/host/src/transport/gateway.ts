import { createHash } from "node:crypto"
import { z } from "zod"
import { ACTION_PATCH_LIVE_FORM, BASE_PATCH_LIVE_FORM, COMPACT_LIVE_FORM, LIVE_FORM, MAX_EVENT_BYTES, ROSTER_LIVE_FORM, WHOLE_LIVE_FORM, readsLiveForm, problem, serveRuntime, type LiveForm, type Actor, type ConnectionCredential, type Operation, type Reply, type RuntimeLink, type RuntimeOptions, type ServedRuntime } from "@mako/protocol"
import { fromHostOperation, hostFailure, hostSuccess } from "../contracts/host-operations.js"
import { runtimeEventRouting, runtimeFailure } from "../contracts/runtime.js"
import { encodeRuntimeEvent, payloadFor, runtimeEventLine, type RuntimeEvent, type RuntimeEventChannel } from "../contracts/runtime-value.js"
import { operationFields, replyFields } from "../contracts/gateway-host-calls.js"
import { OperationLog } from "./operation-log.js"
import { olderReadable } from "../contracts/provider-failure-evidence.js"
import type { HostInvoke } from "./server.js"
import { HostStoppedCallError } from "./call-lifetime.js"

export type GatewayHostOptions = {
  runtimeId: string
  build: string
  /** The host's own dispatcher, the one its socket uses. */
  invoke: HostInvoke
  /** Every operation is logged. By default similar calls are folded together. */
  trace?: boolean
  /** Renews the link's token in the link before it's due: a device's runtime does, a machine's doesn't need to. */
  credential?: ConnectionCredential
  /** The Threads it ran on its last link, claimed again so the gateway keeps them with it, with the events it still owes them. */
  threads?: RuntimeOptions["threads"]
  /** Sees every frame after enrolment, before the runtime acts on it. */
  onFrame?: RuntimeOptions["onFrame"]
  /** The live streams its Threads' clients watch; without it, every watch ends at once. */
  media?: RuntimeOptions["media"]
  /** Whether another device watches one of its conversations (`RuntimeOptions.watch`). */
  watch?: RuntimeOptions["watch"]
  /** Requests to its Threads' apps from the account's other devices (`RuntimeOptions.ports`); without it, each is refused. */
  ports?: RuntimeOptions["ports"]
  /** SSH from the person's editor to its machine's SSH server (`RuntimeOptions.ssh`); without it, each is refused. */
  ssh?: RuntimeOptions["ssh"]
  /** What this device lends under borrowing's leases (`RuntimeOptions.lending`); without it, it lends nothing. */
  lending?: RuntimeOptions["lending"]
  /**
   * Operations a cloud machine's agent handed the host as it woke (`CarriedOperations`): one the link delivers too joins
   * that run, or takes its answer, rather than running again. Without it, every operation runs as it comes.
   */
  carried?: CarriedOperations
}

/** A carried operation's run: its answer, and when it settled. */
type CarriedRun = { identity: string; reply: Promise<Reply>; current?: () => boolean; settledAt?: number }

/** Retry metadata changes between routes. The caller, destination, operation and bytes must stay the same. */
function carriedIdentity(operation: Operation): string {
  const { actor, target, op, input } = operation
  const destination = target.kind === "runtime" ? target.runtimeId : target.threadId
  return createHash("sha256").update(JSON.stringify([gatewayClientId(actor), target.kind, destination, op])).update(input.text).digest("hex")
}

function sameRun(kept: CarriedRun, operation: Operation): Promise<Reply> {
  // Never run a second operation or disclose the first answer on a collision or after a grant ends.
  const refused = (): Reply => ({ v: operation.v, id: operation.id, ok: false,
    problem: problem("forbidden", "This operation belongs to another request or an expired grant", operation.correlationId, "unknown", { status: 403 }) })
  if (kept.identity !== carriedIdentity(operation)) return Promise.resolve(refused())
  const current = kept.current
  return current ? kept.reply.then(reply => current() ? reply : refused()) : kept.reply
}

/**
 * The operations a woken cloud machine's Thread handed its host through the machine's agent before its link to the
 * gateway came back (`carried`, machine agent protocol 16): each runs once, by its operation id, whichever way it came
 * first. Only these are kept: an operation that came by the link alone runs as it always has. Each is kept for
 * `CARRIED_KEEP_MS` after it settles, at most `CARRIED_KEEP_MAX`, so the link's repeat of one the agent's answer was
 * lost for finds it.
 */
export class CarriedOperations {
  readonly #kept = new Map<string, CarriedRun>()
  readonly #now: () => number

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  /** Runs a carried operation, or joins the run of one with its id already under way or settled. */
  run(operation: Operation, handle: (operation: Operation) => Promise<Reply>, current?: () => boolean): Promise<Reply> {
    this.#forgetOld()
    const kept = this.#kept.get(operation.id)
    if (kept) return sameRun(kept, operation)
    const entry: CarriedRun = { identity: carriedIdentity(operation), reply: handle(operation), current }
    this.#kept.set(operation.id, entry)
    void entry.reply.finally(() => (entry.settledAt = this.#now()))
    return entry.reply
  }

  /** The link's delivery of an operation: the carried run's answer when one ran or runs, else undefined. */
  joined(operation: Operation): Promise<Reply> | undefined {
    this.#forgetOld()
    const kept = this.#kept.get(operation.id)
    return kept && sameRun(kept, operation)
  }

  #forgetOld(): void {
    const now = this.#now()
    for (const [id, kept] of this.#kept) if (kept.settledAt !== undefined && now - kept.settledAt > CARRIED_KEEP_MS) this.#kept.delete(id)
    while (this.#kept.size > CARRIED_KEEP_MAX) {
      const oldest = this.#kept.keys().next().value
      if (oldest === undefined) break
      this.#kept.delete(oldest)
    }
  }
}

/** How long a carried operation's answer is kept after it settles, for the link's delivery of the same operation. */
const CARRIED_KEEP_MS = 10 * 60_000
const CARRIED_KEEP_MAX = 500

/**
 * Who a remote caller is to the host: an owner key for its drafts and previews, apart
 * from every local window's.
 */
export function gatewayClientId(actor: Actor): string {
  return actor.kind === "client" ? `gateway:${actor.client}:${actor.deviceId}` : `gateway:runtime:${actor.runtimeId}`
}

/**
 * Serves this host's calls to a gateway as a runtime, each through `hostOperationHandler`; one a machine's agent carried
 * already (`carried`) runs once.
 */
export function serveHostThroughGateway(link: RuntimeLink, options: GatewayHostOptions): Promise<ServedRuntime> {
  const run = hostOperationHandler(options)
  const carried = options.carried
  const handle = (operation: Operation): Promise<Reply> => carried?.joined(operation) ?? run(operation)
  const runtime: RuntimeOptions = { runtimeId: options.runtimeId, build: options.build, handle }
  if (options.credential) runtime.credential = options.credential
  if (options.threads) runtime.threads = options.threads
  if (options.onFrame) runtime.onFrame = options.onFrame
  if (options.media) runtime.media = options.media
  if (options.watch) runtime.watch = options.watch
  if (options.ports) runtime.ports = options.ports
  if (options.ssh) runtime.ssh = options.ssh
  if (options.lending) runtime.lending = options.lending
  return serveRuntime(link, runtime)
}

/**
 * How the host runs an operation the gateway sent it, by the link or carried by a machine's agent: through the same
 * `invoke` as the socket, so its arguments are checked by the same schemas, a fixture desk refuses the same calls, and
 * every line the host logs while running it carries its correlation ID. The reply carries the value as `invoke`
 * encoded it, unread.
 */
export function hostOperationHandler(options: Pick<GatewayHostOptions, "invoke" | "trace"> & { route?: "direct" | "carried" }): (operation: Operation) => Promise<Reply> {
  const log = new OperationLog("gateway", options.trace)
  return async (operation: Operation): Promise<Reply> => {
    const started = Date.now()
    const fields = { ...operationFields(operation), route: options.route ?? "gateway" }
    const request = fromHostOperation(operation)
    if (request.kind === "refused") {
      const refused: Reply = { v: operation.v, id: operation.id, ok: false, problem: request.problem }
      log.warn("refused operation", { ...fields, stage: "handle", ...replyFields(refused), elapsedMs: Date.now() - started })
      return refused
    }
    const client = gatewayClientId(operation.actor)
    let reply: Reply
    log.info("received operation", { ...fields, stage: "receive", outcome: "pending" })
    try {
      // Answered as another device's build reads it (`olderReadable`): a phone, a browser or another Mac may predate a kind.
      reply = hostSuccess(operation.id, olderReadable(await options.invoke(request.channel, request.args, client, request.history, operation.correlationId)))
    } catch (error) {
      // A host that is stopping answers the gateway nothing for a call its stop ended: the gateway keeps a runtime's
      // answer as the operation's, so the client's repeats would all get it (about 29 s of `sendWithRepeats`) before a
      // new operation reached the next host. The link's close is its answer, which the gateway keeps for no one, so a
      // repeat goes on to whoever runs the Thread next and is settled there by its ID.
      if (error instanceof HostStoppedCallError) {
        log.info("host stopping", { ...fields, stage: "handle", outcome: "unconfirmed", reason: "stopping", elapsedMs: Date.now() - started })
        return new Promise<Reply>(() => {})
      }
      reply = hostFailure(operation.id, operation.correlationId, runtimeFailure(error))
    }
    const result = { ...fields, stage: "handle", ...replyFields(reply), elapsedMs: Date.now() - started }
    if (reply.ok) log.info("operation", result)
    else log.warn("operation failed", result)
    return reply
  }
}

const LiveBatchIdentity = z.lazy(() => z.object({ batch: z.object({ id: z.string(), revision: z.number(), epoch: z.string().optional() }) }))

/**
 * The notice that a live batch's conversation changed, at its revision, in place of the batch: what a reader that
 * can't take the batch whole gets, and answers by reading the conversation again. Null for anything but a live batch.
 */
export function historyChangedNotice(event: RuntimeEvent): RuntimeEvent | null {
  if (runtimeEventRouting(event).type !== "live-batch") return null
  const live = LiveBatchIdentity.safeParse(JSON.parse(event.payload))
  return live.success ? encodeRuntimeEvent({ type: "live-batch", batch: { ...live.data.batch, updates: [], historyChanged: true } }) : null
}

/**
 * An event's line as it goes out through the gateway, which carries nothing over `MAX_EVENT_BYTES`: whole when it fits;
 * a live batch that doesn't becomes the notice that its conversation's history changed (`reread`), which every reader
 * answers by reading it again; anything else that doesn't fit doesn't go (`too-large`). A cloud Thread's events and a
 * watched conversation's live updates both go out through this, so neither closes the link with one too large.
 */
export function gatewayEventLine(channel: RuntimeEventChannel, sent: RuntimeEvent, maxBytes = MAX_EVENT_BYTES):
  { fit: "whole" | "reread"; text: string } | { fit: "too-large"; type: string | undefined; bytes: number } {
  const event = forOtherDevices(sent)
  // A batch heard in the compact form only has no whole line: a reader of the whole form reads its conversation again.
  const whole = payloadFor(event, WHOLE_LIVE_FORM) !== undefined
  const text = runtimeEventLine(channel, event).slice(0, -1)
  if (whole && fitsBytes(text, maxBytes)) return { fit: "whole", text }
  const notice = historyChangedNotice(event)
  if (!notice) return { fit: "too-large", type: runtimeEventRouting(event).type, bytes: Buffer.byteLength(text) }
  return { fit: "reread", text: runtimeEventLine(channel, notice).slice(0, -1) }
}

/**
 * An event's line in the compact live form as it goes out through the gateway: its compact payload alone, read by its
 * first characters (`readEventLine`). Undefined when it has none, or none under `MAX_EVENT_BYTES`: its whole line goes.
 */
export function gatewayCompactLine(sent: RuntimeEvent, maxBytes = MAX_EVENT_BYTES): string | undefined {
  const event = forOtherDevices(sent)
  const text = event.compact ?? (event.form === COMPACT_LIVE_FORM ? event.payload : undefined)
  return text !== undefined && fitsBytes(text, maxBytes) ? text : undefined
}

/** An update's lines in the forms past 1 it has: compact, its roster as what changed, and its history page as what changed too. */
export type LiveLines = { compact?: string; rostered?: string; patched?: string; actionPatched?: string }

/**
 * `sent`'s lines in the forms past 1 it has, up to `reads`, as another device reads them, each where it fits in
 * `maxBytes` (the gateway's limit, which a direct route keeps to as well). Each watcher is sent the newest one every
 * watcher of its conversation reads (`writtenFor`), on either route; a form above `reads` isn't written. A page too
 * large to go whole is patched with the newest turn's entries in full, which a turn with a long output can take past
 * the size: its watchers then get the next form they read, down to the whole line, which says to read the conversation
 * again where it can't carry the batch.
 */
export function liveLines(sent: RuntimeEvent, reads: LiveForm = LIVE_FORM, maxBytes = MAX_EVENT_BYTES): LiveLines {
  const compact = readsLiveForm(reads, COMPACT_LIVE_FORM) ? gatewayCompactLine(sent, maxBytes) : undefined
  const rostered = readsLiveForm(reads, ROSTER_LIVE_FORM) ? olderReadable(sent.rostered) : undefined
  const actionPatched = readsLiveForm(reads, ACTION_PATCH_LIVE_FORM) ? olderReadable(sent.actionPatched) : undefined
  const patched = readsLiveForm(reads, BASE_PATCH_LIVE_FORM) ? olderReadable(sent.patched) : undefined
  return {
    ...(compact !== undefined && { compact }),
    ...(rostered !== undefined && fitsBytes(rostered, maxBytes) && { rostered }),
    ...(actionPatched !== undefined && fitsBytes(actionPatched, maxBytes) && { actionPatched }),
    ...(patched !== undefined && fitsBytes(patched, maxBytes) && { patched }),
  }
}

/** An update's line as written for its watchers, and its form when above 1. */
export type WrittenLine = { line: string; form?: LiveForm }

/** `text`, or the newest of its other forms (`liveLines`) that `reads`, the form every watcher reads, takes. */
export function writtenFor(text: string, lines: LiveLines, reads: LiveForm): WrittenLine {
  if (lines.actionPatched !== undefined && readsLiveForm(reads, ACTION_PATCH_LIVE_FORM)) return { line: lines.actionPatched, form: ACTION_PATCH_LIVE_FORM }
  if (lines.patched !== undefined && readsLiveForm(reads, BASE_PATCH_LIVE_FORM)) return { line: lines.patched, form: BASE_PATCH_LIVE_FORM }
  if (lines.rostered !== undefined && readsLiveForm(reads, ROSTER_LIVE_FORM)) return { line: lines.rostered, form: ROSTER_LIVE_FORM }
  if (lines.compact !== undefined && readsLiveForm(reads, COMPACT_LIVE_FORM)) return { line: lines.compact, form: COMPACT_LIVE_FORM }
  return { line: text }
}

/** An event as another device's build reads it, whatever it predates (`olderReadable`). */
function forOtherDevices(event: RuntimeEvent): RuntimeEvent {
  const payload = olderReadable(event.payload)
  const compact = olderReadable(event.compact)
  return payload === event.payload && compact === event.compact ? event : { ...event, payload, ...(compact !== undefined && { compact }) }
}

/** Whether `text` is within `maxBytes` in UTF-8. A character is at most three bytes: most lines are measured without encoding them. */
export function fitsBytes(text: string, maxBytes: number): boolean {
  return text.length * 3 <= maxBytes || Buffer.byteLength(text) <= maxBytes
}
