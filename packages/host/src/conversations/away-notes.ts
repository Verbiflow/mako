import { readFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { dirname } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import type { ListedContinue } from "@mako/protocol/continues"
import type { OwnerAnswer, OwnerAsk } from "@mako/protocol/handoff"
import type { ThreadMoveOutcome } from "../contracts/cloud-threads.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"

const AwayFileSchema = z.lazy(() => z.object({
  version: z.literal(1),
  note: z.string(),
  at: z.number(),
  sessions: z.array(z.object({ session: z.string(), generation: z.number().int().nonnegative() })),
}))
type AwayFile = z.infer<typeof AwayFileSchema>

/** How long after a going-away's note settled this Mac, still running, takes it as one that didn't happen (`AwayNotes.lapse`). */
export const GOING_LAPSES_MS = 2 * 60_000

type AwayNotesOptions = {
  /** Where the Sessions of the last note the account took are kept: `<data root>/cloud/away.json`. */
  file: string
  /** Asks the account who owns each Session (`CloudAccount.owner`); undefined while signed out. */
  owner(): ((ask: OwnerAsk) => Promise<OwnerAnswer | "unserved">) | undefined
  deviceId(): Promise<string | undefined>
  /** A continue took the Session: this Mac joins it and runs none of it here (`CloudMoves.joinContinue`). Answers how that went. */
  join(session: string, listed: ListedContinue): Promise<ThreadMoveOutcome>
  /** Sessions let go here: each parked turn of theirs goes on here (`CloudMoves.unpark`). */
  released(): void
  /**
   * The generation this Mac claimed `session` at, while it runs it here; undefined otherwise. A claim newer than the one
   * a Session was held at (a return took it back from the cloud) is this Mac's own word since: the account continued
   * nothing of it this Mac doesn't know of, and an answer from before that claim isn't the account taking it.
   */
  claimed?(session: string): number | undefined
  /** The held Sessions changed: windows hear which conversations wait (`away-held`). */
  changed?(sessions: readonly string[]): void
  now?(): number
}

/** A Session as the owner question carries it, strictly: a note's also says which folder the machine opens it in. */
const asAsked = ({ session, generation }: OwnerAsk["sessions"][number]) => ({ session, generation })

/**
 * The Sessions a going-away's note named that the account took (`QuietAnswer` accepted): the account may continue
 * them while this Mac is quiet, so none of them runs here until the account says whose they are (`owner`). Unlike the
 * owner check's other holds, these never give up by a timer: an offline Mac back from sleep waits, and only the
 * person runs one here anyway (`runHere`). Kept on disk, so a Mac that shut down holds them from its first moment.
 *
 * `departed`: a continue took it; this Mac joins that continue, and holds the Session until the join says where it is
 * (moved, or kept here). A join that couldn't be settled leaves it held, and the next ask joins it again: let go, its
 * parked turns and waiting messages would run here while the cloud runs the Thread. `yours` or `unknown`: it's this
 * Mac's to run, and its parked turns go on here.
 */
export class AwayNotes {
  readonly #options: AwayNotesOptions
  #held: AwayFile | undefined
  #asking: Promise<void> | undefined
  /**
   * A going-away is under way: the account isn't asked until this Mac is back (`back`). Asked before the note goes, or
   * before this Mac is off, the account says the Sessions are this Mac's, as they are until it's quiet; they'd be let
   * go here, its parked turn would run, and an ask ends the quiet the account would continue them in. In memory only:
   * a host that starts is back. `answeredAt` once the note's answer came (or never will): only then does the account's
   * link checked again say this Mac is back, or the time since say the going-away didn't happen.
   */
  #going: { since: number; answeredAt?: number } | undefined
  #writing: Promise<void> = Promise.resolve()
  /** The continue each held Session was listed with (`continued`), joined again when the account has no answer to an ask. */
  readonly #listed = new Map<string, ListedContinue>()
  /** The Sessions whose join is under way: one listed or asked about again meanwhile starts no other. */
  readonly #joins = new Set<string>()
  /** The continue the person ran each Session here in spite of (`runHere`): its list saying it again holds nothing. */
  readonly #passed = new Map<string, string>()
  /** The Sessions held for the last note alone, which said again without one (the account didn't take it) lets it go. */
  #ofNote: { note: string; sessions: ReadonlySet<string> } | undefined

  constructor(options: AwayNotesOptions) {
    this.#options = options
    try {
      const read = AwayFileSchema.safeParse(JSON.parse(readFileSync(options.file, "utf8")))
      this.#held = read.success && read.data.sessions.length ? read.data : undefined
    } catch {
      this.#held = undefined
    }
  }

  /** Since when `session` waits for the account's word; undefined when it doesn't. */
  holds(session: string): number | undefined {
    return this.#held?.sessions.some((each) => each.session === session) ? this.#held.at : undefined
  }

  /** Whether any Session waits for the account's word. */
  any(): boolean {
    return Boolean(this.#held?.sessions.length)
  }

  /** This Mac is going away: nothing asks the account whose the held Sessions are until it's back. */
  going(): void {
    this.#going = { since: this.#now() }
  }

  /** The going-away's note was answered, or won't be (unanswered, a gateway with no notes): the link may say it's back. */
  answered(): void {
    if (this.#going) this.#going.answeredAt ??= this.#now()
  }

  /**
   * This Mac is back, and asking goes on: by a wake, or (`link`) its account's link checked again. A link checked while
   * the note is still out says nothing of being back (the link was up as the Mac began to go), so it's ignored then.
   */
  back(by: "wake" | "link"): void {
    if (by === "link" && this.#going && this.#going.answeredAt === undefined) return
    this.#going = undefined
  }

  /**
   * A going-away that never happened (a quit or shutdown cancelled, a sleep the system aborted): this Mac still runs
   * `GOING_LAPSES_MS` after its note settled (`answered`), which no sleep or shutdown leaves it doing, so it's back. Never
   * while the note is still out: a sleep has no deadline, and its flush and note may take minutes on a slow network, and
   * an ask before the account heard the note would be told the Sessions are this Mac's. The job asking whose the held
   * Sessions are calls it on its round. True when it lapsed.
   */
  lapse(): boolean {
    const answeredAt = this.#going?.answeredAt
    if (answeredAt === undefined || this.#now() - answeredAt < GOING_LAPSES_MS) return false
    hostLog("away", "a going-away didn't happen: this Mac still runs, so it asks whose its held Sessions are again", { afterMs: this.#now() - answeredAt })
    this.#going = undefined
    return true
  }

  #now(): number {
    return (this.#options.now ?? Date.now)()
  }

  /**
   * Sessions the account may have continued however this Mac went away, a crash or a lost battery included: those of
   * Threads it keeps a cloud checkpoint of (`CloudCheckpoints.keptSessions`), which the account continues from while this
   * Mac is quiet to it. Held beside any a note named, from now, until the account says whose they are, as those are.
   * Called as the host starts, before anything of them runs.
   */
  hold(sessions: OwnerAsk["sessions"]): void {
    const held = this.#held
    const known = new Set(held?.sessions.map((each) => each.session))
    const added = sessions.filter((each) => !known.has(each.session) && !this.#claimedSince(each.session, each.generation))
    if (!added.length) return
    this.#held = { version: 1, note: held?.note ?? "", at: held?.at ?? this.#now(), sessions: [...(held?.sessions ?? []), ...added.map(asAsked)] }
    hostLog("away", "Sessions the account may have continued wait for it to say whose they are", { sessions: added.length })
    void this.#save().catch((error: Error) => hostWarn("away", "the Sessions held for the account's word weren't written; they're held in memory", { error: error.message }))
  }

  /**
   * The account's list says a continue took `session`, held here at `generation`: it's held before the join starts, and
   * until the join says where it is, whatever put this Mac away. No note named it when the network just dropped, and one
   * continued on a clone never had a checkpoint; a join that fails would otherwise run what waits here as it ends.
   */
  continued(session: string, generation: number, listed: ListedContinue): void {
    if (this.#passed.get(session) !== listed.op) {
      this.hold([{ session, generation }])
      this.#listed.set(session, listed)
    }
    void this.#join(session, listed)
  }

  /**
   * A going-away's note names these Sessions: they wait for the account's word from now, beside any that wait already.
   * Said as the note goes, with every Session paused for it, and again with those the account took: the others go on
   * here, unless something else holds them too (an earlier note, the account's list).
   */
  async noted(note: string, sessions: OwnerAsk["sessions"]): Promise<void> {
    const named = new Set(sessions.map((each) => each.session))
    const before = this.#held?.sessions ?? []
    const own = this.#ofNote?.note === note ? this.#ofNote.sessions : new Set(sessions.flatMap(({ session }) => (before.some((each) => each.session === session) ? [] : [session])))
    this.#ofNote = { note, sessions: own }
    const waiting = before.filter(({ session }) => !named.has(session) && (!own.has(session) || this.#listed.has(session)))
    const held = [...sessions.map(asAsked), ...waiting]
    this.#held = held.length ? { version: 1, note, at: (this.#options.now ?? Date.now)(), sessions: held } : undefined
    await this.#save()
  }

  /**
   * Asks the account whose each held Session is, once at a time: a continue's are joined, and let go once they are; the
   * rest are let go. Asked again
   * (on the next link, the next owner check, the job) while it can't be answered; nothing is let go meanwhile.
   */
  ask(): Promise<void> {
    if (!this.#held || this.#going) return Promise.resolve()
    this.#asking ??= this.#ask().finally(() => (this.#asking = undefined))
    return this.#asking
  }

  /** The person runs these Threads' Sessions here anyway, whatever the account did meanwhile: the only way past by hand. */
  async runHere(sessions: readonly string[] | "all"): Promise<number> {
    const held = this.#held
    if (!held) return 0
    const going = sessions === "all" ? held.sessions : held.sessions.filter((each) => sessions.includes(each.session))
    if (!going.length) return 0
    for (const { session } of going) {
      const listed = this.#listed.get(session)
      if (listed) this.#passed.set(session, listed.op)
    }
    await this.#release(going.map((each) => each.session))
    hostLog("away", "the person runs Sessions here before the account said whose they are", { sessions: going.length })
    this.#options.released()
    return going.length
  }

  async #ask(): Promise<void> {
    const held = this.#held
    const owner = this.#options.owner()
    if (!held || !owner) return
    const listed = new Map(this.#listed)
    let answer: OwnerAnswer | "unserved"
    try {
      answer = await owner({ sessions: held.sessions })
    } catch (error) {
      hostWarn("away", "the account couldn't say whose the Sessions are yet; they wait", { sessions: held.sessions.length, error: errorMessage({ error }) })
      return
    }
    if (answer === "unserved") {
      // A gateway that can't answer took no note either: nothing of these was continued by it, but for those its list
      // said were.
      await this.#release(held.sessions.flatMap((each) => (this.#listed.has(each.session) ? [] : [each.session])))
      for (const [session, listed] of this.#listed) void this.#join(session, listed)
      this.#options.released()
      return
    }
    const deviceId = (await this.#options.deviceId()) ?? ""
    const at = new Date((this.#options.now ?? Date.now)()).toISOString()
    const here: string[] = []
    for (const word of answer.sessions) {
      // Its list said a continue took it after this was asked: the answer is older, and it's asked about again.
      if (word.answer !== "departed" && this.#listed.get(word.session)?.op !== listed.get(word.session)?.op) continue
      if (word.answer !== "departed" || this.#claimedSince(word.session, word.generation)) here.push(word.session)
      else void this.#join(word.session, { op: word.op, phase: word.phase, from: deviceId, by: deviceId, cloudThread: word.cloudThread, at })
    }
    await this.#release(here)
    hostLog("away", "the account said whose the Sessions held as this Mac went away are", { sessions: answer.sessions.length, joined: answer.sessions.length - here.length, here: here.length })
    this.#options.released()
  }

  /** Joins the continue that took `session`, which stays held until that says where the Session is. */
  async #join(session: string, listed: ListedContinue): Promise<void> {
    if (this.#joins.has(session)) return
    this.#joins.add(session)
    try {
      const outcome = await this.#options.join(session, listed)
      if (outcome.kind === "unsettled") return
      await this.#release([session])
      this.#options.released()
    } catch (error) {
      hostWarn("away", "a Session the cloud took couldn't be let go yet; it waits, and is asked about again", { session, error: errorMessage({ error }) })
    } finally {
      this.#joins.delete(session)
    }
  }

  /** Whether this Mac claimed `session` here at a generation past `generation` (`claimed`). */
  #claimedSince(session: string, generation: number): boolean {
    const claimed = this.#options.claimed?.(session)
    return claimed !== undefined && claimed > generation
  }

  async #release(sessions: readonly string[]): Promise<void> {
    for (const session of sessions) this.#listed.delete(session)
    const held = this.#held
    if (!held) return
    const left = held.sessions.filter((each) => !sessions.includes(each.session))
    this.#held = left.length ? { ...held, sessions: left } : undefined
    await this.#save()
  }

  /** The Sessions held now. */
  held(): string[] {
    return this.#held?.sessions.map((each) => each.session) ?? []
  }

  #save(): Promise<void> {
    this.#options.changed?.(this.held())
    const write = this.#writing.then(async () => {
      await mkdir(dirname(this.#options.file), { recursive: true })
      await writeFileAtomically(this.#options.file, JSON.stringify(this.#held ?? { version: 1, note: "", at: 0, sessions: [] }), { mode: 0o600 })
    })
    this.#writing = write.catch(() => undefined)
    return write
  }
}
