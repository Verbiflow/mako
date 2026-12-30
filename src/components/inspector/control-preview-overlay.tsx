import { useEffect, useRef, useState } from "react"
import { MonitorIcon } from "lucide-react"
import { CodePiece } from "@/components/ui/code-piece"
import { controlCardCode } from "@/desk/pieces"
import { controlPreviewStore, useControlPreview, zoomControlPreview } from "@/state/control-preview"
import { cn } from "@/lib/utils"

/**
 * The live view of what a Thread's agent drives, anchored in its transcript's top-right corner: the picture itself,
 * its edges exactly the picture's (no band around it), with small marks over it. The containing timeline owns its
 * position; this never creates a system window or portal.
 */
export function ControlPreviewOverlay({
  conversationId,
}: {
  conversationId?: string
}) {
  return conversationId ? (
    <TaskPreview key={conversationId} id={conversationId} />
  ) : null
}

function TaskPreview({ id }: { id: string }) {
  const activity = useControlPreview((state) => state.activities[id])
  const zoomed = useControlPreview((state) => state.zoomed === id)
  const [collapsed, setCollapsed] = useState(false)
  const boundary = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  /** The card's own shrink, which starts from where it's drawn; without a card, the store alone. */
  const shrinkCard = useRef<(() => void) | null>(null)
  const shrink = () => (shrinkCard.current ? shrinkCard.current() : zoomControlPreview(null))
  useEffect(() => {
    const node = boundary.current
    if (!node) return
    let intersecting = false
    const update = () => setVisible(intersecting && !document.hidden)
    const observer = new IntersectionObserver(([entry]) => {
      intersecting = entry?.isIntersecting ?? false
      update()
    })
    observer.observe(node)
    document.addEventListener("visibilitychange", update)
    return () => {
      observer.disconnect()
      document.removeEventListener("visibilitychange", update)
    }
  }, [])
  useEffect(
    () => () => {
      if (controlPreviewStore.get().zoomed === id) zoomControlPreview(null)
    },
    [id]
  )
  useEffect(() => {
    if (!zoomed) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      shrink()
    }
    document.addEventListener("keydown", escape, true)
    return () => document.removeEventListener("keydown", escape, true)
  }, [zoomed])
  // One layer over the whole transcript, inert but for what it holds: the card in the corner, or enlarged in the
  // middle over a scrim. The card moves between the two by FLIP, so the layer itself never changes its box.
  return (
    <div
      ref={boundary}
      data-control-preview-task={id}
      data-zoomed={zoomed || undefined}
      className={cn(
        "pointer-events-none absolute inset-0 flex [container-type:size]",
        zoomed ? "z-30 items-center justify-center p-6" : "z-20 items-start justify-end p-4"
      )}
    >
      <div
        aria-hidden
        data-open={zoomed || undefined}
        className="control-preview-scrim absolute inset-0 bg-shell/40 backdrop-blur-[2px]"
        onPointerDown={shrink}
      />
      {collapsed && !zoomed ? (
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          className="control-preview-pill glass-control pressable pointer-events-auto flex h-7 items-center gap-1.5 px-2.5 text-label text-muted-foreground hover:text-foreground"
        >
          <MonitorIcon className="size-3" />
          Show preview
        </button>
      ) : (
        (visible || zoomed) &&
        activity && (
          <CodePiece code={controlCardCode} what="Control preview">
            {({ PreviewCard }) => <PreviewCard id={id} zoomed={zoomed} shrinkRef={shrinkCard} onClose={() => setCollapsed(true)} />}
          </CodePiece>
        )
      )}
    </div>
  )
}
