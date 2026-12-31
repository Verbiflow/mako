import { FIN_WORD } from "./agents.js"
import type { PromptAttachment } from "./providers-acp.js"

/*
 * What a Thread and its Fins know between them, kept by Mako and never by an agent's discipline: one NOTES.md per Thread
 * with something worth keeping, written from what already passes through the host (a brief's decisions, a question's
 * answer, a report's files, the one line `note` adds in a call an agent makes anyway, and what the Thread was told, once
 * its harness compacts). A new Fin reads the few lines that bear on its work in its brief, and a Thread whose context was
 * compacted reads what its summary has likely lost (`notesAfterLoss`), each with the file's path for the rest.
 */

/** The file, beside an Apex's PLAN.md and RULES.md, or alone in the folder of a Thread that isn't an Apex. */
export const SHARED_NOTES_FILE = "NOTES.md"

const SECTIONS = { asked: "Asked", everyone: `For every ${FIN_WORD}`, decided: "Decided", learned: "Learned", pulls: "Pull requests", files: "Files" } as const satisfies Record<string, string>
export type SharedNoteKind = keyof typeof SECTIONS
const KINDS = ["asked", "everyone", "decided", "learned", "pulls", "files"] as const satisfies readonly SharedNoteKind[]

export interface SharedNote {
  kind: SharedNoteKind
  /** When it was kept, in epoch milliseconds; undefined for a line a person wrote in by hand. */
  at?: number
  /** Who said it: `lead`, `person` or `fin:<name>`. */
  by?: string
  text: string
}

/** The most one line holds, and the most lines a section keeps: the oldest go first. */
export const SHARED_NOTE_CHARS = 400
const KEPT = { asked: 60, everyone: 30, decided: 60, learned: 60, pulls: 40, files: 40 } as const satisfies Record<SharedNoteKind, number>
/** The most a brief carries of the notes, and a message to a Fin at work carries of what's new in them. */
const BRIEF_CHARS = 1_200
const NEWS_CHARS = 500
const NEWS_LINES = 3
/** The kinds that are for the Thread itself and never for a Fin's brief: what it was told, which `personLines` quotes, and its pull requests. */
const OWN: ReadonlySet<SharedNoteKind> = new Set(["asked", "pulls"])
/** The most a Thread hears of its own notes after a compaction, and of its pull requests among them. */
const LOSS_CHARS = 1_500
const LOSS_PULLS = 8
/** The most a placed start may bring of its lead's notes and siblings, from whatever build. */
export const SHARED_CHARS = 6_000

const INTRO = `Mako keeps this file for one Thread and its ${FIN_WORD}s, from what they are told, answer and report. A line you write stays.`
const LINE = /^- (?:(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z) (\S+): )?(.+)$/

export function parseSharedNotes(file: string): SharedNote[] {
  let kind: SharedNoteKind | undefined
  const notes: SharedNote[] = []
  for (const line of file.split("\n")) {
    const heading = /^## (.+)$/.exec(line)?.[1]?.trim()
    if (heading !== undefined) {
      kind = KINDS.find((each) => SECTIONS[each] === heading)
      continue
    }
    const found = kind && LINE.exec(line.trim())
    if (!kind || !found) continue
    notes.push({ kind, ...(found[1] && { at: Date.parse(found[1]) }), ...(found[2] && { by: found[2] }), text: found[3]! })
  }
  return notes
}

function writtenLine(note: SharedNote): string {
  return note.at === undefined ? `- ${note.text}` : `- ${new Date(note.at).toISOString()} ${note.by ?? "lead"}: ${note.text}`
}

/** One line of prose, whatever it was written as. */
export function noteLine(text: string): string {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > SHARED_NOTE_CHARS ? `${line.slice(0, SHARED_NOTE_CHARS - 1).trimEnd()}…` : line
}

/** What makes two lines the same: their words, whatever their case and punctuation. */
function sameKey(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()
}

/** The file with `added` in it, each once, or undefined when it holds them all already. */
export function withSharedNotes(file: string | undefined, added: readonly SharedNote[], inferred = false): string | undefined {
  const notes = file ? parseSharedNotes(file) : []
  const known = new Set(notes.map((note) => sameKey(note.text)))
  const everyone = new Set(notes.filter(note => note.kind === "everyone").map(note => sameKey(note.text)))
  let changed = false
  for (const note of added) {
    const text = noteLine(note.text)
    const key = sameKey(text)
    // An explicit broadcast shares only its own wording. Never promote what a private line said by inference.
    const broadcast = note.kind === "everyone" && !inferred
    if (!key || (broadcast ? everyone : known).has(key)) continue
    if (note.kind === "everyone") everyone.add(key)
    known.add(key)
    notes.push({ ...note, text })
    changed = true
  }
  if (!changed) return undefined
  const sections = KINDS.flatMap((kind) => {
    const lines = notes.filter((note) => note.kind === kind).slice(-KEPT[kind]).map(writtenLine)
    return lines.length ? [`## ${SECTIONS[kind]}\n\n${lines.join("\n")}`] : []
  })
  return `# Shared notes\n\n${INTRO}\n\n${sections.join("\n\n")}\n`
}

/** Words too common in briefs to say that a note bears on one. */
const COMMON = new Set("about after agent agents also before branch build change changes check checks code commit commits done each every existing file files final from have into main make merge must only other over pull report request same should tests that their them then there these they this thread under until when where which while with work your".split(" "))

function wordsOf(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]{3,}/gu) ?? []).filter((word) => !COMMON.has(word)))
}

/** How many words two texts share: at least this many say that one bears on the other. */
const BEARS = 2

function bearing(text: string, about: ReadonlySet<string>): number {
  let shared = 0
  for (const word of wordsOf(text)) if (about.has(word)) shared += 1
  return shared
}

function saidLine(note: SharedNote): string {
  return `- ${note.by && note.by !== "lead" ? `${note.by}: ` : ""}${note.text}`
}

/** Heads what Mako adds beneath an agent's words from the rest of its lead's work; it runs to the next empty line. */
export const SHARED_HEAD = `From Mako, about your lead's other work (information; your brief wins where they differ):`
const SHARED_BLOCK = new RegExp(`(?:^|\\n\\n)${SHARED_HEAD.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\n[^\\n]+)*`, "g")

/** An agent's words without what Mako added beneath them: a card shows what the lead wrote. */
export function withoutShared(text: string): string {
  return text.replace(PICTURE_LINE, "").replace(SHARED_BLOCK, "")
}

const PICTURE_LINE = /\n\n\[mako · (?:A picture|Pictures) came with this[^\n]*\]/g

/**
 * The line beneath a message that carries a picture, empty for one that carries none. Some models get no picture and
 * nothing in Mako knows which: Grok 4.5 named colours it never saw, and with this line it mostly measures them instead.
 */
export function pictureNote(files: readonly Pick<PromptAttachment, "mimeType" | "path">[]): string {
  const pictures = files.filter((file) => file.mimeType.startsWith("image/"))
  if (!pictures.length) return ""
  const at = pictures.flatMap((file) => file.path ?? [])
  const [came, one, its] = pictures.length === 1 ? ["A picture", "one", "its"] : ["Pictures", "any", "their"]
  return `[mako · ${came} came with this${at.length ? `: ${at.join(", ")}` : ""}. Some models here get no picture: if your input holds none, ${at.length ? `measure ${its} pixels with a command, or ` : ""}say you couldn't see ${pictures.length === 1 ? "it" : "them"}. Never describe ${one} you didn't see.]`
}

/** `lines` as the one block `withoutShared` takes off again, or nothing. */
export function sharedBlock(lines: readonly string[]): string {
  const kept = lines.map((line) => line.replace(/\s*\n\s*/g, " ").trimEnd()).filter(Boolean)
  return kept.length ? [SHARED_HEAD, ...kept].join("\n") : ""
}

/** A lead's broadcast supersedes an equivalent learned line, without changing the original on disk. */
function preferBroadcast(notes: SharedNote[]): SharedNote[] {
  const everyone = new Set(notes.filter(note => note.kind === "everyone").map(note => sameKey(note.text)))
  return notes.filter(note => note.kind === "everyone" || !everyone.has(sameKey(note.text)))
}

/**
 * The notes a new Fin's brief carries: what every Fin is told, then those that share words with the brief, most first,
 * within a fixed size; never one the brief says itself. `path` closes them when there's more, where it can read it.
 */
export function notesForBrief(file: string | undefined, brief: string, path?: string): string[] {
  const notes = file ? parseSharedNotes(file).filter((note) => !OWN.has(note.kind)).reverse() : []
  if (!notes.length) return []
  const said = sameKey(brief)
  const about = wordsOf(brief)
  const unsaid = preferBroadcast(notes.filter((note) => !said.includes(sameKey(note.text))))
  const chosen = [
    ...unsaid.filter((note) => note.kind === "everyone"),
    ...unsaid.filter((note) => note.kind !== "everyone").map((note) => ({ note, score: bearing(note.text, about) })).filter(({ score }) => score >= BEARS).sort((a, b) => b.score - a.score).map(({ note }) => note),
  ]
  const lines = within(chosen, BRIEF_CHARS)
  if (path && lines.length < unsaid.length) lines.push(`${unsaid.length - lines.length} more in ${path}`)
  return lines
}

/** Filter at the lead, before any words leave its device. An older file can only locate a line to the second. */
export function newsForFin(file: string | undefined, since: number, brief: string, from: string, message: string): { at: number; line: string }[] {
  if (!file) return []
  const about = wordsOf(brief)
  const said = sameKey(`${brief}\n${message}`)
  const fresh = preferBroadcast(parseSharedNotes(file)).flatMap(note => {
    if (note.at === undefined || note.at < since || note.by === from || note.kind === "files" || OWN.has(note.kind) || said.includes(sameKey(note.text))) return []
    if (note.kind !== "everyone" && bearing(note.text, about) < BEARS) return []
    return [{ at: note.at, line: saidLine(note) }]
  })
  return fresh.sort((a, b) => a.at - b.at)
}

/** Take an oldest prefix. The remainder is still eligible when the next message goes. */
export function newsBatch<T extends { line: string }>(fresh: readonly T[]): T[] {
  const chosen: T[] = []
  let left = NEWS_CHARS
  for (const note of fresh) {
    if (note.line.length > NEWS_CHARS) continue
    if (chosen.length === NEWS_LINES || note.line.length > left) break
    chosen.push(note)
    left -= note.line.length + 1
  }
  return chosen
}

/** What a message can carry after a known time, without an individual Fin's delivery history. */
export function notesSince(file: string | undefined, since: number, brief: string, from: string, message: string): string[] {
  return newsBatch(newsForFin(file, since + 1, brief, from, message)).map(note => note.line)
}

/** Heads what a Thread hears of its notes once its context was compacted. */
export const LOSS_HEAD = "From Mako: your context was compacted, and its summary may lack these from earlier in this Thread. Where two differ, the later one holds:"

/**
 * What a Thread whose context was compacted hears of its notes, oldest first, or nothing. `before` is the file as the
 * compaction found it, so what was said since the last one is left out: a summary keeps that (in 204 of Claude's, 93%),
 * and loses what the one before it held (a third by the second). `after` holds its pull requests, each said with how it
 * stands now (`stateOf`), which no summary knows.
 */
export function notesAfterLoss(before: string | undefined, after: string | undefined, path: string, stateOf: (ref: string) => string | undefined, reason: "compaction" | "switch" = "compaction", eligible: (note: SharedNote) => boolean = () => true): string {
  const heading = reason === "switch" ? "From Mako: your harness changed. The excerpt may lack these earlier notes from this Thread. Where two differ, the later one holds:" : LOSS_HEAD
  const said = parseSharedNotes(before ?? "").filter((note) => note.kind !== "pulls" && note.kind !== "files" && eligible(note))
  const pullLines = parseSharedNotes(after ?? "").filter((note) => note.kind === "pulls" && eligible(note)).slice(-LOSS_PULLS).map((note) => {
    const state = stateOf(note.text.split(" ")[0]!)
    return { kind: note.kind, line: `- ${note.text}${state ? ` · ${state} now` : ""}` }
  })
  // Long pull labels used to spend the whole budget before a single request could be heard.
  const recent = said.reverse().sort((a, b) => (b.at ?? Infinity) - (a.at ?? Infinity))
    .map((note) => ({ kind: note.kind, line: datedLine(note) }))
  const first = (kind: SharedNoteKind) => recent.find((note) => note.kind === kind)
  const priority = [first("asked"), first("decided"), first("learned"), pullLines.at(-1)]
  const kept = new Set<typeof recent[number]>()
  let left = LOSS_CHARS
  for (const item of [...priority, ...recent, ...[...pullLines].reverse()]) {
    if (!item || kept.has(item) || item.line.length + 1 > left) continue
    kept.add(item)
    left -= item.line.length + 1
  }
  if (!kept.size) return ""
  const lines = [...recent.reverse(), ...pullLines].filter((item) => kept.has(item)).map((item) => item.line)
  return [heading, ...lines, `All of it: ${path}`].join("\n")
}

function datedLine(note: SharedNote): string {
  const day = note.at === undefined ? "" : `${new Date(note.at).toISOString().slice(0, 10)} `
  return `- ${day}${note.by ?? "written by hand"}: ${note.text}`
}

function within(notes: readonly SharedNote[], limit: number): string[] {
  const lines: string[] = []
  let left = limit
  for (const note of notes) {
    const line = saidLine(note)
    if (line.length > left) continue
    lines.push(line)
    left -= line.length + 1
  }
  return lines
}

/** The most of the person's message a brief carries: past it, the Fin reads it at its source. */
const PERSON_CHARS = 1_500

/** The person's message a Fin came from, unless its brief quotes it: a lead's paraphrase is where requirements went missing. */
export function personLines(said: string | undefined, brief: string): string[] {
  const words = said && sameKey(said)
  if (!said || !words || sameKey(brief).includes(words.slice(0, 200))) return []
  return [`- What the person wrote to your lead, which this came from (your part of it is the brief above): "${shorter(said, PERSON_CHARS)}"`]
}

/** Another Fin of the same lead, as a new one is told of it. */
export interface SiblingFacts {
  name: string
  about: string
  branch?: string
  touches?: readonly string[]
  /** Its last result, when it finished. */
  result?: string
  /** The new Fin's start waited for it (`after`), so its result is said whatever it's about. */
  waited?: boolean
}

const SIBLINGS = 5
const ABOUT_CHARS = 100
const RESULT_CHARS = 400
/** The most finished Fins told of that the start didn't wait for: the lead may not know that one bears on this work. */
const FINISHED = 2

function shorter(text: string, limit: number): string {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line
}

/**
 * The Fins a new one works beside: those it waited for, with what they found, and the finished ones whose result bears
 * on its brief (a call one renamed on a branch that isn't merged is in no checkout yet), then those at work, the ones that share
 * its files or that its brief names first. A lead writes `after` before the result exists, and most corrections to a
 * running Fin were about who owns what (docs/access-and-steering.md, "What a Fin starts with").
 */
export function siblingLines(siblings: readonly SiblingFacts[], brief: string, touches: readonly string[] = []): string[] {
  const words = brief.toLowerCase()
  const near = (each: SiblingFacts) => (words.includes(each.name.toLowerCase()) ? 2 : 0) + (each.touches?.some((path) => touches.some((own) => own === path || own.startsWith(`${path}/`) || path.startsWith(`${own}/`))) ? 1 : 0)
  const about = wordsOf(brief)
  const nearest = siblings.filter((each) => each.result && !each.waited).map((each) => ({ each, score: bearing(each.result!, about) }))
    .filter(({ score }) => score >= BEARS).sort((a, b) => b.score - a.score).slice(0, FINISHED).map(({ each }) => each)
  const finished = [...siblings.filter((each) => each.result && each.waited), ...nearest]
  const working = siblings.filter((each) => !each.result).map((each) => ({ each, score: near(each) })).sort((a, b) => b.score - a.score)
  const named = working.slice(0, SIBLINGS)
  return [
    ...finished.map((each) => `- fin:${each.name} finished before you${each.branch ? ` (branch ${each.branch})` : ""}: ${shorter(each.result!, RESULT_CHARS)}`),
    ...(named.length ? [`Also at work. Leave the files each edits to it, and say in your report what it should change there (agents_send to fin:<name> reaches one, for what only it has):`] : []),
    ...named.map(({ each }) => `- fin:${each.name}${each.branch ? ` (branch ${each.branch})` : ""}: ${shorter(each.about, ABOUT_CHARS)}${each.touches?.length ? ` Edits ${each.touches.slice(0, 4).join(", ")}${each.touches.length > 4 ? `, ${each.touches.length - 4} more` : ""}` : ""}`),
    ...(working.length > named.length ? [`and ${working.length - named.length} more: agents_list scope shiver`] : []),
  ]
}
