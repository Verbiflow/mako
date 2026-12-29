import { readFileSync } from "node:fs"
import { join } from "node:path"
import { withFileLockSync } from "../base/file-lock.js"
import { errorMessage } from "../base/error-message.js"
import { hostWarn } from "../base/host-log.js"
import { publishFileSync } from "../base/published-files.js"
import type { Report } from "../contracts/agents.js"
import { SHARED_NOTES_FILE, withSharedNotes, type SharedNote } from "../contracts/shared-notes.js"
import { ThreadIdSchema } from "../contracts/thread-identity.js"

/** The most files one report adds: its evidence, not everything it made. */
const REPORT_FILES = 3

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

  private existing(thread: string): string | undefined {
    try {
      return readFileSync(this.path(thread), "utf8")
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
      throw error
    }
  }

  read(thread: string): string | undefined {
    try {
      return this.existing(thread)
    } catch {
      return undefined
    }
  }

  /** A successful batch includes lines folded into duplicates or dropped by the section limit. */
  add(thread: string, notes: readonly SharedNote[], inferred = false): boolean {
    if (!notes.length) return true
    try {
      const path = this.path(thread)
      withFileLockSync(`${path}.lock`, () => {
        const text = withSharedNotes(this.existing(thread), notes, inferred)
        if (text !== undefined) publishFileSync(path, text, { foreignFolder: true })
      })
      return true
    } catch (error) {
      hostWarn("agents", "a shared note wasn't kept", { thread, error: errorMessage({ error }) })
      return false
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
