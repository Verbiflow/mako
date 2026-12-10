import { CornerLeftUpIcon, GitForkIcon, SplitIcon } from "lucide-react"
import type { ThreadOrigin } from "@mako/host/contracts/thread-origins"
import { useApexView } from "@/state/apex-fins"
import { ORIGIN_WORDS, useThreadName, useThreadOrigin } from "@/state/thread-origins"
import { openThreadById, useOnScreen } from "@/state/thread-sessions"

const WHY = {
  fork: { words: ORIGIN_WORDS.fork, Icon: GitForkIcon },
  split: { words: ORIGIN_WORDS.split, Icon: SplitIcon },
  new: { words: ORIGIN_WORDS.new, Icon: CornerLeftUpIcon },
} satisfies Record<ThreadOrigin["why"], { words: string; Icon: typeof GitForkIcon }>

/**
 * Over a Thread that came from another (a fork, a Thread opened beside one, one a split took out of an older Thread):
 * where it came from, which opens it. A Thread is one conversation, so the Fins its source started stay with the source.
 */
export function ThreadOriginCrumb() {
  const here = useOnScreen()
  const thread = here.draft ? undefined : here.thread
  // A Fin open in its Apex has the Apex's breadcrumb over it instead (`ChildBreadcrumb`).
  const finInApex = useApexView((state) => state.open !== null && state.open.child === thread)
  const origin = useThreadOrigin(finInApex ? undefined : thread)
  const listed = useThreadName(origin?.from)
  if (!origin || finInApex) return null
  const name = listed ?? origin.fromTitle ?? "another Thread"
  const { words, Icon } = WHY[origin.why]
  const label = `${words} ${name}`
  return (
    <nav aria-label="Where this Thread came from" data-thread-origin={origin.why} className="flex h-8 shrink-0 items-center px-2 text-label whitespace-nowrap text-faint">
      {origin.gone ? (
        <span title="That Thread is gone" className="flex min-w-0 items-center gap-1 px-1">
          <Icon aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{label}</span>
        </span>
      ) : (
        <button
          type="button"
          title={`Open ${name}. The Fins it started stay with it.`}
          onClick={() => openThreadById(origin.from)}
          className="pressable flex h-6 min-w-0 items-center gap-1 px-1 text-muted-foreground hover:bg-fill-hover hover:text-foreground"
        >
          <Icon aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{label}</span>
        </button>
      )}
    </nav>
  )
}
