import { createHash } from "node:crypto"
import { readdir, readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { logsRoot } from "../base/host-log.js"
import { readToolRefusals, tallyToolRefusals, type RefusalTallies } from "../base/tool-refusals.js"

/**
 * `mako diagnostics corrections` and `friction`: how often the person corrected an agent, and, with the refused tool
 * calls (`mako diagnostics refusals`), whether the week holds enough agent friction to look at. The Agent friction
 * default's free gate (`automation-defaults.ts`): read only, from this device's journals and logs, no model.
 *
 * A correction is the person's message that reverses what an agent just did: a steer sent within the first minutes of
 * the turn it joined, or a message after a turn that starts "no", "don't", "I said", "again" or "wrong".
 */

/** A steer this soon into the turn it joins is the person stopping a wrong start. */
export const STEER_WITHIN_MS = 3 * 60_000
/** Below both of these in the window, the week's friction isn't worth a model's look. */
export const FRICTION_REFUSALS = 5
export const FRICTION_CORRECTIONS = 3
const CORRECTION_WORDS = /^\s*(?:no\b|nope\b|don'?t\b|do not\b|i said\b|again\b|wrong\b|that'?s (?:wrong|not)\b|not what i)/i

export interface Correction {
  conversation: string
  at: number
  how: "steer" | "words"
  /** The message's first words, at most 80 characters. */
  words: string
}

export interface CorrectionsReading {
  since: string
  until: string
  count: number
  /** Conversations by how many corrections each had, most first. */
  /** `folder`: where the Thread works (its session's folder), which a fix for its project is proposed for. */
  threads: Array<{ conversation: string; count: number; folder?: string; ref?: string }>
  corrections: Correction[]
}

export interface FrictionReading {
  key: string
  since: string
  until: string
  refused: number
  corrections: number
  /** Whether it's past either threshold: the gate's exit 0. */
  enough: boolean
  refusals: RefusalTallies["tallies"]
  threads: CorrectionsReading["threads"]
  examples: Correction[]
}

const RequestRow = z.lazy(() => z.object({ value: z.string() }))
const SessionFolder = z.lazy(() => z.looseObject({ session: z.looseObject({ cwd: z.string().optional() }) }))
const RequestSchema = z.lazy(() => z.looseObject({
  id: z.string(),
  text: z.string().default(""),
  actor: z.looseObject({ kind: z.string() }).optional(),
  createdAt: z.number().optional(),
  dispatchedAt: z.number().optional(),
  joinedInto: z.string().optional(),
  admissionOrder: z.number().optional(),
  digest: z.unknown().optional(),
  notification: z.literal(true).optional(),
}))
type StoredRequest = z.infer<typeof RequestSchema>

/** The person's corrections in one journal's requests, oldest first. */
export function correctionsIn(conversation: string, requests: readonly StoredRequest[], since: number, until: number): Correction[] {
  // By when each was admitted, then by admission order: a Thread's first message, sent with its start, has no admission
  // order, so ordered by that or its time, whichever it had, a correction (order 2) went before it and read as the first.
  const ordered = [...requests].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || (a.admissionOrder ?? 0) - (b.admissionOrder ?? 0))
  const byId = new Map(ordered.map((request) => [request.id, request]))
  const found: Correction[] = []
  ordered.forEach((request, index) => {
    const at = request.createdAt
    if (at === undefined || at < since || at > until) return
    // Only the person's own words: not Mako's notes, a Fin's report or an Apex's message.
    if ((request.actor && request.actor.kind !== "person") || request.notification || request.digest !== undefined) return
    const words = request.text.trim().replace(/\s+/g, " ").slice(0, 80)
    const joined = request.joinedInto ? byId.get(request.joinedInto) : undefined
    const started = joined?.dispatchedAt ?? joined?.createdAt
    if (joined && started !== undefined && at - started <= STEER_WITHIN_MS) {
      found.push({ conversation, at, how: "steer", words })
      return
    }
    if (index > 0 && CORRECTION_WORDS.test(request.text)) found.push({ conversation, at, how: "words", words })
  })
  return found
}

const RunsFile = z.lazy(() => z.looseObject({
  projects: z.record(z.string(), z.looseObject({ automations: z.record(z.string(), z.looseObject({ runs: z.array(z.looseObject({ thread: z.looseObject({ conversation: z.string() }).optional() })).default([]) })).default({}) })).default({}),
}))

/**
 * The conversations automations' runs work in (`automations/state.json`), which aren't the person's: a run's own refused
 * call or wording is no friction of theirs, and counted, it would make the week's key new with every run, so the run
 * after one that found something would look again at nothing new.
 */
export async function automationRunThreads(dataRoot: string): Promise<ReadonlySet<string>> {
  const text = await readFile(join(dataRoot, "automations", "state.json"), "utf8").catch(() => undefined)
  if (text === undefined) return new Set()
  let parsed: z.infer<typeof RunsFile> | undefined
  try {
    parsed = RunsFile.safeParse(JSON.parse(text)).data
  } catch {
    return new Set()
  }
  return new Set(Object.values(parsed?.projects ?? {}).flatMap((project) => Object.values(project.automations).flatMap((entry) => entry.runs.flatMap((run) => (run.thread ? [run.thread.conversation] : [])))))
}

/** `runs`: the automations' run conversations, when the caller has read them already. */
export async function readCorrections(dataRoot: string, since: number, until: number, runs?: ReadonlySet<string>): Promise<CorrectionsReading> {
  const folder = join(dataRoot, "conversations")
  const corrections: Correction[] = []
  const skipped = runs ?? await automationRunThreads(dataRoot)
  const folders = new Map<string, string>()
  const listed = await readdir(folder).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error })
  const names = listed.filter((name) => /^[0-9a-f-]{36}\.sqlite$/.test(name) && !skipped.has(name.slice(0, -7)))
  // Asked all at once: a device keeps thousands of journals, and only the week's are opened.
  const written = await Promise.all(names.map((name) => stat(join(folder, name)).then((info) => info.mtimeMs, () => undefined)))
  for (const [index, name] of names.entries()) {
    const path = join(folder, name)
    const at = written[index]
    if (at === undefined || at < since) continue
    let db: DatabaseSync
    try {
      db = new DatabaseSync(path, { readOnly: true })
    } catch {
      continue
    }
    try {
      const requests = db.prepare("SELECT value FROM requests").all().flatMap((row) => {
        const value = RequestRow.safeParse(row).data?.value
        if (value === undefined) return []
        try {
          const parsed = RequestSchema.safeParse(JSON.parse(value))
          return parsed.success ? [parsed.data] : []
        } catch {
          return []
        }
      })
      const found = correctionsIn(name.slice(0, -7), requests, since, until)
      corrections.push(...found)
      if (found.length) {
        const metadata = RequestRow.safeParse(db.prepare("SELECT value FROM metadata WHERE id=1").get()).data?.value
        let cwd: string | undefined
        try {
          cwd = metadata === undefined ? undefined : SessionFolder.safeParse(JSON.parse(metadata)).data?.session.cwd
        } catch {
          cwd = undefined
        }
        if (cwd) folders.set(name.slice(0, -7), cwd)
      }
    } catch {
      // A journal from before requests were kept holds none to count.
    } finally {
      db.close()
    }
  }
  const counts = new Map<string, number>()
  for (const each of corrections) counts.set(each.conversation, (counts.get(each.conversation) ?? 0) + 1)
  const threads = [...counts].map(([conversation, count]) => {
    const at = folders.get(conversation)
    return { conversation, count, ...(at && { folder: at }) }
  }).sort((a, b) => b.count - a.count)
  return { since: new Date(since).toISOString(), until: new Date(until).toISOString(), count: corrections.length, threads, corrections: corrections.sort((a, b) => a.at - b.at) }
}

/** The week's refusals and corrections, and whether they're past either threshold. */
export async function readFriction(dataRoot: string, since: number, until: number): Promise<FrictionReading> {
  const runs = await automationRunThreads(dataRoot)
  const tallies = tallyToolRefusals((await readToolRefusals(logsRoot(dataRoot), since)).filter((line) => line.conversation === undefined || !runs.has(line.conversation)), since, until)
  const corrections = await readCorrections(dataRoot, since, until, runs)
  const enough = tallies.refused >= FRICTION_REFUSALS || corrections.count >= FRICTION_CORRECTIONS
  const key = createHash("sha256").update(`${tallies.refused}\n${corrections.corrections.map((each) => `${each.conversation}:${each.at}`).join("\n")}`).digest("hex").slice(0, 16)
  return {
    key: `friction:${key}`,
    since: corrections.since,
    until: corrections.until,
    refused: tallies.refused,
    corrections: corrections.count,
    enough,
    refusals: tallies.tallies.slice(0, 20),
    threads: corrections.threads.slice(0, 20),
    examples: corrections.corrections.slice(-20),
  }
}
