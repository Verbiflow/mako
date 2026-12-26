import { createHash } from "node:crypto"
import { z } from "zod"
import type { JsonValue } from "@mako/host/contracts/json"
import { caughtUp, undrawnApproval, unsettledTurn } from "./scorecard-owner-turn.ts"
import type { Peer } from "./scorecard-peer.ts"
import { listedWords } from "./scorecard-rail-open.ts"

/**
 * The scorecard's comparison of one item on two desks (`npm run scorecard:sync`), and the card it makes of them.
 *
 * It sits apart from scripts/scorecard-sync.ts, which runs a device or a driver as it loads, so that a test can
 * replay fixed device answers through it on a fake clock (scripts/test-scorecard-raw.ts). What it needs from a run
 * comes in as `Sampling`: the two devices, the links it cuts and stalls, and the clock.
 */

/** The item kinds a round produces, in order, each in one turn of the owner's Thread. */
export const KINDS = ["text", "thinking", "command", "large-output", "edit", "plan", "image", "question", "approval", "watcher-send"] as const
export type Kind = (typeof KINDS)[number]

/** What a desk says it holds of a conversation: its session's status, and the revision it holds with its epoch. */
export const StatusSchema = z.object({ status: z.string(), revision: z.number().optional(), epoch: z.string().optional() }).loose().nullable()
const PermissionSchema = z.object({ id: z.string(), options: z.array(z.object({ optionId: z.string(), kind: z.string().optional() }).loose()) }).loose()
const MaybePermissionSchema = PermissionSchema.nullable()
const ItemsSchema = z.record(z.string(), z.string())
/** A question the watcher's form draws: its id and each question's options, the first of which the scorecard picks. */
const QuestionSchema = z.object({ id: z.string(), native: z.object({ questions: z.array(z.object({ id: z.string(), options: z.array(z.object({ label: z.string(), value: z.string().optional() }).loose()) }).loose()) }).loose() }).loose()
const MaybeQuestionSchema = QuestionSchema.nullable()
const MediaSchema = z.object({ kind: z.string().optional(), sha256: z.string().optional(), size: z.number().optional(), error: z.string().optional() })
/** Each kind's marker family: what the owner's desk and the watcher's both draw of it. */
export const FAMILY = {
  text: "text", thinking: "thk", command: "out", "large-output": "big", edit: "edit", plan: "plan", image: "img", question: "quest", approval: "ask", "watcher-send": "sent",
} as const satisfies Record<Kind, string>
export const words = (family: string, n: number, count: number) => Array.from({ length: count }, (_, index) => `mk${family}${n}w${index + 1}`)
/** A desk's state of a conversation with each family's sha256, read in one pass (the device's `state`); the rest is kept as said. */
const StateSchema = z.object({ epoch: z.string().nullable(), revision: z.number().nullable(), families: z.record(z.string(), z.string()) }).loose().nullable()
/** The exchanges a desk returns, in order, each by its id and the sha256 of what it holds (the device's `exchanges`). */
const ExchangesSchema = z.object({ epoch: z.string().nullable(), revision: z.number().nullable(), exchanges: z.array(z.object({ id: z.string(), sha256: z.string() })) }).nullable()

/** The fields that say how an item is kept, not what a desk draws of it: a record's entry and the live item differ in them. */
const KEPT_AS = new Set(["id", "anchor", "origin", "timestamp", "requestId"])

/** What a family's items show, as `items` wrote them, one JSON line each, with how each is kept left out. */
function shownWords(text: string): string {
  return text.split("\n").map((line) => JSON.stringify(JSON.parse(line, (key: string, value: JsonValue) => (KEPT_AS.has(key) ? undefined : value)))).join("\n")
}

/** Where two desks' drawings of an item part: the first character they differ at, and a little of each from there. */
function difference(key: string, mine: string | undefined, theirs: string | undefined): string {
  if (mine === undefined || theirs === undefined) return `${key}: ${mine === undefined ? "the owner" : "the watcher"} drew none of it`
  let at = 0
  while (at < mine.length && mine[at] === theirs[at]) at++
  const from = Math.max(0, at - 120)
  return `${key} at ${at} of ${mine.length}/${theirs.length}: owner …${mine.slice(from, at + 300)} | watcher …${theirs.slice(from, at + 300)}`
}

type Drawn = { kind?: string; sha256?: string; size?: number; error?: string }
export type Sample = { kind: Kind; round: number; disturbance: string; markers: string[]; ownerAt: Array<number | undefined>; watcherAt: Array<number | undefined>; complete: boolean | null; diff?: string; sameWords?: boolean; error?: string; outcome?: string; writeMs?: number; openMs?: number; image?: { owner: Drawn; watcher: Drawn }; ownerTurn?: string; later?: Later }

/** A part of what came after a raw sample that couldn't be read, and why. */
type Failed = { error: string }
/** A revision a desk held, and the epoch that numbered it. */
type Held = { revision?: number; epoch?: string }
/**
 * What the scorecard read of an item once its raw sample was made, each part apart: its record, or why it couldn't
 * be read. Nothing here changes the raw sample, its error or what the card counts of it.
 */
export type Later = {
  /** The item's number, as its markers and its progress line have it. */
  item: number
  /** Where the words part, for an item whose raw comparison found other words: what differs in what they draw, past any id. */
  wordsDiff?: string | Failed
  /**
   * Each desk's state, read right after the raw sample in one pass with what it draws, so its fields are of the
   * revision and epoch it says. `matchesRaw` says, for each desk, whether the item's families it draws now are the
   * bytes the raw comparison read: only then does the state describe what was compared. Otherwise it describes a later
   * drawing, never the same moment.
   */
  state?: { owner: z.infer<typeof StateSchema>; watcher: z.infer<typeof StateSchema>; matchesRaw: { owner: boolean; watcher: boolean } } | Failed
  /**
   * The exchanges the two desks return, read right after the raw sample: the ids, by place, where they don't hold the
   * same (another id there, other contents, or one desk has none there), with the revision each was read at.
   */
  exchangesDiffer?: { owner: Held | null; watcher: Held | null; ids: string[] } | Failed
  /**
   * The comparison made again once the watcher holds the revision the owner's desk holds after the raw sample:
   * a turn's last items carry no marker (its closing words, a call's result), so the raw comparison can come before
   * the watcher has them. `lastMs` is how long after the owner's desk the watcher's held that revision; `behind`, that
   * it didn't within 30 s.
   */
  held?: { owner: Held; watcher: Held | null; lastMs?: number; behind?: true; complete?: boolean | null; diff?: string } | Failed
  /**
   * For an item the raw comparison found different: both desks read again every 250 ms for up to 30 s, to tell an item
   * drawn late from one never drawn. `ms` is how long after the raw sample was made they first drew it the same, or
   * `diff` how they still differed at the end; each read says the revision and epoch each desk held as it was read.
   */
  settle?: { ms?: number; diff?: string; reads: Array<{ ms: number; owner: Held | null; watcher: Held | null; same: boolean }> } | Failed
  /**
   * An image item's bytes as each desk loads them, read again once the two drew the item the same (`held` or
   * `settle`): what the raw comparison loaded stays its `image`.
   */
  image?: { owner: Drawn; watcher: Drawn; complete: boolean } | Failed
}
/** The families each desk drew as the raw comparison read them. */
type Drew = { mine?: Record<string, string>; theirs?: Record<string, string> }

/** What a link does while an item is made: nothing, cut the watcher's, stall either's, or drop the owner's for seconds. */
export type Disturbance = "none" | "cut" | "stall" | "owner-stall" | "owner-blip"
/** A link the driver relays a device through, which it can cut, stall, or keep down for a while. */
export type Link = { cut: () => void; freeze: () => void; thaw: () => void; down: () => void; up: () => void }
/** What the comparison asks of a device: its name, the markers its desk drew, the revisions it held, and its ops. */
export type Desk = Pick<Peer, "name" | "seen" | "revisions" | "ask">
/**
 * What one run gives the comparison. Only what reaches outside it is here: the devices and their links, randomness,
 * and time, `Date.now` included, so a replay gives the same answers and the same clock to every implementation.
 */
export interface Sampling<D extends Desk> {
  owner: D
  watcher: D
  conversation: string
  approvals: string
  values: { words: string; "write-while-down": boolean }
  idle: (it: D, id: string) => Promise<string>
  ownerLink: Link
  watcherLink: Link
  directLink: Link | undefined
  progress: (line: string) => void
  now: () => number
  sleep: (ms: number) => Promise<void>
  Date: Pick<DateConstructor, "now">
  randomUUID: () => string
}

/** Each item's comparison, made as `item` is called, into `samples`, in order. */
export function sampler<D extends Desk>(sampling: Sampling<D>) {
  // `Date` is the run's, so a replay's clock is the one its deadlines read too.
  const { owner, watcher, conversation, approvals, values, idle, ownerLink, watcherLink, directLink, progress, now, sleep, Date, randomUUID } = sampling
  const samples: Sample[] = []
  const markersOf = (kind: Kind, n: number): string[] => {
    switch (kind) {
      case "text": return words("text", n, Number(values.words))
      case "watcher-send": return [...words("sent", n, 1), ...words("reply", n, Number(values.words))]
      case "thinking": return words("thk", n, 40)
      case "command": return words("out", n, 2)
      case "large-output": return [`mkbig${n}w1`, `mkbig${n}w1500`]
      case "edit": return words("edit", n, 20)
      case "plan": return words("plan", n, 4)
      case "image": return [`mkimg${n}w1`]
      case "question": return words("quest", n, 3)
      case "approval": return [`mkask${n}w1`, `mkask${n}w2`]
    }
  }
  let n = 0
  /** One item of `kind`: made on the owner, timed on both desks, compared once both settle. */
  const item = async (kind: Kind, round: number, disturbance: "none" | "cut" | "stall" | "owner-stall" | "owner-blip") => {
    n += 1
    const id = kind === "approval" ? approvals : conversation
    const markers = markersOf(kind, n)
    const sample: Sample = { kind, round, disturbance, markers, ownerAt: [], watcherAt: [], complete: null }
    /** What the raw comparison read, for what's read after it to start from without reading again. */
    let drew: Drew | undefined
    try {
      let answeredAt: number | undefined
      // The approval the watcher answered: an owner turn still asking it waits on an answer the watcher's route lost.
      let answered: string | undefined
      const text = `CARD-${kind}-${n} ${kind === "watcher-send" ? `mksent${n}w1 from the watcher` : "please"}`
      // The watcher's write is made while its link is down: the disturbance starts with it rather than after the prompt.
      const during = values["write-while-down"] && disturbance !== "none" && (kind === "approval" || kind === "question" || kind === "watcher-send")
      const disturb = async () => {
        if (disturbance === "cut" && during) {
          watcherLink.down()
          directLink?.down()
          await sleep(8_000)
          watcherLink.up()
          directLink?.up()
        } else if (disturbance === "cut") {
          watcherLink.cut()
          directLink?.cut()
        }
        if (disturbance === "stall") {
          watcherLink.freeze()
          directLink?.freeze()
          await sleep(8_000)
          watcherLink.thaw()
          directLink?.thaw()
        }
        if (disturbance === "owner-stall") {
          ownerLink.freeze()
          directLink?.freeze()
          await sleep(8_000)
          ownerLink.thaw()
          directLink?.thaw()
        }
        if (disturbance === "owner-blip") {
          // The owner's link drops with the watcher's write on its way to it (held in the frozen link, a second after
          // the write), and is back five seconds later: well within the account's quiet threshold, so never said quiet.
          ownerLink.freeze()
          directLink?.freeze()
          await sleep(2_000)
          ownerLink.down()
          directLink?.down()
          await sleep(5_000)
          ownerLink.up()
          directLink?.up()
        }
      }
      let disturbed = disturbance === "none" || during ? Promise.resolve() : sleep(200).then(disturb)
      /** The watcher's write, a second into the disturbance when `during`: whether it went through, and when it was made. */
      const write = async (channel: string, args: JsonValue[]) => {
        if (during) {
          disturbed = disturb()
          await sleep(1_000)
        }
        const at = now()
        sample.outcome = await watcher.ask("call", { channel, args }).then(() => "applied", (error: Error) => error.message.split("\n")[0]!)
        if (sample.outcome !== "applied") sample.error = `the watcher's write: ${sample.outcome}`
        return at
      }
      let sentAt = now()
      if (kind === "watcher-send") sentAt = await write("mako:live-prompt", [id, randomUUID(), text, []])
      else await owner.ask("call", { channel: "mako:live-prompt", args: [id, randomUUID(), text, []] })
      let questionLanded: Promise<number | undefined> | undefined
      if (kind === "question" && values["write-while-down"]) {
        // Asked on the owner; answered from the watcher's question form, as the person would. It goes as the request of its id.
        let question: z.infer<typeof QuestionSchema> | undefined
        for (const deadline = Date.now() + 60_000; !(question = MaybeQuestionSchema.parse(await watcher.ask("question", { conversation: id })) ?? undefined); await sleep(50))
          if (Date.now() > deadline) throw new Error("the watcher never drew the question")
        const asked = question
        const answers = Object.fromEntries(asked.native.questions.map((each) => [each.id, [each.options[0]?.value ?? each.options[0]?.label ?? "yes"]]))
        const answering = write("mako:live-permission", [id, asked.id, { kind: "answers", answers }])
        questionLanded = (async () => {
          for (const deadline = Date.now() + 90_000; Date.now() < deadline; await sleep(50))
            if (await owner.ask("holds", { conversation: id, request: asked.id })) return now()
          return undefined
        })()
        answeredAt = await answering
      }
      if (kind === "approval") {
        // Asked on the owner; answered from the watcher once its desk draws it and its computer is awake, as the person would.
        await disturbed
        for (const deadline = Date.now() + 60_000; !watcher.seen.has(`mkask${n}w1`); await sleep(50)) {
          if (Date.now() <= deadline) continue
          const status = StatusSchema.parse(await owner.ask("status", { conversation: id }))
          sample.ownerTurn = undrawnApproval(owner.seen.has(`mkask${n}w1`), status?.status)
          throw new Error(`the watcher never drew the approval; the owner ${owner.seen.has(`mkask${n}w1`) ? "drew" : "never drew"} it, asking ${JSON.stringify(await owner.ask("approval", { conversation: id }))}, status ${JSON.stringify(status)}`)
        }
        // The command shows in its call as its approval is asked: what's answered is the approval the watcher holds.
        let permission: z.infer<typeof PermissionSchema> | undefined
        for (const deadline = Date.now() + 30_000; !(permission = MaybePermissionSchema.parse(await watcher.ask("approval", { conversation: id })) ?? undefined); await sleep(50))
          if (Date.now() > deadline) throw new Error("the watcher drew the command but never its approval")
        const allow = permission.options.find((option) => option.kind === "allow_once") ?? permission.options[0]!
        answered = permission.id
        answeredAt = await write("mako:live-permission", [id, permission.id, { kind: "choice", optionId: allow.optionId }])
      }
      await disturbed
      await sleep(500)
      // A turn that failed on the owner draws nothing on either desk: say so, rather than leave it to look like a sync gap.
      let ended: string
      try {
        ended = await idle(owner, id)
      } catch (error) {
        const unsettled = await unsettledTurn(async () => MaybePermissionSchema.parse(await owner.ask("approval", { conversation: id }))?.id ?? null, answered)
        sample.ownerTurn = unsettled.ownerTurn
        throw new Error(`${error instanceof Error ? error.message : String(error)}: ${unsettled.why}`)
      }
      if (ended !== "ready") sample.ownerTurn = ended
      // What the watcher still has to catch up, after a disturbance or a slow link.
      for (const deadline = Date.now() + 30_000; Date.now() < deadline && markers.some((marker) => !watcher.seen.has(marker)); await sleep(100));
      await sleep(1_000)
      // A write from the watcher: from its call to the owner's desk drawing what it caused.
      const caused = kind === "approval" ? { from: answeredAt, marker: `mkask${n}w2` } : kind === "watcher-send" ? { from: sentAt, marker: `mksent${n}w1` } : undefined
      const landed = caused?.from !== undefined ? owner.seen.get(caused.marker) : questionLanded && await questionLanded
      const from = caused?.from ?? answeredAt
      if (from !== undefined && landed !== undefined) sample.writeMs = Math.round(landed - from)
      // A long output's rest is read when its row opens: opened on both, its last line is shown once it's read.
      if (kind === "large-output") {
        const opened = now()
        const [mineOpened, theirsOpened] = await Promise.all([owner.ask("expand", { conversation: id, call: `call_big${n}` }), watcher.ask("expand", { conversation: id, call: `call_big${n}` })])
        sample.openMs = Math.round(now() - opened)
        if (!mineOpened && !theirsOpened) sample.openMs = undefined
      }
      sample.ownerAt = markers.map((marker) => owner.seen.get(marker))
      sample.watcherAt = markers.map((marker) => watcher.seen.get(marker))
      const family = `${FAMILY[kind]}${n}`
      const [mine, theirs] = await Promise.all([owner.ask("items", { conversation: id }), watcher.ask("items", { conversation: id })]).then((both) => both.map((each) => ItemsSchema.parse(each)))
      drew = { mine, theirs }
      const families = kind === "watcher-send" ? [`sent${n}`, `reply${n}`] : [family]
      const differs = families.filter((key) => mine?.[key] !== theirs?.[key])
      sample.complete = families.every((key) => mine?.[key] !== undefined) ? differs.length === 0 : null
      if (differs.length) sample.diff = differs.map((key) => difference(key, mine?.[key], theirs?.[key])).join("\n")
      // Whether what differs is only how the items are kept: the same words shown, under other ids on one of the two desks.
      if (differs.length) sample.sameWords = differs.every((key) => mine?.[key] !== undefined && theirs?.[key] !== undefined && shownWords(mine[key]) === shownWords(theirs[key]))
      if (kind === "image") {
        // An image is complete where the watcher's desk loads the same bytes the owner's does, however it's carried.
        const [ownerImage, watcherImage] = await Promise.all([owner.ask("media", { conversation: id, name: `mkimg${n}w1.png` }), watcher.ask("media", { conversation: id, name: `mkimg${n}w1.png` })]).then((both) => both.map((each) => MediaSchema.parse(each)))
        sample.image = { owner: ownerImage!, watcher: watcherImage! }
        sample.complete = Boolean(ownerImage!.sha256) && ownerImage!.sha256 === watcherImage!.sha256
      }
    } catch (error) {
      sample.error = error instanceof Error ? error.message : String(error)
    }
    samples.push(sample)
    const shown = sample.watcherAt.filter((at) => at !== undefined).length
    progress(`${kind} #${n} (${disturbance}): watcher drew ${shown}/${markers.length}, complete ${sample.complete}${sample.ownerTurn ? `, owner turn ${sample.ownerTurn}` : ""}${sample.error ? `, error ${sample.error}` : ""}`)
    // The raw sample is made and said. What's read after it goes only into its `later`.
    sample.later = await later({ owner, watcher, id, kind, n, raw: sample, drew, madeAt: now(), now, sleep })
  }
  return { samples, item }
}

/** How long the watcher is waited for to hold the owner's revision once a raw sample is made. */
const HELD_MS = 30_000
/** How long two desks whose raw comparison differed are read again for, to tell an item drawn late from one never drawn. */
const SETTLE_MS = 30_000

/**
 * What reading an item again after its raw sample needs: the two desks, the conversation, the item, its raw sample and
 * what that read, which it only reads, when that was made, and the clock.
 */
type Look<D extends Desk> = { owner: D; watcher: D; id: string; kind: Kind; n: number; raw: Readonly<Sample>; drew: Drew | undefined; madeAt: number; now: () => number; sleep: (ms: number) => Promise<void> }

/** `work`'s record, or why it failed: one part's failure is said in that part, and the others are still read. */
export async function attempt<T>(work: () => Promise<T>): Promise<T | Failed> {
  try {
    return await work()
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

/** A later part that was read, or nothing for one that failed or wasn't read. */
function read<T extends object>(part: T | Failed | undefined): T | undefined {
  return part === undefined || "error" in part ? undefined : part
}

/** What's read of an item after its raw sample, each part in its own attempt. */
async function later<D extends Desk>(look: Look<D>): Promise<Later> {
  const record: Later = { item: look.n }
  const { drew } = look
  if (look.raw.sameWords === false && drew) record.wordsDiff = await attempt(async () => wordsDiff(familiesOf(look.kind, look.n), drew))
  // Read first of what's after: the nearer the raw read, the likelier the state describes what was compared.
  if (drew) record.state = await attempt(() => stateOf(look, drew))
  record.exchangesDiffer = await attempt(() => exchangesDiffer(look))
  record.held = await attempt(() => heldAgain(look))
  if (look.raw.diff !== undefined) record.settle = await attempt(() => settle(look))
  const converged = read(record.held)?.complete === true || read(record.settle)?.ms !== undefined
  if (look.kind === "image" && converged) record.image = await attempt(() => imageAgain(look))
  return record
}

/** Where two desks' families part once how each item is kept is left out, for each family whose words differ. */
function wordsDiff(families: string[], { mine, theirs }: Drew): string {
  return families.flatMap((key) => {
    if (mine?.[key] === theirs?.[key]) return []
    const [shownMine, shownTheirs] = [mine?.[key], theirs?.[key]].map((text) => (text === undefined ? undefined : shownWords(text)))
    return shownMine === shownTheirs ? [] : [difference(key, shownMine, shownTheirs)]
  }).join("\n")
}

/** Where two desks' exchanges part, place by place. */
async function exchangesDiffer<D extends Desk>({ owner, watcher, id }: Look<D>): Promise<NonNullable<Later["exchangesDiffer"]>> {
  const [mine, theirs] = await Promise.all([owner.ask("exchanges", { conversation: id }), watcher.ask("exchanges", { conversation: id })]).then((both) => both.map((each) => ExchangesSchema.parse(each)))
  const [ours, others] = [mine?.exchanges ?? [], theirs?.exchanges ?? []]
  const ids = new Set<string>()
  for (let place = 0; place < Math.max(ours.length, others.length); place++) {
    const [one, other] = [ours[place], others[place]]
    if (one?.id === other?.id && one?.sha256 === other?.sha256) continue
    if (one) ids.add(one.id)
    if (other) ids.add(other.id)
  }
  const heldBy = (read: z.infer<typeof ExchangesSchema> | undefined) => (read ? { revision: read.revision ?? undefined, epoch: read.epoch ?? undefined } : null)
  return { owner: heldBy(mine), watcher: heldBy(theirs), ids: [...ids] }
}

/** The image an image item draws, as each desk loads its bytes now: complete where the owner's are some and the watcher's the same. */
async function imageAgain<D extends Desk>({ owner, watcher, id, n }: Look<D>): Promise<NonNullable<Later["image"]>> {
  const [mine, theirs] = await Promise.all([owner.ask("media", { conversation: id, name: `mkimg${n}w1.png` }), watcher.ask("media", { conversation: id, name: `mkimg${n}w1.png` })]).then((both) => both.map((each) => MediaSchema.parse(each)))
  return { owner: mine!, watcher: theirs!, complete: Boolean(mine!.sha256) && mine!.sha256 === theirs!.sha256 }
}

/** Each desk's state with what it draws, and whether that is what the raw comparison read of the item's families. */
async function stateOf<D extends Desk>({ owner, watcher, id, kind, n }: Look<D>, { mine, theirs }: Drew): Promise<NonNullable<Later["state"]>> {
  const [ownerState, watcherState] = await Promise.all([owner.ask("state", { conversation: id }), watcher.ask("state", { conversation: id })]).then((both) => both.map((each) => StateSchema.parse(each)))
  const digest = (text: string | undefined) => (text === undefined ? undefined : createHash("sha256").update(text).digest("hex"))
  const matches = (state: z.infer<typeof StateSchema>, read: Record<string, string> | undefined) => state !== null && familiesOf(kind, n).every((key) => state.families[key] === digest(read?.[key]))
  return { owner: ownerState!, watcher: watcherState!, matchesRaw: { owner: matches(ownerState!, mine), watcher: matches(watcherState!, theirs) } }
}

/** The families an item draws, as the raw comparison names them. */
function familiesOf(kind: Kind, n: number): string[] {
  return kind === "watcher-send" ? [`sent${n}`, `reply${n}`] : [`${FAMILY[kind]}${n}`]
}

/** Whether two desks' items draw `families` the same: unknown where the owner draws none of one, and where they part. */
function compared(families: string[], mine: Record<string, string>, theirs: Record<string, string>) {
  const differs = families.filter((key) => mine[key] !== theirs[key])
  const complete = families.every((key) => mine[key] !== undefined) ? differs.length === 0 : null
  return { complete, ...(differs.length > 0 && { diff: differs.map((key) => difference(key, mine[key], theirs[key])).join("\n") }) }
}

/** When `it`'s desk first held `revision` of `conversation`, or a later one, under `epoch`, on the driver's clock. */
function heldAt(it: Desk, conversation: string, revision: number, epoch: string | undefined): number | undefined {
  return it.revisions.get(conversation)?.find((held) => held.epoch === epoch && held.revision >= revision)?.at
}

/**
 * The comparison once the watcher holds the revision the owner's desk holds now, under the same epoch: waited for up
 * to `HELD_MS`, and said as `behind` if it never does.
 */
async function heldAgain<D extends Desk>({ owner, watcher, id, kind, n, now, sleep }: Look<D>): Promise<NonNullable<Later["held"]>> {
  const status = async (it: D) => StatusSchema.parse(await it.ask("status", { conversation: id }))
  const mine = await status(owner)
  const record = { owner: { revision: mine?.revision, epoch: mine?.epoch } }
  // A desk that says no revision gives nothing to wait for.
  if (mine?.revision === undefined) return { ...record, watcher: null }
  const last = mine.revision
  let theirs = await status(watcher)
  const holds = () => theirs?.epoch === mine.epoch && (theirs?.revision ?? -1) >= last
  for (const deadline = now() + HELD_MS; !holds() && now() < deadline; theirs = await status(watcher)) await sleep(50)
  const mineAt = heldAt(owner, id, last, mine.epoch), theirsAt = heldAt(watcher, id, last, mine.epoch)
  const held = { ...record, watcher: theirs ? { revision: theirs.revision, epoch: theirs.epoch } : null, ...(mineAt !== undefined && theirsAt !== undefined && { lastMs: Math.round(theirsAt - mineAt) }) }
  if (!holds()) return { ...held, behind: true }
  const [ownerItems, watcherItems] = await Promise.all([owner.ask("items", { conversation: id }), watcher.ask("items", { conversation: id })]).then((both) => both.map((each) => ItemsSchema.parse(each)))
  return { ...held, ...compared(familiesOf(kind, n), ownerItems!, watcherItems!) }
}

/** Two desks that differed, read again until they draw the item the same or `SETTLE_MS` has passed since the first read. */
async function settle<D extends Desk>({ owner, watcher, id, kind, n, madeAt, now, sleep }: Look<D>): Promise<NonNullable<Later["settle"]>> {
  const reads: Array<{ ms: number; owner: Held | null; watcher: Held | null; same: boolean }> = []
  const heldBy = (status: z.infer<typeof StatusSchema>) => (status ? { revision: status.revision, epoch: status.epoch } : null)
  for (const deadline = now() + SETTLE_MS; ; await sleep(250)) {
    const [mine, theirs] = await Promise.all([owner.ask("items", { conversation: id }), watcher.ask("items", { conversation: id })]).then((both) => both.map((each) => ItemsSchema.parse(each)))
    const [mineHeld, theirsHeld] = await Promise.all([owner.ask("status", { conversation: id }), watcher.ask("status", { conversation: id })]).then((both) => both.map((each) => heldBy(StatusSchema.parse(each))))
    const { diff } = compared(familiesOf(kind, n), mine!, theirs!)
    const ms = Math.round(now() - madeAt)
    reads.push({ ms, owner: mineHeld!, watcher: theirsHeld!, same: diff === undefined })
    if (diff === undefined) return { ms, reads }
    if (now() >= deadline) return { diff, reads }
  }
}

/** The card of what `samples` say, kind by kind, and its table. */
export function scoreCard({ kinds, samples, notOpened, opens, watcher }: { kinds: readonly Kind[]; samples: Sample[]; notOpened: (kind: Kind) => boolean; opens: Record<"main" | "approvals", { listedMs: number; relisted?: true }>; watcher: Pick<Peer, "bound"> }) {
  /* -- the scorecard */
  const pct = (xs: number[], p: number) => (xs.length ? Math.round(xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))]! * 10) / 10 : null)
  const card = kinds.map((kind) => {
    const steady = samples.filter((sample) => sample.kind === kind && sample.disturbance === "none")
    // A long output's last line is read when its row opens on each desk (`openMs`), so only its first line is pushed.
    const lags = steady.flatMap((sample) => sample.markers.flatMap((_, index) => {
      if (kind === "large-output" && index > 0) return []
      const mine = sample.ownerAt[index], theirs = sample.watcherAt[index]
      return mine === undefined || theirs === undefined ? [] : [theirs - mine]
    })).sort((a, b) => a - b)
    const drawn = steady.reduce((sum, sample) => sum + sample.watcherAt.filter((at) => at !== undefined).length, 0)
    const total = steady.reduce((sum, sample) => sum + sample.markers.length, 0)
    const survived = (disturbance: string) => caughtUp(samples.filter((each) => each.kind === kind && each.disturbance === disturbance))
    return {
      kind,
      shown: notOpened(kind) ? `not opened (${drawn}/${total})` : `${drawn}/${total}`,
      complete: steady.every((sample) => sample.complete === true) ? "yes" : steady.some((sample) => sample.complete === false) ? "no" : "unknown",
      p50: pct(lags, 50),
      p90: pct(lags, 90),
      cut: survived("cut"),
      stall: survived("stall"),
      ownerStall: survived("owner-stall"),
      ownerBlip: survived("owner-blip"),
      writeMs: steady.flatMap((sample) => (sample.writeMs === undefined ? [] : [sample.writeMs])),
      openMs: steady.flatMap((sample) => (sample.openMs === undefined ? [] : [sample.openMs])),
      // Each write the watcher made under a disturbance: whether it went through, and how long until the owner drew it.
      writes: samples.filter((sample) => sample.kind === kind && sample.disturbance !== "none" && sample.outcome !== undefined)
        .map(({ disturbance, outcome, writeMs }) => ({ disturbance, outcome, writeMs })),
      errors: steady.flatMap((sample) => (sample.error ? [sample.error] : [])),
    }
  })
  const table = ["| kind | shown | complete | p50 ms | p90 ms | link cut | watcher asleep | owner asleep | owner relinks |", "|---|---|---|---|---|---|---|---|---|",
    ...card.map((row) => `| ${row.kind} | ${row.shown} | ${row.complete} | ${row.p50 ?? "-"} | ${row.p90 ?? "-"} | ${row.cut ?? "-"} | ${row.stall ?? "-"} | ${row.ownerStall ?? "-"} | ${row.ownerBlip ?? "-"} |`),
    "", `listed by the watcher's desk after its owner was asked to create it: ${listedWords("main", opens.main.listedMs, watcher.bound, opens.main.relisted === true)}, ${listedWords("approvals", opens.approvals.listedMs, watcher.bound, opens.approvals.relisted === true)}`].join("\n")
  return { card, table }
}

/**
 * The samples a report keeps: those that failed, differed or carry an image, without their markers' times, and as
 * the raw comparison made them: what came after is in `laterOf`.
 */
export function retained(samples: Sample[]) {
  return samples.map(({ ownerAt: _o, watcherAt: _w, later: _l, ...rest }) => rest).filter((sample) => sample.diff || sample.error || sample.complete === false || sample.image || sample.ownerTurn)
}

/** What came after every sample's raw comparison, the passing ones' too, each named by its item. */
export function laterOf(samples: Sample[]) {
  return samples.map(({ kind, round, disturbance, later }) => ({ kind, round, disturbance, ...later }))
}
