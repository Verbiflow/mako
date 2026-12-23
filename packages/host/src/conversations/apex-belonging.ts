import { readFileSync } from "node:fs"
import { sameFolder } from "../base/real-folders.js"
import { z } from "zod"
import { hostLog, hostWarn } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import { apexWorkedAt, type ApexBelongs, type ApexElsewhere, type ApexFiled, type ApexUnfiled } from "../contracts/apex-belonging.js"
import { lastWorked } from "../contracts/session-choice.js"
import { leadSession } from "../contracts/thread-names.js"
import type { ReportedSession } from "@mako/protocol/thread-listing"
import { APEX_WORD } from "../contracts/agents.js"
import type { RouteAnswer, RouteAsk } from "../contracts/routing.js"
import { ThreadIdSchema } from "../contracts/thread-identity.js"
import type { ThreadParent } from "../contracts/agents.js"
import type { ThreadStore } from "../threads/index.js"

/** One of this host's Threads as its list says it: what a Thread's offer and an Apex's Overview read. */
export interface BelongingThread {
  thread: string
  /** Its name as every device shows it (`threadName`). */
  title: string
  harness: string
  folder?: string
  /** When the person last worked in it (`apexWorkedAt` for an Apex, `lastWorked` for any other), ms. */
  workedAt: number
  /** Its conversation here, when Mako runs it. */
  conversation?: string
  /** The harness's file a terminal or another app writes, for a session Mako hasn't opened. */
  capture?: string
  /** It leads Fins, or is a deliberate Apex. */
  apex?: true
}

/** An Apex the router may name: deliberate ones and those that lead Fins, on this host. */
interface BelongingApex {
  thread: string
  name: string
  conversation?: string
  /** The titles of its latest Fins: a Thread that names one points at that work, as one naming the Apex points at it. */
  fins?: readonly string[]
}

interface ApexBelongingDeps {
  store(): ThreadStore | undefined
  /** This host's Threads of their own and its Apexes, as its list says them, top-level only. */
  threads(): readonly BelongingThread[]
  /** The Apexes the router may name here (`routableApexes`). */
  apexes(): readonly BelongingApex[]
  /** The router (`ApexRouter.route`); undefined where there's no utility model. */
  route?(ask: RouteAsk, options: { minWords: number; led: true }): Promise<RouteAnswer>
  /** A Thread Mako runs here goes under an Apex as a Thread the person moved in (`origin: attached`). */
  attach(apex: string, thread: string, title: string): Promise<ApexFiled>
  /** A session a terminal runs goes under an Apex as a linked run (`AgentRuns.adopt`, `origin: linked`). */
  link(apex: string, capture: string, title: string): Promise<ApexFiled>
  /** The Apex's roster reads again, and it hears, once, after its turn, what the person filed under it. */
  changed(apex: string, told?: string): void
  /** A Thread came under an Apex or left one (`Apexes.placed`). */
  placed?(thread: string): void
  path: string
  now?(): number
}

/** What a Thread's offer remembers: what the router said of it, and what the person did. */
const VerdictSchema = z.lazy(() => z.object({
  /** The words the router read: asked again only once they change. */
  task: z.string().max(400),
  level: z.enum(["clear", "likely", "unsure", "none"]),
  to: z.string().max(200).optional(),
  why: z.string().max(200),
  at: z.number(),
  /** The person said it isn't the Apex's. */
  dismissed: z.literal(true).optional(),
  /** The person filed it, and under which Apex. */
  filed: z.string().max(200).optional(),
}))
type Verdict = z.infer<typeof VerdictSchema>

const FileSchema = z.lazy(() => z.object({ version: z.literal(1), threads: z.record(z.string(), z.unknown()).catch({}) }))

/** The most Threads an Apex's Overview has judged at once: each is one utility-model call, kept. */
const JUDGED_PER_LOOK = 6
/** How recent a Thread's work is to count as an Apex's latest: the account's sync window. */
const ELSEWHERE_MS = 7 * 24 * 60 * 60_000
/** The verdicts kept, newest. */
const KEPT = 400
/** A Thread's name is dense: it says enough to place in fewer words than a draft. */
const TITLE_MIN_WORDS = 3

/**
 * Which Apex a Thread of its own belongs to, by the router's judgement of its name (`contracts/apex-belonging.ts`),
 * and the person's one action on it: file it there, take it back out, or say it isn't. Each Thread is judged once
 * for its words, and kept in `<dataRoot>/routing/belongs.json`, so an offer costs one utility-model call, ever.
 * Only `clear` is offered: a doubt shows nothing.
 */
export class ApexBelonging {
  readonly #deps: ApexBelongingDeps
  #verdicts: Record<string, Verdict> = {}
  #loaded = false
  #writing: Promise<void> = Promise.resolve()
  readonly #asking = new Map<string, Promise<Verdict | undefined>>()

  constructor(deps: ApexBelongingDeps) {
    this.#deps = deps
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  #load(): void {
    if (this.#loaded) return
    this.#loaded = true
    let text: string
    try {
      text = readFileSync(this.#deps.path, "utf8")
    } catch {
      return
    }
    let parsed: z.infer<typeof FileSchema> | undefined
    try {
      parsed = FileSchema.safeParse(JSON.parse(text)).data
    } catch {
      parsed = undefined
    }
    if (!parsed) return hostWarn("apexes", "the Apexes Threads belong to couldn't be read; judging afresh", { path: this.#deps.path })
    for (const [thread, each] of Object.entries(parsed.threads)) {
      const verdict = VerdictSchema.safeParse(each).data
      if (verdict) this.#verdicts[thread] = verdict
    }
  }

  #save(): void {
    const kept = Object.entries(this.#verdicts).sort((left, right) => right[1].at - left[1].at).slice(0, KEPT)
    this.#verdicts = Object.fromEntries(kept)
    const text = `${JSON.stringify({ version: 1, threads: this.#verdicts })}\n`
    this.#writing = this.#writing.then(() => publishFile(this.#deps.path, text, { mode: 0o600, dirMode: 0o700 })).catch((error: Error) => {
      hostWarn("apexes", "the Apexes Threads belong to couldn't be written", { error: error.message })
    })
  }

  /** Resolves once every change so far is on disk. */
  flushed(): Promise<void> {
    return this.#writing
  }

  /** A Thread of its own, here and top-level, that isn't an Apex: what may be offered to one. */
  #own(thread: string): BelongingThread | undefined {
    const id = ThreadIdSchema.safeParse(thread).data
    return id ? this.#ownRow(this.#deps.threads().find((each) => each.thread === id)) : undefined
  }

  /** The same of a row the caller already read from the list: a look over every Thread reads the list once, not once a Thread. */
  #ownRow(row: BelongingThread | undefined): BelongingThread | undefined {
    const store = this.#deps.store()
    const id = row && ThreadIdSchema.safeParse(row.thread).data
    if (!store || !id || row.apex || store.edges().of(id)) return undefined
    return row
  }

  /** The router's word on a Thread, asked once for its words; a doubt from no model or a slow one isn't kept. */
  async #judge(own: BelongingThread): Promise<Verdict | undefined> {
    this.#load()
    const task = own.title.slice(0, 400)
    const kept = this.#verdicts[own.thread]
    if (kept && (kept.task === task || kept.dismissed || kept.filed)) return kept
    const route = this.#deps.route
    if (!route || task.split(/\s+/).filter(Boolean).length < TITLE_MIN_WORDS) return undefined
    const asking = this.#asking.get(own.thread)
    if (asking) return asking
    const asked = (async () => {
      const answer = await route({ text: task, ...(own.folder && { folder: own.folder }), sourceKey: `belongs:${own.folder ?? ""}` }, { minWords: TITLE_MIN_WORDS, led: true })
      // `unsure` is also what no model, a slow one or a malformed answer reads as: asked again later, never kept.
      if (answer.level === "unsure") return undefined
      const verdict: Verdict = { task, level: answer.level, why: answer.why.slice(0, 200), at: this.#now(), ...("to" in answer && { to: answer.to }) }
      this.#verdicts[own.thread] = verdict
      this.#save()
      hostLog("apexes", "a Thread was judged", { thread: own.thread, level: verdict.level, ...(verdict.to && { to: verdict.to }) })
      return verdict
    })().finally(() => this.#asking.delete(own.thread))
    this.#asking.set(own.thread, asked)
    return asked
  }

  /** The Apex a Thread of its own clearly belongs to, or null: nothing while it's dismissed, filed or in doubt. */
  async belongs(thread: string): Promise<ApexBelongs | null> {
    const own = this.#own(thread)
    if (!own) return null
    const verdict = await this.#judge(own)
    const apex = verdict && this.#offered(own, verdict)
    return apex ? { apex: apex.thread, name: apex.name, why: verdict.why } : null
  }

  /**
   * The Apex a clear verdict offers, never one the Thread's title only points at ("Look at <Apex>", a chip, a Fin's
   * name): a reference says nothing of where it belongs. Read at each ask, so an older build's kept verdict obeys it.
   */
  #offered(own: BelongingThread, verdict: Verdict, apexes?: readonly BelongingApex[]): BelongingApex | undefined {
    if (verdict.level !== "clear" || !verdict.to || verdict.dismissed || verdict.filed) return undefined
    const apex = (apexes ?? this.#deps.apexes()).find((each) => each.thread === verdict.to)
    if (!apex || apex.thread === own.thread) return undefined
    return pointsAt(own.title, [apex.name, ...(apex.fins ?? [])]) ? undefined : apex
  }

  /**
   * Threads of their own the router places under this Apex that the person worked in since they last worked the Apex,
   * newest first. Judges at most a few unjudged ones a look, newest first, so an Overview opened costs a few calls once.
   */
  async elsewhere(apexThread: string): Promise<ApexElsewhere[]> {
    this.#load()
    const threads = this.#deps.threads()
    const apex = threads.find((each) => each.thread === apexThread && each.apex)
    // Read once a look: each is a pass over every Thread or every Apex.
    const apexes = apex ? this.#deps.apexes() : []
    if (!apex || !apexes.some((each) => each.thread === apexThread)) return []
    const now = this.#now()
    const newer = threads
      .filter((each) => !each.apex && each.workedAt > apex.workedAt && now - each.workedAt < ELSEWHERE_MS && (!apex.folder || !each.folder || sameFolder(each.folder, apex.folder)))
      .sort((left, right) => right.workedAt - left.workedAt)
    let judged = 0
    const found: ApexElsewhere[] = []
    for (const each of newer) {
      if (!this.#ownRow(each)) continue
      const kept = this.#verdicts[each.thread]
      const fresh = kept && kept.task === each.title.slice(0, 400)
      if (!fresh && judged >= JUDGED_PER_LOOK) continue
      if (!fresh) judged += 1
      const verdict = await this.#judge(each)
      if (!verdict || verdict.to !== apexThread || !this.#offered(each, verdict, apexes)) continue
      found.push({ thread: each.thread, title: each.title, harness: each.harness, workedAt: each.workedAt, ...(each.conversation && { conversation: each.conversation }), ...(each.capture && { capture: each.capture }) })
    }
    return found
  }

  /** The person files a Thread of its own under an Apex: one of its Fins from now, history and all. */
  async file(thread: string, apexThread: string): Promise<ApexFiled> {
    const own = this.#own(thread)
    if (!own) return { refused: "not-own", why: "That Thread is part of another already, or isn't on this device." }
    const apex = this.#deps.apexes().find((each) => each.thread === apexThread)
    if (!apex) return { refused: "not-apex", why: `That ${APEX_WORD} isn't on this device.` }
    if (!apex.conversation) return { refused: "not-open", why: `${apex.name} has no conversation here to lead it.` }
    const filed = own.conversation
      ? await this.#deps.attach(apex.thread, own.thread, own.title)
      : own.capture
        ? await this.#deps.link(apex.thread, own.capture, own.title)
        : { refused: "not-open", why: "That Thread has no session on this device." }
    if ("refused" in filed) {
      hostLog("apexes", "filing refused", { thread: own.thread, apex: apex.thread, refused: filed.refused })
      return filed
    }
    this.#load()
    this.#verdicts[own.thread] = { ...(this.#verdicts[own.thread] ?? { task: own.title.slice(0, 400), level: "clear", why: "The person filed it here.", at: this.#now() }), filed: apex.thread, at: this.#now() }
    this.#save()
    this.#deps.placed?.(own.thread)
    this.#deps.changed(apex.thread, `The person filed “${own.title}” (fin:${filed.fin}) under you, with its history. Read it with agents_read and fold it into your plan; reply to the person only if something needs them.`)
    hostLog("apexes", "a Thread was filed", { thread: own.thread, apex: apex.thread, how: own.conversation ? "attached" : "linked" })
    return filed
  }

  /** Undo: a Thread the person filed goes back to being a Thread of its own, its reports kept. */
  unfile(thread: string): ApexUnfiled {
    const store = this.#deps.store()
    const id = ThreadIdSchema.safeParse(thread).data
    if (!store || !id) return { refused: "unavailable", why: "This device has no Thread store." }
    const edge = store.edges().of(id)
    if (!edge || !filedByPerson(edge)) return { refused: "not-filed", why: "Only a Thread you filed under another goes back." }
    if (!store.releaseEdge(id)) return { refused: "failed", why: "Mako couldn't take it back out." }
    this.#load()
    const kept = this.#verdicts[id]
    if (kept) {
      // Taken back out: not offered there again.
      const next: Verdict = { ...kept, dismissed: true, at: this.#now() }
      delete next.filed
      this.#verdicts[id] = next
      this.#save()
    }
    this.#deps.placed?.(id)
    this.#deps.changed(edge.parent)
    hostLog("apexes", "a filed Thread went back", { thread: id, apex: edge.parent })
    return { unfiled: true, thread: id }
  }

  /** The person says a Thread isn't the Apex's: its offer goes, here and on every device that asks. */
  dismiss(thread: string): void {
    const own = this.#own(thread)
    if (!own) return
    this.#load()
    const kept = this.#verdicts[own.thread]
    this.#verdicts[own.thread] = { ...(kept ?? { task: own.title.slice(0, 400), level: "none", why: "The person said it isn't an Apex's." }), dismissed: true, at: this.#now() }
    this.#save()
  }
}

/**
 * This host's Threads as its list says them (`SessionPublisher.named`), one each: its name, its lead Session's agent,
 * its project, when the person last worked in it, and what opens it here. An Apex (a row with Fins or a profile) by
 * `apexWorkedAt`, so a Fin's report waking it never counts.
 */
export function belongingThreadsOf(rows: readonly ReportedSession[], now = Date.now()): BelongingThread[] {
  const byThread = new Map<string, ReportedSession[]>()
  for (const row of rows) byThread.set(row.thread, [...(byThread.get(row.thread) ?? []), row])
  return [...byThread].flatMap(([thread, sessions]) => {
    const lead = leadSession(sessions.map((row) => ({ row, order: row.order, createdAt: Date.parse(row.createdAt) })))?.row
    if (!lead) return []
    const apex = sessions.some((row) => row.fins || row.apex)
    const worked = (row: ReportedSession) => lastWorked({ createdAt: Date.parse(row.createdAt), ...(row.promptedAt && { promptedAt: Date.parse(row.promptedAt) }), ...(row.capture && { harnessWroteAt: Date.parse(row.activityAt) }) })
    const prompted = Math.max(...sessions.map(worked))
    const listed = sessions.flatMap((row) => row.fins ?? [])
    const fins = listed.map((fin) => ({ startedAt: Date.parse(fin.startedAt) }))
    // A Fin at work: it's being worked now, so nothing elsewhere is newer. Its own turn may be a Fin's report waking it.
    const busy = listed.some((fin) => fin.state.kind === "working" || fin.state.kind === "starting" || fin.state.kind === "blocked")
    const conversation = sessions.find((row) => !row.capture)?.conversation
    const capture = sessions.find((row) => row.capture)?.capture?.path
    const folder = lead.project?.folder ?? lead.folder
    return [{
      thread,
      title: lead.threadTitle ?? lead.title ?? lead.harness,
      harness: lead.harness,
      workedAt: apex ? (busy ? now : (apexWorkedAt(prompted, fins) ?? prompted)) : prompted,
      ...(folder && { folder }),
      ...(conversation && { conversation }),
      ...(capture && { capture }),
      ...(apex && { apex: true as const }),
    }]
  })
}

/**
 * `belongingThreadsOf`, kept while the host's list is the same list: every Thread opened asks where it belongs, and
 * each ask read the whole list again (5 ms at 3,000 Threads, before naming every row). A Thread worked in, renamed or
 * moved makes a new list, so nothing kept is older than the list it was read from.
 */
export class KeptBelongingThreads {
  #from: readonly ReportedSession[] | undefined
  #threads: BelongingThread[] = []

  /** `list`: the host's listed rows as they stand, by identity; `rows`: those rows named, read only once they moved. */
  of(list: readonly ReportedSession[], rows: () => readonly ReportedSession[]): BelongingThread[] {
    if (this.#from !== list) {
      this.#threads = belongingThreadsOf(rows())
      this.#from = list
    }
    return this.#threads
  }
}

/** Words as a name is compared: lower case, letters and digits, one space between words. */
function nameWords(text: string): string[] {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean)
}

/** The fewest words of a name a title must keep to name it. */
const CUT_NAME_WORDS = 2

/** Whether a title names one of these whole, or ends cut short ("…") in a name's first words. One word is too common. */
export function pointsAt(title: string, names: readonly string[]): boolean {
  const words = nameWords(title)
  const line = ` ${words.join(" ")} `
  const cut = /(…|\.\.\.)\s*$/.test(title)
  return names.some((name) => {
    const named = nameWords(name)
    if (named.length < CUT_NAME_WORDS) return false
    if (line.includes(` ${named.join(" ")} `)) return true
    if (!cut) return false
    // Its last words against the name's first, the last perhaps cut mid-word.
    for (let kept = Math.min(named.length, words.length); kept >= CUT_NAME_WORDS; kept -= 1) {
      const tail = words.slice(-kept)
      if (tail.every((word, at) => (at === kept - 1 ? named[at]!.startsWith(word) : word === named[at]))) return true
    }
    return false
  })
}

/** An edge the person made by filing a Thread (`ApexBelonging.file`): one moved in, or a run linked, by them. */
export function filedByPerson(edge: Pick<ThreadParent, "origin" | "startedBy">): boolean {
  return (edge.origin === "attached" || edge.origin === "linked") && edge.startedBy.kind === "person"
}
