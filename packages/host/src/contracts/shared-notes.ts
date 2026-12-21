import { FIN_WORD } from "./agents.js"
import type { PromptAttachment } from "./providers-acp.js"

/*
 * What a lead and its Fins know between them, kept by Mako and never by an agent's discipline: one NOTES.md per Thread
 * that leads Fins, written from what already passes through the host (a brief's decisions, a question's answer, a
 * report's files, and the one line `note` adds in a call an agent makes anyway). A new Fin reads the few lines that
 * bear on its work in its brief, with the file's path for the rest, so nobody has to remember to hand them on.
 */

/** The file, beside an Apex's PLAN.md and RULES.md, or alone in the folder of a Thread that isn't an Apex. */
export const SHARED_NOTES_FILE = "NOTES.md"

const SECTIONS = { everyone: `For every ${FIN_WORD}`, decided: "Decided", learned: "Learned", files: "Files" } as const satisfies Record<string, string>
export type SharedNoteKind = keyof typeof SECTIONS
const KINDS = ["everyone", "decided", "learned", "files"] as const satisfies readonly SharedNoteKind[]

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
const KEPT = { everyone: 30, decided: 60, learned: 60, files: 40 } as const satisfies Record<SharedNoteKind, number>
/** The most a brief carries of the notes, and a message to a Fin at work carries of what's new in them. */
const BRIEF_CHARS = 1_200
const NEWS_CHARS = 500
const NEWS_LINES = 3
/** The most a placed start may bring of its lead's notes and siblings, from whatever build. */
export const SHARED_CHARS = 6_000

const INTRO = `Mako keeps this file for the ${FIN_WORD}s of one Thread, from its briefs, its answers and their reports. A line you write stays.`
const LINE = /^- (?:(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ) (\S+): )?(.+)$/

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
  return note.at === undefined ? `- ${note.text}` : `- ${new Date(note.at).toISOString().slice(0, 19)}Z ${note.by ?? "lead"}: ${note.text}`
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
export function withSharedNotes(file: string | undefined, added: readonly SharedNote[]): string | undefined {
  const notes = file ? parseSharedNotes(file) : []
  const known = new Set(notes.map((note) => sameKey(note.text)))
  let changed = false
  for (const note of added) {
    const text = noteLine(note.text)
    const key = sameKey(text)
    if (!key || known.has(key)) continue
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

/**
 * The notes a new Fin's brief carries: what every Fin is told, then those that share words with the brief, most first,
 * within a fixed size; never one the brief says itself. `path` closes them when there's more, where it can read it.
 */
export function notesForBrief(file: string | undefined, brief: string, path?: string): string[] {
  const notes = file ? parseSharedNotes(file).reverse() : []
  if (!notes.length) return []
  const said = sameKey(brief)
  const about = wordsOf(brief)
  const unsaid = notes.filter((note) => !said.includes(sameKey(note.text)))
  const chosen = [
    ...unsaid.filter((note) => note.kind === "everyone"),
    ...unsaid.filter((note) => note.kind !== "everyone").map((note) => ({ note, score: bearing(note.text, about) })).filter(({ score }) => score >= BEARS).sort((a, b) => b.score - a.score).map(({ note }) => note),
  ]
  const lines = within(chosen, BRIEF_CHARS)
  if (path && lines.length < unsaid.length) lines.push(`${unsaid.length - lines.length} more in ${path}`)
  return lines
}

/** What the notes gained since `since` that a Fin at work should hear with its next message: `from` is its own name. */
export function notesSince(file: string | undefined, since: number, brief: string, from: string, message: string): string[] {
  const notes = file ? parseSharedNotes(file) : []
  if (!notes.length) return []
  const about = wordsOf(brief)
  const said = sameKey(`${brief}\n${message}`)
  const fresh = notes.filter((note) => note.at !== undefined && note.at > since && note.by !== from && note.kind !== "files" && !said.includes(sameKey(note.text)) && (note.kind === "everyone" || bearing(note.text, about) >= BEARS))
  return within(fresh.slice(-NEWS_LINES), NEWS_CHARS)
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
