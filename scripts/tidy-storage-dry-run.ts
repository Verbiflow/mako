import { join, resolve } from "node:path"
import { lstatSync, readFileSync, realpathSync } from "node:fs"
import { z } from "zod"
import { familyRoot } from "@mako/host/workspaces/tidy-family"
import { checkpoint } from "./lib/tidy-dry-run"

const listing = z.object({
  thread: z.string().uuid(), parent: z.string().uuid().nullable(), done: z.number(), closed: z.number(),
})
const footprint = z.object({
  thread: z.string().uuid(), partial: z.boolean().optional(), measuredAt: z.number(),
  parts: z.object({ scratch: z.number(), data: z.number(), worktree: z.number() }),
})
const index = z.object({ version: z.literal(1), threads: z.array(footprint) })

function summary(root: string) {
  const rows = checkpoint(join(root, "threads.sqlite"), db => db.prepare(
    "SELECT t.id thread, p.parent_thread parent, k.status IS 'done' done, p.closed_at IS NOT NULL closed FROM threads t LEFT JOIN thread_parents p ON p.child_thread=t.id LEFT JOIN thread_marks k ON k.thread_id=t.id",
  ).all().map(row => listing.parse(row)))
  const byId = new Map(rows.map(row => [row.thread, row]))
  const path = join(root, "thread-footprints.json")
  const stat = lstatSync(path)
  if (!stat.isFile() || realpathSync(path) !== path || stat.size > 64 * 1024 ** 2) throw new Error("Unavailable")
  const { threads } = index.parse(JSON.parse(readFileSync(path, "utf8")))
  const groups = new Map<string, { done: boolean; closedFins: number; members: number; scratch: number; data: number; worktree: number; partial: number; oldest: number }>()
  for (const row of threads) {
    const id = familyRoot(row.thread, key => byId.get(key)?.parent ?? undefined)
    const group = groups.get(id) ?? { done: !!byId.get(id)?.done, closedFins: 0, members: 0, scratch: 0, data: 0, worktree: 0, partial: 0, oldest: row.measuredAt }
    group.members++
    group.closedFins += byId.get(row.thread)?.closed ?? 0
    group.partial += Number(!!row.partial)
    group.oldest = Math.min(group.oldest, row.measuredAt)
    group.scratch += row.parts.scratch
    group.data += row.parts.data
    group.worktree += row.parts.worktree
    groups.set(id, group)
  }
  return { basis: "Cached only. May be stale or incomplete. No reclaim authorization.", families: groups.size,
    largest: [...groups.values()].map(group => ({ ...group, bytes: group.scratch + group.data + group.worktree })).sort((a,b) => b.bytes - a.bytes).slice(0, 20) }
}

try {
  if (!process.argv[2]) throw new Error("Missing root")
  console.log(JSON.stringify(summary(resolve(process.argv[2])), null, 2))
} catch {
  console.error("Expected a stable local Threads checkpoint and footprint index. Pass USER_ROOT.")
  process.exitCode = 1
}
