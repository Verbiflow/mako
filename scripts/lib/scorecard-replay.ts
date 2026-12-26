import { createHash } from "node:crypto"
import { z } from "zod"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"
import { FAMILY, KINDS, words, type Desk, type Disturbance, type Kind, type Link, type retained, type sampler, type Sample, type scoreCard } from "./scorecard-compare.ts"

/**
 * Fixed device answers replayed through the scorecard's item comparison (scripts/lib/scorecard-compare.ts), on one fake
 * clock, with no device, host, model or timer.
 *
 * Each fixture is one item. Its desks draw its markers a set time after its prompt is asked, and answer `items`,
 * `expand`, `media`, `approval`, `question` and `holds` as the fixture says, or refuse the op it names. The replay gives back everything the
 * comparison made, as JSON: each sample before the report filters it, the progress lines, what it asked of each desk
 * and did to each link, the card, its table and the samples a report keeps. Two implementations given the same
 * fixtures can then be compared byte for byte (scripts/test-scorecard-raw.ts).
 *
 * Once an item's raw sample is made (its progress line said), its desks answer what's read after it: each holds
 * revision 10 × the item's number, the watcher after `held.lag` looks or under another epoch, and the watcher draws
 * what the owner does after `converges` reads of its items. Until then they answer exactly as they did when the golden
 * was recorded, so the raw part stays the same bytes.
 */

type Side = "owner" | "watcher"
/** A desk's items, each family's text. */
const FamiliesSchema = z.record(z.string(), z.string())
type Answer = JsonValue | "refuse"

/** One item's answers. Times are milliseconds after its prompt was asked, on the fake clock. */
export interface Fixture {
  kind: Kind
  disturbance?: Disturbance
  round?: number
  /** When a desk drew each marker, by its place in the item's markers; undefined, never. */
  seen?: Partial<Record<Side, (index: number) => number | undefined>>
  /** What each desk's `items` answers, given the item's number. Both draw the same by default. */
  items?: (n: number) => Partial<Record<Side, Answer>>
  /** How many paged outputs each desk's `expand` opened. */
  expand?: Partial<Record<Side, Answer>>
  media?: Partial<Record<Side, Answer>>
  /** What the watcher's `approval` answers, in turn; the last again once they're used up. */
  approval?: Answer[]
  /** What the watcher's `question` answers, in turn, as `approval` does. */
  question?: Answer[]
  /** Whether the owner's desk holds the question's answer, each time it's asked, as `approval` does. */
  holds?: Answer[]
  /** The item is made as `--write-while-down` makes it: the watcher writes while its link is down. */
  writeWhileDown?: boolean
  /** The owner's turn as `idle` says it ended, or `refuse` for one that never settles. */
  idle?: string
  /** A desk that refuses one op, or one call of `call`, while this item is made. */
  refuse?: { side: Side; op: string; channel?: string }
  /** How many looks after the raw sample the watcher takes to hold the owner's revision, and the epoch it holds. */
  held?: { lag?: number; epoch?: string }
  /** After how many reads of its items, once the raw sample is made, the watcher draws what the owner does. */
  converges?: number
  /** An op a desk refuses only once the raw sample is made: what's read after it fails, and nothing before it. */
  refuseLater?: { side?: Side; op: string }
  /** The watcher's state, read after the raw sample, is of a later drawing: the owner's. */
  stateAhead?: true
  /** The exchanges each desk returns after the raw sample, each id and sha256; one of the same on both by default. */
  exchanges?: Partial<Record<Side, Array<{ id: string; sha256: string }>>>
}

/** What the comparison under test is: the functions scorecard-compare.ts exports, or another implementation of them. */
export interface Comparison {
  sampler: typeof sampler
  scoreCard: typeof scoreCard
  retained: typeof retained
}

type Asked = { item: number; side: Side; op: string; args: JsonObject; at: number; times: number }

/** What a replay made: the raw comparison's part, and what came after each item's raw sample was made. */
export interface Replayed {
  raw: {
    samples: Sample[]
    progress: string[]
    /** Each item's asks and link changes, in order, with the fake clock's time; the same ask again at once counts in `times`. */
    asks: Asked[]
    links: Array<{ item: number; link: string; did: string; at: number }>
    card: unknown
    table: string
    retained: unknown[]
  }
  /**
   * The asks made after each raw sample, the samples as the comparison left them, what came after included, and the
   * owner's desk, which answers no op of its own past the item's (it has no `held`).
   */
  later: { asks: Asked[]; samples: Sample[]; owner: Desk }
}

const CONVERSATION = "conversation-main"
const APPROVALS = "conversation-approvals"
/** How many words a text item's markers are, as `--words` sets it: a few keep the fixtures readable. */
const WORDS = "3"

/** A family's items as a desk's `items` writes them: one JSON line per item, each with how it's kept. */
export function itemLines(texts: string[], id = "a"): string {
  return texts.map((text, index) => JSON.stringify({ id: `${id}${index}`, text })).join("\n")
}

/** The families an item of `kind` numbered `n` draws, each with its markers, as both desks draw them by default. */
function drawnBoth(kind: Kind, n: number, markers: string[]) {
  if (kind === "watcher-send") return { [`sent${n}`]: itemLines([markers[0]!]), [`reply${n}`]: itemLines([markers.slice(1).join(" ")]) }
  return { [`${FAMILY[kind]}${n}`]: itemLines([markers.join(" ")]) }
}

/** The markers each kind's item draws, as the comparison names them, for the fake desks to draw. */
function markersOf(kind: Kind, n: number): string[] {
  const count = Number(WORDS)
  switch (kind) {
    case "text": return words("text", n, count)
    case "watcher-send": return [...words("sent", n, 1), ...words("reply", n, count)]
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

/** Where the fake clock starts each item, its number times this past the first: further apart than an item takes. */
const ITEM_MS = 10_000_000

/**
 * Replays `fixtures` through `comparison`, each fixture one item, in order. Each item starts at its own place on the
 * clock, so what came after one item's raw sample can't move the next one's times.
 */
export async function replay(comparison: Comparison, fixtures: readonly Fixture[]): Promise<Replayed> {
  const START = 1_750_000_000_000
  let clock = START
  const now = () => clock
  // Time passes only as the comparison waits: a sleep is the clock moving on, at once.
  const sleep = async (ms: number) => void (clock += ms)
  let ids = 0
  const progress: string[] = []
  const raw: Asked[] = []
  const laterAsks: Asked[] = []
  const links: Replayed["raw"]["links"] = []
  /** Whether the item's raw sample is made: it is once its progress line is said. */
  let made = false
  const asked = (side: Side, op: string, args: JsonObject) => {
    const asks = made ? laterAsks : raw
    const last = asks.at(-1)
    if (last && last.item === current && last.side === side && last.op === op && JSON.stringify(last.args) === JSON.stringify(args)) last.times += 1
    else asks.push({ item: current, side, op, args, at: clock, times: 1 })
  }
  let current = 0
  let fixture: Fixture = fixtures[0]!
  let approvalsAsked = 0
  let questionsAsked = 0
  let holdsAsked = 0
  let looks = 0
  let reads = 0
  const seen = { owner: new Map<string, number>(), watcher: new Map<string, number>() }
  const revisions = { owner: new Map<string, Array<{ revision: number; epoch?: string; at: number }>>(), watcher: new Map<string, Array<{ revision: number; epoch?: string; at: number }>>() }
  const revision = (n: number) => 10 * n
  const epochOf = (side: Side) => (side === "watcher" && fixture.held?.epoch) || "epoch-1"
  const draw = (n: number, from: "prompt" | "answer") => {
    const markers = markersOf(fixture.kind, n)
    // The approval's second marker is the command it let run, drawn once the watcher answers it.
    const caused = (index: number) => fixture.kind === "approval" && index === 1
    for (const side of ["owner", "watcher"] as const)
      markers.forEach((marker, index) => {
        if (caused(index) !== (from === "answer")) return
        const after = (fixture.seen?.[side] ?? ((at: number) => 5 + 10 * at + (side === "watcher" ? 40 : 0)))(index)
        if (after !== undefined && !seen[side].has(marker)) seen[side].set(marker, clock + after)
      })
    // Each desk holds the turn's revision once it's drawn, the watcher 40 ms after the owner.
    if (from === "prompt")
      for (const side of ["owner", "watcher"] as const) {
        const id = fixture.kind === "approval" ? APPROVALS : CONVERSATION
        revisions[side].set(id, [...revisions[side].get(id) ?? [], { revision: revision(n), epoch: epochOf(side), at: clock + (side === "owner" ? 30 : 70) }])
      }
  }
  const desk = (side: Side): Desk => ({
    name: side,
    seen: seen[side],
    revisions: revisions[side],
    ask: async (op, args = {}): Promise<JsonValue> => {
      asked(side, op, args)
      const refusedLater = fixture.refuseLater
      if (made && refusedLater && (refusedLater.side ?? side) === side && refusedLater.op === op) throw new Error(`${side} ${op}: the stand-in refuses it once the raw sample is made`)
      const refused = fixture.refuse
      if (refused && refused.side === side && refused.op === op && (refused.channel === undefined || refused.channel === args.channel)) throw new Error(`${side} ${op}: the stand-in refuses it`)
      const answer = (value: Answer | undefined, otherwise: JsonValue): JsonValue => {
        if (value === "refuse") throw new Error(`${side} ${op}: the stand-in refuses it`)
        return value ?? otherwise
      }
      /** What `of`'s desk draws of the item's families, as the fixture says or the same on both. */
      const drawn = (of: Side) => answer(fixture.items?.(current)[of], drawnBoth(fixture.kind, current, markersOf(fixture.kind, current)))
      switch (op) {
        case "call":
          if (args.channel === "mako:live-prompt") draw(current, "prompt")
          if (args.channel === "mako:live-permission") draw(current, "answer")
          return null
        case "items":
          // Once the raw sample is made, the watcher draws what the owner does after `converges` reads.
          if (made && side === "watcher" && fixture.converges !== undefined && reads++ >= fixture.converges) return drawn("owner")
          return drawn(side)
        case "state": {
          const families = FamiliesSchema.parse(drawn(fixture.stateAhead && side === "watcher" ? "owner" : side))
          const digests = Object.entries(families).map(([key, text]) => [key, createHash("sha256").update(text).digest("hex")])
          return { epoch: epochOf(side), revision: revision(current), families: Object.fromEntries(digests), history: null, base: null, pendingPrompts: 0, requests: [], session: { status: "ready", harness: "codex" }, fromPreview: false }
        }
        case "expand": return answer(fixture.expand?.[side], 1)
        case "media": return answer(fixture.media?.[side], { kind: "inline", sha256: "same", size: 10 })
        case "approval": {
          const said = fixture.approval ?? [{ id: "permission", options: [{ optionId: "deny", kind: "reject_once" }, { optionId: "allow", kind: "allow_once" }] }]
          return answer(said[Math.min(approvalsAsked++, said.length - 1)], null)
        }
        case "question": {
          const said = fixture.question ?? [QUESTION]
          return answer(said[Math.min(questionsAsked++, said.length - 1)], null)
        }
        case "holds": {
          const said = fixture.holds ?? [true]
          return answer(said[Math.min(holdsAsked++, said.length - 1)], false)
        }
        case "exchanges": return { epoch: epochOf(side), revision: revision(current), exchanges: fixture.exchanges?.[side] ?? [{ id: "request-1", sha256: "same" }] }
        case "status":
          if (!made) return { status: "ready" }
          if (side === "owner") return { status: "ready", revision: revision(current), epoch: epochOf("owner") }
          return { status: "ready", revision: looks++ < (fixture.held?.lag ?? 0) ? revision(current) - 1 : revision(current), epoch: epochOf("watcher") }
        default: throw new Error(`${side} ${op}: the stand-in has no such op`)
      }
    },
  })
  const desks = { owner: desk("owner"), watcher: desk("watcher") }
  const link = (name: string): Link => {
    const did = (what: string) => () => void links.push({ item: current, link: name, did: what, at: clock })
    return { cut: did("cut"), freeze: did("freeze"), thaw: did("thaw"), down: did("down"), up: did("up") }
  }
  const { samples, item } = comparison.sampler({
    owner: desks.owner,
    watcher: desks.watcher,
    conversation: CONVERSATION,
    approvals: APPROVALS,
    // Whether the watcher writes while its link is down is a run's flag; here each item's fixture says it.
    values: {
      words: WORDS,
      get "write-while-down"() {
        return fixture.writeWhileDown === true
      },
    },
    idle: async (it, id) => {
      asked(it.name === "owner" ? "owner" : "watcher", "idle", { id })
      if (fixture.idle === "refuse") throw new Error(`${it.name}: ${id} never settled`)
      return fixture.idle ?? "ready"
    },
    ownerLink: link("owner"),
    watcherLink: link("watcher"),
    directLink: link("direct"),
    progress: (line) => {
      progress.push(line)
      made = true
    },
    now,
    sleep,
    Date: { now },
    randomUUID: () => `request-${++ids}`,
  })
  for (const [index, each] of fixtures.entries()) {
    current = index + 1
    fixture = each
    approvalsAsked = 0
    questionsAsked = 0
    holdsAsked = 0
    looks = 0
    reads = 0
    made = false
    clock = START + index * ITEM_MS
    await item(each.kind, each.round ?? 1, each.disturbance ?? "none")
  }
  const { card, table } = comparison.scoreCard({
    kinds: KINDS,
    samples,
    // The approvals conversation's read failed, so its kind shows as not opened.
    notOpened: (kind) => kind === "approval",
    opens: { main: { listedMs: 1234 }, approvals: { listedMs: 2345, relisted: true } },
    watcher: { bound: 3.4 },
  })
  // The raw samples as the raw comparison made them; what came after each is the later part's.
  const rawSamples = samples.map(({ later: _later, ...sample }) => sample)
  return { raw: { samples: rawSamples, progress, asks: raw, links, card, table, retained: comparison.retained(samples) }, later: { asks: laterAsks, samples, owner: desks.owner } }
}

const DIGEST = { kind: "inline", sha256: "same", size: 10 }
/** The question the watcher's form draws by default: one question, its first option the scorecard's answer. */
const QUESTION = { id: "question", native: { questions: [{ id: "pick", options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }] }] } }

/**
 * The fixtures: each way an item's comparison can go, and each place one of its asks can fail. An item's number is its
 * place here, from 1.
 */
export const FIXTURES: readonly Fixture[] = [
  // 1. Both desks draw the same; the watcher holds the owner's revision on its fourth look.
  { kind: "text", held: { lag: 3 } },
  // 2. The watcher never draws the last word, and draws less of the item, even once it holds the owner's revision; the
  // exchange that holds it differs, and the watcher returns one more.
  { kind: "text", exchanges: { owner: [{ id: "request-1", sha256: "same" }, { id: "request-2", sha256: "all" }], watcher: [{ id: "request-1", sha256: "same" }, { id: "request-2", sha256: "less" }, { id: "request-3", sha256: "more" }] }, seen: { watcher: (index) => (index === 2 ? undefined : 50 + index) }, items: (n) => ({ watcher: { [`text${n}`]: itemLines([`mktext${n}w1 mktext${n}w2`]) } }) },
  // 3. The same words under other ids: only how they're kept differs, until the watcher draws the owner's.
  { kind: "text", converges: 0, items: (n) => ({ watcher: { [`text${n}`]: itemLines([words("text", n, 3).join(" ")], "b") } }) },
  // 4. The owner draws none of the family, so whether it's complete is unknown.
  { kind: "text", items: () => ({ owner: {} }) },
  // 5. The owner's turn failed.
  { kind: "thinking", idle: "failed" },
  // 6. The prompt is refused: an error before any read.
  { kind: "command", refuse: { side: "owner", op: "call", channel: "mako:live-prompt" } },
  // 7. Neither desk had a paged output to open, so there's no open time.
  { kind: "large-output", expand: { owner: 0, watcher: 0 } },
  // 8. One desk opened one.
  { kind: "large-output", expand: { owner: 1, watcher: 0 } },
  // 9. The watcher's link cut.
  { kind: "edit", disturbance: "cut" },
  // 10. The watcher's link stalled, as a sleeping computer's.
  { kind: "plan", disturbance: "stall" },
  // 11. The same image bytes on both.
  { kind: "image", media: { owner: DIGEST, watcher: DIGEST } },
  // 12. Other bytes on the watcher.
  { kind: "image", media: { owner: DIGEST, watcher: { kind: "file", sha256: "other", size: 12 } } },
  // 13. The owner's link stalled, and its desk loads no bytes, so the image isn't complete whatever the watcher has.
  { kind: "image", disturbance: "owner-stall", media: { owner: { kind: "file", error: "no such image drawn" }, watcher: DIGEST } },
  // 14. The watcher's read of the image failed.
  { kind: "image", media: { owner: DIGEST, watcher: { kind: "file", error: "the preview URL answered 404" } } },
  // 15. The image ask itself is refused.
  { kind: "image", media: { owner: DIGEST, watcher: "refuse" } },
  // 16. The owner's items are refused.
  { kind: "question", refuse: { side: "owner", op: "items" } },
  // 17. The approval reaches the watcher on its third look, and is answered from there.
  { kind: "approval", approval: [null, null, { id: "permission", options: [{ optionId: "allow", kind: "allow_once" }] }] },
  // 18. The watcher never draws the approval, its link cut.
  { kind: "approval", disturbance: "cut", seen: { watcher: () => undefined } },
  // 19. The watcher draws the command but never its approval.
  { kind: "approval", approval: [null] },
  // 20. A message from the watcher, whose reply's words differ on the watcher until its third read after; its state,
  // read after the raw sample, is already of the owner's drawing.
  { kind: "watcher-send", converges: 3, stateAhead: true, items: (n) => ({ watcher: { [`sent${n}`]: itemLines([`mksent${n}w1`]), [`reply${n}`]: itemLines([`mkreply${n}w1 other words`]) } }) },
  // 21. Its sent message under another id, and its reply missing on the watcher, its link stalled.
  { kind: "watcher-send", disturbance: "stall", items: (n) => ({ watcher: { [`sent${n}`]: itemLines([`mksent${n}w1`], "b") } }) },
  // 22. The owner's turn never settles.
  { kind: "question", idle: "refuse" },
  // 23. The watcher's items are refused.
  { kind: "edit", refuse: { side: "watcher", op: "items" } },
  // 24. The watcher's answer to the approval is refused.
  { kind: "approval", refuse: { side: "watcher", op: "call", channel: "mako:live-permission" } },
  // 25. The watcher's look for the approval is refused.
  { kind: "approval", refuse: { side: "watcher", op: "approval" } },
  // 26. Opening the paged output is refused.
  { kind: "large-output", refuse: { side: "watcher", op: "expand" } },
  // 27. The owner draws none of the sent message.
  { kind: "watcher-send", items: (n) => ({ owner: { [`reply${n}`]: itemLines([words("reply", n, 3).join(" ")]) } }) },
  // 28. The sent message's words differ, and the watcher's reply isn't JSON: the comparison stops at the first family
  // whose words differ, so it never reads the reply's.
  { kind: "watcher-send", items: (n) => ({ watcher: { [`sent${n}`]: itemLines(["other"]), [`reply${n}`]: "not json" } }) },
  // 29. A second round, whose watcher holds another epoch's revisions; and a later one cut.
  { kind: "text", round: 2, held: { epoch: "epoch-2" } },
  { kind: "text", round: 1, disturbance: "cut", seen: { watcher: (index) => (index === 0 ? undefined : 900) } },
  // 31. An approval answered from the watcher whose owner turn never settles, the owner still asking it.
  { kind: "approval", idle: "refuse" },
  // 32. The watcher answers the approval while its link is down, cut.
  { kind: "approval", disturbance: "cut", writeWhileDown: true },
  // 33. The watcher draws the question on its third look and answers it while asleep; the owner holds the answer on its
  // third look.
  { kind: "question", disturbance: "stall", writeWhileDown: true, question: [null, null, QUESTION], holds: [false, false, true] },
  // 34. The watcher's message, sent while the owner's link stalls, is refused: the write's outcome is the sample's error.
  { kind: "watcher-send", disturbance: "owner-stall", writeWhileDown: true, refuse: { side: "watcher", op: "call", channel: "mako:live-prompt" } },
  // 35. The watcher never draws the question, its link cut.
  { kind: "question", disturbance: "cut", writeWhileDown: true, question: [null] },
  // 36. Undisturbed, the watcher answers the question, but the owner never holds the answer, so it has no write time.
  { kind: "question", writeWhileDown: true, holds: [false] },
  // 37. A message the watcher sends while asleep.
  { kind: "watcher-send", disturbance: "stall", writeWhileDown: true },
  // 38. The watcher's answer to an approval while the owner's link drops for a few seconds and is back.
  { kind: "approval", disturbance: "owner-blip" },
]
