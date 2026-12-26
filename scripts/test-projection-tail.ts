/**
 * A projection made a step at a time says what one made fresh of the same input does, on all four of its fields, by
 * deep-strict equality and by their JSON: where a released turn is read back, and wherever the tail it re-projects
 * starts. Every failing pin is named before the run stops, so a run on code that misses several says which.
 */
import assert from "node:assert/strict"
import { isDeepStrictEqual } from "node:util"
import { projectLive, type LiveProjection } from "../src/state/live-projection"
import { historyTurns, releasedExchanges, releaseEntries } from "../src/state/transcript-residency"
import { regroupedExchanges, toExchanges, type Exchange } from "../src/lib/exchanges"
import type { ChatMessage } from "../src/lib/types"
import { reduceLiveUpdates } from "@mako/sessions/live-content"
import { continueTurnPrompt } from "@mako/host/contracts/turn-continuation"
import type { Entry } from "@mako/sessions/entries"

type ProjectionInput = Parameters<typeof projectLive>[0]
const misses: string[] = []

function pin(name: string, holds: boolean): void {
  if (!holds) misses.push(name)
}

function asFresh(name: string, projection: LiveProjection, input: ProjectionInput): void {
  const fresh = projectLive(structuredClone(input))
  for (const field of ["messages", "exchanges", "plan", "files"] as const) {
    pin(`${name}: ${field} as fresh`, isDeepStrictEqual(projection[field], fresh[field]))
    pin(`${name}: ${field}'s JSON as fresh`, JSON.stringify(projection[field]) === JSON.stringify(fresh[field]))
  }
}

function live(blocks: Entry[], more: Partial<ProjectionInput> = {}): ProjectionInput {
  return {
    blocks,
    base: null,
    history: { token: "view", blockStart: 0, blockEnd: blocks.length, turnStart: 0, earlierRequests: [], before: null },
    session: { status: "ready", harness: "codex" },
    ...more,
  }
}

// release-restore-adjacent: two short prompts nothing answered. The first is released, its placeholder drawn with the
// same words, so its prompt is the same message object; read back, it's the turn again, not the placeholder.
{
  const blocks = reduceLiveUpdates([], [
    { kind: "user", requestId: "q0", text: "Q0" },
    { kind: "user", requestId: "q1", text: "Q1" },
  ])
  const whole = projectLive(live(blocks))
  const turns = historyTurns(whole.exchanges, blocks, 0, [], 0)
  assert.deepEqual(turns.map((turn) => turn.id), ["acp-request-q0"], "the first prompt's turn is the one released")
  const released = projectLive(live(releaseEntries(blocks, 0, turns, "blocks"), { releasedTurns: turns }), whole)
  assert.equal(released.exchanges[0]?.unloaded, "Q0", "released, it's a placeholder")
  pin("release-restore-adjacent: the released prompt keeps its message", released.exchanges[0]?.prompt === whole.exchanges[0]?.prompt)
  const restored = projectLive(live(blocks), released)
  pin("release-restore-adjacent: read back, it's no placeholder", restored.exchanges[0]?.unloaded === undefined)
  asFresh("release-restore-adjacent", restored, live(blocks))

  // release-restore-identity: what didn't change keeps its object; what changed is made again.
  const again = projectLive(live(releaseEntries(blocks, 0, turns, "blocks"), { releasedTurns: turns }), released)
  pin("release-restore-identity: the same placeholder again is the same object", again.exchanges[0] === released.exchanges[0])
  pin("release-restore-identity: the turn read back isn't the placeholder", restored.exchanges[0] !== released.exchanges[0])
  pin("release-restore-identity: the unchanged prompt after it keeps its exchange", restored.exchanges[1] === released.exchanges[1])

  // release-relabel: the same turn released under other words is a placeholder made again, not the one held.
  const relabeled = turns.map((turn) => ({ ...turn, label: "Q0, renamed", prompt: "Q0, renamed" }))
  const renamed = releasedExchanges(toExchanges(released.messages, released.exchanges), relabeled, released.exchanges)
  pin("release-relabel: the placeholder says the new words", renamed[0]?.unloaded === "Q0, renamed" && renamed[0].unloadedPrompt === "Q0, renamed")
}

/*
 * Grouping places each note once. The counts are reads of the notes' own fields, through getters on the messages, in
 * one grouping: setup notes moved from prompt to prompt, or a limit's line weighed against every note after it, read
 * the same notes again for each.
 */
const prompt = (id: string): ChatMessage => ({ id, role: "user", blocks: [{ type: "text", text: id }] })
const answer = (id: string): ChatMessage => ({ id, role: "assistant", blocks: [{ type: "text", text: "Done." }] })
const reads = { note: 0, label: 0 }

/** A system note whose `note`, and its label, count their reads. */
function counted(id: string, fields: { label: string; detail?: string; setup?: boolean }): ChatMessage {
  const note = { ...fields }
  const label = fields.label
  Object.defineProperty(note, "label", { get: () => (reads.label++, label), enumerable: true })
  const message: ChatMessage = { id, role: "system", blocks: [{ type: "text", text: label }] }
  Object.defineProperty(message, "note", { get: () => (reads.note++, note), enumerable: true })
  return message
}

const setup = (id: string) => counted(id, { label: `MCP server ${id} failed to start`, setup: true })
const said = (exchanges: Exchange[]) => exchanges.map((exchange) => ({ id: exchange.id, response: exchange.response.map((message) => message.id), system: exchange.system.map((note) => [note.message.id, note.after]) }))

// opening-notes-linear: 200 setup notes, then 200 prompts nothing answered. Every note opens the last prompt.
{
  const notes = Array.from({ length: 200 }, (_, index) => setup(`s${index}`))
  const prompts = Array.from({ length: 200 }, (_, index) => prompt(`q${index}`))
  reads.note = 0
  const grouped = toExchanges([...notes, ...prompts])
  pin(`opening-notes-linear: ${reads.note} reads of the notes for 200 notes and 200 prompts, at most 1600`, reads.note <= 4 * 400)
  pin("opening-notes-linear: the notes open the last prompt", isDeepStrictEqual(said(grouped), prompts.map((message, index) => ({
    id: message.id, response: [], system: index === 199 ? notes.map((note) => [note.id, 0]) : [],
  }))))
}

// standing-notes-linear: 200 limits that failed a turn, then the next turn's 200 lines saying where it moved. Each
// limit's line gives way.
{
  const failures = Array.from({ length: 200 }, (_, index) => counted(`f${index}`, { label: "Turn failed", detail: "You've hit your usage limit" }))
  const moves = Array.from({ length: 200 }, (_, index) => counted(`m${index}`, { label: `Moved to Claude Code ${index}` }))
  reads.label = 0
  const grouped = toExchanges([prompt("q0"), ...failures, prompt("q1"), ...moves])
  pin(`standing-notes-linear: ${reads.label} reads of the labels for 200 limits and 200 moves, at most 4800`, reads.label <= 12 * 400)
  pin("standing-notes-linear: every limit's line gives way to the move", isDeepStrictEqual(said(grouped), [
    { id: "q0", response: [], system: [] },
    { id: "q1", response: [], system: moves.map((note) => [note.id, 0]) },
  ]))
}

// standing-notes-own-move: a limit that failed a turn, then the line saying where it moved, in the same exchange. The
// limit's line gives way there too.
{
  const failure = counted("failed", { label: "Turn failed", detail: "You've hit your usage limit" })
  const move = counted("moved", { label: "Moved to Claude Code" })
  pin("standing-notes-own-move: the limit's line gives way to the move after it", isDeepStrictEqual(said(toExchanges([prompt("q0"), failure, move])), [
    { id: "q0", response: [], system: [["moved", 0]] },
  ]))
}

// release-restore-provider-turn: a turn the provider started, released and read back. It has no person's prompt, so
// its placeholder says only what `unloaded` does.
{
  const blocks = reduceLiveUpdates([], [
    { kind: "provider-turn", reason: "Background command finished" },
    { kind: "text", id: "t0", text: "Saw it." },
    { kind: "user", requestId: "q1", text: "Q1" },
  ])
  const whole = projectLive(live(blocks))
  const turns = historyTurns(whole.exchanges, blocks, 0, [], 0)
  assert.deepEqual(turns.map((turn) => turn.id), ["acp-turn-0"], "the provider's turn is the one released")
  const released = projectLive(live(releaseEntries(blocks, 0, turns, "blocks"), { releasedTurns: turns }), whole)
  assert.equal(released.exchanges[0]?.unloaded, "Background command finished", "released, it's a placeholder")
  const restored = projectLive(live(blocks), released)
  pin("release-restore-provider-turn: read back, it's no placeholder", restored.exchanges[0]?.unloaded === undefined)
  asFresh("release-restore-provider-turn", restored, live(blocks))

  // Grouped again beside its placeholder, a turn that holds what the placeholder does (its opener, nothing after it)
  // is still the turn: only `unloaded` tells them apart.
  const opener = whole.messages[0]!
  const direct: ChatMessage = { id: "direct", role: "system", blocks: [{ type: "text", text: "Sent to the Apex" }], note: {
    label: "Sent to the Apex",
    direct: { to: "fin", fin: "00000000-0000-4000-8000-000000000000", request: "r1", received: "r1", delivery: "turn", at: 1 },
  } }
  const messages = [opener, direct, prompt("q2")]
  const grouped = toExchanges(messages)
  assert.deepEqual(said(grouped), [{ id: opener.id, response: [], system: [] }, { id: "direct", response: [], system: [] }, { id: "q2", response: [], system: [] }], "the turn holds only its opener")
  const placeholder: Exchange = { ...grouped[0]!, unloaded: "Background command finished" }
  pin("release-restore-provider-turn: a turn holding what its placeholder does isn't the placeholder", toExchanges(messages, [placeholder, ...grouped.slice(1)])[0]?.unloaded === undefined)
}

// The same placements at their smallest, and where only part of a run moves: what grouping made before.
{
  const opener: ChatMessage = { id: "opener", role: "system", opensTurn: true, blocks: [{ type: "text", text: "Background command finished" }] }
  const s1 = setup("one")
  const s2 = setup("two")
  const other = counted("other", { label: "Compacted the conversation" })
  const placements: [string, ChatMessage[], ReturnType<typeof said>][] = [
    ["one setup note, one prompt", [s1, prompt("q1")], [{ id: "q1", response: [], system: [["one", 0]] }]],
    // The cause folds into the first prompt with its note behind it, and the note, its run, goes on to the next.
    ["a cause nothing answered, a setup note, two prompts", [opener, s1, prompt("q1"), prompt("q2")], [
      { id: "q1", response: [], system: [["opener", 0]] },
      { id: "q2", response: [], system: [["one", 0]] },
    ]],
    ["an answer, a setup note, two prompts", [prompt("q0"), answer("a0"), s1, prompt("q1"), prompt("q2")], [
      { id: "q0", response: ["a0"], system: [] },
      { id: "q1", response: [], system: [] },
      { id: "q2", response: [], system: [["one", 0]] },
    ]],
    ["a setup note, an answer, a setup note, a prompt", [prompt("q0"), s1, answer("a0"), s2, prompt("q1")], [
      { id: "q0", response: ["a0"], system: [["one", 0]] },
      { id: "q1", response: [], system: [["two", 0]] },
    ]],
    ["part of a run: another note, then setup notes after an answer, then two prompts", [prompt("q0"), answer("a0"), other, s1, s2, prompt("q1"), prompt("q2")], [
      { id: "q0", response: ["a0"], system: [["other", 1]] },
      { id: "q1", response: [], system: [] },
      { id: "q2", response: [], system: [["one", 0], ["two", 0]] },
    ]],
    ["a prompt answered after its opening notes keeps them", [s1, prompt("q1"), answer("a1"), prompt("q2")], [
      { id: "q1", response: ["a1"], system: [["one", 0]] },
      { id: "q2", response: [], system: [] },
    ]],
    ["a steer into the prompt a run ends ends the run", [prompt("q1"), s1, { ...prompt("steer"), steeringFor: "q1" }, prompt("q2")], [
      { id: "q1", response: ["steer"], system: [["one", 0]] },
      { id: "q2", response: [], system: [] },
    ]],
    ["a steer back to an earlier prompt leaves the run where it is", [prompt("q1"), prompt("q2"), s1, { ...prompt("steer"), steeringFor: "q1" }, prompt("q3")], [
      { id: "q1", response: ["steer"], system: [] },
      { id: "q2", response: [], system: [] },
      { id: "q3", response: [], system: [["one", 0]] },
    ]],
  ]
  for (const [name, messages, expected] of placements) pin(`note placement: ${name}`, isDeepStrictEqual(said(toExchanges(messages)), expected))
}

/*
 * Grouping finds what each prompt and note is once a message. Observed in grouping alone (`toExchanges`), through
 * getters on the messages' blocks, which only that finding reads there, and on the notes' words: reconciling and the
 * projection's own reads of its newest blocks are elsewhere, and not counted.
 */
function watchedPrompt(id: string, text = id) {
  let count = 0
  const blocks: ChatMessage["blocks"] = [{ type: "text", text }]
  const message: ChatMessage = { id, role: "user", blocks }
  Object.defineProperty(message, "blocks", { get: () => (count++, blocks), enumerable: true })
  return { message, reads: (): number => count }
}

// unchanged-prompts-zero-classification: 50 turns grouped once, then grouped again 20 times as the last one grows.
{
  const turns = Array.from({ length: 50 }, (_, index) => ({ prompt: watchedPrompt(`p${index}`), answer: answer(`a${index}`) }))
  const failure = counted("limit", { label: "Turn failed", detail: "You've hit your usage limit" })
  const settled = [...turns.flatMap((turn) => [turn.prompt.message, turn.answer]), failure]
  let grouped = toExchanges(settled)
  const before = turns.reduce((sum, turn) => sum + turn.prompt.reads(), 0)
  reads.label = 0
  for (let step = 0; step < 20; step++) grouped = toExchanges([...settled, answer(`more${step}`)], grouped)
  const again = turns.reduce((sum, turn) => sum + turn.prompt.reads(), 0) - before
  pin(`unchanged-prompts-zero-classification: ${again} reads of 50 settled prompts over 20 groupings, none`, again === 0)
  pin(`unchanged-prompts-zero-classification: ${reads.label} reads of a settled note's words over 20 groupings, none`, reads.label === 0)
}

// new-prompt-once, new-note-once: found the first time grouping meets it, and not again.
{
  const fresh = watchedPrompt("fresh")
  const failure = counted("fresh-limit", { label: "Turn failed", detail: "You've hit your usage limit" })
  reads.label = 0
  let grouped = toExchanges([fresh.message, failure])
  const first = fresh.reads()
  const firstLabels = reads.label
  for (let step = 0; step < 5; step++) grouped = toExchanges([fresh.message, failure, answer(`next${step}`)], grouped)
  pin("new-prompt-once: read the first time", first > 0)
  pin(`new-prompt-once: ${fresh.reads() - first} reads in 5 more groupings, none`, fresh.reads() === first)
  pin("new-note-once: read the first time", firstLabels > 0)
  pin(`new-note-once: ${reads.label - firstLabels} reads in 5 more groupings, none`, reads.label === firstLabels)
}

/*
 * Where the tail starts. Each step is projected from the one before and compared with a fresh projection of its input
 * (`asFresh`). The conversations carry a plan and a call that edits a file across each advance, so the plan the cursor
 * holds and the files the projection keeps are weighed too.
 */
type Update = Parameters<typeof reduceLiveUpdates>[1][number]
const ref = { harness: "fixture", nativeId: "saved", path: "/saved" }
const planned: Update = { kind: "plan", entries: [{ content: "Read the release notes", status: "in_progress" }] }
const edits = (id: string): Update =>
  ({ kind: "tool", id, title: "Edit", name: "Edit", status: "completed", input: `{"file_path":"src/${id}.ts"}` })

/** Each of `steps` added to the blocks in turn, projected from the step before, as a fresh projection is. */
function advancing(name: string, first: ProjectionInput, steps: Update[][]): LiveProjection {
  let input = first
  let projection = projectLive(structuredClone(input))
  asFresh(`${name}, first`, projection, input)
  steps.forEach((updates, step) => {
    input = { ...input, blocks: reduceLiveUpdates(input.blocks, updates) }
    if (input.history) input = { ...input, history: { ...input.history, blockEnd: input.history.blockStart + input.blocks.length } }
    projection = projectLive(input, projection)
    asFresh(`${name}, step ${step + 1}`, projection, input)
  })
  return projection
}

/** A conversation with `entries` saved, covering its first `covered` blocks, and `updates` live. */
function saved(entries: Entry[], covered: number, updates: Update[], blockStart = 0): ProjectionInput {
  const blocks = reduceLiveUpdates([], updates)
  return live(blocks, {
    base: { ref, start: 0, total: entries.length, hasEarlier: false, entries },
    baseCoveredBlocks: blockStart + covered,
    history: { token: "view", blockStart, blockEnd: blockStart + blocks.length, turnStart: 0, earlierRequests: [], before: null },
  })
}

// seam-no-live-opener: the saved history holds the prompt; the live blocks it covers are the prompt and its first
// reply, and what follows them is the rest of that answer. No live block opens a turn, so the tail starts at the
// first one the history doesn't cover, and the history's messages stay before it.
{
  const entries: Entry[] = [{ type: "user", id: "u1", text: "Check the release" }, { type: "text", id: "t0", text: "Looking." }]
  const projection = advancing("seam-no-live-opener", saved(entries, 2, [
    { kind: "user", requestId: "r1", text: "Check the release" },
    { kind: "text", id: "t0", text: "Looking." },
    planned,
    edits("notes"),
    { kind: "text", id: "t1", text: "Edited the notes." },
  ]), [
    [{ kind: "thinking", id: "think", text: "The date is wrong." }],
    [{ kind: "text", id: "t2", text: "Fixed the date." }],
  ])
  pin("seam-no-live-opener: the saved prompt is still first", projection.messages[0]?.id === "native-user-u1")
  pin("seam-no-live-opener: the plan stands", projection.plan.length === 1)
  pin("seam-no-live-opener: the edited file stands", projection.files.some((file) => file.path === "src/notes.ts"))
}

// seam-second-advance: the live blocks start 37 blocks in, after a saved prefix, and three prompts each open a tail
// in turn. Every request id is its own: one repeated across the seam is another matter.
{
  const entries: Entry[] = [{ type: "user", id: "u0", text: "Earlier" }, { type: "text", id: "a0", text: "Earlier answer" }]
  const projection = advancing("seam-second-advance", saved(entries, 0, [], 37), [
    [{ kind: "user", requestId: "q1", text: "First" }, planned, edits("first")],
    [{ kind: "text", id: "a1", text: "First answer" }],
    [{ kind: "user", requestId: "q2", text: "Second" }],
    [{ kind: "text", id: "a2", text: "Second answer" }],
    [{ kind: "user", requestId: "q3", text: "Third" }, edits("third")],
    [{ kind: "text", id: "a3", text: "Third answer" }],
  ])
  pin("seam-second-advance: four turns", projection.exchanges.length === 4)
  pin("seam-second-advance: the first turn's plan carries", projection.plan.length === 1)
  pin("seam-second-advance: both edited files stand", ["src/first.ts", "src/third.ts"].every((path) => projection.files.some((file) => file.path === path)))
}

// seam-empty-suffix: after the saved prompt and its answer, a block that draws nothing (a provider's retries that
// recovered), then the answer going on, a plan and an edit.
{
  const entries: Entry[] = [{ type: "user", id: "u1", text: "Check the release" }, { type: "text", id: "a1", text: "Looking." }]
  const projection = advancing("seam-empty-suffix", saved(entries, 2, [
    { kind: "user", requestId: "r1", text: "Check the release" },
    { kind: "text", id: "a1", text: "Looking." },
    { kind: "event", label: "Retried the model", retries: { count: 2, outcome: "recovered", durationMs: 1200 } },
  ]), [
    [{ kind: "text", id: "a2", text: "Found it." }],
    [planned],
    [edits("notes")],
    [{ kind: "text", id: "a3", text: "Edited the notes." }],
  ])
  pin("seam-empty-suffix: the saved prompt is still first", projection.messages[0]?.id === "native-user-u1")
}

// seam-continuation: a saved turn, then the prompt that continues it after the host quit, then its answer. The turn
// it continues began in the saved history, so the projection after it is made whole; and the same after a reply, a
// plan and an edit that came before the continuation, where the tail starts at the first block the history doesn't
// cover.
{
  const entries: Entry[] = [{ type: "user", id: "u1", text: "Check the release" }, { type: "text", id: "a1", text: "Looking." }]
  const covered: Update[] = [{ kind: "user", requestId: "r1", text: "Check the release" }, { kind: "text", id: "a1", text: "Looking." }]
  const continues: Update = { kind: "user", requestId: "r2", text: continueTurnPrompt("host-quit", "mako") }
  const atSeam = advancing("seam-continuation", saved(entries, 2, covered), [
    [continues],
    [planned, edits("notes")],
    [{ kind: "text", id: "a2", text: "Picked up where it stopped." }],
  ])
  pin("seam-continuation: one turn", atSeam.exchanges.length === 1)
  const afterReply = advancing("seam-continuation-after-reply", saved(entries, 2, [...covered, planned, edits("notes")]), [
    [continues],
    [{ kind: "text", id: "a2", text: "Picked up where it stopped." }],
    [{ kind: "text", id: "a3", text: " Done." }],
  ])
  pin("seam-continuation-after-reply: one turn", afterReply.exchanges.length === 1)
}

/*
 * projection-settled-prompts-unread: a projection grouped again on each update reads none of the settled prompts it
 * holds. Observed through getters on the projection's own messages, over 20 updates streaming the last answer.
 */
{
  const updates: Update[] = Array.from({ length: 30 }, (_, index) => [
    { kind: "user" as const, requestId: `p${index}`, text: `Prompt ${index}` },
    { kind: "text" as const, id: `a${index}`, text: "Done." },
  ]).flat()
  let input = live(reduceLiveUpdates([], [...updates, { kind: "user", requestId: "last", text: "Last" }]))
  let projection = projectLive(input)
  let count = 0
  for (const message of projection.messages.slice(0, -1)) {
    if (message.role !== "user") continue
    const blocks = message.blocks
    Object.defineProperty(message, "blocks", { get: () => (count++, blocks), enumerable: true })
  }
  for (let step = 0; step < 20; step++) {
    input = { ...input, blocks: reduceLiveUpdates(input.blocks, [{ kind: "thinking", id: `t${step}`, text: "Thinking." }]) }
    projection = projectLive(input, projection)
  }
  pin(`projection-settled-prompts-unread: ${count} reads of 30 settled prompts over 20 updates, none`, count === 0)
  asFresh("projection-settled-prompts-unread", projection, input)
}

/*
 * tail-regroups-the-tail: each update streaming the last answer groups again only the last turns, however long the
 * conversation. Counted as the messages whose role grouping reads on each update, through getters on the projection's
 * own messages: the same for 50 turns and for 500, and none of the turns before the last three.
 */
{
  const regrouped = (turns: number) => {
    const updates: Update[] = Array.from({ length: turns }, (_, index) => [
      { kind: "user" as const, requestId: `p${index}`, text: `Prompt ${index}` },
      { kind: "text" as const, id: `a${index}`, text: "Done." },
      { kind: "event" as const, label: "Compacted the conversation" },
    ]).flat()
    let input = live(reduceLiveUpdates([], [...updates, { kind: "user", requestId: "last", text: "Last" }]))
    let projection = projectLive(input)
    let read = new Set<ChatMessage>()
    const settled = projection.messages.length - 3 * 3 - 1
    let early = 0
    projection.messages.forEach((message, at) => {
      const role = message.role
      const get = () => {
        read.add(message)
        if (at < settled) early++
        return role
      }
      Object.defineProperty(message, "role", { get, enumerable: true })
    })
    let most = 0
    for (let step = 0; step < 20; step++) {
      read = new Set()
      input = { ...input, blocks: reduceLiveUpdates(input.blocks, [{ kind: "thinking", id: `t${step}`, text: "Thinking." }]) }
      projection = projectLive(input, projection)
      most = Math.max(most, read.size)
    }
    const counted = { most, early }
    asFresh(`tail-regroups-the-tail, ${turns} turns`, projection, input)
    return counted
  }
  const short = regrouped(50)
  const long = regrouped(500)
  pin(`tail-regroups-the-tail: at most ${short.most} messages regrouped an update for 50 turns, ${long.most} for 500, the same`, short.most === long.most)
  pin(`tail-regroups-the-tail: ${long.early} reads of the turns before the last three over 20 updates, none`, long.early === 0)
}

/*
 * restart-search-linear: where every prompt folds a cause nothing answered, no prompt is one grouping can start again
 * at, and the search for one weighs each message once an update, not once for every prompt after it. Counted as the
 * values put in sets (`Set.prototype.add`, which a set made from a list calls for each value too) over 20 updates
 * streaming the last answer of 500 turns.
 */
{
  const updates: Update[] = Array.from({ length: 500 }, (_, index) => [
    { kind: "provider-turn" as const, reason: `Background command ${index} finished` },
    { kind: "user" as const, requestId: `p${index}`, text: `Prompt ${index}` },
    { kind: "text" as const, id: `a${index}`, text: "Done." },
  ]).flat()
  let input = live(reduceLiveUpdates([], [...updates, { kind: "provider-turn", reason: "Background last" }, { kind: "user", requestId: "last", text: "Last" }]))
  let projection = projectLive(input)
  const add = Set.prototype.add
  let added = 0
  function counting<Value>(this: Set<Value>, value: Value): Set<Value> {
    added++
    return add.call(this, value)
  }
  let most = 0
  Object.defineProperty(Set.prototype, "add", { value: counting, configurable: true, writable: true })
  try {
    for (let step = 0; step < 20; step++) {
      added = 0
      input = { ...input, blocks: reduceLiveUpdates(input.blocks, [{ kind: "text", id: `t${step}`, text: "Going." }]) }
      projection = projectLive(input, projection)
      most = Math.max(most, added)
    }
  } finally {
    Object.defineProperty(Set.prototype, "add", { value: add, configurable: true, writable: true })
  }
  const messages = projection.messages.length
  pin(`restart-search-linear: at most ${most} values put in sets an update for ${messages} messages, at most 4 each`, most <= 4 * messages)
  asFresh("restart-search-linear", projection, input)
}

/*
 * Where grouping starts again, each step projected from the one before and compared with a fresh projection. The last
 * prompt before the seam is passed over; the one before it is where grouping starts, when it is clean.
 */
const direct = { to: "fin", fin: "00000000-0000-4000-8000-000000000000", request: "d1", received: "r1", delivery: "turn" as const, at: 5 }
const running = (blocks: Entry[]) => live(blocks, { session: { status: "running", harness: "codex" } })

// restart-steps-back: the last prompt before the seam is still open to it. A direct note after it doesn't take grouping
// on, and a provider's turn at the seam is placed under it, unanswered; a move after the seam then makes the limit's
// line in the exchange before it give way. Starting again at that last prompt would keep the line.
advancing("restart-steps-back", running(reduceLiveUpdates([], [
  { kind: "user", requestId: "p0", text: "Zero" },
  { kind: "text", id: "a0", text: "Done." },
  { kind: "user", requestId: "p2", text: "Two" },
  { kind: "event", label: "Turn failed", detail: "You've hit your usage limit" },
  { kind: "user", requestId: "p1", text: "One" },
  { kind: "event", label: "Sent to fin", direct },
  { kind: "provider-turn", reason: "Background finished" },
])), [
  [{ kind: "text", id: "x", text: "Working" }],
  [{ kind: "event", label: "Moved to Claude Code" }],
  [{ kind: "text", id: "x", text: " more" }],
])

// restart-not-past-opening-notes, restart-not-past-folded-cause: a prompt that took notes from before it, a setup note
// the answer before it ended on or a cause nothing answered, isn't where grouping starts again: those notes would be
// in neither the exchanges kept nor the ones grouped again.
for (const [name, taken] of [
  ["restart-not-past-opening-notes", { kind: "event", label: "MCP server s1 failed to start", setup: true }],
  ["restart-not-past-folded-cause", { kind: "provider-turn", reason: "Background command finished" }],
] as const) {
  advancing(name, running(reduceLiveUpdates([], [
    { kind: "user", requestId: "q0", text: "Zero" },
    { kind: "text", id: "a0", text: "Done." },
    taken,
    { kind: "user", requestId: "qa", text: "A" },
    { kind: "text", id: "aa", text: "Done." },
    { kind: "user", requestId: "qb", text: "B" },
    { kind: "text", id: "ab", text: "Done." },
    { kind: "user", requestId: "qc", text: "C" },
  ])), [
    [{ kind: "text", id: "ac", text: "Working" }],
    [{ kind: "text", id: "ac", text: " more" }],
  ])
}

// restart-not-past-steer: a steer, before the seam, to a prompt before the one grouping would start again at. Grouped
// from that prompt, the steer finds nothing to answer.
advancing("restart-not-past-steer", running(reduceLiveUpdates([], [
  { kind: "user", requestId: "q0", text: "Zero" },
  { kind: "text", id: "a0", text: "Done." },
  { kind: "user", requestId: "qa", text: "A" },
  { kind: "text", id: "aa", text: "Done." },
  { kind: "user", requestId: "s0", steeringFor: "q0", text: "And the other one" },
  { kind: "user", requestId: "qb", text: "B" },
  { kind: "text", id: "ab", text: "Done." },
  { kind: "user", requestId: "qc", text: "C" },
])), [
  [{ kind: "text", id: "ac", text: "Working" }],
  [{ kind: "text", id: "ac", text: " more" }],
])

// restart-at-seam-zero: with nothing kept before the seam, nothing is where grouping starts again, though the prompts
// after the seam are the ones grouped before.
{
  const later = [prompt("q1"), prompt("q2")]
  const previous = toExchanges([prompt("q0"), ...later])
  const messages = [prompt("q0"), answer("a0"), ...later]
  pin("restart-at-seam-zero: grouped as a fresh grouping is", isDeepStrictEqual(said(regroupedExchanges(messages, previous, 0)), said(toExchanges(messages))))
}

assert.deepEqual(misses, [], `These didn't hold:\n${misses.join("\n")}`)
console.log("projection tail: a released turn read back, and every tail, project as a fresh projection does")
