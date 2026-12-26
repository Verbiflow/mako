/**
 * A projection made a step at a time says what one made fresh of the same input does, on all four of its fields, by
 * deep-strict equality and by their JSON: where a released turn is read back, and wherever the tail it re-projects
 * starts. Every failing pin is named before the run stops, so a run on code that misses several says which.
 */
import assert from "node:assert/strict"
import { isDeepStrictEqual } from "node:util"
import { projectLive, type LiveProjection } from "../src/state/live-projection"
import { historyTurns, releaseEntries } from "../src/state/transcript-residency"
import { toExchanges, type Exchange } from "../src/lib/exchanges"
import type { ChatMessage } from "../src/lib/types"
import { reduceLiveUpdates } from "@mako/sessions/live-content"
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

// The same placements at their smallest, and where only part of a run moves: what grouping made before.
{
  const opener: ChatMessage = { id: "opener", role: "system", opensTurn: true, blocks: [{ type: "text", text: "Background command finished" }] }
  const s1 = setup("one")
  const s2 = setup("two")
  const other = counted("other", { label: "Compacted the conversation" })
  const shapes: [string, ChatMessage[], ReturnType<typeof said>][] = [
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
  for (const [name, messages, expected] of shapes) pin(`note placement: ${name}`, isDeepStrictEqual(said(toExchanges(messages)), expected))
}

assert.deepEqual(misses, [], `A step-by-step projection said what a fresh one doesn't:\n${misses.join("\n")}`)
console.log("projection tail: a released turn read back, and every tail, project as a fresh projection does")
