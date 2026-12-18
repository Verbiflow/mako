import { z } from "zod"
import type { MethodTable } from "../base/methods.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { ThreadTitleEntry } from "../contracts/thread-titles.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import type { ThreadStore } from "./store.js"

const TitleSchema = z.string().max(400)
const ImportSchema = z.lazy(() => z.array(z.object({ thread: ThreadIdSchema, title: TitleSchema })).max(5_000))

/**
 * Threads' names for every window: the ones to draw, a generated title
 * among them (`ThreadTitler`), a person's rename of a whole Thread (or
 * dropping its name with `null`, so the row shows its first Session's title
 * again), and a window's renames from before the store kept them. Every
 * change is told to every window as `thread-titles`.
 */
export function declareThreadTitleMethods(methods: MethodTable, input: {
  store: ThreadStore | null
  emit(event: HostEvent): void
  /** Asks the Thread's generated title again (`ThreadTitler.regenerate`); the entry written, which it tells every window itself. */
  regenerate?(thread: ThreadId): Promise<ThreadTitleEntry | undefined>
}) {
  const { store, emit } = input
  const tell = (titles: ThreadTitleEntry[]) => {
    if (titles.length) emit({ type: "thread-titles", titles })
  }
  methods.handle("mako:thread-titles", (): ThreadTitleEntry[] => store?.titles() ?? [])
  methods.handle("mako:thread-rename", (operationId: string, thread: string, title: string | null, original?: string): ThreadTitleEntry => {
    if (!store) throw new Error("This Mako couldn't open its Thread store, so it can't rename a Thread.")
    const operation = z.string().uuid().parse(operationId)
    const id = ThreadIdSchema.parse(thread)
    const named = TitleSchema.nullable().parse(title)
    const entry = named === null
      ? store.clearThreadTitle({ operationId: operation, thread: id, actor: store.person() })
      : store.titleEntry(store.renameThread({ operationId: operation, thread: id, title: named, original: TitleSchema.optional().parse(original), actor: store.person() }).id)
    if (!entry) throw new Error("That Thread no longer exists")
    tell([entry])
    return entry
  })
  // The person asks for a new generated title: never over a name somebody chose. Null when none came back.
  methods.handle("mako:thread-title-regenerate", async (thread: string): Promise<ThreadTitleEntry | null> => {
    if (!input.regenerate) throw new Error("This Mako doesn't generate titles.")
    return (await input.regenerate(ThreadIdSchema.parse(thread))) ?? null
  })
  methods.handle("mako:thread-titles-import", (entries: ReadonlyArray<{ thread: string; title: string }>): ThreadTitleEntry[] => {
    if (!store) return []
    const imported = store.importThreadTitles(ImportSchema.parse(entries))
    tell(imported)
    return imported
  })
}
