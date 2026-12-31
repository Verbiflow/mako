import type { Block, ChatMessage } from "@/lib/types"
import { TURN_FAILED } from "@mako/sessions/events"
import { mergeMedia, type MediaCandidate } from "@mako/sessions/turn-media"
import { readMessage, unescapeTags } from "@/lib/context/wire"
import { textOf } from "@/lib/format"
import { causeWords, eventLabel, foldLimitMoves, limitFailure } from "@/lib/transcript-events"
import { foldUsageLimits } from "@/lib/usage-limit-folds"
import { opensContinuation, savedContinuation, type SavedContinuation } from "@mako/host/contracts/turn-continuation"
import { savedResumeAccount } from "@mako/host/contracts/resume-account"
import { apexSentCall, routedAnswer, routedCall, type ApexSent, type Routed, type RoutedAnswer } from "@mako/host/contracts/children"
import type { FinReportCard } from "@mako/host/contracts/fin-reports"

/**
 * An exchange is one question and everything the agent did to answer it.
 *
 * The transcript is grouped this way because that is the unit people actually
 * think in. It also settles two things that were wrong when every message was
 * its own row: "copy" belongs to the whole answer rather than appearing on
 * each fragment of it, and the turn navigator has something meaningful to jump
 * between.
 */
/**
 * The one exchange without a prompt: what the agent said before the first
 * question on screen. It is the first exchange whenever it exists, and it
 * absorbs whatever earlier history is loaded above it, so its id must not
 * depend on which message currently opens it — a changing id remounted the
 * exchange and dropped the reading position every time history arrived.
 */
export const LEAD_EXCHANGE_ID = "lead"

export interface Exchange {
  /** A retained Mako request when proven, otherwise the opening message ID. Native anchors stay separate. */
  id: string
  /** A released body keeps its navigator label and place until it reloads. */
  unloaded?: string
  /** Only a released turn opened by the person keeps a navigator label. */
  unloadedPrompt?: string
  /** The user's message, absent for anything the agent said unprompted. */
  prompt?: ChatMessage
  /**
   * For a turn the provider started itself, what it reported as the cause
   * (a background command finishing). Never set together with `prompt`.
   */
  opener?: ChatMessage
  /**
   * The person's message sent from an Apex's conversation straight to one
   * of its Fins (`note.direct`): its own exchange, with no answer, since no
   * turn of the Apex's ran for it. Never set together with `prompt`.
   */
  direct?: ChatMessage
  /**
   * Everything after the prompt, in order: assistant and tool messages, any
   * message the user steered in while the agent was still working, and each
   * continuation that picked the turn up after it was cut short
   * (`isContinuation`). A steer stays where it landed — after the work it
   * interrupted, before the work it redirected — never hoisted next to the
   * prompt; a continuation stays where the turn went on.
   */
  response: ChatMessage[]
  /** Notes and separators that landed inside this exchange, in order. */
  system: ExchangeNote[]
  /**
   * The turns the provider started on its own that a usage limit this
   * exchange reported refused, by the id of the note that reported it:
   * each turn's opener, in order (`foldUsageLimits`).
   */
  refused?: Readonly<Record<string, readonly ChatMessage[]>>
  /**
   * The turns this one row stands for: a run of an Apex's turns that its Fins' reports woke and nothing else
   * (`foldReportRuns`). It has no prompt and no answer of its own; the transcript draws its turns' reports as one
   * account, opening onto each turn as it was. Only the transcript's own list holds one.
   */
  run?: ReportRun
  timestamp?: number
}

/** A run's turns in order, every report they were woken with, and what the navigator calls the row. */
export interface ReportRun {
  phone?: boolean
  turns: readonly Exchange[]
  cards: readonly FinReportCard[]
  label: string
}

/**
 * A note keeps its place in the answer: `after` counts the response messages
 * before it. Zero sits under the prompt; anything later splits the answer
 * where it happened, so a summary halfway through a long turn reads there.
 */
export interface ExchangeNote {
  message: ChatMessage
  after: number
}

export type ResponseSection =
  | { kind: "prose"; id: string; message: ChatMessage; previewedFiles?: readonly string[] }
  | { kind: "work"; id: string; messages: ChatMessage[] }
  | { kind: "steer"; id: string; message: ChatMessage }
  /**
   * Where a turn cut short went on: Mako's words to the agent, sent by Mako
   * or by the person's Continue turn (`isContinuation`), and what they say
   * of why and who. Not the person's words, so never drawn as theirs.
   */
  | { kind: "continued"; id: string; message: ChatMessage; continued: SavedContinuation }
  /**
   * Where the turn went on from a point older than calls it had already run,
   * and the agent was told of them (`resumeAccountText`): Mako's words, read
   * by their header live and saved alike, drawn as one quiet line.
   */
  | { kind: "resumed"; id: string; message: ChatMessage; resumed: ResumedAccount }
  | { kind: "note"; id: string; message: ChatMessage }
  /**
   * What the agent put in front of the person with `show`, drawn where the
   * call stands rather than in its work: the call's row stays in the work,
   * and `message` (no blocks of its own) is the reply it came in.
   */
  | { kind: "shown"; id: string; message: ChatMessage; media: MediaCandidate[] }
  /**
   * Where an Apex sent a message (`agents_send`), drawn where the call
   * returned, as `shown` is: the call's row stays in the work. `landed` is
   * where its answer says it went, when the result kept it.
   */
  | { kind: "routed"; id: string; message: ChatMessage; routed: Routed; landed?: RoutedAnswer }
  /**
   * Where an Apex sent another Apex a message (`agents_send` to `apex:`), drawn where the call returned as one line:
   * the call's row stays in the work. `request` is the key its Between Apexes row goes by, when the answer kept it.
   */
  | { kind: "apex-sent"; id: string; message: ChatMessage; sent: ApexSent; request?: string }

/**
 * An answer's sections as the exchange draws them: its own, and what the
 * turn made that neither `show` nor its words put in front of the person,
 * in the flow: after the stretch of work whose call made it, or at the end
 * of the answer for a file only the turn's record of changes names
 * (`placeMadeMedia` in `media-shelf.ts`).
 */
export type PlacedSection = ResponseSection | { kind: "made"; id: string; media: MediaCandidate[] }

/**
 * What a prompt says when it is Mako's continuation of a turn cut short,
 * known by its words alone (`savedContinuation`), the same live and saved:
 * Mako's own sends and the person's Continue turn send the same kind of
 * words, and a saved history keeps nothing else. A steer is never one.
 */
export function isContinuation(message: ChatMessage): SavedContinuation | undefined {
  if (message.role !== "user" || message.steeringFor) return undefined
  if (continuations.has(message)) return continuations.get(message)
  // Asked of every prompt as the projection runs: a prompt that doesn't open as one is never read whole.
  const first = message.blocks.find((block) => block.type === "text" && block.text)
  const continued = first?.type === "text" && opensContinuation(first.text) ? savedContinuation(textOf(message.blocks)) : undefined
  continuations.set(message, continued)
  return continued
}

export type ResumedAccount = NonNullable<ReturnType<typeof savedResumeAccount>>

/** What a message says when it is Mako's account of calls a resumed turn had already run, known by its header. */
export function resumedAccount(message: ChatMessage): ResumedAccount | undefined {
  if (message.role !== "user") return undefined
  if (resumedAccounts.has(message)) return resumedAccounts.get(message)
  const first = message.blocks.find((block) => block.type === "text" && block.text)
  const account = first?.type === "text" ? savedResumeAccount(first.text) : undefined
  resumedAccounts.set(message, account)
  return account
}

/*
 * What each prompt was found to be, once a message: grouping asks it of every prompt each time it runs, and a drawn
 * message's role, steer and words don't change once it's drawn. A message reconciling makes again is a key of its own.
 */
const continuations = new WeakMap<ChatMessage, SavedContinuation | undefined>()
const resumedAccounts = new WeakMap<ChatMessage, ResumedAccount | undefined>()

/** A user message that is part of the turn it joined, never a request of its own: a steer, or a resume account. */
function joinsTurn(message: ChatMessage): boolean {
  return Boolean(message.steeringFor) || resumedAccount(message) !== undefined
}

/** The requests an exchange's turn ran as: its prompt's, then each continuation's, in order. */
export function exchangeRequests(exchange: Exchange): string[] {
  const ids: string[] = []
  if (exchange.prompt?.requestId) ids.push(exchange.prompt.requestId)
  for (const message of exchange.response)
    if (message.role === "user" && !joinsTurn(message) && message.requestId) ids.push(message.requestId)
  return ids
}

/**
 * The request the turn stands on now: its newest continuation's, else its
 * prompt's. How the turn ended (stopped, failed, still to be picked up) is
 * that request's; an earlier part's stop was superseded when it went on.
 */
export function turnRequest(exchange: Exchange): string | undefined {
  for (let index = exchange.response.length - 1; index >= 0; index--) {
    const message = exchange.response[index]!
    if (message.role === "user" && !joinsTurn(message)) return message.requestId
  }
  return exchange.prompt?.requestId
}

/** How many response messages come before the turn's newest continuation: the part the turn stands on starts there. */
export function continuedFrom(exchange: Pick<Exchange, "response">): number {
  for (let index = exchange.response.length - 1; index >= 0; index--) {
    const message = exchange.response[index]!
    if (message.role === "user" && !joinsTurn(message)) return index + 1
  }
  return 0
}

/** The provider's own marker for a turn that was stopped. */
export function isInterruptedNote(message: ChatMessage): boolean {
  return message.blocks.some((block) =>
    block.type === "text" ? /^Interrupted(?:\s|$)/i.test(block.text.trim()) : false
  )
}

/**
 * Whether the provider's own marker says the turn stopped, where nothing went on after it: the footer then says Stopped,
 * and the marker isn't drawn again (`notesBesideStop`).
 */
export function exchangeInterrupted(exchange: Pick<Exchange, "response" | "system">): boolean {
  const from = continuedFrom(exchange)
  return exchange.system.some((note) => note.after >= from && isInterruptedNote(note.message))
}

/**
 * The notes a turn shows once its footer says it stopped. The provider's own
 * marker at either edge of the answer repeats the footer; one between parts
 * of the answer marks where it was cut (a steer) and stays.
 */
export function notesBesideStop(notes: readonly ExchangeNote[], responses: number): ExchangeNote[] {
  return notes.filter(
    (note) => !isInterruptedNote(note.message) || (note.after > 0 && note.after < responses)
  )
}

/**
 * The notes a continued turn shows: the provider's own stop marker right
 * where the turn went on said only that the part before it was cut short,
 * which the turn going on supersedes.
 */
export function notesBesideContinuations(notes: readonly ExchangeNote[], response: readonly ChatMessage[]): readonly ExchangeNote[] {
  const kept = notes.filter((note) => {
    const next = response[note.after]
    return !isInterruptedNote(note.message) || next?.role !== "user" || Boolean(next.steeringFor)
  })
  return kept.length === notes.length ? notes : kept
}

/**
 * The notes a turn shows when it ends on its failure row: the row says why it stopped, what to do, and the provider's
 * words behind Details, so the provider's own "Turn failed" marker would say it a second time, in raw words.
 */
export function notesBesideFailure(notes: readonly ExchangeNote[], failed: boolean): readonly ExchangeNote[] {
  if (!failed) return notes
  const kept = notes.filter((note) => note.message.note?.label !== TURN_FAILED)
  return kept.length === notes.length ? notes : kept
}

/** `notes` must be ordered by `after`; notes at zero belong above the answer and are skipped. */
export function responseSections(
  messages: ChatMessage[],
  notes: readonly ExchangeNote[] = []
): ResponseSection[] {
  const sections: ResponseSection[] = []
  let work: ChatMessage[] = []
  let part = 0

  const flushWork = () => {
    const first = work[0]
    if (!first) return
    sections.push({ kind: "work", id: `work-${first.id}`, messages: work })
    work = []
  }
  const splitMessage = (message: ChatMessage, blocks: Block[]) => ({
    ...message,
    id: `${message.id}-part-${part++}`,
    blocks,
    error: undefined,
    failure: undefined,
  })
  let note = 0
  while (notes[note]?.after === 0) note++
  const placeNotes = (upTo: number) => {
    while (note < notes.length && notes[note]!.after <= upTo) {
      flushWork()
      const { message } = notes[note++]!
      sections.push({ kind: "note", id: message.id, message })
    }
  }

  for (const [index, message] of messages.entries()) {
    placeNotes(index)
    if (message.role === "user") {
      flushWork()
      const resumed = resumedAccount(message)
      const continued = resumed ? undefined : isContinuation(message)
      sections.push(
        resumed ? { kind: "resumed", id: message.id, message, resumed }
          : continued ? { kind: "continued", id: message.id, message, continued }
            : { kind: "steer", id: message.id, message }
      )
      continue
    }
    const generated: ChatMessage[] = []
    // Splitting attachment/text blocks for layout must retain their shared
    // message provenance. Do not borrow visuals from another reply or turn.
    const previewed = message.blocks.flatMap(block =>
      block.type === "attachment" && block.source.kind === "file" ? [block.source.path] : []
    )
    const previewedFiles = previewed.length > 0 ? previewed : undefined
    let workBlocks: Block[] = []
    const flushMessageWork = () => {
      if (workBlocks.length === 0) return
      const split = splitMessage(message, workBlocks)
      work.push(split)
      generated.push(split)
      workBlocks = []
    }

    let attachmentProse: ChatMessage | undefined
    const routes = new Map<string, Routed>()
    const apexSends = new Map<string, ApexSent>()
    for (const block of message.blocks) {
      if (block.type === "attachment" && attachmentProse) {
        attachmentProse.blocks.push(block)
        continue
      }
      attachmentProse = undefined
      if (
        message.role === "assistant" &&
        ((block.type === "text" && block.text) ||
          block.type === "attachment" ||
          block.type === "proposed-plan")
      ) {
        flushMessageWork()
        flushWork()
        const prose = splitMessage(message, [block])
        if (block.type === "attachment") attachmentProse = prose
        generated.push(prose)
        sections.push({ kind: "prose", id: prose.id, message: prose, previewedFiles })
      } else {
        workBlocks.push(block)
        const routed = block.type === "toolCall" ? routedCall(block) : undefined
        if (routed && block.type === "toolCall" && block.id) routes.set(block.id, routed)
        const toApex = block.type === "toolCall" && !routed ? apexSentCall(block) : undefined
        if (toApex && block.type === "toolCall" && block.id) apexSends.set(block.id, toApex)
        const sentApex = block.type === "toolResult" && block.id && !block.isError && !block.isCanceled && !block.streaming ? apexSends.get(block.id) : undefined
        if (sentApex && block.type === "toolResult" && !block.text.startsWith("refused:")) {
          flushMessageWork()
          flushWork()
          const request = routedAnswer(block.text)?.request
          sections.push({ kind: "apex-sent", id: `apex-sent-${block.id}`, message: splitMessage(message, []), sent: sentApex, ...(request && { request }) })
        }
        const route = block.type === "toolResult" && block.id && !block.isError && !block.isCanceled && !block.streaming ? routes.get(block.id) : undefined
        if (route && block.type === "toolResult" && !block.text.startsWith("refused:")) {
          flushMessageWork()
          flushWork()
          const landed = routedAnswer(block.text)
          sections.push({ kind: "routed", id: `routed-${block.id}`, message: splitMessage(message, []), routed: route, ...(landed && { landed }) })
        }
        const shown = block.type === "toolResult" ? block.media?.filter((media) => media.evidence === "shown") : undefined
        if (shown?.length && block.type === "toolResult") {
          flushMessageWork()
          flushWork()
          const at = splitMessage(message, [])
          sections.push({ kind: "shown", id: `shown-${block.id ?? at.id}`, message: at, media: shown })
        }
      }
    }
    flushMessageWork()
    if (generated.length === 0 && message.error) {
      flushWork()
      const prose = splitMessage(message, [])
      generated.push(prose)
      sections.push({ kind: "prose", id: prose.id, message: prose })
    }
    const last = generated.at(-1)
    if (last && message.error) {
      last.error = message.error
      last.failure = message.failure
    }
  }
  placeNotes(messages.length)
  flushWork()
  return sections
}

/**
 * Takes the `run` setup notes an exchange ends on, after all of its answer, placed at the start of the prompt they go
 * to. Every one of them was placed after the answer as it stands, so where they sit is that length. Notes that are all
 * the exchange holds go as they are: a prompt nothing answered passes them on whole, so a run of them moves for no more
 * than one does however many prompts it passes, and each is placed again at most once.
 */
function openingNotes(exchange: Exchange, run: number): ExchangeNote[] {
  if (!run) return []
  const notes = run === exchange.system.length ? exchange.system : exchange.system.splice(exchange.system.length - run)
  if (notes === exchange.system) exchange.system = []
  return exchange.response.length ? notes.map((note) => ({ message: note.message, after: 0 })) : notes
}

/** A reply's prose as its row draws it (`Response`): its text blocks, one after another. */
export function replyProse(blocks: ChatMessage["blocks"]): string {
  let text = ""
  for (const block of blocks) if (block.type === "text" && block.text) text += block.text
  return text
}

/**
 * Each prose a turn's settled replies draw, as its part is given it: a reply is drawn a text block to a part
 * (`responseSections`), so these are its text blocks one by one, never a reply's text joined. What parses a turn's
 * prose ahead of its mounting asks for exactly these (`warmSettledProse`): asked for the joined text, the tree it
 * got back matched no part of a reply with a call between two paragraphs, and every such part parsed again on mount.
 */
export function drawnProse(messages: readonly ChatMessage[]): string[] {
  const texts: string[] = []
  for (const message of messages) {
    if (message.role !== "assistant" || message.streaming) continue
    for (const block of message.blocks) if (block.type === "text" && block.text) texts.push(block.text)
  }
  return texts
}

export function toExchanges(
  messages: ChatMessage[],
  previous: Exchange[] = []
): Exchange[] {
  const exchanges: Exchange[] = []
  const prompts = new Map<string, Exchange>()
  let current: Exchange | null = null
  // How many setup notes each exchange ends on after all of its answer, kept as its notes and answer grow: found again
  // at each prompt, a run of N setup notes ahead of N prompts nothing answered was read N times over.
  const setupRuns = new Map<Exchange, number>()
  const answer = (exchange: Exchange, message: ChatMessage) => {
    exchange.response.push(message)
    setupRuns.delete(exchange)
  }
  const place = (exchange: Exchange, note: ExchangeNote) => {
    exchange.system.push(note)
    setupRuns.set(exchange, note.after >= exchange.response.length && note.message.note?.setup ? (setupRuns.get(exchange) ?? 0) + 1 : 0)
  }

  for (const message of messages) {
    if (message.role === "user") {
      const steered = message.steeringFor
        ? prompts.get(message.steeringFor)
        : undefined
      if (steered) {
        answer(steered, message)
        continue
      }
      // Mako's words picking up a turn that was cut short are not a new
      // question: the turn on screen goes on, as one turn. One whose turn is
      // on an earlier page goes on the exchange that stands in for it. A
      // resume account joins its turn the same way, live (as a steer
      // nothing matched) and saved.
      const resumed = resumedAccount(message) !== undefined
      if (resumed) {
        if (!current) {
          current = { id: LEAD_EXCHANGE_ID, response: [], system: [], timestamp: message.timestamp }
          exchanges.push(current)
        }
        answer(current, message)
        continue
      }
      if (isContinuation(message)) {
        if (!current) {
          current = { id: LEAD_EXCHANGE_ID, response: [], system: [], timestamp: message.timestamp }
          exchanges.push(current)
        }
        answer(current, message)
        prompts.set(message.id, current)
        continue
      }
      if (message.steeringFor) {
        // Its question may be on an earlier page. Keep a steer in the answer
        // until that page arrives; it must not become a new question.
        let leading = exchanges[0]?.id === LEAD_EXCHANGE_ID ? exchanges[0] : undefined
        if (!leading) {
          leading = { id: LEAD_EXCHANGE_ID, response: [], system: [] }
          exchanges.unshift(leading)
        }
        current ??= leading
        answer(leading, message)
        continue
      }
      // A cause nothing answered was delivered with this prompt, as Claude
      // does with a notification queued behind it; it belongs to this turn.
      const folded: Exchange | undefined =
        current?.opener && current.response.length === 0 && exchanges.at(-1) === current
          ? exchanges.pop()
          : undefined
      // What a session said as it opened (servers that did not start) is
      // about the prompt it opened for, whichever side of that prompt the
      // harness reported it on: never the end of the answer before it.
      const opening: ExchangeNote[] = !folded && current && exchanges.at(-1) === current ? openingNotes(current, setupRuns.get(current) ?? 0) : []
      if (current && opening.length) setupRuns.delete(current)
      if (current && opening.length && current.id === LEAD_EXCHANGE_ID && !current.response.length && !current.system.length)
        exchanges.pop()
      current = {
        id: message.requestId ? `acp-request-${message.requestId}` : message.id,
        prompt: message,
        response: [],
        system: folded?.opener ? [{ message: folded.opener, after: 0 }, ...folded.system] : opening,
        timestamp: message.timestamp,
      }
      // The notes it opens with end it as they ended what they came from: behind a folded cause, the cause's own run. A
      // cause is a provider's turn starting, never a setup note (`entry-messages.ts`), so it ends no run.
      setupRuns.set(current, folded?.opener ? setupRuns.get(folded) ?? 0 : opening.length)
      exchanges.push(current)
      prompts.set(message.id, current)
      continue
    }

    // The Apex's turn, if one runs, goes on in its own exchange: this one never answers.
    if (message.role === "system" && message.note?.direct) {
      exchanges.push({ id: message.id, direct: message, response: [], system: [], timestamp: message.timestamp })
      continue
    }

    if (message.role === "system" && message.opensTurn) {
      if (current && current.id !== LEAD_EXCHANGE_ID && current.response.length === 0) {
        place(current, { message, after: 0 })
        continue
      }
      current = {
        id: message.id,
        opener: message,
        response: [],
        system: [],
        timestamp: message.timestamp,
      }
      exchanges.push(current)
      continue
    }

    if (!current) {
      // The agent spoke first — a resumed session, or a system note before any
      // prompt. It still needs somewhere to live; after a direct message,
      // which is no prompt, it isn't the leading exchange.
      current = {
        id: exchanges.length ? message.id : LEAD_EXCHANGE_ID,
        response: [],
        system: [],
        timestamp: message.timestamp,
      }
      exchanges.push(current)
    }

    if (message.role === "system") place(current, { message, after: current.response.length })
    else answer(current, message)
  }

  const byId = new Map(previous.map((exchange) => [exchange.id, exchange]))
  return foldLimitMoves(foldUsageLimits(exchanges)).map((exchange) => {
    const old = byId.get(exchange.id)
    return old && sameExchange(old, exchange) ? old : exchange
  })
}

/**
 * `toExchanges(messages, previous)`, where `previous` grouped the same messages up to `seam` and what follows is drawn
 * again: grouped again from a prompt before the seam that nothing after it reaches past, and the exchanges before that
 * prompt kept as they are. What grouping carries from one message to the next starts again at a prompt (the turn a
 * continuation goes on in, the limit a refused turn folds under), unless the prompt took something from before it (notes
 * it opens with, a cause it folds) or a steer after it is to a prompt before it. The exchange before it reads the notes of
 * the one after (`foldLimitMoves`), so a later prompt must have taken grouping past it before the seam: the last prompt
 * before the seam is passed over, clean or not, and the exchange it ends is folded again, with what the seam adds.
 * Grouped whole where there is no such prompt.
 */
export function regroupedExchanges(messages: ChatMessage[], previous: readonly Exchange[], seam: number): Exchange[] {
  const restart = restartOf(messages, previous, seam)
  if (!restart) return toExchanges(messages, [...previous])
  return [...previous.slice(0, restart.exchange), ...toExchanges(messages.slice(restart.message), previous.slice(restart.exchange))]
}

/**
 * Where grouping can start again before `seam` (`regroupedExchanges`): the exchange and its prompt's message. Read once
 * from the newest exchange back: each message is indexed once as the search passes it, and each note is weighed once,
 * held as from before the prompt until its message is passed.
 */
function restartOf(messages: readonly ChatMessage[], previous: readonly Exchange[], seam: number): { exchange: number; message: number } | undefined {
  // The messages from `from` on, and the notes of the exchanges passed whose messages are before `from`.
  let from = seam
  const passedMessages = new Set(messages.slice(seam))
  const before = new Set<ChatMessage>()
  // The last prompt before the seam leaves the exchange before it open to the seam: a direct exchange after it doesn't
  // take grouping past it. Grouping starts again at a prompt before that one, which need not be clean itself.
  let skipped = false
  for (let at = previous.length - 1; at >= 0; at--) {
    const exchange = previous[at]!
    if (exchange.unloaded !== undefined) return undefined
    for (const note of exchange.system) if (!passedMessages.has(note.message)) before.add(note.message)
    const { prompt } = exchange
    if (!prompt) continue
    // Searched only before `from`: from -1, `lastIndexOf` would search from the end.
    const found = from > 0 ? messages.lastIndexOf(prompt, from - 1) : -1
    // A prompt drawn again after the seam.
    if (found < 0) {
      if (skipped) return undefined
      continue
    }
    for (let index = from - 1; index >= found; index--) {
      const message = messages[index]!
      passedMessages.add(message)
      before.delete(message)
    }
    from = found
    if (!skipped) {
      skipped = true
      continue
    }
    // Only notes move back past a prompt (ones it opens with, a cause it folds): none from it on is from before it.
    if (before.size) continue
    return steersWithin(messages, from) ? { exchange: at, message: from } : undefined
  }
  return undefined
}

/** Whether every steer from `from` on is to a prompt from there on, as grouping finds the prompt it steers. */
function steersWithin(messages: readonly ChatMessage[], from: number): boolean {
  const prompts = new Set<string>()
  for (let at = from; at < messages.length; at++) {
    const message = messages[at]!
    if (message.role !== "user") continue
    if (message.steeringFor && !prompts.has(message.steeringFor)) return false
    // What a steer finds: a prompt, or a continuation; never a resume account.
    if (!message.steeringFor && resumedAccount(message) === undefined) prompts.add(message.id)
  }
  return true
}

/**
 * One comparison for each field of an exchange, each reading its own by name: a field added to `Exchange` fails to
 * compile until it says how it's compared. Its messages are the projection's, kept or made again by reconciling, so
 * they're the same objects or not the same; the lists holding them are made for each grouping and compared by what they
 * hold. A placeholder of a released turn and the turn read back say different things with the same messages.
 */
const EXCHANGE_FIELDS = {
  id: (a, b) => a.id === b.id,
  unloaded: (a, b) => a.unloaded === b.unloaded,
  unloadedPrompt: (a, b) => a.unloadedPrompt === b.unloadedPrompt,
  prompt: (a, b) => a.prompt === b.prompt,
  opener: (a, b) => a.opener === b.opener,
  direct: (a, b) => a.direct === b.direct,
  timestamp: (a, b) => Object.is(a.timestamp, b.timestamp),
  run: (a, b) => a.run === b.run,
  refused: (a, b) => sameRefused(a.refused, b.refused),
  response: (a, b) => a.response.length === b.response.length && a.response.every((message, index) => message === b.response[index]),
  system: (a, b) =>
    a.system.length === b.system.length &&
    a.system.every((note, index) => note.message === b.system[index]!.message && note.after === b.system[index]!.after),
} satisfies { [Key in keyof Required<Exchange>]-?: (a: Exchange, b: Exchange) => boolean }
const exchangeFields = Object.values(EXCHANGE_FIELDS)

/** Whether an exchange made again says what one held already does, so the held one can stand. */
export function sameExchange(a: Exchange, b: Exchange): boolean {
  if (a === b) return true
  for (const same of exchangeFields) if (!same(a, b)) return false
  return true
}

function sameRefused(left: Exchange["refused"], right: Exchange["refused"]): boolean {
  if (left === right) return true
  if (!left || !right) return false
  const keys = Object.keys(right)
  return (
    keys.length === Object.keys(left).length &&
    keys.every((key) => left[key]?.length === right[key]!.length && left[key]!.every((opener, index) => opener === right[key]![index]))
  )
}

function promptWords(exchange: Exchange): string {
  return exchange.prompt ? textOf(exchange.prompt.blocks).replace(/\s+/g, " ").trim() : ""
}

/** Below this length a prompt inside another is chance ("yes", "continue"), not the same prompt retold. */
const RETOLD_MIN = 24
/** Retelling is a visual fallback; never scan an entire history for every new prompt. */
const RETOLD_LOOKBEHIND = 64

function samePrompt(left: string, right: string): boolean {
  if (left === right) return left !== ""
  const [shorter, longer] = left.length < right.length ? [left, right] : [right, left]
  return shorter.length >= RETOLD_MIN && longer.includes(shorter)
}

/**
 * The turns that came back under another id, by their old id. A host
 * checkpoint hands a finished conversation to its native history, whose
 * messages have the provider's ids, so a covered range can be renamed; the
 * native record can also add or drop a prompt, and retell one with its
 * attachments or spacing written differently. Prompts are matched in order,
 * by their words; equal-sized gaps use positional layout continuity. This is
 * best-effort presentation only. It is never native correspondence, fork,
 * replay, deduplication or execution-ownership evidence. Proven request IDs
 * are supplied upstream from retained native receipts instead.
 */
export function renamedExchanges(before: readonly Exchange[], after: readonly Exchange[]): Map<string, string> {
  const renamed = new Map<string, string>()
  const kept = new Set(after.map((exchange) => exchange.id))
  const gone = before.filter((exchange) => !kept.has(exchange.id))
  if (gone.length === 0) return renamed
  const had = new Set(before.map((exchange) => exchange.id))
  const arrived = after.filter((exchange) => !had.has(exchange.id))
  if (arrived.length === 0) return renamed
  const goneWords = gone.map(promptWords)
  const exact = new Map<string, number[]>()
  goneWords.forEach((words, index) => {
    if (!words) return
    const positions = exact.get(words)
    if (positions) positions.push(index)
    else exact.set(words, [index])
  })
  const matches: [number, number][] = []
  let floor = gone.length
  for (let next = arrived.length - 1; next >= 0 && floor > 0; next -= 1) {
    const words = promptWords(arrived[next]!)
    const positions = exact.get(words)
    while (positions?.length && positions.at(-1)! >= floor) positions.pop()
    let matched = positions?.at(-1)
    const lower = Math.max(0, floor - RETOLD_LOOKBEHIND, matched === undefined ? 0 : matched + 1)
    for (let old = floor - 1; old >= lower; old -= 1) {
      if (!samePrompt(goneWords[old]!, words)) continue
      matched = old
      break
    }
    if (matched !== undefined) {
      matches.push([matched, next])
      floor = matched
    }
  }
  matches.reverse()
  let from: [number, number] = [-1, -1]
  // SAFETY: The sentinel literal has exactly two numeric lengths, matching each tuple in matches.
  for (const to of [...matches, [gone.length, arrived.length] as [number, number]]) {
    const span = to[0] - from[0] - 1
    if (span > 0 && span === to[1] - from[1] - 1)
      for (let step = 1; step <= span; step += 1)
        renamed.set(gone[from[0] + step]!.id, arrived[from[1] + step]!.id)
    if (to[0] < gone.length) renamed.set(gone[to[0]]!.id, arrived[to[1]]!.id)
    from = to
  }
  return renamed
}

/**
 * The media an exchange's calls produced or showed (`callMedia` on each
 * call, merged as `turnMedia` merges a turn's entries): the same for a live
 * turn and the saved one, since both are drawn from entries.
 */
export function exchangeMedia(exchange: Exchange): MediaCandidate[] {
  const found: MediaCandidate[] = []
  for (const message of exchange.response)
    for (const block of message.blocks) if (block.type === "toolResult" && block.media) found.push(...block.media)
  return found.length ? mergeMedia(found) : []
}

/** Everything the agent said in an exchange, as plain text for the clipboard. */
export function responseText(exchange: Exchange): string {
  return exchange.response
    .filter((message) => message.role === "assistant")
    .map((message) => textOf(message.blocks))
    .filter(Boolean)
    .join("\n\n")
}

/** A one-line label for the navigator and the jump list. */
/** The newest exchange a turn answers: what streams, stopped or failed. A direct message after it is no turn's. */
export function turnExchange(exchanges: readonly Exchange[]): Exchange | undefined {
  return exchanges.findLast((exchange) => !exchange.direct)
}

/** Each turn's label, by the turn: a stream renders the navigator again every batch, and its turns are kept as they were. */
const labels = new WeakMap<Exchange, string>()
/**
 * A label's most characters: two lines of the navigator's flyout, and more than a reader hears of it. Held whole, a
 * session of long pasted prompts kept megabytes of labels for the navigator alone.
 */
export const PROMPT_LABEL_CHARS = 512
export const shortPromptLabel = (text: string) => text.slice(0, PROMPT_LABEL_CHARS * 4).replace(/\s+/g, " ").trim().slice(0, PROMPT_LABEL_CHARS)

/** Read before shortening. A trailing example without any parsed items is still the person's text. */
export function attachedPromptWords(text: string): string {
  const { body, items } = readMessage(text)
  if (!items.length) return body === text ? text : unescapeTags(text, true)
  if (body) return body
  const file = items.find(item => item.kind === "file")
  return file?.attrs.label || file?.attrs.name || "Attachment"
}

export function promptLabel(exchange: Exchange): string {
  let label = labels.get(exchange)
  if (label === undefined) labels.set(exchange, (label = labelOf(exchange)))
  return label
}

function labelOf(exchange: Exchange): string {
  if (exchange.unloaded !== undefined) return shortPromptLabel(exchange.unloaded)
  if (exchange.run) return shortPromptLabel(exchange.run.label)
  const direct = exchange.direct?.note
  if (direct?.direct) return shortPromptLabel(`To ${direct.direct.to}: ${attachedPromptWords(direct.body ?? "")}`)
  const cause = !exchange.prompt ? exchange.opener?.note?.cause : undefined
  if (cause) return eventLabel(causeWords(cause))
  const opening = exchange.prompt ?? exchange.opener
  const text = opening ? textOf(opening.blocks) : ""
  const line = shortPromptLabel(text)
  if (line) return line
  return exchange.response.length > 0 ? "Agent turn" : "Empty turn"
}

/** The transcript's end as a reader left it: its last turn and how much that turn held. */
export interface LeftAt {
  id: string | undefined
  held: number
}

export function endOf(exchanges: readonly Exchange[]): LeftAt {
  const last = exchanges.at(-1)
  return { id: last?.id, held: last ? last.response.length + last.system.length : 0 }
}

/** The rows that arrived below `left`: each later turn, and each message or note the turn it ended on has gained. Earlier pages loading above count nothing. */
export function arrivedSince(exchanges: readonly Exchange[], left: LeftAt): number {
  const at = exchanges.findLastIndex((exchange) => exchange.id === left.id)
  if (at < 0) return 0
  const turn = exchanges[at]!
  return exchanges.length - 1 - at + Math.max(0, turn.response.length + turn.system.length - left.held)
}

/** The requests an automation's quiet run folded out of the transcript (`LiveRequest.quiet`). */
export function quietRequests(requests: ReadonlyArray<{ id: string; quiet?: true }>): ReadonlySet<string> {
  const quiet = new Set<string>()
  for (const request of requests) if (request.quiet) quiet.add(request.id)
  return quiet
}

/**
 * The exchanges the person reads: less each whose turn ran only as an automation's quiet run in a Thread that isn't its
 * own (a standing Thread's), which the host folded (`foldQuiet`). The projection keeps them, so the history's paging,
 * residency and recovery count the conversation as the harness holds it; only what's drawn leaves them out.
 */
export function withoutQuietRuns(exchanges: Exchange[], quiet: ReadonlySet<string>): Exchange[] {
  if (!quiet.size) return exchanges
  const kept = exchanges.filter((exchange) => {
    const requests = exchangeRequests(exchange)
    return !(requests.length && requests.every((id) => quiet.has(id)))
  })
  return kept.length === exchanges.length ? exchanges : kept
}

/** The local automatic wait already says this limit; keep the native marker in history, outside the live projection. */
export function withoutWaitingLimitNotes(exchanges: Exchange[], waiting: ReadonlySet<string>): Exchange[] {
  if (!waiting.size) return exchanges
  return exchanges.map(exchange => {
    if (!exchangeRequests(exchange).some(id => waiting.has(id))) return exchange
    const system = exchange.system.filter(({ message }) => !message.note || (!message.note.limit && !limitFailure(message.note)))
    return system.length === exchange.system.length ? exchange : { ...exchange, system }
  })
}
