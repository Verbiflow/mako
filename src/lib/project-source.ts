import { z } from "zod"

type ProjectSource = { label: string; thread?: string; queue?: boolean }

const BatchIdSchema = z.uuid()
const PointerSchema = z.lazy(() => {
  const digest = z.string().regex(/^[a-f0-9]{64}$/)
  const common = { project: digest, revision: digest, thread: z.uuid().optional() }
  return z.discriminatedUnion("kind", [
    z.strictObject({ ...common, kind: z.literal("decision"), artifact: digest }),
    z.strictObject({ ...common, kind: z.literal("evidence"), artifact: z.uuid() }),
  ])
})

// The desk can open a known member. Only the history reader can resolve the excerpt itself.
export function projectSource(source: string, revision: string, members: ReadonlyMap<string, string>): ProjectSource {
  const unavailable = { label: "Source unavailable" }
  try {
    if (source.startsWith("queue/")) {
      const parts = source.split("/")
      if (parts.length !== 4 || !parts[1] || !parts[3] || !BatchIdSchema.safeParse(parts[2]).success) return unavailable
      return { label: `${decodeURIComponent(parts[3])} · ${decodeURIComponent(parts[1])}`, queue: true }
    }
    if (!source.trimStart().startsWith("{")) return { label: source }
    const pointer = PointerSchema.safeParse(JSON.parse(source)).data
    if (!pointer || pointer.revision !== revision) return unavailable
    const label = pointer.kind === "decision" ? "Saved decision" : "Thread excerpt"
    if (!pointer.thread) return { label }
    return members.has(pointer.thread) ? { label, thread: pointer.thread } : unavailable
  } catch {
    return unavailable
  }
}
