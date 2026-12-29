import { z } from "zod"

type ProjectSource = { label: string; thread?: string }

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
  if (!source.trimStart().startsWith("{")) return { label: source }
  const unavailable = { label: "Source unavailable" }
  try {
    const pointer = PointerSchema.safeParse(JSON.parse(source)).data
    if (!pointer || pointer.revision !== revision) return unavailable
    const label = pointer.kind === "decision" ? "Saved decision" : "Thread excerpt"
    if (!pointer.thread) return { label }
    return members.has(pointer.thread) ? { label, thread: pointer.thread } : unavailable
  } catch {
    return unavailable
  }
}
