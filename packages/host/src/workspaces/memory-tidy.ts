import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { z } from "zod"
import { MemoryFiles, memoryProjection, MemoryFilesSchema, memoryIndexPath } from "../base/memory-files.js"
import type { MemoryScope } from "../contracts/memory.js"
import { GATE_CONTEXT_LIMIT } from "./automation-defaults.js"
import { memoryCandidates } from "../contracts/memory-recall.js"

/**
 * What Tidy memories' gate reads (`mako diagnostics memories`): the person's lessons on this device, from
 * the scoped Markdown files or an older profile, read only, grouped where two or more look like they say the same thing or one may replace
 * another (`memoryCandidates`). Free and deterministic: a week with no such group costs no model call. The run's agent
 * decides each group, and proposes a merge for the person to approve; nothing here changes a lesson.
 */
interface MemoryTidyGroup {
  scope: MemoryScope
  /** The folder a folder scope's lessons are kept for: the merge's `folder`. */
  folder?: string
  lessons: { id: string; topic: string; lesson: string; saidBy?: "person" | "agent"; kind?: "lesson" | "decision"; confirmed: string }[]
}

export interface MemoryTidyReading {
  /** Lessons read, replaced ones left out. */
  kept: number
  groups: MemoryTidyGroup[]
  /** The groups' ids, hashed: the same groups next week are the same key, so a run already proposed on them is skipped. */
  key?: string
}

/** At most this many groups a run, and lessons a group shows, so the reading fits a run's gate context (16,000 characters). */
const GROUPS_A_RUN = 6
const LESSONS_A_GROUP = 4

const LayersFileSchema = z.lazy(() => z.object({
  version: z.literal(1),
  memories: z.array(z.unknown()).optional(),
  memoryFiles: MemoryFilesSchema.optional(),
}).transform((file, context) => memoryProjection(file, context)))

export async function readMemoryTidy(userRoot: string, covered: ReadonlySet<string> = new Set()): Promise<MemoryTidyReading> {
  const path = memoryIndexPath(userRoot)
  const raw = path ? await readFile(path, "utf8") : undefined
  const memories = raw === undefined ? [] : new MemoryFiles(userRoot, raw).read(LayersFileSchema.parse(JSON.parse(raw)))
  const live = memories.filter((memory) => !memory.supersededBy)
  const byId = new Map(live.map((memory) => [memory.id, memory]))
  // Keep the first page and its key stable across upgrades. A large group continues with
  // the first lesson as an anchor so even a single remaining lesson has a comparison.
  const candidates = memoryCandidates(live)
  const pages = candidates.map(({ ids }) => ids.slice(0, LESSONS_A_GROUP))
  for (const { ids } of candidates) {
    for (let i = LESSONS_A_GROUP; i < ids.length; i += LESSONS_A_GROUP - 1)
      pages.push([ids[0]!, ...ids.slice(i, i + LESSONS_A_GROUP - 1)])
  }
  for (let offset = 0; offset < pages.length;) {
    const groups = pages.slice(offset, offset + GROUPS_A_RUN).map((ids): MemoryTidyGroup => {
      const lessons = ids.map(id => byId.get(id)!)
      const first = lessons[0]!
      return {
        scope: first.scope,
        ...(first.folder && { folder: first.folder }),
        lessons: lessons.map((memory) => ({
          id: memory.id, topic: memory.topic, lesson: memory.lesson,
          ...(memory.saidBy && { saidBy: memory.saidBy }), ...(memory.kind && { kind: memory.kind }),
          confirmed: new Date(memory.confirmedAt).toISOString().slice(0, 10),
        })),
      }
    })
    // Never cut a lesson in half. Reserve the exact space for the digest.
    while (groups.length && JSON.stringify({ kept: live.length, groups, key: "0".repeat(16) }).length > GATE_CONTEXT_LIMIT) groups.pop()
    if (!groups.length) throw new Error("A memory group is too large to compare safely. Shorten the lessons before running Tidy again.")
    offset += groups.length
    // Editing a lesson keeps its id. Reread changed words even when the same lessons still look alike.
    const content = groups.map((group) => group.lessons.map(({ id, topic, lesson }) => [id, topic, lesson]))
    const key = createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 16)
    if (!covered.has(key)) return { kept: live.length, groups, key }
  }
  return { kept: live.length, groups: [] }
}
