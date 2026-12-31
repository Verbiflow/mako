import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync } from "node:fs"
import { dirname, join } from "node:path"
import { errorMessage } from "../base/error-message.js"
import { hostWarn } from "../base/host-log.js"
import { publishFileSync } from "../base/published-files.js"
import type { Report } from "../contracts/agents.js"
import { SHARED_NOTES_FILE, withSharedNotes, type SharedNote } from "../contracts/shared-notes.js"
import { ThreadIdSchema } from "../contracts/thread-identity.js"

/** The most files one report adds: its evidence, not everything it made. */
const REPORT_FILES = 3

// Even 290 full lines of four-byte characters and their attribution fit. Leave a larger file untouched.
const MAX_BYTES = 512 * 1024

/**
 * The notes of each Thread that has some (`contracts/shared-notes.ts`): NOTES.md in its folder of the person's
 * data, the one an Apex's plan and rules are in. Only this host writes it, from what passes through it, so it's written
 * synchronously and a failure costs a note, never the call that carried it.
 */
export class LeadNotes {
  readonly #root: string

  constructor(userRoot: string) {
    this.#root = join(userRoot, "apexes")
  }

  path(thread: string): string {
    return join(this.#root, ThreadIdSchema.parse(thread), SHARED_NOTES_FILE)
  }

  read(thread: string): string | undefined {
    try {
      return this.#read(this.path(thread))
    } catch {
      return undefined
    }
  }

  // A first prompt can read this without an explicit request. Never follow links out of the Thread.
  #read(path: string): string | undefined {
    if (!lstatSync(this.#root).isDirectory() || !lstatSync(dirname(path)).isDirectory()) throw new Error("Invalid notes folder")
    const named = lstatSync(path, { throwIfNoEntry: false })
    if (!named) return undefined
    if (!named.isFile() || named.nlink !== 1 || named.size > MAX_BYTES) throw new Error("Invalid notes file")
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const file = fstatSync(fd)
      if (file.dev !== named.dev || file.ino !== named.ino || file.size !== named.size) throw new Error("Notes changed while opening")
      const bytes = Buffer.alloc(file.size)
      if (readSync(fd, bytes) !== file.size) throw new Error("Incomplete notes")
      return bytes.toString("utf8")
    } finally {
      closeSync(fd)
    }
  }

  add(thread: string, notes: readonly SharedNote[]): void {
    if (!notes.length) return
    try {
      const path = this.path(thread)
      mkdirSync(this.#root, { recursive: true })
      if (!lstatSync(this.#root).isDirectory()) return
      mkdirSync(dirname(path), { recursive: true })
      const text = withSharedNotes(this.#read(path), notes)
      if (text === undefined) return
      publishFileSync(path, text, { foreignFolder: true })
    } catch (error) {
      hostWarn("agents", "a shared note wasn't kept", { thread, error: errorMessage({ error }) })
    }
  }
}

/** What a Fin's report leaves for its lead and the others: the line it noted, and the pull requests and files its finished work names. `place`: where they are, when that isn't here. */
export function notesOfReport(report: Report, by: string, place?: string): SharedNote[] {
  const made = report.status === "done" ? (report.artifacts ?? []) : []
  const pulls = made.filter((each) => each.kind === "pull-request").slice(0, REPORT_FILES)
  const files = made.filter((each) => each.kind === "file").slice(0, REPORT_FILES)
  return [
    ...(report.note?.trim() ? [{ kind: "learned" as const, at: report.at, by, text: report.note }] : []),
    ...pulls.map((pull) => ({ kind: "pulls" as const, at: report.at, by, text: `${pull.ref}${pull.label ? ` (${pull.label})` : ""}` })),
    ...files.map((made) => ({ kind: "files" as const, at: report.at, by, text: `${made.ref}${place ? ` on ${place}` : ""}${made.label ? ` (${made.label})` : ""}` })),
  ]
}

/** Boundaries the lead keeps repeating, word for word, are its rules for every Fin: those this many earlier briefs hold already. */
const REPEATED = 2

/**
 * What a start tells the notes: the decisions its packet names, and each boundary earlier briefs of this lead said too,
 * which is a rule of the whole work that the next brief may forget. One that names a Fin is about that Fin's work.
 */
export function notesOfStart(
  brief: { boundaries?: readonly string[]; packet?: { decisions?: readonly string[]; rejected?: readonly string[] } },
  earlier: readonly { name: string; boundaries?: readonly string[] }[],
  at: number,
): SharedNote[] {
  const names = earlier.map((each) => each.name.toLowerCase())
  const everyones = (brief.boundaries ?? []).filter((line) => {
    const words = line.toLowerCase()
    return earlier.filter((each) => each.boundaries?.includes(line)).length >= REPEATED && !names.some((name) => words.includes(name))
  })
  return [
    ...everyones.map((text) => ({ kind: "everyone" as const, at, by: "lead", text })),
    ...(brief.packet?.decisions ?? []).map((text) => ({ kind: "decided" as const, at, by: "lead", text })),
    ...(brief.packet?.rejected ?? []).map((text) => ({ kind: "decided" as const, at, by: "lead", text: `Rejected: ${text}` })),
  ]
}

/** A finished Fin's result for the one that waited for it: what it said, and the pull requests, branches and files to read. */
export function resultLine(report: Report): string {
  const made = (report.artifacts ?? []).filter((each) => each.kind !== "test-run").slice(0, REPORT_FILES).map((each) => each.ref)
  const links = made.filter((ref) => !report.summary.includes(ref))
  return `${links.length ? `${links.join(", ")}. ` : ""}${report.summary}`
}
