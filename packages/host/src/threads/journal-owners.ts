import { z } from "zod"
import { ActorSchema, type PrincipalId } from "../contracts/thread-identity.js"
import type { ThreadParent } from "../contracts/agents.js"
import type { Statements } from "./thread-split.js"

/**
 * Raised when what counts as proof changes, so every store is looked at again once. A store records the version, owner
 * and enrollment it was last looked at for in `store_meta` (`JOURNAL_OWNERS_KEY`).
 */
export const JOURNAL_OWNERS_VERSION = 3
export const JOURNAL_OWNERS_KEY = "journal-owners"

/**
 * A launch counts as made under the current enrollment only this long after the account says it began: the journal's
 * time is this computer's clock and the enrollment's the account's, and a launch made just before a sign-in, while
 * signed out or signed in to another account, must never pass for one made after it.
 */
export const ENROLLMENT_MARGIN_MS = 10 * 60_000

/**
 * Why a journal stays without an owner, in the order they're checked: the first that applies is the one counted.
 * - `discovered`: Mako found or adopted the Session (a harness record it captured or imported), so only the person can
 *   say it's theirs, through the review.
 * - `before-enrollment`: started before this computer's current sign-in, when this host can't tell which account, if
 *   any, it was signed in to.
 * - `not-here`: it runs, ran or is moving elsewhere, isn't this device's first copy, or its journal isn't in this host's
 *   own folder: the installed app and `dev` share the store, and either may be signed in to another account.
 * - `merged`: its Session or Thread was merged into another, or isn't the local person's.
 * - `conflict`: something here ties it to another account: an owner or reservation of another account on its Session,
 *   its Thread, a child or the Thread it was opened from, a native record another Session or journal claims, or a
 *   record from another device.
 * - `not-a-launch`: nothing says who started it: neither the person here, nor an agent's start of it as a Fin here, nor
 *   an Apex's placement of it here from another of the account's devices.
 * - `parent`: the Thread that started it as a Fin, or the Session it was forked from, isn't this account's.
 * - `shared`: its Thread holds a Session no launch speaks for, or its Session another journal that stays unowned.
 */
type KeptReason = "discovered" | "before-enrollment" | "not-here" | "merged" | "conflict" | "not-a-launch" | "parent" | "shared"

export interface OwnerProof {
  /** The account key every launch since the sign-in recorded (`journal_accounts.owner`). */
  owner: string
  /** When the account says this computer's current enrollment began, in ms. */
  enrolledAt: number
  /** Whether the journal's file is in this host's own journal folder, so this host, signed in as it is, started it. */
  journalHere(conversation: string): boolean
}

interface OwnedLaunch {
  conversation: string
  session: string
  thread: string
}

export interface OwnersPlan {
  owned: OwnedLaunch[]
  kept: Record<KeptReason, number>
  /** The journals kept as `discovered`, by their Session's origin. */
  discovered: Record<string, number>
}

const RowSchema = z.lazy(() => z.object({
  conversation: z.string(), session: z.string(), createdAt: z.number(), origin: z.string(), createdBy: z.string(),
  source: z.string().nullable(), thread: z.string().nullable(), threadOwner: z.string().nullable(), merged: z.number(),
  ownerKind: z.string().nullable(), ownerId: z.string().nullable(), generation: z.number().nullable(), moving: z.number(), moved: z.number(),
  otherAccount: z.number(), elsewhere: z.number(),
}))
type Row = z.infer<typeof RowSchema>

interface Context {
  /** The store's own device ID (`locators.device_id`, `sources.device_id`). */
  device: string
  /** This device as an execution owner (`executions.owner_id`). */
  executionOwner: string
  principal: PrincipalId
  edgeOf(thread: string): ThreadParent | undefined
  /** Whether `edge` is an agent's own start of a Fin on this device (`localFinLaunch`). */
  localLaunch(edge: ThreadParent): boolean
  /**
   * Whether `edge` is an Apex's start of a Fin here from another of the account's devices made before this store kept
   * placements' marks (`placedFinLaunch`): since then only its mark proves one, and its start owned it already.
   */
  placedLaunch(edge: ThreadParent): boolean
}

/** Mako minted these Sessions for a launch here: a new Thread, a tab beside one, or a fork of one. */
const LAUNCHED = new Set(["started", "new", "fork"])

/**
 * Which journals without an owner the current account can be proven to have started: Mako minted their Session for a
 * launch (`LAUNCHED`) after this computer's current sign-in began, by the person here, by an agent of a Thread this
 * account owns, or by an Apex on another device placing it here before placements were marked, it has run only here, a fork's source is this
 * account's, and nothing ties it to another account. A placement reaches this device only from a device on the account
 * it's signed in to, checked against that account's key list, so one made since this sign-in began is this account's
 * as surely as the person's own launch is; its Apex's Thread is on that device, never here to be proven. A
 * Thread is owned whole or not at all, since publication withholds a Thread any of whose Sessions isn't. Every other
 * journal stays as it is, counted by why. Reads only; the store writes the result (`ThreadStore.ownLaunches`).
 */
export function planOwners(db: Statements, proof: OwnerProof, context: Context): OwnersPlan {
  const kept = { discovered: 0, "before-enrollment": 0, "not-here": 0, merged: 0, conflict: 0, "not-a-launch": 0, parent: 0, shared: 0 } satisfies Record<KeptReason, number>
  const discovered: Record<string, number> = {}
  const rows = db.prepare(`SELECT j.conversation_id AS conversation, j.session_id AS session, j.created_at AS createdAt,
      s.origin, s.created_by AS createdBy, s.parent_session AS source, m.thread_id AS thread, t.owner_id AS threadOwner,
      (s.merged_into IS NOT NULL OR t.merged_into IS NOT NULL OR t.id IS NULL
        OR s.id IN (SELECT merged_into FROM sessions WHERE merged_into IS NOT NULL)
        OR t.id IN (SELECT merged_into FROM threads WHERE merged_into IS NOT NULL)
        OR (SELECT count(*) FROM memberships WHERE session_id=s.id)<>1) AS merged,
      e.owner_kind AS ownerKind, e.owner_id AS ownerId, e.generation, e.move_id IS NOT NULL AS moving,
      EXISTS (SELECT 1 FROM moves WHERE thread_id=m.thread_id) AS moved,
      (EXISTS (SELECT 1 FROM journal_accounts WHERE (session=s.id OR thread=m.thread_id) AND owner<>?)
        OR EXISTS (SELECT 1 FROM session_reservations WHERE (session=s.id OR thread=m.thread_id) AND owner<>?)
        OR EXISTS (SELECT 1 FROM thread_parents p JOIN journal_accounts a ON a.thread=p.child_thread
          WHERE p.parent_thread=m.thread_id AND a.owner<>?)
        OR EXISTS (SELECT 1 FROM thread_places p JOIN journal_accounts a ON a.thread=p.from_thread
          WHERE p.thread_id=m.thread_id AND a.owner<>?)) AS otherAccount,
      (EXISTS (SELECT 1 FROM locators WHERE session_id=s.id AND device_id<>?)
        OR EXISTS (SELECT 1 FROM sources WHERE session_id=s.id AND device_id<>?)
        OR EXISTS (SELECT 1 FROM native_claims WHERE session_id=s.id AND device_id<>?)) AS elsewhere
    FROM journals j JOIN sessions s ON s.id=j.session_id
    LEFT JOIN memberships m ON m.session_id=s.id LEFT JOIN threads t ON t.id=m.thread_id
    LEFT JOIN executions e ON e.session_id=s.id
    WHERE j.conversation_id NOT IN (SELECT conversation FROM journal_accounts)
    ORDER BY j.created_at, j.conversation_id`)
    .all(proof.owner, proof.owner, proof.owner, proof.owner, context.device, context.device, context.device)
    .map(row => RowSchema.parse(row))
  if (!rows.length) return { owned: [], kept, discovered }

  const since = proof.enrolledAt + ENROLLMENT_MARGIN_MS
  const disputed = disputedConversations(db)
  const candidates = new Map<string, Row[]>()
  const blocked = new Set<string>()
  const keep = (row: Row, reason: KeptReason) => {
    kept[reason] += 1
    if (reason === "discovered") discovered[row.origin] = (discovered[row.origin] ?? 0) + 1
  }
  for (const row of rows) {
    const reason = rowReason(row, since, context, disputed) ?? (proof.journalHere(row.conversation) ? undefined : "not-here")
    if (reason) {
      keep(row, reason)
      blocked.add(row.session)
    } else candidates.set(row.thread!, [...candidates.get(row.thread!) ?? [], row])
  }

  // A Session is this account's once each of its journals is. Owned Threads can prove their Fins and forks, which can
  // prove theirs: settle Threads until a pass owns none.
  const accounts = db.prepare("SELECT session, owner FROM journal_accounts").all()
  const ownedSessions = new Set(accounts.filter(row => row.owner === proof.owner).map(row => String(row.session)))
  for (const row of accounts) if (row.owner !== proof.owner) ownedSessions.delete(String(row.session))
  for (const row of rows) ownedSessions.delete(row.session)
  const members = new Map<string, string[]>()
  const threadOf = new Map<string, string>()
  for (const row of db.prepare("SELECT session_id AS session, thread_id AS thread FROM memberships").all()) {
    const thread = String(row.thread)
    members.set(thread, [...members.get(thread) ?? [], String(row.session)])
    threadOf.set(String(row.session), thread)
  }
  const owned: OwnedLaunch[] = []
  const reasons = new Map<string, KeptReason>()
  for (let settled = true; settled;) {
    settled = false
    for (const [thread, group] of candidates) {
      const reason = threadReason(thread, group, members.get(thread) ?? [], ownedSessions, blocked, threadOf, context)
      if (reason) {
        reasons.set(thread, reason)
        continue
      }
      for (const row of group) {
        owned.push({ conversation: row.conversation, session: row.session, thread })
        ownedSessions.add(row.session)
      }
      candidates.delete(thread)
      reasons.delete(thread)
      settled = true
    }
  }
  for (const [thread, group] of candidates) for (const row of group) keep(row, reasons.get(thread) ?? "shared")
  return { owned, kept, discovered }
}

function rowReason(row: Row, since: number, context: Context, disputed: ReadonlySet<string>): KeptReason | undefined {
  if (!LAUNCHED.has(row.origin)) return "discovered"
  if (row.createdAt < since) return "before-enrollment"
  if (row.ownerKind !== "device" || row.ownerId !== context.executionOwner || row.generation !== 1 || row.moving || row.moved) return "not-here"
  if (row.merged || !row.thread || row.threadOwner !== context.principal) return "merged"
  if (row.otherAccount || row.elsewhere || disputed.has(row.conversation)) return "conflict"
  const edge = context.edgeOf(row.thread)
  if (edge && context.placedLaunch(edge)) return undefined
  if (edge?.remote || edge?.placed || edge?.run) return "not-a-launch"
  if (edge && context.localLaunch(edge)) return undefined
  // A fork or tab the person opened beside a Fin takes that Fin's parent (`placeBesideFin`): a place, not a launch.
  if (edge && (edge.origin !== "attached" || edge.op !== `beside:${row.thread}` || row.origin === "started")) return "not-a-launch"
  return startedHere(row.createdBy, context.principal) ? undefined : "not-a-launch"
}

/** Whether a Thread of candidates can be owned now, given the Sessions this account owns so far. */
function threadReason(thread: string, group: readonly Row[], members: readonly string[], owned: ReadonlySet<string>,
  blocked: ReadonlySet<string>, threadOf: ReadonlyMap<string, string>, context: Context): KeptReason | undefined {
  const mine = new Set(group.map(row => row.session))
  if (members.some(session => !owned.has(session) && (!mine.has(session) || blocked.has(session)))) return "shared"
  const edge = context.edgeOf(thread)
  if (edge && !context.placedLaunch(edge) && (threadOf.get(edge.parentSession) !== edge.parent || !owned.has(edge.parentSession))) return "parent"
  if (group.some(row => row.source && !owned.has(row.source))) return "parent"
  return undefined
}

/** The person here started it, or a migration registered a journal Mako had started before this store existed. */
function startedHere(createdBy: string, principal: PrincipalId): boolean {
  const actor = ActorSchema.safeParse(JSON.parse(createdBy)).data
  return (actor?.kind === "person" && actor.principal === principal) || (actor?.kind === "service" && actor.name === "migration")
}

/** Journals whose native record another journal claims, or that the store ties to another Session. */
function disputedConversations(db: Statements): Set<string> {
  const claims = new Map<string, Set<string>>()
  for (const row of db.prepare(`SELECT harness, native_id AS native, session_id AS session FROM locators WHERE native_id IS NOT NULL
      UNION SELECT harness, native_id, session_id FROM native_claims
      UNION SELECT harness, key, session_id FROM sources`).all()) {
    const key = `${row.harness}\n${row.native}`
    const sessions = claims.get(key) ?? new Set<string>()
    sessions.add(String(row.session))
    claims.set(key, sessions)
  }
  // Every conversation that claims the native counts, with a journal here or not, as publication counts them.
  const byNative = new Map<string, Array<{ conversation: string; session: string | null }>>()
  for (const row of db.prepare(`SELECT n.harness, n.native, n.conversation, j.session_id AS session
      FROM journal_natives n LEFT JOIN journals j ON j.conversation_id=n.conversation`).all()) {
    const key = `${row.harness}\n${row.native}`
    const group = byNative.get(key) ?? []
    group.push({ conversation: String(row.conversation), session: row.session === null ? null : String(row.session) })
    byNative.set(key, group)
  }
  const disputed = new Set<string>()
  for (const [key, group] of byNative) {
    const sessions = claims.get(key)
    for (const { conversation, session } of group)
      if (group.length > 1 || (sessions && (sessions.size > 1 || !session || !sessions.has(session)))) disputed.add(conversation)
  }
  return disputed
}
