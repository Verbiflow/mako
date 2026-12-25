import { continuesReply, endsReply, isReplyEntry, joined, replyRole, type Entry, type EntryOf, type MakoCommand, type RecordRef } from "./entries.js"

/**
 * One history of a conversation's turns from its two truths: the entries
 * the live transport streamed (Mako's blocks, each naming its stream
 * frames) and the entries the harness's record holds. While a turn
 * streams, its entries come from the stream; once the record lands, the
 * record is authoritative for every item it holds, and the stream supplies
 * only what that harness's record never keeps, as its vocabulary declares
 * (`HarnessStorage.stream`). Each record entry the stream also streamed
 * names its frames beside its own bytes, and a prompt shows Mako's words
 * and facts. Anything else the two disagree on is a mismatch, returned
 * with both sides so the host logs it.
 *
 * The two align by content, never by position: adjacent text (or thinking)
 * entries are one item, as harnesses split a reply differently; a call by
 * its id; a prompt, a marker or a plan by what it says. Merging is
 * idempotent: an entry it supplied is held by the next merge's record side
 * and matches itself.
 */

/**
 * Where a harness's live transport and its record part ways, by design:
 *
 * - `stream`: only the transport says it; the record never keeps it. The
 *   merged history keeps it where it streamed.
 * - `record`: only the record keeps it.
 * - `order`: both hold it, in another order; the record's stands.
 * - `changed`: both hold it, worded otherwise; the record's stands.
 */
export interface StreamDifference {
  holds: "stream" | "record" | "order" | "changed"
  entry: EntryPattern
  /** Why, in words, with what it was checked against. */
  why: string
}

/**
 * What Mako draws of a harness's report on starting a session (an MCP
 * server that failed to start): said to the client on the transport, kept
 * in no harness's record.
 */
export const SETUP_NOTICES: StreamDifference = {
  holds: "stream",
  entry: { type: "event", setup: true },
  why: "A harness reports its servers' startup to the client it starts for and records none of it; the flows of 2026-10-15 saw an MCP server's failure live on Claude, Codex, Devin and Grok and in none of their records.",
}

/**
 * The person's message an Apex's conversation sent straight to a Fin
 * (`TranscriptEvent.direct`): Mako writes it into the Apex's conversation
 * and never sends it to the Apex's harness, so no record holds it.
 */
export const DIRECT_MESSAGES: StreamDifference = {
  holds: "stream",
  entry: { type: "event", direct: true },
  why: "Mako writes the person's message to a Fin into its Apex's conversation itself and sends the Apex's harness nothing, so no harness records it.",
}

/**
 * Mako's marker for a provider's retries of the model, measured as they
 * streamed: how many, how long, and whether the model answered or the
 * provider gave up. A record keeps at most each retry's own notice, never
 * that measure, so the marker stays where it streamed.
 */
export const RETRY_MARKERS: StreamDifference = {
  holds: "stream",
  entry: { type: "event", retries: true },
  why: "Mako sums up a provider's retries from the retry notices it streams and what ends them (Claude's api_retry, Codex's error with willRetry, Grok's retry_state, OpenCode's session.retry.scheduled, Devin's connection_retry); Codex keeps none of those notices in its rollout, and the decode pairs' server-error recordings on Codex, Grok and OpenCode hold no such marker in their stores.",
}

/**
 * A stopped turn's marker, which the record writes where the turn stopped;
 * live, the window draws the stop from the host's turn state, as the
 * footer the marker then sits beside (`notesBesideStop`).
 */
export const STOP_MARKER: StreamDifference = {
  holds: "record",
  entry: { type: "event", label: /^Interrupted$/ },
  why: "The stop is the host's turn state live and a marker in the record; the decode pairs' stopped-shell recordings hold it in the record alone.",
}

/**
 * Entries of one type; a marker or an opener by its label or reason, a
 * marker by its detail, whether
 * it is a setup notice, a prompt by the Mako command it sent or by being
 * steered into a running turn, and whether its turn was cut off: on the
 * stream's side, the turn holds a call that never returned a result
 * (`unfinished`), because the person stopped it or its process died. An
 * `order` difference of a steered prompt covers the prompt and every item
 * that moved across it.
 */
interface EntryPattern {
  type: Entry["type"]
  label?: RegExp
  /** A marker's detail; for a `changed` difference, as the record words it. */
  detail?: RegExp
  setup?: true
  /** A marker summing up a provider's retries (`TranscriptEvent.retries`). */
  retries?: true
  /** The person's message to a Fin its Apex's conversation keeps (`TranscriptEvent.direct`). */
  direct?: true
  command?: MakoCommand
  steered?: true
  cutOff?: true
}

/**
 * What a harness's record never keeps of a turn cut off under it, each type
 * one declaration scoped to such turns (`EntryPattern.cutOff`): the merge
 * keeps it where it streamed, so the work is shown, not lost, and the same
 * entries in a turn that ended are still a mismatch.
 */
export function cutOffTurn(types: readonly Entry["type"][], why: string): StreamDifference[] {
  return types.map((type) => ({ holds: "stream", entry: { type, cutOff: true }, why }))
}

export type StreamMismatchKind = "stream-only" | "record-only" | "changed" | "order"

export interface StreamMismatch {
  kind: StreamMismatchKind
  type: Entry["type"]
  /** What each side holds of it, as it holds it; an entry one side lacks has that side empty. */
  stream: Entry[]
  record: Entry[]
  /** The index of the first stream entry at or after it. */
  at: number
}

export interface StreamMerge {
  entries: Entry[]
  /** Entries the stream supplied that the record lacks, as declared. */
  supplied: number
  mismatches: StreamMismatch[]
  /** The two sides differed by more than an alignment is attempted for; the record stands alone. */
  unaligned?: true
}

/** Past this many entries in which the two sides differ, the record stands alone, and that is a mismatch of its own. */
export const MAX_STREAM_DIFFERENCES = 2_000

interface Unit {
  type: Entry["type"]
  /** Entries `[from, to)` of its side. */
  from: number
  to: number
  /** Text and thinking: the text joined, without whitespace; a prompt: its text so. */
  key?: string
}

type Step = { kind: "same"; record: number; stream: number } | { kind: "record"; record: number } | { kind: "stream"; stream: number }

/**
 * `cutOff`: the requests whose turns ended without their record keeping all
 * they streamed (stopped, failed, or lost with the process), as Mako's log
 * says. A turn is cut off when its prompt names one of them, or when it holds
 * a call that never returned a result.
 */
export function mergeStream(record: readonly Entry[], stream: readonly Entry[], differences: readonly StreamDifference[] = [], cutOff?: ReadonlySet<string>): StreamMerge {
  return finished(mergeStreamSteps(record, stream, differences, cutOff))
}

/**
 * Work that stops (`yield`) every few hundred items it goes through, so a
 * caller can run it at once (`finished`) or a slice at a time between other
 * work: a history of 150MB merged in one stretch held a host's loop for a
 * third of a second.
 */
export type Steps<Result> = Generator<void, Result, void>

/** `steps` run to their end at once. */
export function finished<Result>(steps: Steps<Result>): Result {
  for (;;) {
    const next = steps.next()
    if (next.done) return next.value
  }
}

/** How many items a merge goes through between two stops. */
const ITEMS_PER_STEP = 256

/**
 * What the merge says of each entry it gives (`mergeStreamSteps`'s `onMerged`), which the caller answers with the
 * entry as it keeps it: the stream entry it was paired with or taken from (`row`), and the live place it stands for
 * (`place`). Each place goes to one entry at most: a reply the stream opened is named by it on every desk, whatever
 * the record split or added around it. Neither is given for what only the record holds.
 */
export interface MergedEntry {
  row?: number
  place?: number
  /**
   * The live place that names the reply this entry opens, where it isn't the entry's own (`Entry.reply`): the first
   * live reply its entries stand for that no other of the record's replies takes, as when empty thinking opened that
   * reply live and the record keeps none, or a steer moved a call into the reply after it.
   */
  reply?: number
}

/**
 * `mergeStream` as `Steps`: the same merge, stopping every `ITEMS_PER_STEP` items. With `suffix`, `record` is the end of
 * what the stream holds, a page of it beginning after the stream does: the stream's items before what it holds are of
 * the record's earlier pages, and stand for none of these (`turnAligned`).
 */
export function* mergeStreamSteps(record: readonly Entry[], stream: readonly Entry[], differences: readonly StreamDifference[] = [], cutOff?: ReadonlySet<string>,
  onMerged?: (entry: Entry, merged: number, at: MergedEntry) => Entry, suffix = false): Steps<StreamMerge> {
  const left = yield* units(record)
  // A page is aligned with no more of the stream than its alignment can reach, the end of it (`reachedFrom`): a later
  // page of a long conversation costs what the page does, not what the stream does.
  const from = suffix ? reachedFrom(stream, left.length + MAX_STREAM_DIFFERENCES + 2) : 0
  const cut = cutOffEntries(stream, cutOff, from)
  const right = yield* units(stream, from)
  // What its harness declares its record never keeps, whatever the turn (a setup notice, Mako's retry marker): no record
  // entry of its own is its other side, however alike their words read, or a page could pair it with a record entry
  // the whole pairs with another stream unit, or none. Only what a merge supplied before is, which says what it is as
  // the stream's does (`setup`, `retries`), so a merge of what a merge gave is the same merge.
  const alwaysStreamOnly = new Uint8Array(right.length)
  for (let b = 0; b < right.length; b++) {
    if (b % ITEMS_PER_STEP === ITEMS_PER_STEP - 1) yield
    if (declared(differences, "stream-only", stream[right[b]!.from]!)) alwaysStreamOnly[b] = 1
  }
  const suppliedBefore = new Uint8Array(left.length)
  for (let a = 0; a < left.length; a++) {
    if (a % ITEMS_PER_STEP === ITEMS_PER_STEP - 1) yield
    if (declared(differences, "stream-only", record[left[a]!.from]!)) suppliedBefore[a] = 1
  }
  // A prompt of a request Mako's log cut off before its model said anything, which its harness declares its record
  // never keeps, is no record prompt's other side, however its words read: a retry saying the same is the request the
  // record holds (Devin 3000.12.17's failed turn, then the same message sent again). A turn cut off once its model had
  // answered (a call it made, cut off under it) had its prompt kept, as the record keeps the turn's other prompts.
  const unkeptPrompts = new Uint8Array(right.length)
  for (let b = 0; b < right.length; b++) {
    if (b % ITEMS_PER_STEP === ITEMS_PER_STEP - 1) yield
    const entry = stream[right[b]!.from]!
    if (entry.type !== "user" || entry.requestId === undefined || cutOff?.has(entry.requestId) !== true || !declared(differences, "stream-only", entry, true)) continue
    let answered = false
    for (let after = b + 1; after < right.length && !opensTurn(stream[right[after]!.from]!) && !answered; after++) answered = !alwaysStreamOnly[after]
    if (!answered) unkeptPrompts[b] = 1
  }
  const unkept = (b: number) => unkeptPrompts[b] === 1
  const same = (a: number, b: number) => alwaysStreamOnly[b] === suppliedBefore[a] && !unkept(b) && sameUnit(record, left[a]!, stream, right[b]!)
  // What the record never holds: what its harness declares it never keeps, and a call a turn was cut off under, which
  // never returned; not the rest of what a cut-off turn streamed, which its record may hold. A page walks over it, and
  // no turn of the record's begins with it (`turnAligned`).
  const never = (b: number) => {
    const entry = stream[right[b]!.from]!
    return alwaysStreamOnly[b] === 1 || (entry.type === "tool" && entry.unfinished === true && declared(differences, "stream-only", entry, cut.has(right[b]!.from)))
  }
  const aligned = yield* turnAligned(record, left, stream, right, same, unkept, suffix, never)
  const steps = aligned?.steps ?? null
  const lead = aligned?.lead ?? 0
  if (!steps) {
    const entries = [...record]
    if (onMerged) for (let index = 0; index < entries.length; index++) {
      if (index % ITEMS_PER_STEP === ITEMS_PER_STEP - 1) yield
      entries[index] = onMerged(entries[index]!, index, {})
    }
    return {
      entries,
      supplied: 0,
      mismatches: [{ kind: "changed", type: record[0]?.type ?? stream[from]?.type ?? "text", stream: stream.slice(from), record: [...record], at: from }],
      unaligned: true,
    }
  }
  // An item both hold elsewhere in the same turn moved; what is left of a
  // run between two that agree pairs in order, kind by kind: one item said
  // twice, one way by the stream and another by the record. What the
  // harness declares only its stream says is no record item's other side.
  const partner = new Map<number, { stream: number; kind: "order" | "changed" | "paired" }>()
  const taken = new Set<number>()
  const turns = new Map<number, { records: number[]; streams: number[] }>()
  let turn = 0
  let items = 0
  for (const step of steps) {
    if (++items % ITEMS_PER_STEP === 0) yield
    if (step.kind === "same") {
      if (opensTurn(record[left[step.record]!.from]!)) turn++
      continue
    }
    const held = turns.get(turn) ?? { records: [], streams: [] }
    turns.set(turn, held)
    if (step.kind === "record") held.records.push(step.record)
    else held.streams.push(step.stream)
  }
  for (const { records, streams } of turns.values())
    for (const at of records)
      for (const candidate of streams) {
        if (++items % ITEMS_PER_STEP === 0) yield
        if (!taken.has(candidate) && same(at, candidate)) {
          partner.set(at, { stream: candidate, kind: "order" })
          taken.add(candidate)
          break
        }
      }
  for (let start = 0; start < steps.length; ) {
    if (++items % ITEMS_PER_STEP === 0) yield
    if (steps[start]!.kind === "same") {
      start++
      continue
    }
    let end = start
    while (end < steps.length && steps[end]!.kind !== "same") end++
    const streams: number[] = []
    for (const step of steps.slice(start, end))
      if (step.kind === "stream" && !taken.has(step.stream) && !unkept(step.stream) && !alwaysStreamOnly[step.stream]) streams.push(step.stream)
    for (const step of steps.slice(start, end)) {
      if (step.kind !== "record" || partner.has(step.record)) continue
      const unit = left[step.record]!
      const candidate = streams.find((index) => !taken.has(index) && right[index]!.type === unit.type && pairable(unit.type))
      if (candidate === undefined) continue
      partner.set(step.record, { stream: candidate, kind: unit.type === "user" ? "paired" : "changed" })
      taken.add(candidate)
    }
    start = end
  }
  const anchored = yield* cutAnchors(steps, aligned?.leadTurn, record, left, stream, right, cut, differences, taken, alwaysStreamOnly, unkept)
  const entries: Entry[] = []
  const mismatches: StreamMismatch[] = []
  let supplied = 0
  let streamAt = 0
  const sides = (a: Unit | undefined, b: Unit | undefined) => ({
    record: a ? record.slice(a.from, a.to) : [],
    stream: b ? stream.slice(b.from, b.to) : [],
  })
  const note = (kind: StreamMismatchKind, a: Unit | undefined, b: Unit | undefined) => {
    const entry = (a ? record[a.from] : stream[b!.from])!
    if (declared(differences, kind, entry, !a && cut.has(b!.from)) || ((!a || wordless(a)) && (!b || wordless(b)))) return
    mismatches.push({ kind, type: entry.type, ...sides(a, b), at: b ? b.from : streamAt })
  }
  // Steered prompts both sides hold in place, by their record and stream items.
  // Only read where a harness declares a steer's order, so a merge of any other harness walks no step for them.
  const steers: (readonly [number, number])[] = []
  const steerOrder = differences.some((difference) => difference.holds === "order" && difference.entry.type === "user" && difference.entry.steered)
  if (steerOrder)
    for (const step of steps) {
      if (++items % ITEMS_PER_STEP === 0) yield
      if (step.kind !== "same") continue
      const entry = record[left[step.record]!.from]!
      if (entry.type === "user" && entry.steeringFor) steers.push([step.record, step.stream])
    }
  /** An item that moved across a steered prompt, where a declared steer's order explains it. */
  const acrossSteer = (at: number, streamed: number) => steerOrder && steers.some(([inRecord, inStream]) => (inRecord > at) !== (inStream > streamed))
  // What each entry stands for (`MergedEntry`), which goes to the caller with it once the record's replies are named.
  // A run of what only the record holds waits for what follows it: when that is the words of a reply the stream
  // opened, the run's first entry takes their place, as it opens that reply on the desk.
  const ats: MergedEntry[] = []
  let loose: number | undefined
  const merged = (entry: Entry, at: MergedEntry) => {
    entries.push(entry)
    ats.push(at)
  }
  const settle = (place?: number) => {
    if (loose === undefined) return
    if (place !== undefined) ats[loose] = { place }
    loose = undefined
  }
  // The places a wordless entry the record kept took (`appendPair`), which no words after it take again.
  const wordlessPlaced = new Set<number>()
  let paired = false
  const appendPair = (a: Unit, b: Unit) => {
    // Words take the place of the wordless blocks just before them in their reply, the first of which opened it live,
    // unless the record kept that one (below).
    let place = b.from
    if (words(b) && continuesReply(stream[b.from]!, false))
      while (place > 0 && drawsNothing(stream[place - 1]!) && !endsReply(stream[place - 1]!) && !wordlessPlaced.has(place - 1)) place--
    // A run only the record holds opens the reply these words go on in when it begins with one of its entries; a marker
    // or a prompt it holds alone is no reply, and the words keep the place.
    // On a page that begins inside a turn, the first words it pairs may go on a run only the record holds that begins
    // before the page, or take the place of wordless blocks a record entry before it kept: their place, and the run's,
    // could be another entry's on the whole record, and neither takes it.
    const doubted = lead > 0 && !paired && words(b)
    paired = true
    const opens = words(b) && loose !== undefined && !doubted && isReplyEntry(entries[loose]!)
    settle(opens ? place : undefined)
    // The record's own wordless entry ending this pair (empty thinking it kept, which rides with the item before it)
    // takes the place of the first of the wordless blocks the stream's ends with, when the reply it opens goes on in the
    // record's next entry: that one opened the reply live, however many empty ones a model streamed after it (each its
    // own block, by its own id). None of those is a place the words after them take.
    const pair = mergedPair(record, a, stream, b)
    let kept = pair.length > 1 && b.to - b.from > 1 && drawsNothing(pair.at(-1)!) && drawsNothing(stream[b.to - 1]!) &&
      opensFor(pair.at(-1)!, record[a.to]) ? b.to - 1 : undefined
    if (kept !== undefined) {
      while (kept - 1 > b.from && drawsNothing(stream[kept - 1]!)) kept--
      for (let at = kept; at < b.to; at++) wordlessPlaced.add(at)
    }
    pair.forEach((entry, index) => {
      merged(entry, index === pair.length - 1 && kept !== undefined ? { row: kept, place: kept } : { row: b.from, ...index === 0 && !opens && !doubted && { place } })
      after(a.from + index)
    })
  }
  // What only the stream holds, supplied where it streamed: each entry of it but the wordless after its first.
  const supply = (b: Unit) => {
    settle()
    for (let index = b.from; index < b.to; index++) {
      const entry = stream[index]!
      if (index > b.from && drawsNothing(entry)) continue
      merged(entry, { row: index, place: index })
      supplied++
    }
  }
  // The run where the two differ being given: its stream units, from `next` on still to go.
  let run: number[] = []
  let next = 0
  const flushTo = (at: number) => {
    while (next <= at) fromStream(run[next++]!)
  }
  // After a record entry, the calls a turn was cut off under that ran after what it says (`cutAnchors`), with what
  // streamed before them.
  const after = (index: number) => {
    if (!anchored.anchor.size) return
    for (const b of anchored.unwalked.get(index) ?? []) supply(right[b]!)
    for (let at = next; at < run.length; at++) if (anchored.anchor.get(run[at]!) === index) flushTo(at)
  }
  const fromRecord = (index: number) => {
    const a = left[index]!
    const pair = partner.get(index)
    if (!pair) {
      note("record-only", a, undefined)
      for (let at = a.from; at < a.to; at++) {
        loose ??= entries.length
        merged(record[at]!, {})
        after(at)
      }
      return
    }
    const b = right[pair.stream]!
    if (pair.kind !== "paired" && !(pair.kind === "order" && acrossSteer(index, pair.stream))) note(pair.kind, a, b)
    appendPair(a, b)
  }
  const fromStream = (index: number) => {
    const b = right[index]!
    streamAt = b.to
    if (taken.has(index) || anchored.dropped.has(index)) return
    if (declared(differences, "stream-only", stream[b.from]!, cut.has(b.from))) supply(b)
    else note("stream-only", undefined, b)
  }
  for (let start = 0; start < steps.length; ) {
    if (++items % ITEMS_PER_STEP === 0) yield
    const step = steps[start]!
    if (step.kind === "same") {
      const b = right[step.stream]!
      streamAt = b.to
      appendPair(left[step.record]!, b)
      start++
      continue
    }
    // In a run where the two differ, the record's items keep their order, and what only the stream holds goes before the
    // first of them whose stream partner streamed after it, or that came after a call cut off under the turn, which ran
    // before it (`cutAnchors`), with what streamed before that call.
    let end = start
    while (end < steps.length && steps[end]!.kind !== "same") end++
    run = []
    next = 0
    for (let at = start; at < end; at++) {
      const item = steps[at]!
      if (item.kind === "stream") run.push(item.stream)
    }
    for (let at = start; at < end; at++) {
      const item = steps[at]!
      if (item.kind !== "record") continue
      const pair = partner.get(item.record)
      if (pair) while (next < run.length && run[next]! < pair.stream) fromStream(run[next++]!)
      if (anchored.anchor.size) {
        let last = -1
        for (let unit = next; unit < run.length; unit++) {
          const anchor = anchored.anchor.get(run[unit]!)
          if (anchor !== undefined && anchor < left[item.record]!.from) last = unit
        }
        flushTo(last)
      }
      fromRecord(item.record)
    }
    while (next < run.length) fromStream(run[next++]!)
    run = []
    next = 0
    start = end
  }
  settle()
  if (onMerged) {
    // A later page names a reply only by a live reply that opened at or after the first place it holds: one opened
    // before could be named by the record's replies before the page, which the page doesn't hold.
    let held = 0
    if (suffix) held = ats.reduce((first, at) => at.place === undefined ? first : Math.min(first, at.place), stream.length)
    yield* nameReplies(entries, ats, stream, held)
    for (let index = 0; index < entries.length; index++) {
      if (index % ITEMS_PER_STEP === ITEMS_PER_STEP - 1) yield
      entries[index] = onMerged(entries[index]!, index, ats[index]!)
    }
  }
  return { entries, supplied, mismatches }
}

/**
 * Names each reply of the merged `entries`, as a desk draws them, by a live reply its entries stand for (`ats`'
 * places, `MergedEntry.reply`): the first of those no earlier reply took, nor another reply opens with its own place.
 * A reply whose opener holds that place already is named by it as it is; one that stands for none, by its opener.
 * A live reply opened before `from` names none: the record's replies before `entries` could each stand for it.
 */
function* nameReplies(entries: readonly Entry[], ats: MergedEntry[], stream: readonly Entry[], from: number): Steps<void> {
  const opened = yield* replyOpeners(stream)
  const replies: { first: number; live: number[] }[] = []
  let reply: { first: number; live: number[] } | undefined
  let ended = false
  for (let index = 0; index < entries.length; index++) {
    if (index % ITEMS_PER_STEP === ITEMS_PER_STEP - 1) yield
    const entry = entries[index]!
    const role = replyRole(entry)
    if (role === "passes") continue
    if (role === "closes") {
      reply = undefined
      continue
    }
    if (!reply || !continuesReply(entry, ended)) {
      reply = { first: index, live: [] }
      replies.push(reply)
      ended = false
    }
    const place = ats[index]!.place
    const live = place === undefined ? undefined : opened[place]
    if (live !== undefined) reply.live.push(live)
    if (endsReply(entry)) ended = true
  }
  const own = new Set(replies.flatMap(({ first }) => ats[first]!.place ?? []))
  const taken = new Set<number>()
  for (const { first, live } of replies) {
    const place = ats[first]!.place
    const name = live.find((at) => at >= from && !taken.has(at) && (at === place || !own.has(at))) ?? place
    if (name === undefined) continue
    taken.add(name)
    if (name !== place) ats[first] = { ...ats[first], reply: name }
  }
}

/** Where the reply each of `entries` draws in opened, as a desk draws them; undefined for one drawing in none. */
function* replyOpeners(entries: readonly Entry[]): Steps<(number | undefined)[]> {
  const opened: (number | undefined)[] = []
  let reply: number | undefined
  let ended = false
  for (let index = 0; index < entries.length; index++) {
    if (index % ITEMS_PER_STEP === ITEMS_PER_STEP - 1) yield
    const entry = entries[index]!
    const role = replyRole(entry)
    if (role === "closes") reply = undefined
    if (role !== "draws") {
      opened.push(undefined)
      continue
    }
    if (reply === undefined || !continuesReply(entry, ended)) {
      reply = index
      ended = false
    }
    opened.push(reply)
    if (endsReply(entry)) ended = true
  }
  return opened
}

/**
 * Where the calls a turn was cut off under go (`cutAnchors`): after which record entry each goes (`anchor`, of a call
 * the alignment gave a place; `unwalked`, by entry, of one a later page's walk never reached), and those none of goes.
 */
interface CutPlaces {
  anchor: Map<number, number>
  unwalked: Map<number, number[]>
  dropped: Set<number>
}

/**
 * Where each call goes that a turn was cut off under, which its record may lack: after the last record entry of its
 * turn that says what streamed before it (the same words, call, marker or prompt), with what only the stream holds
 * that streamed before the call. It ran before the turn stopped, so it goes before the record's stop marker, and before
 * whatever the record alone holds after that entry (the words a harness went on to write once the host had lost what
 * it streamed); what the record holds before it stays before it.
 *
 * That's a place a later page can tell as the whole record does, as it's read of each record entry alone and the
 * turn's stream, and a page holds the turn's end: a page holding that entry holds the call after it, and one beginning
 * after it holds none of it, which the pages before hold. Where the record kept the call (the host lost its result
 * while its harness ran it to its end and recorded it), it kept it after what streamed before it, so a page holding that
 * entry holds the record's copy too, and no other, as the whole pairs them. A call of a turn whose prompt the record's
 * doesn't pair with goes where a run where the two differ puts it.
 */
function* cutAnchors(steps: readonly Step[], leadTurn: LeadTurn | undefined, record: readonly Entry[], left: readonly Unit[],
  stream: readonly Entry[], right: readonly Unit[], cut: ReadonlySet<number>, differences: readonly StreamDifference[],
  taken: ReadonlySet<number>, alwaysStreamOnly: Uint8Array, unkept: (b: number) => boolean): Steps<CutPlaces> {
  const places: CutPlaces = { anchor: new Map(), unwalked: new Map(), dropped: new Set() }
  const walked = new Set<number>()
  const cutCall = (b: number) => {
    const entry = stream[right[b]!.from]!
    return entry.type === "tool" && entry.unfinished === true && cut.has(right[b]!.from) && declared(differences, "stream-only", entry, true)
  }
  // Each turn's record units and stream units, from the prompt both pair; a later page's first, the end of `leadTurn`,
  // unless its prompt is one its record never keeps, as no record turn pairs with it on the whole either.
  const paired = new Set<number>()
  const turns: CutTurn[] = []
  let turn: CutTurn | undefined
  if (leadTurn && !unkept(leadTurn.prompt)) {
    turn = { prompt: leadTurn.prompt, records: [], streams: [], lead: true }
    for (let b = leadTurn.prompt + 1; b < leadTurn.end; b++) turn.streams.push(b)
    turns.push(turn)
  }
  let items = 0
  for (const step of steps) {
    if (++items % ITEMS_PER_STEP === 0) yield
    if (step.kind !== "record") walked.add(step.stream)
    if (step.kind === "same") {
      paired.add(step.stream)
      if (opensTurn(record[left[step.record]!.from]!) && opensTurn(stream[right[step.stream]!.from]!)) {
        turn = { prompt: step.stream, records: [step.record], streams: [], lead: false }
        turns.push(turn)
        continue
      }
    }
    if (!turn) continue
    if (step.kind !== "stream") turn.records.push(step.record)
    if (step.kind !== "record" && !turn.lead) turn.streams.push(step.stream)
  }
  for (const { prompt, records, streams, lead } of turns) for (const b of streams) {
    if (!cutCall(b) || taken.has(b) || paired.has(b)) continue
    // Of this turn only: a turn after the prompt's, which the record's doesn't pair with, goes as it did.
    let opener = b - 1
    while (opener > prompt && !opensTurn(stream[right[opener]!.from]!)) opener--
    if (opener !== prompt) continue
    const said = streamedBefore(stream, right, prompt, b, alwaysStreamOnly)
    const call = stream[right[b]!.from]!
    let anchor: number | undefined
    let kept = false
    for (let at = records.length - 1; at >= 0 && !kept && anchor === undefined; at--) {
      const unit = left[records[at]!]!
      for (let index = unit.to - 1; index >= unit.from && !kept && anchor === undefined; index--) {
        if (++items % ITEMS_PER_STEP === 0) yield
        const entry = record[index]!
        // The record's copy of it, which the merge left with another: it holds it, so none goes.
        if (entry.type === "tool" && call.type === "tool" && sameCall(entry.id, call.id)) kept = true
        else if (said(entry)) anchor = index
      }
    }
    if (kept || (anchor === undefined && lead)) places.dropped.add(b)
    else if (anchor !== undefined && walked.has(b)) places.anchor.set(b, anchor)
    else if (anchor !== undefined) places.unwalked.set(anchor, [...places.unwalked.get(anchor) ?? [], b])
  }
  return places
}

/** A turn's units as `cutAnchors` reads them: from the stream's prompt, or a later page's first items (`lead`). */
interface CutTurn {
  prompt: number
  records: number[]
  streams: number[]
  lead: boolean
}

/**
 * Whether a record entry says what the stream's units `[from, to)` said, read of the entry alone: words among theirs (a
 * harness splits a reply otherwise), the same call, marker, provider turn or prompt. What only the stream ever says,
 * and a wordless entry, say nothing.
 */
function streamedBefore(stream: readonly Entry[], right: readonly Unit[], from: number, to: number, alwaysStreamOnly: Uint8Array): (entry: Entry) => boolean {
  let text = ""
  let thinking = ""
  const calls: string[] = []
  const said = new Set<string>()
  for (let b = from; b < to; b++) {
    if (alwaysStreamOnly[b]) continue
    for (let index = right[b]!.from; index < right[b]!.to; index++) {
      const entry = stream[index]!
      if (entry.type === "text") text += spaceless(entry.text)
      else if (entry.type === "thinking") thinking += spaceless(entry.text)
      else if (entry.type === "tool") calls.push(entry.id)
      else if (entry.type === "event") said.add(`event\0${entry.label}\0${entry.detail ?? ""}`)
      else if (entry.type === "provider-turn") said.add(`provider-turn\0${collapsed(entry.reason)}`)
      else if (entry.type === "user") said.add(`user\0${spaceless(entry.text)}`)
    }
  }
  return (entry) => {
    switch (entry.type) {
      case "text": {
        const words = spaceless(entry.text)
        return words !== "" && text.includes(words)
      }
      case "thinking": {
        const words = spaceless(entry.text)
        return words !== "" && thinking.includes(words)
      }
      case "tool":
        return calls.some((id) => sameCall(entry.id, id))
      case "event":
        return said.has(`event\0${entry.label}\0${entry.detail ?? ""}`)
      case "provider-turn":
        return said.has(`provider-turn\0${collapsed(entry.reason)}`)
      case "user":
        return said.has(`user\0${spaceless(entry.text)}`)
      default:
        return false
    }
  }
}

/**
 * Where in `record` the `live` entries begin when `inherited` holds the
 * history before them as another reading did: a fork's copy of its parent's
 * merged history, which keeps what the parent's stream supplied and the
 * fork's record lacks, and lacks what only the record keeps. The record's
 * place after the last item it shares with `inherited`, aligned against
 * both, so a fork's turn that repeats its parent's last pairs with its own
 * blocks. Undefined when the two differ past what an alignment is
 * attempted for.
 */
export function recordSpan(record: readonly Entry[], inherited: readonly Entry[], live: readonly Entry[]): number | undefined {
  return finished(recordSpanSteps(record, inherited, live))
}

/** `recordSpan` as `Steps`. */
export function* recordSpanSteps(record: readonly Entry[], inherited: readonly Entry[], live: readonly Entry[]): Steps<number | undefined> {
  const stream = [...inherited, ...live]
  const left = yield* units(record)
  // Units of their own, so a reply that ends the copy never joins one that starts the blocks.
  const right = [...yield* units(inherited), ...(yield* units(live)).map((unit) => ({ ...unit, from: unit.from + inherited.length, to: unit.to + inherited.length }))]
  const steps = yield* align(left.length, right.length, (a, b) => sameUnit(record, left[a]!, stream, right[b]!))
  if (!steps) return undefined
  let span = 0
  for (const step of steps) if (step.kind === "same" && right[step.stream]!.from < inherited.length) span = left[step.record]!.to
  return span
}

/**
 * Entries as the items they are compared by: a run of text, or of thinking,
 * is one. Text or thinking with no words draws nothing on either side (a
 * Claude model that hides its thinking streams it empty, and its transcript
 * keeps none), so it rides with the item before it: the record's is kept,
 * the stream's dropped, neither reported.
 */
function* units(entries: readonly Entry[], from = 0): Steps<Unit[]> {
  const found: Unit[] = []
  for (let index = from; index < entries.length; index++) {
    if ((index - from) % ITEMS_PER_STEP === ITEMS_PER_STEP - 1) yield
    const entry = entries[index]!
    const last = found.at(-1)
    if (last && drawsNothing(entry)) {
      last.to++
      continue
    }
    if ((entry.type === "text" || entry.type === "thinking") && last?.type === entry.type && last.to === index) {
      last.to++
      last.key += spaceless(entry.text)
      continue
    }
    const unit: Unit = { type: entry.type, from: index, to: index + 1 }
    if (entry.type === "text" || entry.type === "thinking" || entry.type === "user") unit.key = spaceless(entry.text)
    found.push(unit)
  }
  return found
}

/** Whether `wordless` would open a reply that `next`, the record's entry after it, goes on in on the desk. */
function opensFor(wordless: Entry, next: Entry | undefined): boolean {
  return !endsReply(wordless) && next !== undefined && isReplyEntry(next) && continuesReply(next, false)
}

function drawsNothing(entry: Entry): boolean {
  return (entry.type === "text" || entry.type === "thinking") && !/\S/.test(entry.text)
}

/** Text or thinking with no words, which draws nothing. */
function words(unit: Unit): boolean {
  return (unit.type === "text" || unit.type === "thinking") && unit.key !== ""
}

/** Text or thinking with no words, as a unit. */
function wordless(unit: Unit): boolean {
  return (unit.type === "text" || unit.type === "thinking") && unit.key === ""
}

/** Text as compared: without its whitespace, so where either side split a reply, or how it spaced one, doesn't matter. */
function spaceless(text: string): string {
  return text.replace(/\s+/g, "")
}

function collapsed(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}

function sameUnit(record: readonly Entry[], a: Unit, stream: readonly Entry[], b: Unit): boolean {
  if (a.type !== b.type) return false
  if (a.key !== undefined) return a.key === b.key
  const left = record[a.from]!
  const right = stream[b.from]!
  switch (left.type) {
    case "tool":
      return right.type === "tool" && sameCall(left.id, right.id)
    case "event":
      return right.type === "event" &&
        ((left.id !== undefined && left.id === right.id) || (left.label === right.label && (left.detail ?? "") === (right.detail ?? "")))
    case "provider-turn":
      return right.type === "provider-turn" && ((left.id !== undefined && left.id === right.id) || collapsed(left.reason) === collapsed(right.reason))
    case "plan":
      return right.type === "plan" && JSON.stringify(left.entries) === JSON.stringify(right.entries)
    case "proposed-plan":
      return right.type === "proposed-plan" && (left.id === right.id || collapsed(left.text) === collapsed(right.text))
    case "attachment":
      return right.type === "attachment" && left.attachment.name === right.attachment.name && left.attachment.mimeType === right.attachment.mimeType
    case "unread":
      return left.id !== undefined && left.id === right.id
    default:
      return false
  }
}

/** One call: the same id, or one side's id scoped by what ran it (`<session>:<call>`). */
function sameCall(left: string, right: string): boolean {
  return left === right || left.endsWith(`:${right}`) || right.endsWith(`:${left}`)
}

/** The stream's entries in turns cut off under them: each turn holding a call that never returned a result. */
function cutOffEntries(stream: readonly Entry[], requests: ReadonlySet<string> | undefined, from = 0): Set<number> {
  const cut = new Set<number>()
  // One pass, copying nothing: a merge runs on every open, and most turns ended. From `from`, where a turn begins.
  let start = from
  let cutHere = false
  const close = (end: number) => {
    if (cutHere) for (let index = start; index < end; index++) cut.add(index)
  }
  for (let index = from; index < stream.length; index++) {
    const entry = stream[index]!
    if (index > from && opensTurn(entry)) {
      close(index)
      start = index
      cutHere = false
    }
    if (index === start && entry.type === "user" && entry.requestId !== undefined && requests?.has(entry.requestId)) cutHere = true
    if (entry.type === "tool" && entry.unfinished) cutHere = true
  }
  close(stream.length)
  return cut
}

/** A prompt of its own or a turn the provider started: what a turn begins with. */
function opensTurn(entry: Entry): boolean {
  return (entry.type === "user" && !entry.steeringFor) || entry.type === "provider-turn"
}

/**
 * Kinds whose two sides pair in order where they disagree: each is one item
 * of its turn, said twice. A call is one call only by its id, or the record
 * would take another call's output.
 */
function pairable(type: Entry["type"]): boolean {
  return type !== "tool" && type !== "attachment" && type !== "unread"
}

/** Whether `differences` declare `entry` one its harness's record never keeps, so a merge takes it from the stream. */
export function declaredStreamOnly(differences: readonly StreamDifference[], entry: Entry): boolean {
  return declared(differences, "stream-only", entry)
}

function declared(differences: readonly StreamDifference[], kind: StreamMismatchKind, entry: Entry, cutOff = false): boolean {
  const holds = kind === "stream-only" ? "stream" : kind === "record-only" ? "record" : kind
  return differences.some((difference) => difference.holds === holds && matches(difference.entry, entry, cutOff))
}

function matches(pattern: EntryPattern, entry: Entry, cutOff: boolean): boolean {
  if (pattern.type !== entry.type) return false
  if (pattern.cutOff && !cutOff) return false
  if (pattern.setup && !(entry.type === "event" && entry.setup)) return false
  if (pattern.retries && !(entry.type === "event" && entry.retries)) return false
  if (pattern.direct && !(entry.type === "event" && entry.direct)) return false
  if (pattern.command && !(entry.type === "user" && entry.command === pattern.command)) return false
  if (pattern.steered && !(entry.type === "user" && entry.steeringFor)) return false
  if (pattern.label) {
    const words = entry.type === "event" ? entry.label : entry.type === "provider-turn" ? entry.reason : undefined
    if (words === undefined || !pattern.label.test(words)) return false
  }
  if (pattern.detail && !(entry.type === "event" && pattern.detail.test(entry.detail ?? ""))) return false
  return true
}

/**
 * The record's entries of `a`, each naming the frames `b` streamed from;
 * a prompt with Mako's words and facts, and a call with what its record
 * left out.
 */
function mergedPair(record: readonly Entry[], a: Unit, stream: readonly Entry[], b: Unit): Entry[] {
  let frames: RecordRef | undefined
  for (let index = b.from; index < b.to; index++) if (index === b.from || !drawsNothing(stream[index]!)) frames = joined(frames, stream[index]!.stream)
  const out: Entry[] = []
  for (let index = a.from; index < a.to; index++) {
    const entry = record[index]!
    const streamed = stream[b.from]!
    if (entry.type === "user" && streamed.type === "user") out.push(prompt(entry, streamed, frames))
    else if (entry.type === "tool" && streamed.type === "tool") out.push(call(entry, streamed, frames))
    else out.push(frames && !sameRef(entry.stream, frames) ? { ...entry, stream: frames } : entry)
  }
  return out
}

/** A prompt as Mako showed it, at the record's place: Mako's words and facts, the record's id, time and bytes. */
function prompt(entry: EntryOf<"user">, streamed: EntryOf<"user">, frames: RecordRef | undefined): Entry {
  // The prompt a steer went to, as the stream names it (its request): so on every desk, whatever page holds that prompt.
  const steered = entry.steeringFor !== undefined && streamed.steeringFor !== undefined && entry.steeringFor !== streamed.steeringFor
  if (streamed.requestId === undefined && !frames && !steered) return entry
  const next: EntryOf<"user"> = { ...entry }
  if (steered) next.steeringFor = streamed.steeringFor
  if (streamed.requestId !== undefined) {
    next.text = streamed.text
    next.requestId = streamed.requestId
    if (streamed.command !== undefined) next.command = streamed.command
    if (streamed.provider !== undefined) next.provider = streamed.provider
    if (streamed.contextFiles !== undefined) next.contextFiles = streamed.contextFiles
    const shown = streamed.attachments ?? []
    const kept = entry.attachments ?? []
    if (shown.length && shown.length === kept.length)
      next.attachments = kept.map((attachment, index) => ({ ...attachment, name: shown[index]!.name }))
    else if (shown.length && !kept.length) next.attachments = shown
  }
  if (frames) next.stream = frames
  return next
}

/** The record's call, with what its record left out taken from what streamed. */
function call(entry: EntryOf<"tool">, streamed: EntryOf<"tool">, frames: RecordRef | undefined): Entry {
  const next: EntryOf<"tool"> = { ...entry }
  let changed = false
  const fill = <Key extends "status" | "input" | "output" | "title" | "name" | "toolKind">(key: Key) => {
    if ((entry[key] === undefined || entry[key] === "") && streamed[key] !== undefined && streamed[key] !== "") {
      next[key] = streamed[key]
      changed = true
    }
  }
  fill("status")
  fill("input")
  fill("output")
  fill("title")
  fill("toolKind")
  if (!entry.details?.length && streamed.details?.length) { next.details = streamed.details; changed = true }
  if (!entry.attachments?.length && streamed.attachments?.length) { next.attachments = streamed.attachments; changed = true }
  if (!entry.effects && streamed.effects) { next.effects = streamed.effects; changed = true }
  if (entry.status === undefined && streamed.unfinished) { next.unfinished = true; changed = true }
  if (frames && !sameRef(entry.stream, frames)) { next.stream = frames; changed = true }
  return changed ? next : entry
}

function sameRef(left: RecordRef | undefined, right: RecordRef | undefined): boolean {
  return left === right || (left !== undefined && right !== undefined && JSON.stringify(left) === JSON.stringify(right))
}

/**
 * The shortest script from `n` items to `m` (Myers' O(ND) diff), where
 * `same` says two agree; null past `MAX_STREAM_DIFFERENCES`. What both
 * start and end with is taken first, so two sides that agree cost one pass.
 */
function* align(n: number, m: number, same: (a: number, b: number) => boolean, tails = true): Steps<Step[] | null> {
  let head = 0
  while (head < n && head < m && same(head, head)) if (++head % ITEMS_PER_STEP === 0) yield
  // `tails`: what both end with is taken first too, which picks, of items alike, the earliest at their end.
  let tail = 0
  if (tails) while (tail < n - head && tail < m - head && same(n - 1 - tail, m - 1 - tail)) if (++tail % ITEMS_PER_STEP === 0) yield
  const steps: Step[] = []
  for (let index = 0; index < head; index++) steps.push({ kind: "same", record: index, stream: index })
  const middle = yield* diff(head, n - tail, head, m - tail, same)
  if (!middle) return null
  for (const step of middle) steps.push(step)
  for (let index = tail; index > 0; index--) steps.push({ kind: "same", record: n - index, stream: m - index })
  return steps
}

/** `align` from the two sides' ends: of the shortest scripts, one whose items alike are as late as they can be, the whole way back. */
function* alignedFromEnd(n: number, m: number, same: (a: number, b: number) => boolean): Steps<Step[] | null> {
  const steps = yield* align(n, m, (a, b) => same(n - 1 - a, m - 1 - b), false)
  if (!steps) return null
  return steps.reverse().map((step): Step => step.kind === "same" ? { kind: "same", record: n - 1 - step.record, stream: m - 1 - step.stream }
    : step.kind === "record" ? { kind: "record", record: n - 1 - step.record } : { kind: "stream", stream: m - 1 - step.stream })
}

/**
 * The steps from `left`, the record's units, to `right`, the stream's, a turn at a time: the prompts first, then the
 * units between each two prompts the two pair, as the units after the last, each aligned from its end, so where two
 * alignments find as many items alike, items stand for the stream's latest. No item pairs with another turn's, however
 * its words read. Past `MAX_STREAM_DIFFERENCES` in all, null.
 *
 * `open`, a later page, which ends where the stream ends and begins after it does: its steps are what's the page's,
 * none of the stream's before. It pairs the prompts both end with alike, back to the first that differ, which the
 * whole record's alignment pairs as well, as it takes what both end with first (`align`); so what it holds from its
 * first such prompt on is aligned as the whole record aligns it. What it holds before (`lead` units) is the end of a
 * turn whose start it doesn't hold, which pairs from that turn's end back (`leadSteps`). A page holding prompts of
 * which the stream's last doesn't pair with its last knows no turn of its own: none of it pairs. Every item a page
 * names is named so on the whole record, and no desk holds a name twice, whatever pages it read.
 */
function* turnAligned(record: readonly Entry[], left: readonly Unit[], stream: readonly Entry[], right: readonly Unit[],
  same: (a: number, b: number) => boolean, unkept: (b: number) => boolean, open: boolean,
  streamOnly: (b: number) => boolean): Steps<TurnSteps | null> {
  const opens = (b: number) => opensTurn(stream[right[b]!.from]!)
  const prompts: number[] = []
  const asked: number[] = []
  for (let a = 0; a < left.length; a++) {
    if (a % ITEMS_PER_STEP === ITEMS_PER_STEP - 1) yield
    if (opensTurn(record[left[a]!.from]!)) prompts.push(a)
  }
  for (let b = 0; b < right.length; b++) {
    if (b % ITEMS_PER_STEP === ITEMS_PER_STEP - 1) yield
    // A prompt its record never keeps (a failed turn's, Mako's own words for a command) opens no turn of the record's.
    if (opens(b) && !streamOnly(b) && !unkept(b)) asked.push(b)
  }
  const anchors: (readonly [number, number])[] = []
  if (open) {
    for (let i = prompts.length - 1, j = asked.length - 1; i >= 0 && j >= 0 && same(prompts[i]!, asked[j]!); i--, j--) {
      if ((prompts.length - i) % ITEMS_PER_STEP === 0) yield
      anchors.push([prompts[i]!, asked[j]!])
    }
    anchors.reverse()
  } else {
    const turns = yield* alignedFromEnd(prompts.length, asked.length, (i, j) => same(prompts[i]!, asked[j]!))
    if (!turns) return null
    for (const step of turns) if (step.kind === "same") anchors.push([prompts[step.record]!, asked[step.stream]!])
  }
  const steps: Step[] = []
  let lead = 0
  let leadTurn: LeadTurn | undefined
  let differences = 0
  let a = 0
  let b = 0
  for (let index = 0; index <= anchors.length; index++) {
    const [toA, toB] = anchors[index] ?? [left.length, right.length]
    if (index === 0 && open) {
      lead = toA
      const walked = yield* leadSteps(left, right, toA, anchors.length || !prompts.length ? toB : 0, same, streamOnly, opens, unkept)
      for (const step of walked.steps) steps.push(step)
      leadTurn = walked.turn
    } else {
      const between = yield* alignedFromEnd(toA - a, toB - b, (x, y) => same(a + x, b + y))
      if (!between) return null
      for (const step of between) {
        if (step.kind !== "same") differences++
        steps.push(step.kind === "same" ? { kind: "same", record: a + step.record, stream: b + step.stream }
          : step.kind === "record" ? { kind: "record", record: a + step.record } : { kind: "stream", stream: b + step.stream })
      }
      if (differences > MAX_STREAM_DIFFERENCES) return null
    }
    if (index < anchors.length) steps.push({ kind: "same", record: toA, stream: toB })
    a = toA + 1
    b = toB + 1
  }
  return { steps, lead, ...leadTurn && { leadTurn } }
}

/** `turnAligned`'s steps; on a later page, its `lead` units before its first prompt, which end the stream's `leadTurn`. */
interface TurnSteps {
  steps: Step[]
  lead: number
  leadTurn?: LeadTurn
}

/** The stream turn a later page's first items end (`leadSteps`): its prompt's unit, and the unit after its last. */
interface LeadTurn {
  prompt: number
  end: number
}

/** A later page's steps for its first items (`leadSteps`), and the stream turn they end, where one does. */
interface LeadWalk {
  steps: Step[]
  turn?: LeadTurn
}

/**
 * A later page's steps for what it holds before its first prompt the stream's pair with (`lead` units, `turnAligned`):
 * the end of the stream's turn that ends at `end`, past a failed turn before it (a prompt its record never keeps, with
 * nothing after it the record could hold), which then follows them as the stream's.
 *
 * From the turn's end back, each unit pairs with the stream's before it, passing what the record never holds
 * (`streamOnly`), which goes between as the stream's, and a record unit of a kind none of the turn's stream units still
 * before it are, which could pair with none on the whole record either. The first that isn't alike otherwise stops
 * it: the units before are unpaired, and keep their own names. The turn's items before the page could each be the
 * other side of the stream's items further back, and only a page that held them could say which.
 */
function* leadSteps(left: readonly Unit[], right: readonly Unit[], lead: number, end: number,
  same: (a: number, b: number) => boolean, streamOnly: (b: number) => boolean, opens: (b: number) => boolean, unkept: (b: number) => boolean): Steps<LeadWalk> {
  const next = end
  for (;;) {
    let start = end - 1
    while (start >= 0 && !opens(start)) start--
    if (start < 0 || !unkept(start)) break
    let failed = true
    for (let unit = start + 1; unit < end && failed; unit++) failed = streamOnly(unit)
    if (!failed) break
    end = start
  }
  // How many of each kind the turn's stream units still before the walk hold, its prompt's included, so a prompt of the
  // page's stops the walk unless it pairs with the turn's own. The walk ends at the turn's prompt, and never reads the
  // turn before: a prompt of the record's alone (a turn the provider began, which the stream reads as the same turn)
  // it passes, as the whole record's alignment does.
  const kinds = new Map<string, number>()
  let first = 0
  let opened = false
  for (let b = end - 1; b >= 0; b--) {
    kinds.set(right[b]!.type, (kinds.get(right[b]!.type) ?? 0) + 1)
    if (opens(b) && !streamOnly(b)) {
      first = b
      opened = true
      break
    }
  }
  // A call a turn was cut off under is one its record may still keep (the host lost its result, the harness didn't):
  // where one of the page's items is it, it's no item only the stream holds, and pairs as the whole record pairs it.
  const held = (b: number) => {
    if (right[b]!.type !== "tool") return false
    for (let x = 0; x < lead; x++) if (same(x, b)) return true
    return false
  }
  const passed = (b: number) => kinds.set(right[b]!.type, kinds.get(right[b]!.type)! - 1)
  const back: Step[] = []
  let x = lead - 1
  let y = end - 1
  let items = 0
  while (x >= 0 && y >= first) {
    if (++items % ITEMS_PER_STEP === 0) yield
    if (same(x, y)) {
      back.push({ kind: "same", record: x--, stream: y })
      passed(y--)
    } else if (streamOnly(y) && !held(y)) {
      back.push({ kind: "stream", stream: y })
      passed(y--)
    } else if (!kinds.get(left[x]!.type)) back.push({ kind: "record", record: x-- })
    else break
  }
  // What it passed is the page's: it went on only while the page held a unit before, and in a run where the two differ,
  // what only the stream holds goes after the record's items (`mergeStreamSteps`). Each stream unit given here is one
  // the record never holds, or a failed turn's prompt, so the run where it differs offers a record unit the walk left
  // unpaired no other side to say it changed: it pairs only as the walk paired it.
  const steps: Step[] = []
  for (let unit = 0; unit <= x; unit++) steps.push({ kind: "record", record: unit })
  for (let at = back.length - 1; at >= 0; at--) steps.push(back[at]!)
  if (lead) for (let unit = end; unit < next; unit++) steps.push({ kind: "stream", stream: unit })
  return { steps, ...opened && { turn: { prompt: first, end } } }
}

/**
 * Where a later page's alignment begins in `stream`: far enough back that `reach` items (the page's, and every
 * difference an alignment is attempted for) come after it, at a turn's start, so what's read from there (a turn cut
 * off) reads as it does from the stream's start. The turns the page holds from its first prompt on hold no more, or
 * differ by more than they're aligned for; the turn it begins inside starts at or before that point, and is read
 * from its prompt (`leadSteps`).
 */
function reachedFrom(stream: readonly Entry[], reach: number): number {
  let starts = 0
  for (let index = stream.length - 1; index > 0; index--) {
    const entry = stream[index]!
    // Each of these begins an item of its own (`units`); text and thinking may join the one before.
    if (!drawsNothing(entry) && entry.type !== "text" && entry.type !== "thinking") starts++
    if (starts >= reach && opensTurn(entry)) return index
  }
  return 0
}

function* diff(aFrom: number, aTo: number, bFrom: number, bTo: number, same: (a: number, b: number) => boolean): Steps<Step[] | null> {
  const n = aTo - aFrom
  const m = bTo - bFrom
  const max = Math.min(n + m, MAX_STREAM_DIFFERENCES)
  const offset = max + 1
  const frontier = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []
  let found = -1
  let compared = 0
  for (let d = 0; d <= max && found < 0; d++) {
    // Stops between rounds, never inside one: a round is at most `MAX_STREAM_DIFFERENCES` diagonals and their runs of
    // cheap comparisons, a few milliseconds at most.
    if (compared >= ITEMS_PER_STEP) {
      compared = 0
      yield
    }
    trace.push(frontier.slice(offset - d - 1, offset + d + 2))
    for (let k = -d; k <= d; k += 2) {
      compared++
      let x = k === -d || (k !== d && frontier[offset + k - 1]! < frontier[offset + k + 1]!) ? frontier[offset + k + 1]! : frontier[offset + k - 1]! + 1
      let y = x - k
      const from = x
      while (x < n && y < m && same(aFrom + x, bFrom + y)) {
        x++
        y++
      }
      compared += x - from
      frontier[offset + k] = x
      if (x >= n && y >= m) {
        found = d
        break
      }
    }
  }
  if (found < 0) return null
  const steps: Step[] = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const before = trace[d]!
    const at = (k: number) => before[k + d + 1]!
    const k = x - y
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1))
    const previousK = down ? k + 1 : k - 1
    const previousX = at(previousK)
    const previousY = previousX - previousK
    while (x > previousX && y > previousY) steps.push({ kind: "same", record: aFrom + --x, stream: bFrom + --y })
    if (down) steps.push({ kind: "stream", stream: bFrom + --y })
    else steps.push({ kind: "record", record: aFrom + --x })
  }
  while (x > 0 && y > 0) steps.push({ kind: "same", record: aFrom + --x, stream: bFrom + --y })
  return steps.reverse()
}
