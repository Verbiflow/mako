import { existsSync } from "node:fs"
import { join } from "node:path"
import { ReadOnlyConnection } from "@mako/sessions/read-only-sqlite"
import type { UsageHarness } from "./summary.js"

/** The times a Session ran elsewhere, plus the newest call here seen during this summary. */
export interface MovedSession {
  away: { after: number; through: number }[]
  lastHere?: number
}

export type MovedSessions = Map<string, Map<string, MovedSession>>

/**
 * A move writes the old calls into the receiving harness's store. The Thread store keeps the same release on
 * both sides. Order releases by Session generation, then use their times to assign calls to the place that ran
 * them. On a first arrival the whole prefix came from elsewhere. On a return the prefix up to our own release
 * is still ours. Refusals and cancellations never transfer ownership.
 *
 * Read only the window's confirmed handoffs and their indexed bindings. The clock on a copied file and the
 * order it appeared in the ledger say nothing about where its calls ran.
 */
export function movedSessions(userRoot: string, since: number, harnesses: readonly UsageHarness[]): MovedSessions {
  const moved: MovedSessions = new Map()
  const path = join(userRoot, "threads.sqlite")
  if (!existsSync(path)) return moved
  const connection = new ReadOnlyConnection(path)
  try {
    const labels = new Map(harnesses.map(({ provider, label }) => [provider, label]))
    const recorded = harnesses.filter((harness) => !harness.history).map((harness) => harness.label)
    const rows = connection.database.prepare(`
      WITH releases AS (
        SELECT json_extract(s.value, '$.id') AS session,
          json_extract(s.value, '$.generation') AS generation,
          json_extract(m.handoff, '$.releasedAt') AS released,
          m.source_kind = json_extract(self.value, '$.kind') AND
            m.source_id = coalesce(json_extract(self.value, '$.device'), json_extract(self.value, '$.runtime')) AS outgoing
        FROM store_meta self, moves m, json_each(m.handoff, '$.sessions') s
        WHERE self.key = 'self' AND m.phase = 'arrived' AND m.updated_at >= ?
      ), spans AS (
        SELECT session, outgoing, released,
          lag(released, 1, 0) OVER (PARTITION BY session ORDER BY generation) AS previous
        FROM releases
      ), arrivals AS (
        SELECT session, previous, released FROM spans WHERE NOT outgoing
      )
      SELECT a.previous, a.released, l.harness, l.native_id AS id FROM arrivals a
        JOIN locators l ON l.session_id = a.session WHERE l.native_id IS NOT NULL
      UNION SELECT a.previous, a.released, c.harness, c.native_id FROM arrivals a
        JOIN native_claims c ON c.session_id = a.session
      UNION SELECT a.previous, a.released, NULL, j.conversation_id FROM arrivals a
        JOIN journals j ON j.session_id = a.session
    `).iterate(since)
    for (const row of rows) {
      const sources = row.harness === null ? recorded : [labels.get(String(row.harness))]
      for (const source of sources) {
        if (!source) continue
        const sessions = moved.get(source) ?? new Map<string, MovedSession>()
        const id = String(row.id)
        const session: MovedSession = sessions.get(id) ?? { away: [] }
        session.away.push({ after: Number(row.previous), through: Number(row.released) })
        sessions.set(id, session)
        moved.set(source, sessions)
      }
    }
    return moved
  } finally {
    connection.close()
  }
}
