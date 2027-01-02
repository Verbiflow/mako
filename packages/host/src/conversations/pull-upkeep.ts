import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { pullKey, pullRef } from "../contracts/agents.js"
import type { PullOutcome, PullReading } from "../contracts/pull-waits.js"
import { ThreadIdSchema } from "../contracts/thread-identity.js"
import { filesWords, type BasePull, type BaseStanding, type LandedPull, type PullBases, type PullTarget as ReadTarget } from "../git/index.js"
import type { FinPull, ThreadStore } from "../threads/index.js"
import type { PullWait } from "./pull-watch.js"

/** How often the pull requests are looked at: in Git's own files while nothing moved, GitHub never. */
export const PULL_UPKEEP_EVERY_MS = 60_000
/** A base that moves again within this is still moving: what it does to a branch is acted on once, after. */
export const BASE_SETTLES_MS = 3 * 60_000
/** A base that never rests is acted on this long after it first did something to a branch. */
export const BASE_SETTLES_MOST_MS = 15 * 60_000
/** A conflict on a pull request nobody waits on is said again this long after the last one, four times longer each time. */
export const CONFLICT_AGAIN_MS = 4 * 60 * 60_000
/** Clean updates in a row to a pull request nobody has approved: this far apart, twice as far each time. */
export const UPDATE_AGAIN_MS = 15 * 60_000
const AGAIN_MOST_MS = 7 * 24 * 60 * 60_000
/** A Fin at rest that was told of a landing's conflict and hasn't settled it after this long leaves it to its lead. */
export const CONFLICT_UNSETTLED_MS = 2 * 60 * 60_000
/** A reading this young is GitHub's word now, as its cached reads count it. */
const READING_FRESH_MS = 60_000
/** A pull request nothing was read or pushed of for this long is nobody's work any more. */
const FORGOTTEN_MS = 14 * 24 * 60 * 60_000
/** How often that's written while nothing else about it changes. */
const HEARD_EVERY_MS = 24 * 60 * 60_000
/** A note that can't be sent is let go after this. */
const TELL_FOR_MS = 24 * 60 * 60_000

/** How a Fin stands for its pull request: at rest, at work, or why it can't hear of a conflict or push what settles it. */
export type FinStanding = { name: string } & ({ kind: "idle" } | { kind: "working" } | { kind: "cannot"; why: string })

/** What came of an approved landing's base: Mako pushed `head`, its Fin has the conflict, nothing can be said yet, or it goes back with why. */
export type BaseBrought = { do: "pushed"; head: string; base: string } | { do: "told" } | { do: "wait" } | { do: "return"; why: string }

/** Git beside GitHub for pull requests of Fins, and where a checkout of one's repository is. */
export interface PullUpkeepGit {
  bases: Pick<PullBases, "repo" | "tips" | "fetch" | "standing" | "take" | "onlyBaseSince" | "follow" | "hasOut" | "unpushed" | "changesTo">
  /** A checkout of the pull request's repository among the folders the conversations near it edit in; throws when there's none. */
  checkoutOf(pull: LandedPull): Promise<string>
}

interface PullUpkeepDeps {
  observed?(child: string, reading: PullReading): void
  store(): Pick<ThreadStore, "finPulls" | "keepFinPull" | "forgetFinPull"> | undefined
  now(): number
  git?: PullUpkeepGit
  /** One pull request from GitHub, read only before something is pushed or said. */
  read?(target: ReadTarget): Promise<PullReading | null>
  /** What the pull request watch reads for now: someone waits on these, or Mako is landing them. */
  waits(): readonly PullWait[]
  /** The Fin this conversation is, when it runs on this host. */
  finOf(conversation: string): string | undefined
  /** The Thread that started the Fin. */
  leadOf(child: string): string | undefined
  /** Fins whose latest report names the pull request. */
  namedBy(pull: string): string[]
  /** Undefined for a Fin that isn't one of this host's any more. */
  fin(child: string): Promise<FinStanding | undefined>
  conversationOf(child: string): string | undefined
  /** The folder the Fin works in. */
  folder(child: string): string | undefined
  /** Sends Mako's note once by `request`, across restarts; throws when it can't go now. */
  tellFin(child: string, request: string, text: string): Promise<void>
  /** The same to the Thread that started it; false when there's nobody on this host to tell. */
  tellLead(child: string, request: string, text: string): Promise<boolean>
  watching?(on: boolean): void
}

/** What a base did to a branch and when it was first seen, until it's acted on. */
interface Pending { tip: string; since: number; moved: number }

/**
 * Keeps Fins' open pull requests current with their bases. A base that merges cleanly is taken in by Mako, with a merge
 * commit and a plain push, once the pull request can't merge without it: GitHub says the repository asks for it, or
 * it's landing (`bring`). A real conflict goes to the Fin whose branch it is, once, when it's at rest, with the files
 * and what changed them on the base; the Thread that started it hears only when that Fin can't.
 *
 * A pull request is a Fin's when the Fin opened or pushed it with Mako's tools, or its branch is the one the Fin's
 * checkout has out. Nothing polls GitHub for this: it goes by what the pull request watch reads anyway and by the refs
 * other work fetches, and reads once more only before it pushes or says something.
 */
export class PullUpkeep {
  private readonly deps: PullUpkeepDeps
  private rows: Map<string, FinPull> | undefined
  private readonly readings = new Map<string, { reading: PullReading; at: number }>()
  /** How each branch stood against its base, at the commits it was read at: neither moved, neither is read again. */
  private readonly stood = new Map<string, BaseStanding>()
  private readonly pending = new Map<string, Pending>()
  /** When each pull request's branches were last fetched because GitHub said something Git here didn't. */
  private readonly fetchedAt = new Map<string, number>()
  /** Repositories whose base a merge just moved, as `repository@base`: fetched once at the next look. */
  private readonly moved = new Set<string>()
  /** The merges of Mako's a Fin's checkout was moved on to, or couldn't be. */
  private readonly tried = new Set<string>()
  /** One step at a time for each pull request, the watch's, a landing's and the tick's alike. */
  private readonly turns = new Map<string, Promise<void>>()
  private ticking: Promise<void> | undefined

  constructor(deps: PullUpkeepDeps) {
    this.deps = deps
  }

  /** Takes up what the last host kept; the job that looks at them runs only while there are any. */
  refresh(): void {
    this.rows = undefined
    this.deps.watching?.(this.deps.git !== undefined && this.all().size > 0)
  }

  /** A pull request a conversation opened or pushed to with Mako's tools. */
  async opened(conversation: string, pull: { url: string; state: string; head: string; base: string; draft: boolean }, root: string): Promise<void> {
    const ref = pullRef(pull.url)
    const child = this.deps.finOf(conversation)
    if (!child || !ref?.repository || pull.state !== "open") return
    const repo = await this.deps.git?.bases.repo(root, ref.repository)
    if (repo) this.keep(this.made(pullKey(ref), child, repo, { branch: pull.head, base: pull.base, draft: pull.draft }))
  }

  /** A reading the watch made: what GitHub says of one kept here, or a Fin's own that isn't kept yet. */
  async saw(reading: PullReading): Promise<void> {
    const ref = pullRef(reading.url)
    if (!ref?.repository || !this.deps.git) return
    const key = pullKey(ref)
    const row = this.all().get(key)
    if (row) this.deps.observed?.(row.child, reading)
    if (reading.state === "merged" && reading.base) this.moved.add(`${ref.repository}@${reading.base}`)
    if (reading.state !== "open" || reading.cross) return this.forget(key)
    this.readings.set(key, { reading, at: this.deps.now() })
    if (!row) {
      const waiting = this.deps.waits().filter((wait) => wait.pullKey === key || wait.pullKey === `#${ref.number}`).map((wait) => wait.child)
      for (const child of new Set([...this.deps.namedBy(key), ...waiting])) if (await this.adopt(key, child, reading)) return
      return
    }
    const next = this.made(key, row.child, row.repo, { branch: reading.branch ?? row.branch, base: reading.base ?? row.base, draft: reading.draft === true })
    if (next.branch !== row.branch || next.base !== row.base || next.draft !== row.draft || next.heardAt - row.heardAt > HEARD_EVERY_MS) this.keep(next)
  }

  tick(): Promise<void> {
    this.ticking ??= this.run().finally(() => {
      this.ticking = undefined
    })
    return this.ticking
  }

  private async run(): Promise<void> {
    this.rows = undefined
    const moved = new Set(this.moved)
    this.moved.clear()
    for (const row of this.all().values()) if (moved.delete(`${pullRef(row.pull)!.repository}@${row.base}`)) await this.deps.git!.bases.fetch(this.pull(row))
    for (const key of this.all().keys()) {
      await this.turn(key, () => this.step(key)).catch((error: Error) => {
        hostWarn("agents", "a Fin's pull request couldn't be kept current; the next look takes it up", { pull: key, error: errorMessage({ error }) })
      })
    }
  }

  private async step(key: string): Promise<void> {
    const row = this.all().get(key)
    if (!row) return
    const fin = await this.deps.fin(row.child)
    const now = this.deps.now()
    if (!fin || now - row.heardAt > FORGOTTEN_MS) return this.forget(key)
    if (row.told && !row.told.sent) return this.tell(row, fin)
    if (row.taken && !row.taken.followed && !row.taken.said && fin.kind !== "working") await this.follow(row)
    const read = this.readings.get(key)
    const last = read?.reading
    if (row.draft || last?.mergeQueue?.queued) return
    let standing = await this.standing(row)
    // GitHub knows of a push or a base that nothing has fetched here: once for each reading that says so.
    if (read && read.at > (this.fetchedAt.get(key) ?? 0) && outrun(read.reading, standing)) {
      this.fetchedAt.set(key, this.deps.now())
      if (await this.deps.git!.bases.fetch(this.pull(row))) standing = await this.standing(row)
    }
    if (!standing) return
    if (standing.kind !== "conflicts") this.settled(row)
    const wanted = standing.kind === "conflicts" ? !row.told?.open : standing.kind === "clean" && this.behind(last, standing.head)
    if (!wanted) return void this.pending.delete(key)
    const pending = this.pending.get(key) ?? { tip: standing.tip, since: now, moved: now }
    if (pending.tip !== standing.tip) Object.assign(pending, { tip: standing.tip, moved: now })
    this.pending.set(key, pending)
    if (now - pending.moved < BASE_SETTLES_MS && now - pending.since < BASE_SETTLES_MOST_MS) return
    if (fin.kind === "working" || now < this.nextAt(row, standing.kind)) return
    // Only now is anything asked of the network, and once for each time something is said or pushed.
    const fresh = await this.confirmed(row, standing.head)
    if (!fresh) return
    if (fresh.kind === "conflicts") {
      await this.say(this.all().get(key)!, fresh, fin)
      this.pending.delete(key)
    } else if (fresh.kind === "clean" && this.behind(this.readings.get(key)?.reading, fresh.head) && !(await this.deps.git!.bases.unpushed(this.pull(row)))) {
      await this.push(row, fresh.head, fin)
      this.pending.delete(key)
    }
  }

  /** Whether a pull request GitHub would merge but for its base's latest: nothing else is asked of it, and it's green. */
  private behind(reading: PullReading | undefined, head: string): boolean {
    if (!reading?.merge || reading.head !== head || reading.mergeQueue?.queued) return false
    if (reading.reviews.some((review) => review.state === "changes")) return false
    // GitHub starts no checks on one it says conflicts, so there is nothing to have passed: Git here merged it cleanly.
    return reading.merge === "conflicts" || (reading.checks.length > 0 && reading.checks.every((check) => check.state === "passed"))
  }

  private nextAt(row: FinPull, kind: BaseStanding["kind"]): number {
    if (kind === "conflicts") {
      if (!row.told || this.awaited(row.pull)) return 0
      return row.told.at + Math.min(CONFLICT_AGAIN_MS * 4 ** (row.told.times - 1), AGAIN_MOST_MS)
    }
    return row.taken ? row.taken.at + Math.min(UPDATE_AGAIN_MS * 2 ** (row.taken.times - 1), AGAIN_MOST_MS) : 0
  }

  private awaited(key: string): boolean {
    return this.deps.waits().some((wait) => wait.pullKey === key)
  }

  /** The pull request as GitHub and `origin` have it now, still open, ready and at `head`; else nothing is done with it this time. */
  private async confirmed(row: FinPull, head: string): Promise<BaseStanding | undefined> {
    const ref = pullRef(row.pull)!
    const known = this.readings.get(row.pull)
    if (!known || this.deps.now() - known.at > READING_FRESH_MS) {
      const reading = await this.deps.read?.({ repository: ref.repository, number: ref.number, cwd: row.repo }).catch(() => null)
      if (!reading) return undefined
      await this.saw(reading)
    }
    const now = this.all().get(row.pull)
    if (!now || now.draft || now.base !== row.base || now.branch !== row.branch) return undefined
    if (!(await this.deps.git!.bases.fetch(this.pull(now)))) return undefined
    const standing = await this.standing(now)
    return standing?.head === head && this.readings.get(row.pull)?.reading.head === head ? standing : undefined
  }

  /**
   * An approved landing that can't merge until its base is in: taken in now when it merges cleanly, whatever its Fin is
   * at. A conflict is its Fin's, and the landing waits for what the Fin makes of it. `dropped`: the merge queue took it
   * out for a conflict, which may be with one ahead that hasn't reached the base yet, so nothing is merged in for it.
   */
  async bring(child: string, pull: LandedPull, head: string, reading: PullReading, dropped: boolean): Promise<BaseBrought> {
    if (!this.deps.git) return { do: "return", why: "its base has to be merged in first" }
    const key = pullKey(pull)
    return this.turn(key, async (): Promise<BaseBrought> => {
      const row = this.all().get(key) ?? await this.adopt(key, child, reading)
      if (!row) return { do: "return", why: reading.merge === "conflicts" ? `it conflicts with ${reading.base ?? "its base"}` : `it needs ${reading.base ?? "its base"}'s latest, and its branch isn't one a Fin here works on` }
      const { bases } = this.deps.git!
      if (!(await bases.fetch(this.pull(row)))) return { do: "wait" }
      const standing = await this.standing(row)
      if (!standing || standing.head !== head || standing.kind === "current" || (dropped && standing.kind === "clean")) return { do: "wait" }
      const fin = await this.deps.fin(row.child)
      if (standing.kind === "clean") {
        try {
          const pushed = await this.push(row, head, fin)
          if (pushed) return { do: "pushed", head: pushed, base: row.base }
        } catch (error) {
          return { do: "return", why: `it needs ${row.base}'s latest, and Mako couldn't push that to ${row.branch}: ${errorMessage({ error })}` }
        }
        return { do: "wait" }
      }
      return (await this.toFin(row, standing, fin)) ?? { do: "told" }
    })
  }

  /** The conflict told to its Fin, or to be as soon as it's at rest; else why the Thread that started it must hear. */
  private async toFin(row: FinPull, standing: BaseStanding & { kind: "conflicts" }, fin: FinStanding | undefined): Promise<{ do: "return"; why: string } | undefined> {
    if (fin?.kind === "idle" || fin?.kind === "working") {
      if (!row.told?.open && fin.kind === "idle") await this.say(row, standing, fin)
      if (fin.kind === "working" || row.told?.to !== "fin" || !row.told.open || this.deps.now() - row.told.at < CONFLICT_UNSETTLED_MS) return undefined
    }
    const words = await this.words(row, standing)
    // Handed back is told: the look that finds the same conflict next says nothing more.
    this.patch(row, { told: this.telling(row, standing, "lead", "", true) })
    return { do: "return", why: `it ${words}, and ${fin?.kind === "cannot" ? fin.why : fin ? "its Fin, told of it, hasn't settled it" : "its Fin is gone"}` }
  }

  /** Whether a landing is to leave the pull request alone: its Fin was told of a conflict at this head and hasn't settled it. */
  held(pull: string, head: string): boolean {
    const told = this.all().get(pull)?.told
    return told?.open === true && told.to === "fin" && told.head === head
  }

  /** Whether `to` is `from` with only clean merges of its base since, so what was approved is still all it changes. */
  async onlyBaseSince(child: string, pull: LandedPull, from: string, to: string, reading: PullReading): Promise<boolean> {
    if (!this.deps.git || !reading.base || !reading.branch || reading.cross) return false
    const key = pullKey(pull)
    const repo = this.all().get(key)?.repo ?? (await this.adopt(key, child, reading))?.repo ?? await this.repoNear(pull)
    return repo !== undefined && this.deps.git.bases.onlyBaseSince({ repository: pull.repository, repo, branch: reading.branch, base: reading.base }, from, to)
  }

  /**
   * What a wait is told when what ended it is a conflict: its own Fin hears the files with it, and the Thread that
   * started that Fin isn't woken while the Fin has it. Every other outcome, and every other waiter, hears `note` as it is.
   */
  async outcome(wait: PullWait, outcome: PullOutcome, note: string): Promise<string | undefined> {
    const row = this.all().get(wait.pullKey) ?? [...this.all().values()].find((each) => each.child === wait.child && each.pull.endsWith(wait.pullKey))
    if (!row || !this.deps.git || !conflictOnly(outcome) || (wait.child !== row.child && wait.child !== this.deps.leadOf(row.child))) return note
    return this.turn(row.pull, async () => {
      const fin = await this.deps.fin(row.child)
      // The wait stays, so each reading comes back here: what its Fin has at this head needs no second look.
      if (wait.child !== row.child && fin && fin.kind !== "cannot" && this.held(row.pull, this.readings.get(row.pull)?.reading.head ?? "")) return undefined
      if (!(await this.deps.git!.bases.fetch(this.pull(row)))) return note
      const standing = await this.standing(row)
      if (!standing) return note
      if (standing.kind !== "conflicts") return row.told ? `${note} ${row.branch} merges cleanly with ${row.base} now, at ${standing.head}.` : note
      const current = this.all().get(row.pull) ?? row
      if (wait.child === row.child) {
        // The same wait can be met again before its note is handed on; it's one telling.
        if (!current.told?.open) this.patch(row, { told: this.telling(current, standing, "fin", "", true) })
        // What to do goes first: a turn wait keeps only the start of a long note.
        return `${note} ${resolveWords(row)} It ${await this.words(row, standing)}.`
      }
      const back = await this.toFin(current, standing, fin)
      return back ? `${note} It couldn't go to the Fin: ${back.why}.` : undefined
    }).catch(() => note)
  }

  /** What Mako pushed to a Fin's branches that it hasn't heard, taken by the turn that starts. */
  news(conversation: string): string[] {
    const child = this.deps.finOf(conversation)
    if (!child) return []
    return [...this.all().values()].flatMap((row) => {
      if (row.child !== child || !row.taken || row.taken.said) return []
      this.patch(row, { taken: { ...row.taken, said: true } })
      const { head, followed } = row.taken
      return [`Mako merged ${row.base} into ${row.branch} (${row.pull}, now ${head.slice(0, 10)}). ${followed ? "This checkout has it." : `Take it in before you push: git pull --no-rebase origin ${row.branch}.`}`]
    })
  }

  private async push(row: FinPull, head: string, fin: FinStanding | undefined): Promise<string | undefined> {
    const taken = await this.deps.git!.bases.take(this.pull(row), head)
    if (taken.kind !== "pushed") return undefined
    const times = row.taken?.head === head ? row.taken.times + 1 : 1
    const next = this.patch(row, { taken: { head: taken.head, at: this.deps.now(), times }, heardAt: this.deps.now() })
    if (fin?.kind !== "working") await this.follow(next)
    return taken.head
  }

  /** Tried once for each merge: a checkout it can't be put in is its Fin's to update, as its next turn says (`news`). */
  private async follow(row: FinPull): Promise<void> {
    const folder = this.deps.folder(row.child)
    if (!row.taken || this.tried.has(row.taken.head)) return
    this.tried.add(row.taken.head)
    if (!folder || !(await this.deps.git!.bases.follow(this.pull(row), folder, row.taken.head))) return
    const now = this.all().get(row.pull)
    if (now?.taken?.head === row.taken.head) this.patch(now, { taken: { ...now.taken, followed: true } })
  }

  /** The branch merges cleanly again: the next conflict is a new one. */
  private settled(row: FinPull): void {
    if (row.told?.open) this.patch(row, { told: { ...row.told, open: undefined } })
  }

  private telling(row: FinPull, standing: BaseStanding, to: "fin" | "lead", text: string, sent?: true): NonNullable<FinPull["told"]> {
    return { head: standing.head, at: this.deps.now(), times: (row.told?.times ?? 0) + 1, to, request: `pull-conflict:${row.pull}:${standing.head}:${to}`, text, open: true, ...(sent && { sent }) }
  }

  private async say(row: FinPull, standing: BaseStanding & { kind: "conflicts" }, fin: FinStanding): Promise<void> {
    const words = await this.words(row, standing)
    const text = fin.kind === "cannot"
      ? `Mako: fin:${fin.name}'s ${row.pull} ${words}. Mako tells its Fin of a conflict, but ${fin.why}. Settle it here or give it to another Fin.`
      : `Mako: your ${row.pull} ${words}. ${resolveWords(row)}`
    await this.tell(this.patch(row, { told: this.telling(row, standing, fin.kind === "cannot" ? "lead" : "fin", text.slice(0, 4_000)) }), fin)
  }

  /** Sends what's kept to be said. A Fin that can't take it any more leaves it to the Thread that started it. */
  private async tell(row: FinPull, fin: FinStanding): Promise<void> {
    const told = row.told!
    try {
      if (told.to === "fin") await this.deps.tellFin(row.child, told.request, told.text)
      else if (!(await this.deps.tellLead(row.child, told.request, told.text))) hostLog("agents", "a conflict had nobody here to go to", { pull: row.pull })
    } catch (error) {
      const now = this.deps.now()
      hostLog("agents", "a conflict hasn't been told yet", { pull: row.pull, to: told.to, why: errorMessage({ error }) })
      if (told.to === "fin" && fin.kind === "cannot") {
        const text = `Mako: fin:${fin.name} couldn't take this, because ${fin.why}. Settle it here or give it to another Fin. ${told.text.replace(/^Mako: your /, "")}`
        return this.tell(this.patch(row, { told: { ...told, to: "lead", request: `pull-conflict:${row.pull}:${told.head}:lead`, text: text.slice(0, 4_000) } }), fin)
      }
      if (now - told.at < TELL_FOR_MS) return
    }
    this.patch(row, { told: { ...told, sent: true } })
    hostLog("agents", "told a conflict", { pull: row.pull, to: told.to, head: told.head })
  }

  /** "conflicts with main in a.ts. Changed there by #12 Add a flag (abc1234)" */
  private async words(row: FinPull, standing: BaseStanding & { kind: "conflicts" }): Promise<string> {
    const changes = await this.deps.git!.bases.changesTo(this.pull(row), standing, standing.files)
    return `conflicts with ${row.base} in ${filesWords(standing.files)}${changes.length ? `, changed there by ${changes.join("; ")}` : ""}`
  }

  private async standing(row: FinPull): Promise<BaseStanding | undefined> {
    const { bases } = this.deps.git!
    const tips = await bases.tips(this.pull(row))
    const known = this.stood.get(row.pull)
    if (known && known.head === tips.head && known.tip === tips.tip) return known
    const standing = tips.head && tips.tip ? await bases.standing(this.pull(row)) : undefined
    if (standing) this.stood.set(row.pull, standing)
    else this.stood.delete(row.pull)
    return standing
  }

  private pull(row: FinPull): BasePull {
    return { repository: pullRef(row.pull)!.repository!, repo: row.repo, branch: row.branch, base: row.base }
  }

  /** Keeps a pull request as this Fin's when its checkout has the branch out; a person's, or another Fin's, never is. */
  private async adopt(key: string, child: string, reading: PullReading): Promise<FinPull | undefined> {
    const ref = pullRef(key)
    const conversation = this.deps.conversationOf(child)
    const { branch, base } = reading
    if (!ref?.repository || !conversation || !branch || !base || branch === base || reading.cross || reading.state !== "open" || !(await this.deps.fin(child))) return undefined
    try {
      const root = await this.deps.git!.checkoutOf({ repository: ref.repository, number: ref.number, lander: conversation, near: [conversation] })
      const repo = await this.deps.git!.bases.repo(root, ref.repository)
      if (!repo || !(await this.deps.git!.bases.hasOut(repo, branch, root))) return undefined
      const row = this.made(key, child, repo, { branch, base, draft: reading.draft === true })
      this.keep(row)
      return row
    } catch {
      return undefined
    }
  }

  private async repoNear(pull: LandedPull): Promise<string | undefined> {
    const root = await this.deps.git!.checkoutOf(pull).catch(() => undefined)
    return root && this.deps.git!.bases.repo(root, pull.repository)
  }

  private made(key: string, child: string, repo: string, { branch, base, draft }: { branch: string; base: string; draft: boolean }): FinPull {
    const { taken, told } = this.all().get(key) ?? {}
    return { pull: key, child: ThreadIdSchema.parse(child), repo, branch, base, ...(draft && { draft: true as const }), heardAt: this.deps.now(), ...(taken && { taken }), ...(told && { told }) }
  }

  private all(): Map<string, FinPull> {
    this.rows ??= new Map((this.deps.store()?.finPulls() ?? []).map((row) => [row.pull, row]))
    return this.rows
  }

  private keep(row: FinPull): void {
    this.deps.store()?.keepFinPull(row)
    this.all().set(row.pull, row)
    this.deps.watching?.(true)
  }

  /** Changes part of one as it's kept now: a reading may have moved the rest while this step was at Git. */
  private patch(row: FinPull, fields: Partial<Pick<FinPull, "taken" | "told" | "heardAt">>): FinPull {
    const next = { ...(this.all().get(row.pull) ?? row), ...fields }
    this.keep(next)
    return next
  }

  private forget(key: string): void {
    this.readings.delete(key)
    this.stood.delete(key)
    this.pending.delete(key)
    this.fetchedAt.delete(key)
    if (!this.all().delete(key)) return
    this.deps.store()?.forgetFinPull(key)
    this.deps.watching?.(this.all().size > 0)
  }

  private async turn<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = this.turns.get(key) ?? Promise.resolve()
    const mine = before.then(work)
    const done = mine.then(() => undefined, () => undefined)
    this.turns.set(key, done)
    try {
      return await mine
    } finally {
      if (this.turns.get(key) === done) this.turns.delete(key)
    }
  }
}

function resolveWords(row: Pick<FinPull, "base">): string {
  return `Merge it in with worktree_update {"base": ${JSON.stringify(row.base)}}, keep what both sides meant, check what you touched, push with pull_request_open, and report the new head.`
}

/** Whether a reading of GitHub knows something of the branch or its base that Git here doesn't. */
function outrun(reading: PullReading, standing: BaseStanding | undefined): boolean {
  if (!standing) return true
  return (reading.head !== undefined && reading.head !== standing.head) || (reading.merge !== undefined && standing.kind === "current") || (reading.merge === "conflicts" && standing.kind === "clean")
}

/** Whether nothing but a conflict with the base ended a wait. */
function conflictOnly(outcome: PullOutcome): boolean {
  if (outcome.kind === "dequeued") return outcome.reason === "merge_conflict"
  return outcome.kind === "blocked" && outcome.reasons.length > 0 && outcome.reasons.every((reason) => reason.startsWith("it conflicts with "))
}
