import { z } from "zod"
import { SessionIdSchema, ThreadIdSchema, type Actor } from "../contracts/thread-identity.js"
import { splitThreadId, type Statements } from "./thread-split.js"

const Pair = z.lazy(() => z.object({
  source: ThreadIdSchema, original: SessionIdSchema, sourceJournal: z.uuid(), sourceAt: z.number(),
  thread: ThreadIdSchema, session: SessionIdSchema, conversation: z.uuid(), createdAt: z.number(),
  position: z.number().int().positive(), splitAt: z.number(), owned: z.number(),
}))
export type ForkPair = z.infer<typeof Pair>

/**
 * An older host could put a fork beside its source and split them on the next open.
 * Recognize just one such fork of a local start. This proves the two placements only.
 * Both still need the ordinary binding checks and their own explicit decisions.
 */
export function reviewForks(db: Statements, actor: Actor, owner: string): ForkPair[] {
  const rows = db.prepare(`SELECT x.from_thread AS source, p.id AS original, a.conversation_id AS sourceJournal,
      a.created_at AS sourceAt, x.thread_id AS thread, f.id AS session, b.conversation_id AS conversation,
      b.created_at AS createdAt, x.position, x.split_at AS splitAt, receipt.owner IS NOT NULL AS owned
    FROM thread_splits x
    JOIN sessions f ON f.id=x.session_id AND f.origin='fork'
    JOIN sessions p ON p.id=f.parent_session AND p.origin='started' AND p.parent_session IS NULL
    JOIN threads parent ON parent.id=x.from_thread JOIN threads child ON child.id=x.thread_id
    JOIN memberships m ON m.session_id=p.id AND m.thread_id=parent.id AND m.position=0
    JOIN memberships n ON n.session_id=f.id AND n.thread_id=child.id AND n.position=0
    JOIN executions e ON e.session_id=p.id AND e.owner_kind='device' AND e.move_id IS NULL AND e.generation=1
    JOIN executions g ON g.session_id=f.id AND g.owner_kind='device' AND g.owner_id=e.owner_id AND g.move_id IS NULL AND g.generation=1
    JOIN journals a ON a.session_id=p.id JOIN journals b ON b.session_id=f.id
    LEFT JOIN journal_accounts receipt ON receipt.conversation=a.conversation_id AND receipt.thread=parent.id AND receipt.session=p.id
    WHERE parent.created_by=? AND p.created_by=parent.created_by AND m.added_by=p.created_by
      AND f.created_by=p.created_by AND n.added_by=p.created_by AND child.created_by=?
      AND a.created_at<=p.created_at AND p.created_at<=a.registered_at AND a.registered_at<=b.created_at
      AND b.created_at<=f.created_at AND f.created_at=child.created_at AND f.created_at<=b.registered_at AND b.registered_at<=x.split_at
      AND p.id NOT IN (SELECT parent_session FROM sessions WHERE parent_session IS NOT NULL GROUP BY parent_session HAVING count(*)>1)
      AND f.id NOT IN (SELECT parent_session FROM sessions WHERE parent_session IS NOT NULL)
      AND f.id NOT IN (SELECT session_id FROM thread_splits GROUP BY session_id HAVING count(*)>1)
      AND NOT EXISTS (SELECT 1 FROM thread_splits y WHERE y.thread_id=parent.id OR
        (y.from_thread=parent.id AND y.position=x.position AND y.thread_id<>child.id))
      AND NOT EXISTS (SELECT 1 FROM thread_places WHERE thread_id=child.id AND
        (why<>'split' OR place_thread<>parent.id OR (from_thread IS NOT NULL AND from_thread<>parent.id)))
      AND NOT EXISTS (SELECT 1 FROM thread_parents WHERE child_thread IN (parent.id,child.id))
      AND NOT EXISTS (SELECT 1 FROM apexes WHERE thread_id IN (parent.id,child.id))
      AND NOT EXISTS (SELECT 1 FROM session_reservations WHERE thread IN (parent.id,child.id))
      AND NOT EXISTS (SELECT 1 FROM journal_accounts WHERE thread=child.id OR session=f.id OR conversation=b.conversation_id)
      AND NOT EXISTS (SELECT 1 FROM journal_accounts WHERE (thread=parent.id OR session=p.id OR conversation=a.conversation_id)
        AND (thread<>parent.id OR session<>p.id OR conversation<>a.conversation_id OR owner<>?))
      AND NOT EXISTS (SELECT 1 FROM thread_splits y JOIN journal_accounts other ON other.thread=y.thread_id
        WHERE y.from_thread=parent.id AND other.owner<>?)`)
    .all(JSON.stringify(actor), JSON.stringify({ kind: "service", name: "migration" }), owner, owner)
  return rows.flatMap(row => {
    const pair = Pair.safeParse(row).data
    return pair && splitThreadId(pair.source, pair.session) === pair.thread ? [pair] : []
  })
}
