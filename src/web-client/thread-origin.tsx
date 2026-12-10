import { useEffect } from "react"
import { CornerLeftUpIcon, GitForkIcon, SplitIcon } from "lucide-react"
import type { ThreadOrigin } from "@mako/host/contracts/thread-origins"
import { useWebClient } from "./client"
import { ownerCall, type Owner } from "./start"
import { ownerOf, type WebSession, type WebThread } from "./threads"
import { useThread } from "./use-thread"
import { createHook, createStore } from "@/state/store"

const WHY = {
  fork: { words: "Forked from", Icon: GitForkIcon },
  split: { words: "Split from", Icon: SplitIcon },
  new: { words: "Opened beside", Icon: CornerLeftUpIcon },
} satisfies Record<ThreadOrigin["why"], { words: string; Icon: typeof GitForkIcon }>

/** Where each Thread came from, as its owner said: asked once a Thread per page, since it never changes. */
const originsStore = createStore<{ byThread: Readonly<Record<string, ThreadOrigin | null>> }>({ byThread: {} })
const useOrigins = createHook(originsStore)
const asked = new Set<string>()

function useOrigin(thread: WebThread, session: WebSession): ThreadOrigin | null | undefined {
  const client = useWebClient()
  const quiet = session.quietSince !== undefined
  // The owner by its kind and ID, so a list update that makes the same owner anew doesn't ask again.
  const { kind, id } = ownerKey(ownerOf(session))
  useEffect(() => {
    if (quiet || asked.has(thread.id)) return
    asked.add(thread.id)
    const owner: Owner = kind === "cloud" ? { kind, threadId: id } : { kind, deviceId: id }
    void ownerCall<ThreadOrigin | null>(client.gateway, client.deviceId, owner, "mako:thread-origin", [thread.id], { passive: true }).then(
      (found) => originsStore.set((state) => ({ byThread: { ...state.byThread, [thread.id]: found } })),
      () => asked.delete(thread.id),
    )
  }, [client, thread.id, quiet, kind, id])
  return useOrigins((state) => state.byThread[thread.id])
}

function ownerKey(owner: Owner): { kind: Owner["kind"]; id: string } {
  return owner.kind === "cloud" ? { kind: owner.kind, id: owner.threadId } : { kind: owner.kind, id: owner.deviceId }
}

/**
 * Under a Thread's bar, when it came from another: "Forked from …", "Split from …" or "Opened beside …", which opens
 * that Thread, where the Fins it started stay. A Thread is one conversation (`docs/one-conversation.md`).
 */
export function OriginCrumb({ thread, session, onOpen }: { thread: WebThread; session: WebSession; onOpen: (thread: string) => void }) {
  const origin = useOrigin(thread, session)
  const source = useThread(origin?.from ?? "")
  if (!origin) return null
  const name = source?.title ?? origin.fromTitle ?? "another Thread"
  const { words, Icon } = WHY[origin.why]
  const label = `${words} ${name}`
  return (
    <nav aria-label="Where this Thread came from" data-thread-origin={origin.why} className="flex shrink-0 items-center px-2 text-label text-faint">
      {source && !origin.gone ? (
        <button type="button" title={`Open ${name}. The Fins it started stay with it.`} onClick={() => onOpen(source.id)} className="web-origin-crumb text-muted-foreground">
          <Icon aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{label}</span>
        </button>
      ) : (
        <span className="web-origin-crumb">
          <Icon aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{label}</span>
        </span>
      )}
    </nav>
  )
}
