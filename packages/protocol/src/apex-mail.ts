import { z } from "zod"
import { ApiRunBoundSchema } from "./device-runs.js"
import type { Capability } from "./borrow.js"
import type { Actor, Operation, Reply, Target } from "./envelope.js"
import type { Json } from "./ids.js"
import { Payload } from "./payload.js"
import { PROTOCOL_VERSION } from "./version.js"

/**
 * Mail between Apexes on different hosts: one Apex's Session writes to another's, through the account, which keeps a
 * mailbox for every Session (the same one a Fin's notices wait in, `tree-notices.ts`). Two Macs needn't be on at once,
 * and a cloud machine needs no device sign-in: the account holds the mail until the recipient Session's owner takes it,
 * wherever that Session runs by then.
 *
 * A sender's host posts each message on its own credential (a device to `APEX_MAIL_PATH`, a cloud machine to
 * `machineMailPath`), the same message again under the same ID after a lost answer. The account holds the sender to the
 * Session the message says it's from (that Session's owner is the poster, as its list has it) and says where it was
 * posted from, never the body. It numbers each message among the recipient's and delivers it as `mako:apex-mail` to
 * whoever owns the recipient Session now, one at a time, in order, each at least once. A host keeps a message by its ID
 * before it answers, so a second delivery is `deduped`.
 *
 * Four kinds (`ApexMailKindSchema`): an `ask` wants an answer, an `answer` replies to one, a `handoff` gives work that's
 * the recipient's, an `fyi` says something it would want to know and wakes nobody. Code keeps only the guardrails a
 * looping agent would otherwise cross (`admitApexMail`): a task passes through at most `APEX_MAIL_HOPS` Apexes, goes back
 * to one it came from only through the person, a pair exchanges at most `APEX_MAIL_PAIR_PER_HOUR` an hour, and one sender
 * at most `APEX_MAIL_SENDER_PER_HOUR` across all. A message its recipient's owner never takes goes back to its sender
 * after `APEX_MAIL_KEPT_MS`, as an `fyi` saying so (`returned`). There is no broadcast.
 *
 * Every delivery carries its account, as the credential that posted it says, and a message may name a team once
 * accounts are shared: a seam, refused until teams exist.
 */

/** Where a device's host posts a message from one of its Apexes, on the device's own credential, and reads the answer. */
export const APEX_MAIL_PATH = "/v1/apex/mail"

/** Where a cloud machine's host posts a message from the Apex it runs, on the machine's credential. */
export function machineMailPath(machine: string): string {
  return `/v1/machines/${encodeURIComponent(machine)}/mail`
}

/**
 * What a host that takes mail from the account says in its `advertise`: the account delivers held mail only to an owner
 * whose link said this, and holds it for any other.
 */
export const APEX_MAIL_CAPABILITY = { capability: "apex-mail", version: "1" } as const satisfies Capability

/** Whether what a runtime advertised says it takes mail from the account. */
export function takesApexMail(capabilities: readonly Capability[]): boolean {
  return capabilities.some((each) => each.capability === APEX_MAIL_CAPABILITY.capability && each.version === APEX_MAIL_CAPABILITY.version)
}

/** The host call mail is delivered as, to the owner of the recipient Session: `mako:apex-mail`, its one argument the delivery. */
export const APEX_MAIL_OP = "host.apex-mail"

/** What a message is for. Only `fyi` wakes nobody: it rides its recipient's next turn. */
export const ApexMailKindSchema = z.enum(["ask", "answer", "handoff", "fyi"])
export type ApexMailKind = z.infer<typeof ApexMailKindSchema>

/** The most of a message's text: longer goes as an attachment the recipient reads on demand. */
export const APEX_MAIL_TEXT_CHARS = 4_000
/** The most of a task reference (`github:org/app#412`, `automation:<id>:<occurrence>`). */
export const APEX_MAIL_TASK_CHARS = 200
/** The most Apexes one task passes through: the next send on it is refused (`loop`), and it's the sender's or the person's. */
export const APEX_MAIL_HOPS = 3
/** The most a sender sends one recipient in an hour, and in a day; replies aren't counted (`apexMailCounts`), since each replies to one that was. */
export const APEX_MAIL_PAIR_PER_HOUR = 3
export const APEX_MAIL_PAIR_PER_DAY = 12
/** The most a sender sends in an hour across every recipient: what stops a looping agent. */
export const APEX_MAIL_SENDER_PER_HOUR = 20
/** The most asks a sender puts to one recipient within one chain: a fourth is the person's. */
export const APEX_MAIL_ASKS_PER_CHAIN = 3
/** The room a recipient's mailbox shares among its senders: each may hold its fair share and always one. */
export const APEX_MAIL_HELD = 200
/** How long a message waits for its recipient's owner to take it: then it goes back to its sender. */
export const APEX_MAIL_KEPT_MS = 7 * 24 * 60 * 60_000
/** An ask's deadline when the sender names none, and the longest one may be. */
export const APEX_ASK_BY_MS = 4 * 60 * 60_000
export const APEX_ASK_BY_MAX_MS = APEX_MAIL_KEPT_MS

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
const Uuid = z.uuid()
const Ms = z.number().int().nonnegative().safe()
const Seq = z.number().int().positive().safe()
const KEY_CHARS = 128

/** A message's ID: `m:{sender Session}:{client key}`, so a send repeated is the same message wherever it's posted from. */
export function apexMailIdOf(session: string, clientKey: string): string {
  return `m:${session}:${clientKey}`
}

/** The sender Session a message ID names, or undefined for one that isn't a message's. */
export function apexMailSessionOf(id: string): string | undefined {
  const session = /^m:([^:]+):./.exec(id)?.[1]
  return session !== undefined && Uuid.safeParse(session).success ? session : undefined
}

const MailId = z.string().min(4).max(2 + 36 + 1 + KEY_CHARS).refine((id) => apexMailSessionOf(id) !== undefined, "A message's ID is m:{its sender's Session}:{client key}")

/**
 * The chain a message belongs to: the message that started it (`root`), how many Apexes the task has passed through
 * since (`hop`), and those Apexes' Sessions, oldest first (`path`). A reply, a handoff or a follow-up ask carries its
 * cause's root, one hop more for a handoff or an ask, and the path with its sender added.
 */
export const ApexMailChainSchema = z.lazy(() => z.object({
  root: MailId,
  hop: z.number().int().min(0).max(APEX_MAIL_HOPS),
  path: z.array(Uuid).max(APEX_MAIL_HOPS + 1),
}).strict())
export type ApexMailChain = z.infer<typeof ApexMailChainSchema>

/**
 * A message as its sender's host posts it. `from` is the sender's Session, its Thread and the name it goes by, which the
 * account holds to the credential that posted it; `to` the recipient's Session. `team` is refused until shared accounts
 * exist. `steer` asks to join the recipient's running turn and needs `why`.
 */
const Mail = z.lazy(() => z.object({
  id: MailId,
  /** The account it's sent in: a device's host says it, a machine's knows none. The account refuses another's. */
  account: Uuid.optional(),
  team: z.string().min(1).max(KEY_CHARS).optional(),
  from: z.object({ session: Uuid, thread: Uuid, name: z.string().min(1).max(60), handle: z.string().min(1).max(KEY_CHARS).optional() }).strict(),
  to: z.object({ session: Uuid, name: z.string().min(1).max(60).optional() }).strict(),
  kind: ApexMailKindSchema,
  re: MailId.optional(),
  chain: ApexMailChainSchema,
  task: z.string().min(1).max(APEX_MAIL_TASK_CHARS).optional(),
  text: z.string().min(1).max(APEX_MAIL_TEXT_CHARS),
  /** An ask's deadline, ms on the sender's clock. */
  by: Ms.optional(),
  deliver: z.enum(["queue", "steer"]).optional(),
  why: z.string().min(1).max(400).optional(),
  /**
   * Sent by a public API run's tree: the key's binding (`ApiRunBound`), which the turn that answers it is held to, so
   * whatever that turn starts lands only on places the key names that accept API runs. A host from before refuses it.
   */
  bound: ApiRunBoundSchema.optional(),
}).strict())

const MAIL_RULES = "A message's ID names its sender's Session, an answer answers a message, and steer says why"

export const ApexMailSchema = z.lazy(() => Mail.refine((mail) => apexMailSessionOf(mail.id) === mail.from.session && mail.from.session !== mail.to.session && (mail.kind !== "answer" || mail.re !== undefined) && (mail.deliver !== "steer" || mail.why !== undefined), MAIL_RULES))
export type ApexMail = z.infer<typeof ApexMailSchema>

/** Where a message was posted from, as the account reads it from the credential: a device, or a cloud Thread's machine. */
export const ApexMailPlaceSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("device"), device: Uuid }).strict(),
  z.object({ kind: z.literal("cloud"), thread: z.string().regex(/^t-[0-9a-f]{16}$/) }).strict(),
]))
export type ApexMailPlace = z.infer<typeof ApexMailPlaceSchema>

/**
 * A message as its recipient's owner is handed it: the message, the account it was sent in (the credential's, whatever
 * the message said), its number among the recipient's (`seq`), when it was admitted (`at`) and where it was posted from. `returned`: the account gave it back to its sender, delivered to the
 * sender's own Session, because nobody took it in `APEX_MAIL_KEPT_MS` (`undelivered`) or its recipient was archived.
 */
export const ApexMailDeliverySchema = z.lazy(() => z.object({
  mail: ApexMailSchema,
  account: Uuid,
  seq: Seq,
  at: Ms,
  place: ApexMailPlaceSchema,
  returned: z.object({ why: z.enum(["undelivered", "archived"]), at: Ms }).strict().optional(),
}).strict())
export type ApexMailDelivery = z.infer<typeof ApexMailDeliverySchema>

/** The Session a delivery goes to: the recipient's, or the sender's own for one returned. */
export function apexMailAddressee(delivery: Pick<ApexMailDelivery, "mail" | "returned">): string {
  return delivery.returned ? delivery.mail.from.session : delivery.mail.to.session
}

/**
 * Why a message wasn't admitted. `rate` and `full` pass: the sender keeps it and posts it again from `retryAt`.
 * `loop`, `handback` and `asks` are the guardrails, the sender's to decide past or to put to the person. The rest don't
 * pass and posting the same again answers the same: `conflict` is another message under the same ID, `forbidden` a
 * sender that isn't the Session it says it's from, or a recipient that isn't the account's, `gone` a recipient archived
 * or no longer listed, `team` a team named before teams exist.
 */
export const ApexMailRefusalSchema = z.enum(["rate", "full", "loop", "handback", "asks", "conflict", "forbidden", "gone", "invalid", "too-large", "team"])
export type ApexMailRefusal = z.infer<typeof ApexMailRefusalSchema>

/**
 * How the recipient's owner stood as the message was admitted, so the sender can say where it is: on and taking mail, or
 * held because it's off since `since`. `place` is where the recipient runs.
 */
export const ApexMailHeldSchema = z.lazy(() => z.object({
  online: z.boolean(),
  since: Ms.optional(),
  place: z.enum(["device", "cloud"]),
}).strict())
export type ApexMailHeld = z.infer<typeof ApexMailHeldSchema>

/** The answer to a post: the message's number (the first it got, if it was posted before) and how its recipient stands, or why not. */
export const ApexMailAnswerSchema = z.lazy(() => z.discriminatedUnion("admitted", [
  z.object({ admitted: z.literal(true), seq: Seq, owner: ApexMailHeldSchema.optional() }).strict(),
  z.object({ admitted: z.literal(false), reason: ApexMailRefusalSchema, retryAt: Ms.optional() }).strict(),
]))
export type ApexMailAnswer = z.infer<typeof ApexMailAnswerSchema>

/** The most bytes of a message as posted: its text at its most, six bytes a character, and the rest of the envelope. */
export const APEX_MAIL_BYTES = 64 * 1024

/** Whether a message's JSON text fits what the account takes. */
export function apexMailFits(json: string): boolean {
  return new TextEncoder().encode(json).length <= APEX_MAIL_BYTES
}

/**
 * What the account holds as a message is posted, for one sender and recipient: the sender's messages held for the
 * recipient (`own`), how many other senders hold mail there (`others`), the last number given there (`head`), when this
 * sender's last day of sends to it were (`pair`, replies left out), when its last hour of sends to anyone were
 * (`sender`), and how many asks it put to this recipient in this message's chain (`chainAsks`).
 */
export type ApexMailbox = {
  own: ReadonlyArray<{ id: string; seq: number; mail: ApexMail }>
  others: number
  head: number
  pair: readonly number[]
  sender: readonly number[]
  chainAsks: number
  /** The last message admitted from this sender for this recipient, kept after it was taken: what tells a repeat from a new one. */
  last?: { id: string; seq: number }
}

/** What the account does with a post: hold it under its number, or nothing (a repeat), or why not. */
export type ApexMailAdmission =
  | { admitted: true; seq: number; does: "hold" | "nothing" }
  | { admitted: false; reason: Extract<ApexMailRefusal, "rate" | "full" | "loop" | "handback" | "asks" | "conflict">; retryAt?: number }

/**
 * Whether a message counts toward its pair's hour and day: a reply doesn't (an `answer`, or the `fyi` a handoff's
 * result goes back as, each carrying `re`), since each replies to a message that was counted.
 */
export function apexMailCounts(mail: Pick<ApexMail, "kind" | "re">): boolean {
  return !(mail.kind === "answer" || (mail.kind === "fyi" && mail.re !== undefined))
}

/** A sender's fair share of a recipient's room while `holders` senders hold mail there, itself counted: never less than one. */
export function apexMailShare(holders: number): number {
  return Math.max(1, Math.floor(APEX_MAIL_HELD / Math.max(1, Math.floor(holders))))
}

/**
 * What the account answers a message posted for a recipient, from what it holds (`ApexMailbox`), in order:
 *
 * 1. A message of the sender's held or last taken under the same ID answers the number it got (another under that ID is
 *    a `conflict`), whatever the limits say now: a repeat is never refused for being late.
 * 2. An ask or a handoff on a task past `APEX_MAIL_HOPS` Apexes is a `loop`.
 * 3. A handoff to a Session the task already passed through is a `handback`: that's the person's to decide.
 * 4. A fourth ask to one recipient within one chain is `asks`.
 * 5. Past `APEX_MAIL_PAIR_PER_HOUR` or `_PER_DAY` to this recipient (replies left out), or `APEX_MAIL_SENDER_PER_HOUR`
 *    across all, it's `rate`, with when the next may go.
 * 6. Past the sender's fair share of the recipient's room it's `full`, posted again once some of it is taken.
 */
export function admitApexMail(box: ApexMailbox, mail: ApexMail, now: number): ApexMailAdmission {
  const first = box.own.find((each) => each.id === mail.id)
  if (first) return sameApexMail(first.mail, mail) ? { admitted: true, seq: first.seq, does: "nothing" } : { admitted: false, reason: "conflict" }
  if (box.last?.id === mail.id) return { admitted: true, seq: box.last.seq, does: "nothing" }
  const passes = mail.kind === "ask" || mail.kind === "handoff"
  if (passes && mail.chain.hop >= APEX_MAIL_HOPS) return { admitted: false, reason: "loop" }
  if (mail.kind === "handoff" && mail.chain.path.includes(mail.to.session)) return { admitted: false, reason: "handback" }
  if (mail.kind === "ask" && box.chainAsks >= APEX_MAIL_ASKS_PER_CHAIN) return { admitted: false, reason: "asks" }
  if (apexMailCounts(mail)) {
    const hour = box.pair.filter((at) => at > now - HOUR_MS && at <= now)
    if (hour.length >= APEX_MAIL_PAIR_PER_HOUR) return { admitted: false, reason: "rate", retryAt: Math.min(...hour) + HOUR_MS }
    const day = box.pair.filter((at) => at > now - DAY_MS && at <= now)
    if (day.length >= APEX_MAIL_PAIR_PER_DAY) return { admitted: false, reason: "rate", retryAt: Math.min(...day) + DAY_MS }
  }
  const sent = box.sender.filter((at) => at > now - HOUR_MS && at <= now)
  if (sent.length >= APEX_MAIL_SENDER_PER_HOUR) return { admitted: false, reason: "rate", retryAt: Math.min(...sent) + HOUR_MS }
  if (box.own.length + 1 > apexMailShare(box.others + 1)) return { admitted: false, reason: "full" }
  return { admitted: true, seq: box.head + 1, does: "hold" }
}

/** Whether two messages are the same message, whatever order their fields come in. */
export function sameApexMail(left: ApexMail, right: ApexMail): boolean {
  return canonical(JSON.parse(JSON.stringify(left))) === canonical(JSON.parse(JSON.stringify(right)))
}

function canonical(value: Json | undefined): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value instanceof Object)
    return `{${Object.entries(value).filter(([, each]) => each !== undefined).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)).map(([key, each]) => `${JSON.stringify(key)}:${canonical(each)}`).join(",")}}`
  return JSON.stringify(value)
}

/**
 * The chain a message sent because of `cause` belongs to: its root, the hop after it for an ask or a handoff (an answer
 * or an fyi doesn't pass the task on), and its path with the cause's sender added. With no cause, a chain of its own.
 */
export function apexMailChainAfter(id: string, kind: ApexMailKind, cause?: Pick<ApexMail, "chain" | "from">): ApexMailChain {
  if (!cause) return { root: id, hop: 0, path: [] }
  const passes = kind === "ask" || kind === "handoff"
  const path = cause.chain.path.includes(cause.from.session) ? cause.chain.path : [...cause.chain.path, cause.from.session]
  return { root: cause.chain.root, hop: Math.min(APEX_MAIL_HOPS, cause.chain.hop + (passes ? 1 : 0)), path: path.slice(-(APEX_MAIL_HOPS + 1)) }
}

/**
 * What the recipient's owner answers a delivery: heard (`deduped` when it had it already), or refused: it no longer
 * owns the Session (`stale-owner`), it knows no such Session (`unknown-recipient`), or the Session is archived.
 */
export const ApexMailAckSchema = z.lazy(() => z.union([
  z.object({ heard: z.literal(true), deduped: z.literal(true).optional() }).strict(),
  z.object({ refused: z.enum(["stale-owner", "unknown-recipient", "archived"]), why: z.string().max(400) }).strict(),
]))
export type ApexMailAck = z.infer<typeof ApexMailAckSchema>

/** An answer by its one word. */
export function apexMailAckWord(ack: ApexMailAck): "heard" | "deduped" | "stale-owner" | "unknown-recipient" | "archived" {
  return "refused" in ack ? ack.refused : ack.deduped ? "deduped" : "heard"
}

/**
 * What the account does with a held message once its owner answered, or didn't (`undefined`), `ageMs` after it was
 * admitted. Heard, had already, or from an owner the Session has since left: it's deleted. Archived: it goes back to its
 * sender. Unknown or unanswered, it's kept for a later try until `APEX_MAIL_KEPT_MS`, then it goes back. A message
 * returned to its sender that nobody takes is deleted then: it isn't returned twice.
 */
export function apexMailDisposal(ack: ApexMailAck | undefined, ageMs: number, returned: boolean): "delete" | "keep" | "return" {
  const word = ack && apexMailAckWord(ack)
  if (word === "heard" || word === "deduped" || word === "stale-owner") return "delete"
  if (word === "archived") return returned ? "delete" : "return"
  if (ageMs < APEX_MAIL_KEPT_MS) return "keep"
  return returned ? "delete" : "return"
}

/** A held message as the operation that delivers it. Each try is an operation of its own; the message's ID makes a second the same message. */
export function apexMailOperation(delivery: ApexMailDelivery, options: { id: string; target: Target; actor: Actor; correlationId: string }): Operation {
  return {
    v: PROTOCOL_VERSION,
    id: options.id,
    op: APEX_MAIL_OP,
    target: options.target,
    input: Payload.encoded(JSON.stringify({ args: [{ kind: "value", value: delivery }] })),
    correlationId: options.correlationId,
    actor: options.actor,
    attempt: 1,
    repeatable: true,
  }
}

/** The owner's answer to a delivered message, read from its reply; undefined when the reply is a failure or none of these. */
export function apexMailAck(reply: Reply): ApexMailAck | undefined {
  if (!reply.ok || !reply.value) return undefined
  try {
    return ApexMailAckSchema.safeParse(reply.value.decode()).data
  } catch {
    // Not JSON: no answer.
    return undefined
  }
}

/** Each refusal as the sender's host logs it; the agent reads its own words, which name the Apex and the time. */
export function apexMailRefusalText(reason: ApexMailRefusal): string {
  switch (reason) {
    case "rate": return `At most ${APEX_MAIL_PAIR_PER_HOUR} messages an hour and ${APEX_MAIL_PAIR_PER_DAY} a day go to one Apex, and ${APEX_MAIL_SENDER_PER_HOUR} an hour from one sender.`
    case "full": return "The recipient holds as much of this sender's mail as its share; this goes once it takes some."
    case "loop": return `This task has passed through ${APEX_MAIL_HOPS} Apexes.`
    case "handback": return "This task came from that Apex; handing it back is the person's call."
    case "asks": return `${APEX_MAIL_ASKS_PER_CHAIN} asks to one Apex in one exchange is the most.`
    case "conflict": return "Another message was already sent under this ID."
    case "forbidden": return "That Session isn't this sender's, or that recipient isn't on this account."
    case "gone": return "The recipient was archived, or isn't on the account's list."
    case "invalid": return `${MAIL_RULES}.`
    case "too-large": return `A message crosses in at most ${APEX_MAIL_BYTES / 1024} KiB.`
    case "team": return "Messages between teams' Apexes aren't open yet."
  }
}
