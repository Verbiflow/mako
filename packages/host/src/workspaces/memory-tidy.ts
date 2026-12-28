import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { MemoryFiles, MemoryFilesSchema } from "../base/memory-files.js"
import { MemorySchema, type Memory, type MemoryScope } from "../contracts/memory.js"
import { memoryCandidates } from "../contracts/memory-recall.js"

/**
 * What Tidy memories' gate reads (`mako diagnostics memories`): the person's lessons on this device, from
 * `rule-layers.json`, read only, grouped where two or more look like they say the same thing or one may replace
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

/** `rule-layers.json` as far as this reads it: its lessons, each parsed on its own so one bad entry passes over. */
const LayersFileSchema = z.lazy(() => z.looseObject({ memories: z.array(z.unknown()).default([]), memoryFiles: MemoryFilesSchema.optional() }))

export async function readMemoryTidy(userRoot: string): Promise<MemoryTidyReading> {
  const raw = await readFile(join(userRoot, "rule-layers.json"), "utf8").catch(() => undefined)
  const list = raw ? new MemoryFiles(userRoot, raw).read(LayersFileSchema.parse(JSON.parse(raw))) : []
  const memories: Memory[] = list.flatMap((each) => MemorySchema.safeParse(each).data ?? [])
  const live = memories.filter((memory) => !memory.supersededBy)
  const byId = new Map(live.map((memory) => [memory.id, memory]))
  const candidates = memoryCandidates(live).slice(0, GROUPS_A_RUN)
  const groups = candidates.map((candidate): MemoryTidyGroup => {
    const lessons = candidate.ids.slice(0, LESSONS_A_GROUP).map((id) => byId.get(id)!)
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
  // Editing a lesson keeps its id. Reread changed words even when the same lessons still look alike.
  const content = groups.map((group) => group.lessons.map(({ id, topic, lesson }) => [id, topic, lesson]))
  const key = groups.length ? createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 16) : undefined
  return { kept: live.length, groups, ...(key && { key }) }
}
