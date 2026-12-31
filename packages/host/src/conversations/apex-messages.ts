import { APEX_ASK_BY_MAX_MS, APEX_MAIL_HOPS, apexMailAddressee, apexMailChainAfter, ApexMailDeliverySchema, apexMailIdOf, apexMailRefusalText, type ApexMail, type ApexMailAnswer, type ApexMailChain, type ApexMailKind, type ApexMailRefusal } from "@mako/protocol/apex-mail"
import type { ApiRunBound } from "@mako/protocol/device-runs"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { AgentsSendInput, AgentsSendResult, AgentsSent } from "../contracts/agent-tools.js"
import { FIN_WORD, type AgentRefused, type ApexMailAcked, type ApexMailCall, type ApexSentBack } from "../contracts/agents.js"
import { mailWords } from "../contracts/apex-mail-words.js"
import { BETWEEN_APEXES_MS } from "../contracts/apexes.js"
import { apexNote, fromApex } from "../contracts/children.js"
import { pictureNote } from "../contracts/shared-notes.js"
import type { PromptAttachment } from "../contracts/providers-acp.js"
import { handleCode, threadCode, threadHandle } from "../contracts/thread-handles.js"
import { SessionIdSchema, ThreadIdSchema } from "../contracts/thread-identity.js"
import type { ApexMessage, ThreadStore } from "../threads/index.js"
import { noteLine } from "./agent-tool-compact.js"
import type { AgentWakes, Notice, ParentReady } from "./agent-wakes.js"
import type { Apexes } from "./apexes.js"
import type { Apex } from "./queued-starts.js"
import type { AgentsDeps, Delivered, Live, OtherApexRef } from "./agent-deps.js"
import { ApexMailOutbox, fyiLines, heldWords, mailHeader, mailRefusedWords, placeWords, sentBackMail, type AccountApex } from "./apex-mail.js"
import { namedUuid } from "./cloud-moves.js"
import { answersAnotherThread } from "./thread-replies.js"

/**
 * How `agents_send` names another of the person's top-level Threads: an Apex as `apex:<name, handle or Thread ID>`, any
 * other by `thread:<handle>`, which only the person or a message names to an agent. `apex:` takes any top-level Thread
 * too, as transcripts from before Apexes were only the made ones say it.
 */
export const APEX_PREFIX = "apex:"
export const THREAD_PREFIX = "thread:"
/** Messages one Thread sends another in an hour; past them it's refused, so two can't talk in a loop. */
export const APEX_SENDS_PER_HOUR = 3
/** The window `APEX_SENDS_PER_HOUR` counts over. */
export const HOUR_MS = 3_600_000
/** How long a message to another Apex is owed its reply: past it, a turn that never answered it (its message removed, its Thread gone) is forgotten. */
const APEX_REPLY_KEPT_MS = 7 * 24 * HOUR_MS

/** Another Thread's reply to a message (`apexReplied`): `reply:<conversation>:<request>`; once its sender heard it, its message is settled. */
export const REPLY_PREFIX = "reply:"

/** What `ApexMessages` reads of the engine that owns the Threads it carries messages between (`Agents`). */
interface ApexMessagesDeps {
  store(): ThreadStore | undefined
  live: Live
  now(): number
  later(ms: number, run: () => void): () => void
  /** This host's generation as a writer of reports (`Agents.generation`). */
  generation: number
  /** The account's side of mail between hosts' Apexes; none without an account. */
  mail?: AgentsDeps["mail"]
  readAccountApexes?: AgentsDeps["readAccountApexes"]
  accountApexes?: AgentsDeps["accountApexes"]
  apiRunHanded?: AgentsDeps["apiRunHanded"]
  archived?: AgentsDeps["archived"]
  harnessLabel: AgentsDeps["harnessLabel"]
  apexes(): Pick<Apexes, "healthMoved" | "tell"> | undefined
  wakes: Pick<AgentWakes, "notice" | "noticeWhen">
  /** What each send answered, by its op, so a repeat answers the first (`Agents.sent`, shared with sends to Fins). */
  sent: Map<string, AgentsSent>
  refuse(op: string, refused: AgentRefused["refused"], why: string): AgentRefused
  handleOf(thread: string, length?: number): string
  frontOf(thread: string, started: string): string | undefined
  conversationOf(thread: string): string | undefined
  conversationOfSession(session: string): string | undefined
  conversationFor(thread: string): string | undefined
  ready(conversation: string): ParentReady
  queuedDelivery(conversation: string, name: string, ready: ParentReady, why?: string): Delivered
  /** The files the sender named, held to what it may read (`filesToSend`). */
  filesFrom(sender: Apex, paths: readonly string[] | undefined): Promise<PromptAttachment[] | { refused: string }>
  steerInto(conversation: string, name: string, request: string, text: string, attachments: PromptAttachment[]): Promise<Delivered | { why: string }>
  bindingOf(apex: Apex): ApiRunBound | undefined
  apiRunRefusalFor(bound: ApiRunBound | undefined, target: { kind: "device"; device: string; name: string } | { kind: "cloud" }): Promise<string | undefined>
  apiRunHandRefusal(bound: ApiRunBound, name: string): Promise<string | undefined>
  otherApexNamed(caller: Apex, ref: string): OtherApexRef | AgentRefused
  continueCrashed(conversation: string, who: { op?: string; apex?: string }): void
}

/**
 * Messages between the person's top-level Threads: an Apex's `agents_send` to another Thread here or, through the
 * account, to an Apex on another host (`ApexMailOutbox`); the reply each is owed, sent back once as its sender's wake;
 * the person's send-back of a handed task; and the fyis a Thread reads at its next turn. Kept in the Thread store
 * (`ApexMessage`) before anything is sent, so a host that stops anywhere between sends each once.
 */
export class ApexMessages {
  private readonly deps: ApexMessagesDeps
  private readonly mailbox: ApexMailOutbox | undefined

  constructor(deps: ApexMessagesDeps) {
    this.deps = deps
    this.mailbox = deps.mail && new ApexMailOutbox({
      store: () => this.deps.store(),
      account: () => this.deps.mail,
      now: () => this.deps.now(),
      later: (ms, run) => this.deps.later(ms, run),
      settled: (mail, answer, request) => this.mailSettled(mail, answer, request),
    })
  }

  /** Mail kept for the account goes now: its link is up again, or a knock asked. */
  flush(): void {
    this.mailbox?.flush()
  }

  dispose(): void {
    this.mailbox?.dispose()
  }

  /**
   * A message to an Apex, or another top-level Thread named to the sender
   * (`topThreads`): Mako's words, never the person's, naming the Thread that
   * sent it, after the other's turn unless the sender steers it into a turn
   * whose work is wrong; one idle takes it as its next turn. The turn that
   * answers it sends its reply back once, as the sender's wake
   * (`apexReplied`), which sends nothing on. At most `APEX_SENDS_PER_HOUR` go
   * from one Thread to another; a repeat of the key answers the first. Only the
   * top of a tree sends one: a Fin, a lead with Fins of its own too, reports
   * what it needs to its Apex, whose call it is to ask. The other's
   * conversation is read in first, so one this host hasn't read since it
   * started takes it as one in memory does. The message is kept in the store
   * before it's sent (`ApexMessage`), so the hour's count and the reply it's
   * owed outlast this host.
   */
  async sendToApex(sender: Apex, input: AgentsSendInput, began: number, projectReady?: (conversation: string) => boolean): Promise<AgentsSendResult> {
    const op = `${projectReady ? "coordinate" : "send"}:${sender.session}:${input.clientKey}`
    const store = this.deps.store()!
    const above = store.edges().of(sender.thread)
    if (above) return this.deps.refuse(op, "access", `Only a Thread at the top of a tree messages another, and this Thread is a ${FIN_WORD} of ${above.parent}. Report what you need from ${input.to} to your lead with agents_report: whether to ask is its call. Nothing was sent.`)
    // An API run's tree messages another Thread as the person would, on a place its key allows; the turn that answers
    // carries the run's binding (`turnBound`), so whatever that turn starts lands only where the key allows too.
    const bound = this.deps.bindingOf(sender)
    const kept = this.deps.sent.get(op)
    if (kept) return { ...kept, deduped: true }
    const ref = input.to.slice(input.to.startsWith(APEX_PREFIX) ? APEX_PREFIX.length : THREAD_PREFIX.length)
    const own = input.text?.trim()
    if (input.forward) return this.deps.refuse(op, "conflict", `forward passes the person's message on to a ${FIN_WORD}: to another Thread, write everything it needs as text.`)
    if (!own) return this.deps.refuse(op, "conflict", "A message needs text: everything the other Thread needs, in one message.")
    const files = await this.deps.filesFrom(sender, input.files)
    if ("refused" in files) return this.deps.refuse(op, "conflict", `${files.refused} Nothing was sent.`)
    if (input.deliver === "interrupt") return this.deps.refuse(op, "conflict", `Another Thread's turn is its own to end: queue (the default), or steer with why when its current work will break yours.`)
    const now = this.deps.now()
    const by = askBy(input.by, now)
    if (by === "invalid") return this.deps.refuse(op, "conflict", `by is an ISO time or a span from now like 2h or 30m, at most 7 days. Nothing was sent.`)
    const cause = this.mailCause(sender, input.re)
    if (cause === "unknown") return this.deps.refuse(op, "conflict", `re names no message this Thread was sent: copy the ID from the message's header, or leave re out. Nothing was sent.`)
    // `re` names what this follows: an answer to it unless a kind says otherwise, and never an answer to an answer.
    const kind: ApexMailKind = input.kind ?? (input.re !== undefined ? "answer" : "ask")
    if (cause?.mail?.kind === "answer" && kind === "answer") return this.deps.refuse(op, "answered", `That was an answer, which is owed nothing. Send a new ask, without re, only if you need something new. Nothing was sent.`)
    const target = this.deps.otherApexNamed(sender, ref)
    if (projectReady && ("refused" in target || target.thread !== ref || !projectReady(target.conversation)))
      return this.deps.refuse(op, "unavailable", "Check the project Thread before handing off. Nothing was sent.")
    if ("refused" in target) {
      await this.deps.readAccountApexes?.()
      const remote = this.remoteApexNamed(sender, ref)
      if (remote && "refused" in remote) return remote
      if (remote && files.length) return this.deps.refuse(op, "unsupported", `Files don't go to a Thread on another device yet: commit and push them, and name the commit. Nothing was sent.`)
      if (remote) {
        const away = bound && (await this.deps.apiRunRefusalFor(bound, remote.place.kind === "cloud" ? { kind: "cloud" } : { kind: "device", device: remote.place.device, name: remote.place.name ?? remote.name }))
        if (away) return this.deps.refuse(op, "place-unavailable", `${APEX_PREFIX}${remote.name} runs on ${placeWords(remote)}: ${away} Nothing was sent.`)
        return this.sendRemote(sender, remote, input, { op, text: own, kind, cause, now, began, ...(by !== undefined && { by }), ...(bound && { bound }) })
      }
      return this.withRemoteNames(sender, target)
    }
    const name = `${store.apex(target.thread) ? APEX_PREFIX : THREAD_PREFIX}${target.title ?? target.thread}`
    const here = bound && (await this.deps.apiRunHandRefusal(bound, name))
    if (here) return this.deps.refuse(op, "place-unavailable", `${here} Nothing was sent.`)
    const targetSession = store.thread(ThreadIdSchema.parse(target.thread))?.sessions[0]
    const id = apexMailIdOf(sender.session, input.clientKey)
    const chain = apexMailChainAfter(id, kind, cause && causeOf(cause))
    const guarded = chainGuard(kind, chain, targetSession, name, (session) => this.apexNameOfSession(session))
    if (guarded) return this.deps.refuse(op, guarded.refused, guarded.why)
    const request = namedUuid(op)
    // Work from an API run's tree, which the account never carries on this device: it's told, so the answering turn's
    // Fins placed on another device are held to the key there. Without its word they're refused there, never unbound.
    if (bound && this.deps.apiRunHanded && !store.apexMessage(request)) {
      const handed = { sender: sender.thread, apex: target.thread, mail: id, key: bound.key, ...(bound.handed !== undefined && { via: bound.handed }) }
      let why: string | undefined
      try {
        why = await this.deps.apiRunHanded(handed)
      } catch (error) {
        why = errorMessage({ error })
      }
      hostLog("agents", why ? "an API run's handoff wasn't registered with the account" : "an API run's handoff is registered with the account", { ...handed, ...(why && { why }) })
    }
    store.pruneApexMessages(now - BETWEEN_APEXES_MS, now - APEX_REPLY_KEPT_MS)
    // One kept already was counted as it was sent: a repeat of it past the limit still answers the first.
    const recent = store.apexMessage(request) ? [] : store.apexSends(sender.thread, target.thread, now - HOUR_MS)
    if (kind !== "answer" && recent.length >= APEX_SENDS_PER_HOUR) {
      const minutes = Math.max(1, Math.ceil((recent[0] + HOUR_MS - now) / 60_000))
      return this.deps.refuse(op, "rate-limited", `${name} had ${APEX_SENDS_PER_HOUR} messages from you in the last hour; the next can go in ${minutes} min. Put everything into one message then, or decide it yourself. Nothing was sent.`)
    }
    const conversation = target.conversation
    if (projectReady && (!this.deps.live.held(conversation) || !projectReady(conversation)))
      return this.deps.refuse(op, "unavailable", "The project Thread changed. Nothing was sent.")
    // Read in, not only listed: a repeat of the key is found among its requests, and its harness is known.
    if (!this.deps.live.held(conversation) && !(await this.deps.live.readIn([conversation], "read in a Thread another messages"))) return this.deps.refuse(op, "unavailable", "Mako is stopping on this device.")
    const ready = this.deps.ready(conversation)
    if (ready === "gone") return this.deps.refuse(op, "unavailable", `${name}'s conversation isn't on this device.`)
    const senderName = this.apexNameOf(sender)
    const mail = { id, kind, from: { session: SessionIdSchema.parse(sender.session), thread: ThreadIdSchema.parse(sender.thread), name: senderName, handle: this.deps.handleOf(sender.thread) }, chain, ...(input.task && { task: input.task.slice(0, 200) }), ...(by !== undefined && { by }), ...(input.re !== undefined && { re: input.re }) }
    const harness = this.deps.live.session(conversation)?.harness
    const record = { request, sender: { thread: ThreadIdSchema.parse(sender.thread), session: SessionIdSchema.parse(sender.session) }, thread: ThreadIdSchema.parse(target.thread), conversation, label: `"${target.title ?? target.thread}" (${harness ? this.deps.harnessLabel(harness) : "Thread"})`, fin: { name: target.title ?? target.thread, ...(harness && { harness }) }, at: now, mail, ...(bound && { bound }) }
    let sent: Delivered
    if (kind === "fyi" && files.length) return this.deps.refuse(op, "conflict", "An fyi waits as words alone: name the files' paths in it, or send it as a handoff. Nothing was sent.")
    if (kind === "fyi") {
      // An fyi wakes nobody: it's kept for its recipient's next turn to read, whoever starts that turn.
      const { existed } = store.keepApexMessage({ ...record, notification: true, mail: { ...mail, text: own.slice(0, 4_000) } })
      sent = { delivery: "queued", hears: `${name} reads it at the start of its next turn; nothing wakes it for this.`, ...(existed && { deduped: true as const }) }
    } else {
      const text = [`${fromApex(senderTitleOf(store, this.deps.live, sender))}\n${apexNote(sender.thread)}${kindNote(kind, input.task, by, now)}`, own, pictureNote(files)].filter(Boolean).join("\n\n")
      if (this.deps.live.held(conversation)?.requests.some((asked) => asked.id === request)) sent = { delivery: "queued", hears: `${name} already has it.`, deduped: true }
      else {
        const session = SessionIdSchema.parse(sender.session)
        // Kept before it's sent: a host that stops between the two has counted it, and its repeat sends it.
        const { existed } = store.keepApexMessage({ ...record, ...(input.reply === "none" && { notification: true as const }) })
        queueMicrotask(() => this.deps.apexes()?.healthMoved())
        if (files.length) await this.deps.live.holdAttachments?.(request, files)
        try {
          if (projectReady) store.recordProjectHandoff(input.clientKey, conversation)
          this.deps.live.submit(conversation, request, text, files, undefined, undefined, undefined, { kind: "agent", session }, input.reply === "none" ? { notification: true } : {})
        } catch (error) {
          if (!existed) store.dropApexMessage(request)
          throw error
        }
        // A kept outgoing message alone proves no acceptance. Record it only after submit
        // returns, outside the catch that drops a refused message.
        if (projectReady) store.recordProjectHandoff(input.clientKey, conversation, request)
        const queued = this.deps.queuedDelivery(conversation, name, ready)
        sent = queued
        if (ready !== "idle" && input.deliver === "steer") {
          const running = this.deps.live.held(conversation)?.requests.find((asked) => asked.status === "dispatching")?.id
          const steered = await this.deps.steerInto(conversation, name, request, text, files)
          if ("why" in steered) sent = { ...queued, hears: `${name} hears it when its current turn ends, as its next message: ${steered.why}` }
          else {
            sent = steered
            if (running) store.steerApexMessage(request, running)
          }
        }
      }
    }
    const answer: AgentsSent = { child: target.thread, name, request, ...sent }
    this.deps.sent.set(op, answer)
    hostLog("agents", "send apex", { op, to: target.thread, request, kind, deliver: input.deliver ?? "queue", delivery: sent.delivery, hop: chain.hop, ms: Math.round(performance.now() - began) })
    return answer
  }

  /**
   * A message to an Apex on another host, through the account (`ApexMailOutbox`): kept here, posted, and answered with
   * where it waits. The account refuses what the guardrails do (a pair's hour, a task's hops, a handback) as this host
   * would, with when the limit frees; a post with no answer stays kept and goes on its own once the account answers.
   */
  private async sendRemote(sender: Apex, target: AccountApex, input: AgentsSendInput, sending: { op: string; text: string; kind: ApexMailKind; cause: ApexMessage | undefined; now: number; began: number; by?: number; bound?: ApiRunBound }): Promise<AgentsSendResult> {
    const { op, text, kind, cause, now, began, by, bound } = sending
    const name = `${APEX_PREFIX}${target.name}`
    const where = placeWords(target)
    if (!this.mailbox || !this.deps.mail?.open()) return this.deps.refuse(op, "unavailable", `${target.name} runs on ${where}, and this host can't reach Mako's cloud to send it mail right now (signed out, or a cloud without Apex mail yet). Nothing was sent: decide it yourself, or put it under Waiting on you for the person.`)
    const id = apexMailIdOf(sender.session, input.clientKey)
    const chain = apexMailChainAfter(id, kind, cause && causeOf(cause))
    const guarded = chainGuard(kind, chain, target.session, name, (session) => this.apexNameOfSession(session))
    if (guarded) return this.deps.refuse(op, guarded.refused, guarded.why)
    const steer = input.deliver === "steer"
    const mail: ApexMail = {
      id,
      from: { session: sender.session, thread: sender.thread, name: this.apexNameOf(sender), handle: this.deps.handleOf(sender.thread) },
      to: { session: target.session, name: target.name.slice(0, 60) },
      kind,
      chain,
      text: text.slice(0, 4_000),
      ...(input.re !== undefined && { re: input.re }),
      ...(input.task && { task: input.task.slice(0, 200) }),
      ...(by !== undefined && { by }),
      ...(steer && { deliver: "steer" as const, why: (input.why?.trim() || "its current work must hear this now").slice(0, 400) }),
      // Its turn there is held to the API run's key, as one here would be.
      ...(bound && { bound }),
    }
    const sent = await this.mailbox.send(mail)
    let answer: AgentsSent
    if ("held" in sent) answer = { child: target.thread, name, request: id, delivery: "queued", hears: `Kept on this device (${sent.held}). It goes to ${target.name} through the account on its own as soon as it can; don't send it again.` }
    else if (!sent.answer.admitted && sent.answer.reason !== "full") return this.deps.refuse(op, mailRefusal(sent.answer.reason), mailRefusedWords(sent.answer.reason, target.name, sent.answer.retryAt, this.chainNames(chain)))
    else answer = { child: target.thread, name, request: id, delivery: "queued", hears: sent.answer.admitted ? heldWords(target.name, sent.answer.owner, now) : mailRefusedWords("full", target.name, undefined, []) }
    this.deps.sent.set(op, answer)
    hostLog("agents", "send apex away", { op, to: target.session, id, kind, place: target.place.kind, hop: chain.hop, posted: "held" in sent ? "kept" : sent.answer.admitted ? "admitted" : sent.answer.reason, ms: Math.round(performance.now() - began) })
    return answer
  }

  /**
   * The person sends a task another Apex handed this one back to it (`mako:apex-send-back`, design §33.3). It's their
   * decision, so the handback rule, which stops an Apex doing it, doesn't stop them. It goes as a handoff from this Apex
   * answering the one it came as (`re`), here or through the account, and its header says the person sent it back; it
   * owes no reply. Its chain keeps its root and hop, less the Apex it goes back to, so that Apex can't hand it here again
   * without the person. The handoff it came as is owed nothing now: it leaves this Apex's queue if it hasn't started,
   * and an Apex that took it is told once. Its key is the handoff's own, so a repeat is the same message.
   */
  async sendBack(conversation: string, request: string): Promise<ApexSentBack | AgentRefused> {
    const store = this.deps.store()
    const placed = store?.journalPlacement(conversation)
    if (!store?.writable || !placed) return { refused: "unavailable", why: "That conversation isn't a Thread here." }
    const handed = store.apexMessage(request)
    const mail = handed?.mail
    if (!handed || !mail || handed.thread !== placed.thread || mail.kind !== "handoff" || mail.back) return { refused: "conflict", why: "That isn't a task another Apex handed this one." }
    const to = mail.from
    if (handed.sentBack) return { to: to.name, at: handed.sentBack.at, deduped: true }
    const now = this.deps.now()
    const sender: Apex = { session: placed.session, thread: placed.thread, conversation }
    const clientKey = `back-${namedUuid(request)}`
    const id = apexMailIdOf(placed.session, clientKey)
    const chain = { root: mail.chain.root, hop: mail.chain.hop, path: mail.chain.path.filter((session) => session !== to.session) }
    const asked = this.deps.live.held(handed.conversation)?.requests.find((each) => each.id === request)
    const text = ((asked && mailWords(asked.text)?.body) || mail.text || `The task${mail.task ? ` ${mail.task}` : ""} you handed ${this.apexNameOf(sender)}.`).slice(0, 4_000)
    const from = { session: SessionIdSchema.parse(placed.session), thread: ThreadIdSchema.parse(placed.thread), name: this.apexNameOf(sender), handle: this.deps.handleOf(placed.thread) }
    if (mail.remote) {
      if (!this.mailbox) return { refused: "unavailable", why: `${to.name} runs on another device, and this host can't send it mail through Mako's cloud.` }
      const out: ApexMail = { id, from, to: { session: to.session, name: to.name.slice(0, 60) }, kind: "handoff", re: mail.id, chain, ...(mail.task && { task: mail.task }), text }
      // Kept under the handoff it answers, which settles it: one the account holds back for a while goes on its own.
      const sent = await this.mailbox.send(out, request)
      if ("answer" in sent && !sent.answer.admitted && sent.answer.reason !== "rate" && sent.answer.reason !== "full") return { refused: mailRefusal(sent.answer.reason), why: `It didn't go back to ${to.name}: ${apexMailRefusalText(sent.answer.reason)}` }
    } else {
      const there = this.deps.conversationFor(to.thread)
      if (!there || this.deps.archived?.(there)) return { refused: "unavailable", why: `${to.name} isn't on this device any more.` }
      if (!this.deps.live.held(there) && !(await this.deps.live.readIn([there], "read in an Apex the person sent a task back to"))) return { refused: "unavailable", why: "Mako is stopping on this device." }
      if (this.deps.ready(there) === "gone") return { refused: "unavailable", why: `${to.name}'s conversation isn't on this device.` }
      const back = namedUuid(`send:${placed.session}:${clientKey}`)
      if (!this.deps.live.held(there)?.requests.some((each) => each.id === back)) {
        const header = mailHeader({ id, kind: "handoff", from, chain, ...(mail.task && { task: mail.task }) }, now, true)
        const { existed } = store.keepApexMessage({ request: back, sender: { thread: from.thread, session: from.session }, thread: to.thread, conversation: there, label: `Apex "${from.name}"`, fin: { name: from.name }, at: now, notification: true, mail: { id, kind: "handoff", from, chain, re: mail.id, back: "person", text, ...(mail.task && { task: mail.task }) } })
        try {
          this.deps.live.submit(there, back, `${header}\n\n${text}`, [], undefined, undefined, undefined, { kind: "agent", session: from.session }, { notification: true })
        } catch (error) {
          if (!existed) store.dropApexMessage(back)
          throw error
        }
      }
    }
    // It's this Apex's no more: out of its queue if it hasn't started on it, else told once after its turn.
    if (asked && (asked.status === "queued" || asked.status === "held")) this.deps.live.editQueued(handed.conversation, { requestId: asked.id, expectedText: asked.text, change: { kind: "remove" } })
    else this.deps.apexes()?.tell(handed.conversation, `send-back:${request}`, `The person sent ${to.name}'s handoff${mail.task ? ` (${mail.task})` : ""} back to ${to.name}: it isn't yours any more. Stop work on it, and take it out of your plan.`)
    const marked = store.markApexSentBack(request, { at: now, id })
    // It's owed no more: the rail row's count drops.
    queueMicrotask(() => this.deps.apexes()?.healthMoved())
    hostLog("agents", "send back", { request, id, to: to.session, remote: mail.remote === true, withdrawn: asked?.status === "queued" || asked?.status === "held" })
    return { to: to.name, at: marked?.sentBack?.at ?? now }
  }

  /**
   * The message a send answers or follows: the one `re` names, or else the one this Thread's running turn answers (a
   * handoff or an ask it was sent), so what it sends because of it carries that message's chain. `unknown` when `re`
   * names none this Thread was sent.
   */
  private mailCause(sender: Apex, re: string | undefined): ApexMessage | "unknown" | undefined {
    const store = this.deps.store()!
    if (re !== undefined) {
      const session = /^m:([^:]+):(.+)$/.exec(re)
      const found = store.apexMessage(namedUuid(`mail:${re}`)) ?? (session ? store.apexMessage(namedUuid(`send:${session[1]}:${session[2]}`)) : undefined)
      return found && found.thread === sender.thread ? found : "unknown"
    }
    const running = sender.conversation ? this.deps.live.held(sender.conversation)?.requests.find((asked) => asked.status === "dispatching")?.id : undefined
    return running ? store.apexMessagesAnsweredBy(running).find((message) => message.thread === sender.thread) : undefined
  }

  /** An Apex's own name as other Apexes read it: its profile's, else its Thread's title. */
  private apexNameOf(apex: Pick<Apex, "thread" | "session" | "conversation">): string {
    const store = this.deps.store()
    const named = store?.apex(apex.thread)?.name ?? store?.thread(ThreadIdSchema.parse(apex.thread))?.title ?? (apex.conversation && this.deps.live.session(apex.conversation)?.title)
    return (named || `Thread ${this.deps.handleOf(apex.thread)}`).slice(0, 60)
  }

  /** The name of the Apex a Session is, here or on the account's list; its Session's start otherwise. */
  private apexNameOfSession(session: string): string {
    const here = this.deps.store()?.sessionPlacement(SessionIdSchema.parse(session))?.thread
    if (here) return this.apexNameOf({ thread: here, session })
    return this.deps.accountApexes?.().find((apex) => apex.session === session)?.name ?? `Session ${session.slice(0, 8)}`
  }

  private chainNames(chain: ApexMailChain): string[] {
    return chain.path.map((session) => this.apexNameOfSession(session))
  }

  /**
   * One of the person's Apexes on another host, by its name, its Thread or its handle, as the account lists it: never
   * this Thread's own. A name two share is refused with their handles.
   */
  private remoteApexNamed(caller: Apex, ref: string): AccountApex | AgentRefused | undefined {
    const listed = this.elsewhereApexes(caller)
    const words = ref.trim().toLowerCase()
    const byName = listed.filter((apex) => apex.thread === ref.trim() || apex.session === ref.trim() || apex.name.trim().toLowerCase() === words)
    if (byName.length === 1) return byName[0]
    if (byName.length > 1) return { refused: "unknown-apex", why: `${byName.length} Apexes are named ${ref}: name one by its handle: ${byName.map((apex) => `${APEX_PREFIX}${threadHandle(apex.thread, apex.folder)}`).join(", ")}. Nothing was sent.` }
    const code = handleCode(ref)
    if (code === undefined) return undefined
    const coded = listed.filter((apex) => threadCode(apex.thread).startsWith(code))
    return coded.length === 1 ? coded[0] : undefined
  }

  /** The person's Apexes the account lists that run on other hosts: none of this host's own, nor the caller's. */
  elsewhereApexes(caller: Pick<Apex, "thread" | "session">): AccountApex[] {
    const store = this.deps.store()
    return (this.deps.accountApexes?.() ?? []).filter((apex) => apex.thread !== caller.thread && apex.session !== caller.session && !store?.conversationsOf(apex.session).length)
  }

  /** A refusal naming no Thread here, with the Apexes on the person's other devices added to what it lists. */
  private withRemoteNames(caller: Apex, refused: AgentRefused): AgentRefused {
    const listed = this.elsewhereApexes(caller).slice(0, 8)
    if (!listed.length || refused.refused !== "unknown-apex") return refused
    return { ...refused, why: `${refused.why} On the person's other devices and in the cloud: ${listed.map((apex) => `${APEX_PREFIX}${apex.name} (${placeWords(apex)})`).join(", ")}.` }
  }

  /**
   * `mako:apex-mail`: a message the account delivers from another host's Apex to one of this host's, or one of this
   * host's own given back. Only the account delivers one (`account`, read from how the call came), and it's read
   * again as a delivery before anything is kept. Kept once by its ID before it's acknowledged, so a second delivery is
   * `deduped`. An ask or a handoff is its recipient's next message, owed one reply that goes back through the account
   * when its turn ends; an answer wakes the Apex that asked, once; an fyi wakes nobody and rides its next turn.
   */
  async mail(input: ApexMailCall, account?: string): Promise<ApexMailAcked> {
    if (account === undefined) return { refused: "unknown-recipient", why: "Mail between Apexes on different hosts comes from the account alone." }
    const parsed = ApexMailDeliverySchema.safeParse(input)
    if (!parsed.success) return { refused: "unknown-recipient", why: "That isn't a message between Apexes." }
    const delivery = parsed.data
    const { mail } = delivery
    const store = this.deps.store()
    // No store: nothing could be kept, so nothing is acknowledged and the account tries again.
    if (!store?.writable) return { refused: "unknown-recipient", why: "This host's Thread store isn't open." }
    const addressee = apexMailAddressee(delivery)
    const conversation = this.deps.conversationOfSession(addressee)
    const thread = conversation ? store.journalPlacement(conversation)?.thread : undefined
    if (!conversation || !thread) return { refused: "stale-owner", why: "That Session doesn't run on this host now." }
    if (this.deps.archived?.(conversation)) return { refused: "archived", why: "The person archived that Apex." }
    const request = namedUuid(`mail:${mail.id}${delivery.returned ? ":returned" : ""}`)
    if (store.apexMessage(request)) return { heard: true, deduped: true }
    const front = this.deps.frontOf(thread, addressee) ?? conversation
    const now = this.deps.now()
    const from = { session: SessionIdSchema.parse(mail.from.session), thread: ThreadIdSchema.parse(mail.from.thread), name: mail.from.name, ...(mail.from.handle && { handle: mail.from.handle }) }
    const meta = { id: mail.id, remote: true as const, from, chain: mail.chain, ...(mail.task && { task: mail.task }), ...(mail.by !== undefined && { by: mail.by }), ...(mail.re && { re: mail.re }) }
    const record = { request, sender: { thread: from.thread, session: from.session }, thread: ThreadIdSchema.parse(thread), conversation: front, label: `Apex "${mail.from.name}"`, fin: { name: mail.from.name }, at: now, ...(mail.bound && { bound: mail.bound }) }
    if (delivery.returned) {
      const to = mail.to.name ?? "the other Apex"
      const why = delivery.returned.why === "archived" ? `${to} was archived before it read it` : `${to}'s device hasn't been on since you sent it, 7 days ago`
      store.keepApexMessage({ ...record, notification: true, mail: { ...meta, kind: "fyi", text: `Not delivered: ${why}. Your ${mail.kind}: "${noteLine(mail.text, 200)}". Decide it yourself, or put it under Waiting on you.` } })
      hostLog("apex-mail", "returned", { id: mail.id, why: delivery.returned.why, conversation: front })
      return { heard: true }
    }
    if (mail.kind === "fyi") {
      store.keepApexMessage({ ...record, notification: true, mail: { ...meta, kind: "fyi", text: mail.text } })
      hostLog("apex-mail", "fyi kept", { id: mail.id, conversation: front, seq: delivery.seq })
      return { heard: true }
    }
    if (mail.kind === "answer") {
      const kept = store.keepApexMessage({ ...record, notification: true, mail: { ...meta, kind: "answer" }, reply: { status: "done", summary: mail.text, from: from.session, at: now } })
      this.deps.wakes.notice(front, { id: `notice:${REPLY_PREFIX}mail:${mail.id}`, report: { id: `${REPLY_PREFIX}mail:${mail.id}`, child: from.thread, status: "done", summary: mail.text, ownerGeneration: this.deps.generation, at: now }, label: kept.message.label, fin: { name: mail.from.name }, from: from.session, reply: true })
      store.settleApexMessage(request, now)
      hostLog("apex-mail", "answer heard", { id: mail.id, re: mail.re, conversation: front })
      return { heard: true }
    }
    if (!this.deps.live.held(front) && !(await this.deps.live.readIn([front], "read in an Apex another host's Apex wrote to"))) return { refused: "unknown-recipient", why: "Mako is stopping on this host." }
    const ready = this.deps.ready(front)
    if (ready === "gone") return { refused: "stale-owner", why: "That Apex's conversation isn't on this host." }
    // A task the person sent back here: its header says so, and it owes its sender no reply.
    const back = sentBackMail(mail)
    const text = `${mailHeader(mail, now, back)}\n\n${mail.text}`
    const { existed } = store.keepApexMessage({ ...record, ...(back && { notification: true as const }), mail: { ...meta, kind: mail.kind, ...(back && { back: "person" as const }) } })
    queueMicrotask(() => this.deps.apexes()?.healthMoved())
    if (existed) return { heard: true, deduped: true }
    try {
      this.deps.live.submit(front, request, text, [], undefined, undefined, undefined, { kind: "agent", session: from.session }, back ? { notification: true } : {})
    } catch (error) {
      store.dropApexMessage(request)
      hostWarn("apex-mail", "couldn't queue", { id: mail.id, conversation: front, error: errorMessage({ error }) })
      return { refused: "unknown-recipient", why: "It couldn't be queued in that Apex's conversation; the account tries again." }
    }
    if (ready !== "idle" && mail.deliver === "steer") {
      const running = this.deps.live.held(front)?.requests.find((asked) => asked.status === "dispatching")?.id
      const steered = await this.deps.steerInto(front, `Apex "${mail.from.name}"`, request, text, [])
      if (!("why" in steered) && running) store.steerApexMessage(request, running)
    }
    hostLog("apex-mail", "delivered", { id: mail.id, kind: mail.kind, conversation: front, seq: delivery.seq, hop: mail.chain.hop, ready })
    return { heard: true }
  }

  /**
   * The reply a turn gave mail from another host's Apex, sent back through the account: an ask's as its answer, a
   * handoff's as an fyi with what was done. Settled once the account admits it, so a host that stops first sends it
   * again from its outbox.
   */
  private async mailReply(ask: ApexMessage): Promise<void> {
    const { reply, mail } = ask
    if (!reply || !mail || !this.mailbox) return
    const kind: ApexMailKind = mail.kind === "ask" ? "answer" : "fyi"
    const id = apexMailIdOf(reply.from, `re-${namedUuid(mail.id)}`)
    const name = this.apexNameOf({ thread: ask.thread, session: reply.from })
    const said = kind === "answer" ? reply.summary : `What I did with the task you handed me${mail.task ? ` (${mail.task})` : ""}: ${reply.summary}`
    const out: ApexMail = {
      id,
      from: { session: reply.from, thread: ask.thread, name, handle: this.deps.handleOf(ask.thread) },
      to: { session: mail.from.session, name: mail.from.name },
      kind,
      re: mail.id,
      chain: apexMailChainAfter(id, kind, { chain: mail.chain, from: mail.from }),
      ...(mail.task && { task: mail.task }),
      text: (reply.status === "failed" ? `(Its turn ended without finishing.) ${said}` : said).slice(0, 4_000),
    }
    const sent = await this.mailbox.send(out, ask.request)
    if ("answer" in sent) this.mailSettled(out, sent.answer, ask.request)
  }

  /**
   * The account admitted mail, or refused it for good. An answer this host owed is settled either way; a message an
   * Apex sent that was refused after its send had answered (it was kept, then posted later) is told to that Apex,
   * once, in its next turn, since it believed it went.
   */
  private mailSettled(mail: ApexMail, answer: ApexMailAnswer, request: string | undefined): void {
    if (request) this.apexHeard(request)
    if (answer.admitted || request) {
      if (!answer.admitted) hostWarn("apex-mail", "reply refused", { id: mail.id, reason: answer.reason })
      return
    }
    const store = this.deps.store()
    const conversation = this.deps.conversationOfSession(mail.from.session)
    if (!store?.writable || !conversation) return
    const now = this.deps.now()
    store.keepApexMessage({ request: namedUuid(`mail:${mail.id}:refused`), sender: { thread: ThreadIdSchema.parse(mail.from.thread), session: SessionIdSchema.parse(mail.from.session) }, thread: ThreadIdSchema.parse(mail.from.thread), conversation, label: "Mako", fin: { name: "Mako" }, at: now, notification: true, mail: { id: mail.id, kind: "fyi", from: { session: SessionIdSchema.parse(mail.from.session), thread: ThreadIdSchema.parse(mail.from.thread), name: "Mako" }, chain: mail.chain, text: `Your ${mail.kind} to ${mail.to.name ?? "another Apex"} wasn't delivered after all: ${mailRefusedWords(answer.reason, mail.to.name ?? "it", answer.retryAt, this.chainNames(mail.chain))}` } })
  }

  /** Mako tells an Apex something once, in its next turn, waking nobody: an fyi of Mako's own, kept like any other. */
  tellApex(thread: string, text: string): void {
    const store = this.deps.store()
    const conversation = this.deps.conversationOf(thread)
    const session = conversation ? store?.journalPlacement(conversation)?.session : undefined
    if (!store?.writable || !conversation || !session) return
    const now = this.deps.now()
    const id = `mako:${thread}:${now}`
    const own = { thread: ThreadIdSchema.parse(thread), session: SessionIdSchema.parse(session) }
    store.keepApexMessage({ request: namedUuid(id), sender: own, thread: own.thread, conversation, label: "Mako", fin: { name: "Mako" }, at: now, notification: true, mail: { id, kind: "fyi", from: { ...own, name: "Mako" }, chain: { root: id, hop: 0, path: [] }, text: text.slice(0, 4_000) } })
  }

  /** The fyis this conversation was sent since its last turn, read once by the turn that starts now. */
  fyiNote(conversation: string): string[] {
    const store = this.deps.store()
    if (!store?.writable) return []
    const fyis = store.unreadFyis(conversation)
    if (!fyis.length) return []
    const now = this.deps.now()
    for (const fyi of fyis) store.settleApexMessage(fyi.request, now)
    return fyiLines(fyis.map((fyi) => ({ from: fyi.mail?.from.name ?? fyi.label, text: fyi.mail?.text ?? "", at: fyi.at, ...(fyi.mail?.task && { task: fyi.mail.task }) })))
  }

  /**
   * The turn that answers another Apex's message ended: its reply goes to that Apex once, as a wake of its own. The
   * turn is the message's own, the one it was steered into, or one that continues either. A turn the host's own stop
   * cut is no answer: its continuation's end is. What it said is kept with the message before the sender is woken
   * (`keepApexReply`), and the message is settled once that wake is in the sender's queue (`apexHeard`), so a host
   * that stops anywhere between sends one wake and no second.
   */
  apexReplied(conversation: string, request: string): void {
    const store = this.deps.store()
    // A host that can't write the store can't keep a reply, so it sends none: the one that can sends it once.
    if (!store?.writable) return
    const requests = this.deps.live.held(conversation)?.requests ?? []
    const turns = [request]
    for (let turn = requests.find((asked) => asked.id === request)?.continues; turn && !turns.includes(turn.requestId); turn = requests.find((asked) => asked.id === turn.requestId)?.continues)
      turns.push(turn.requestId)
    const asks = turns.flatMap((id) => store.apexMessagesAnsweredBy(id)).filter((ask) => ask.conversation === conversation)
    if (!asks.length) return
    const reply = this.deps.live.turnReply(conversation, request)
    const ended = reply?.request
    if (ended?.status === "interrupted" && (ended.interruption?.reason === "host-quit" || ended.interruption?.reason === "host-crashed")) return
    const text = reply?.text.trim()
    const done = ended?.status === "completed" && Boolean(text)
    const said = ended?.error || text || "Its turn ended without reporting a result."
    const from = store.journalPlacement(conversation)?.session
    for (const ask of asks) {
      // Owed none: sent with `reply: none` and answered by a turn that completed, or its Thread has no Session to speak as.
      if (!from || (ask.notification && ended?.status === "completed")) {
        this.apexHeard(ask.request)
        continue
      }
      const kept = store.keepApexReply(ask.request, { status: done ? "done" : "failed", summary: said.slice(0, 16_000), from, at: this.deps.now() })
      if (kept) this.apexReplyNotice(kept)
      hostLog("agents", "apex replied", { conversation, request: ask.request, to: ask.sender.thread, done })
    }
  }

  /**
   * A kept reply as its sender's wake, under the notice its message names, so a digest that carries it already is its
   * receipt (`AgentWakes.notice`). A sender whose conversation isn't in memory is read in first, off this call; kept
   * unheard meanwhile, a host that stops first sends it on its start, in order with the rest of what it resumes.
   */
  private apexReplyNotice(ask: ApexMessage, read: "in-order" | "off-the-call" = "off-the-call"): void {
    const reply = ask.reply
    // Mail from another host's Apex: its reply goes back through the account, settled once the account has it.
    if (ask.mail?.remote) return void this.mailReply(ask).catch((error) => hostWarn("apex-mail", "reply not sent; the outbox keeps it", { request: ask.request, error: errorMessage({ error }) }))
    const front = this.deps.frontOf(ask.sender.thread, ask.sender.session)
    if (!reply || !front) return
    const notice: Notice = {
      id: `notice:${REPLY_PREFIX}${ask.conversation}:${ask.request}`,
      report: { id: `${REPLY_PREFIX}${ask.conversation}:${ask.request}`, child: ask.thread, status: reply.status, summary: reply.summary, ownerGeneration: this.deps.generation, at: reply.at },
      label: ask.label,
      fin: ask.fin,
      from: reply.from,
      reply: true,
    }
    if (read === "in-order" || this.deps.live.held(front)) return this.deps.wakes.notice(front, notice)
    this.deps.wakes.noticeWhen(this.deps.live.readIn([front]), front, notice)
  }

  /** A message to another Apex is settled: its reply is in its sender's queue, or it's owed none. */
  apexHeard(request: string): void {
    const store = this.deps.store()
    if (!store?.writable) return
    const now = this.deps.now()
    store.settleApexMessage(request, now)
    store.pruneApexMessages(now - BETWEEN_APEXES_MS, now - APEX_REPLY_KEPT_MS)
  }

  /**
   * What the last host left of messages to other Threads: a reply kept and not yet in its sender's queue goes once; a
   * message whose answering turn ended as that host stopped, before its reply was kept, replies now; and one whose
   * answering turn a crash cut goes on, as an Apex's does (`continueCrashed`), so a plain Thread's waits for no Continue.
   */
  resumeApexMessages(store: ThreadStore): void {
    if (!store.writable) return
    const now = this.deps.now()
    store.pruneApexMessages(now - BETWEEN_APEXES_MS, now - APEX_REPLY_KEPT_MS)
    for (const ask of store.owedApexMessages()) {
      if (ask.reply) {
        this.apexReplyNotice(ask, "in-order")
        continue
      }
      const requests = this.deps.live.snapshot(ask.conversation)?.requests ?? []
      let turn = requests.find((asked) => asked.id === (ask.steered ?? ask.request))
      for (let next = turn; next; next = requests.find((asked) => asked.continues?.requestId === next.id)) turn = next
      if (turn?.status === "completed" || turn?.status === "failed") this.apexReplied(ask.conversation, turn.id)
      else if (turn && answersAnotherThread(store, ask.conversation, requests, turn.id)) this.deps.continueCrashed(ask.conversation, { apex: ask.thread })
    }
  }
}

/** The title a message from `sender` is headed with: its Thread's, its conversation's, or its ID. */
function senderTitleOf(store: ThreadStore, live: Live, sender: Apex): string {
  return store.thread(ThreadIdSchema.parse(sender.thread))?.title ?? (sender.conversation && live.session(sender.conversation)?.title) ?? `Thread ${sender.thread}`
}

/**
 * An ask's deadline from what the sender wrote: an ISO time, or a span from now (`2h`, `30m`, `1d`). Undefined when it
 * named none (the recipient reads the default, `APEX_ASK_BY_MS`); `invalid` for one that isn't either, is past, or is
 * further than `APEX_ASK_BY_MAX_MS`.
 */
function askBy(by: string | undefined, now: number): number | undefined | "invalid" {
  if (by === undefined || !by.trim()) return undefined
  const span = /^\s*(\d+(?:\.\d+)?)\s*(m|min|h|d)\s*$/i.exec(by)
  const unit = span ? SPAN_MS.get(span[2].toLowerCase()) : undefined
  const at = span && unit !== undefined ? now + Number(span[1]) * unit : Date.parse(by)
  if (!Number.isFinite(at) || at <= now || at - now > APEX_ASK_BY_MAX_MS) return "invalid"
  return Math.round(at)
}

/** A span's unit, as an ask's `by` writes it. */
const SPAN_MS = new Map([["m", 60_000], ["min", 60_000], ["h", 3_600_000], ["d", 86_400_000]])

/** The message a send follows, as the chain reads it: its sender and its chain (a chain of its own for one from before kinds). */
function causeOf(cause: ApexMessage): Pick<ApexMail, "chain" | "from"> {
  return { chain: cause.mail?.chain ?? { root: cause.mail?.id ?? cause.request, hop: 0, path: [] }, from: { session: cause.sender.session, thread: cause.sender.thread, name: cause.mail?.from.name ?? cause.label.slice(0, 60) } }
}

/**
 * The guardrails a send meets before it goes, here or through the account: a task past `APEX_MAIL_HOPS` Apexes, and a
 * handoff back to one it came from. The account holds the same rules (`admitApexMail`); saying them here first means
 * a message kept for a later post is never refused after its sender was told it went.
 */
function chainGuard(kind: ApexMailKind, chain: ApexMailChain, target: string | undefined, name: string, nameOf: (session: string) => string): AgentRefused | undefined {
  if ((kind === "ask" || kind === "handoff") && chain.hop >= APEX_MAIL_HOPS)
    return { refused: "loop", why: mailRefusedWords("loop", name, undefined, chain.path.map(nameOf)) }
  if (kind === "handoff" && target !== undefined && chain.path.includes(target)) return { refused: "handback", why: mailRefusedWords("handback", name, undefined, []) }
  return undefined
}

/** The line under a local message's header saying its kind, when it's more than an ask. */
function kindNote(kind: ApexMailKind, task: string | undefined, by: number | undefined, now: number): string {
  const due = by !== undefined ? ` It's needed within ${Math.max(1, Math.round((by - now) / 60_000))} min.` : ""
  if (kind === "handoff") return `\n[mako · It hands you a task${task ? ` (${task})` : ""}: it's yours if your description covers it; do it or start a Fin for it, and say in your reply what you'll do. If it isn't yours, say so and why: handing it back is the person's call.]`
  if (kind === "answer") return "\n[mako · This answers what you asked. Don't reply to it.]"
  return due ? `\n[mako ·${due}]` : ""
}

/** The refusal kind an agent reads for the account's reason. */
function mailRefusal(reason: ApexMailRefusal): AgentRefused["refused"] {
  switch (reason) {
    case "rate":
    case "asks":
    case "full": return "rate-limited"
    case "loop": return "loop"
    case "handback": return "handback"
    case "gone": return "unknown-apex"
    case "forbidden": return "access"
    case "team": return "unsupported"
    case "conflict":
    case "invalid":
    case "too-large": return "conflict"
  }
}
