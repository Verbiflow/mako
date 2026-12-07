import type { onDraftsFlush, savedAttachment as savedAttachmentOf, storageKey as storageKeyOf, writeDraftStorage as writeDraft } from "@/lib/draft-persistence"
import type { draftsStore, SessionDraft } from "@/state/drafts"

/** A change is written this long after the last key, so a stream of keys writes once... */
const WRITE_AFTER_MS = 250
/** ...and never later than this after the first change it holds, so a crash mid-paragraph loses at most this much. */
const WRITE_WITHIN_MS = 2_000

/**
 * Keeps the drafts in storage as `drafts.ts` lays them out: each change written a quarter second after the last, within two seconds of steady typing, and at once
 * when the page hides or goes and before Quit or an update (`assertDraftsSaved`). Loaded after the first paint.
 * What it works with is handed in by `drafts.ts`, not imported: a chunk that imports nothing leaves the modules the
 * first paint loads where they are, where importing them split them into chunks of their own.
 */
export function startWritingDrafts(
  store: typeof draftsStore,
  /** What the index held at start, if it held anything, and the drafts it named. */
  restored: ReturnType<typeof draftsStore.get> | undefined,
  [legacyKey, indexKey, draftPrefix]: readonly [string, string, string],
  writeDraftStorage: typeof writeDraft,
  storageKey: typeof storageKeyOf,
  savedAttachment: typeof savedAttachmentOf,
  onFlush: typeof onDraftsFlush
): void {
  /** What storage holds: each draft's record, by reference, and the index as written. */
  const keyed = (drafts: SessionDraft[]) => new Map(drafts.map((draft) => [draft.key, draft]))
  const indexOf = (state: ReturnType<typeof draftsStore.get>, drafts: Map<string, SessionDraft>) =>
    JSON.stringify({ keys: [...drafts.keys()], queueEdits: state.queueEdits, rejected: state.rejected.map((draft) => ({ ...draft, attachments: draft.attachments.map(savedAttachment) })) })
  let writtenDrafts = keyed(restored?.drafts ?? [])
  let writtenIndex = restored ? indexOf(restored, writtenDrafts) : ""
  let timer: ReturnType<typeof setTimeout> | undefined
  let heldSince: number | undefined
  /**
   * Writes what changed since the last write: each draft whose record changed, then the index when it did, then a
   * draft gone removed once the index stops naming it, so a crash between them never leaves the index naming nothing.
   * The drafts kept the old way, in one value, go once the index holds them.
   */
  const remove = (key: string) => {
    try {
      localStorage.removeItem(storageKey(key))
    } catch {
      // A value left behind is one the index no longer names: never read.
    }
  }
  const write = () => {
    clearTimeout(timer)
    timer = heldSince = undefined
    const state = store.get()
    const drafts = keyed(state.drafts)
    for (const [key, draft] of drafts) if (writtenDrafts.get(key) !== draft) writeDraftStorage(draftPrefix + key, JSON.stringify(draft))
    const index = indexOf(state, drafts)
    if (index !== writtenIndex && writeDraftStorage(indexKey, index)) remove(legacyKey)
    for (const key of writtenDrafts.keys()) if (!drafts.has(key)) remove(draftPrefix + key)
    writtenDrafts = drafts
    writtenIndex = index
  }
  store.subscribe(() => {
    const now = Date.now()
    heldSince ??= now
    clearTimeout(timer)
    timer = setTimeout(write, Math.min(WRITE_AFTER_MS, heldSince + WRITE_WITHIN_MS - now))
  })
  const flush = () => {
    if (timer !== undefined) write()
  }
  onFlush(flush)
  if (globalThis.window && globalThis.document) {
    window.addEventListener("pagehide", flush)
    window.addEventListener("beforeunload", flush)
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flush()
    })
  }
  // Whatever changed before this was loaded, and the drafts kept the old way, are written now.
  write()
}
