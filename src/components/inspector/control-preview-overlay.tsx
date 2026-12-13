import { NativeControlPreview } from "./native-control-preview"
import { ControlPreviewImage } from "./control-preview-image"
import { RemoteControlPreview } from "./remote-control-preview"
import { DeskControlPreview } from "./desk-control-preview"
import { ControlPreviewPointer } from "./control-preview-pointer"
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type RefObject } from "react"
import { Maximize2Icon, Minimize2Icon, MonitorIcon, SquareIcon, XIcon } from "lucide-react"
import {
  controlPreviewStore,
  controlPreviewKey,
  useControlPreview,
  watchControlPreview,
  zoomControlPreview,
} from "@/state/control-preview"
import {
  controlPreviewRateDescription,
  type ControlPreviewRate,
} from "@/lib/control-preview-painter"
import { controlPreviewSize, type Size } from "@/lib/control-preview-decoder"
import { EASE_OUT, EASE_SWIFT, motionMs, reducedMotion } from "@/lib/motion"
import { cn } from "@/lib/utils"
import { useToolSteps } from "@/state/tool-steps"
import { acp } from "@/state/acp"
import { useAcpConversation } from "@/state/acp-state"
import { LiveMark } from "@/components/ui/live-mark"
import { HarnessIcon } from "@/components/ui/provider-icon"
import type { LiveMarkState } from "@/lib/live-mark-state"

/** Before the first picture says its shape, the card holds a laptop screen's. */
const DEFAULT_RATIO = 16 / 10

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
          <PreviewCard
            id={id}
            zoomed={zoomed}
            shrinkRef={shrinkCard}
            onClose={() => setCollapsed(true)}
          />
        )
      )}
    </div>
  )
}

/** A box relative to the layer the card sits in, so the pane moving under it doesn't read as the card moving. */
interface Place {
  x: number
  y: number
  width: number
  height: number
}

function placeOf(node: HTMLElement): Place | undefined {
  const layer = node.parentElement?.getBoundingClientRect()
  const box = node.getBoundingClientRect()
  if (!layer || !box.width || !box.height) return undefined
  return { x: box.left - layer.left, y: box.top - layer.top, width: box.width, height: box.height }
}

function PreviewCard({
  id,
  zoomed,
  shrinkRef,
  onClose,
}: {
  id: string
  zoomed: boolean
  /** Set to this card's shrink while it's mounted, for Esc and a press outside it. */
  shrinkRef: RefObject<(() => void) | null>
  onClose: () => void
}) {
  const preview = useControlPreview((state) => state.previews[id])
  // The newest caption (`say`) of the running call, while it runs: what the agent says it is doing, over its live view.
  const caption = useToolSteps((state) => state.running[id]?.steps.findLast((step) => step.say)?.say)
  useEffect(() => watchControlPreview(id), [id])
  const error = useControlPreview((state) => state.errors[id])
  // Who drives it: this transcript's own conversation, by its harness and whether its turn runs.
  const harness = useAcpConversation(id, (conversation) => conversation?.harness)
  const session = useAcpConversation(id, (conversation) => (conversation?.kind === "live" ? conversation.session.status : undefined))
  const canceling = useAcpConversation(id, (conversation) => conversation?.kind === "live" && conversation.canceling)
  const [rate, setRate] = useState<ControlPreviewRate | null>(null)
  const [reported, setReported] = useState<Size | undefined>(undefined)
  const card = useRef<HTMLElement>(null)
  const enlarge = useRef<HTMLButtonElement>(null)
  /** Where the card was drawn before a change of size or place; the change then starts from there. */
  const from = useRef<Place | undefined>(undefined)
  /** Where it was last laid out at rest, for a change no click announced (the picture's shape). */
  const rest = useRef<Place | undefined>(undefined)
  const flight = useRef<Animation | null>(null)
  const wasZoomed = useRef(false)
  const zoom = (next: boolean) => {
    if (card.current) from.current = placeOf(card.current)
    zoomControlPreview(next ? id : null)
  }
  useLayoutEffect(() => {
    shrinkRef.current = () => zoom(false)
    return () => {
      shrinkRef.current = null
    }
  })
  const frame = preview?.frame
  const frameSize = frame ? controlPreviewSize(frame) : null
  const size = reported ?? frameSize ?? undefined
  const ratio = size ? size.width / size.height : DEFAULT_RATIO
  // The card takes the picture's shape, so a new tab or a resized window reshapes it from where it was.
  const onSize = (next: Size) => {
    if (next.width === reported?.width && next.height === reported.height) return
    from.current ??= rest.current
    setReported(next)
  }
  useLayoutEffect(() => {
    const node = card.current
    const was = wasZoomed.current
    wasZoomed.current = zoomed
    // A zoom another view asked for (the side panel's Enlarge) starts from where the card last rested.
    const first = from.current ?? (was !== zoomed ? rest.current : undefined)
    from.current = undefined
    if (!node) return
    // Enlarged, the card itself takes focus: its name says what it is, and Esc shrinks it. Shrunk again, focus goes
    // back to what enlarged it.
    if (zoomed && !was) node.focus({ preventScroll: true })
    else if (!zoomed && was && (node.contains(document.activeElement) || document.activeElement === document.body))
      enlarge.current?.focus({ preventScroll: true })
    const settle = () => {
      rest.current = placeOf(node)
      delete node.dataset.flying
    }
    if (!first || reducedMotion()) return settle()
    // From where it's drawn now, mid-flight included: a second press turns it around rather than jumping.
    flight.current?.cancel()
    const last = placeOf(node)
    if (!last) return settle()
    const dx = first.x - last.x
    const dy = first.y - last.y
    const sx = first.width / last.width
    const sy = first.height / last.height
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sx - 1) < 0.002 && Math.abs(sy - 1) < 0.002) return settle()
    const animation = node.animate(
      [
        { transformOrigin: "0 0", transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
        { transformOrigin: "0 0", transform: "none" },
      ],
      { duration: motionMs(zoomed ? "panel" : "panel-out"), easing: EASE_OUT }
    )
    flight.current = animation
    // The marks are laid out for where the card lands; scaled with it they'd swell or shrink on the way, so they wait
    // and fade in once it rests.
    node.dataset.flying = ""
    void animation.finished.then(settle, () => {})
  }, [zoomed, ratio])
  useEffect(() => {
    const node = card.current
    if (!node) return
    // A pane that resizes reflows the card; where it rests now is where the next change starts.
    const observer = new ResizeObserver(() => {
      if (flight.current?.playState !== "running") rest.current = placeOf(node)
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const hide = () => {
    const node = card.current
    if (!node || reducedMotion()) return onClose()
    flight.current?.cancel()
    // It goes the way it came: toward its corner, where the Show preview button then stands.
    flight.current = node.animate([{ opacity: 1, scale: 1 }, { opacity: 0, scale: 0.96 }], {
      duration: motionMs("menu-out"),
      easing: EASE_SWIFT,
      fill: "forwards",
    })
    void flight.current.finished.then(onClose, () => {})
  }
  const activity = preview?.activity
  const nativeWindow = preview?.window
  const video = preview?.video === true
  // A failed read is news only over a picture; alone it would flash a card in
  // every finished task the host is slow to answer for.
  if (!frame && !nativeWindow && !video) return null
  const surface = activity?.kind === "browser" ? "Browser" : "Computer"
  const paused = preview?.paused === true
  // The conversation's own turn says whether it works; without one (a fixture, a Thread read from another device), the
  // activity does.
  const running = session === undefined ? activity?.status === "running" : session === "running"
  const working = !paused && running
  const failedAction = activity?.status === "error"
  const operation = activity?.operation.replaceAll("_", " ")
  const label = paused
    ? `${surface} · last view, not live`
    : [surface, operation, failedAction ? "last action failed" : working ? "working" : undefined]
        .filter(Boolean)
        .join(" · ")
  const mark: LiveMarkState = session === "failed" ? "failed" : working ? "working" : "idle"
  const media = "block size-full object-contain"
  // The media box is exactly the picture: its width is the picture's at the most the corner or the pane allows, and
  // its height follows by the picture's own ratio, so the picture fills it with no band on any side.
  // SAFETY: custom properties pass through React's style as named; CSSProperties lists only the standard ones.
  const mediaStyle = {
    "--preview-ratio": ratio,
    aspectRatio: `${ratio}`,
    // Container units measure inside the layer's padding. In a narrow pane the corner keeps a quarter of the width
    // for the conversation, and enlarging still makes it larger.
    width: zoomed
      ? "min(72rem, 100cqw, calc(100cqh * var(--preview-ratio)))"
      : "min(20rem, calc(13.5rem * var(--preview-ratio)), 75cqw)",
  } as CSSProperties
  return (
    <section
      ref={card}
      aria-label={paused ? "Control preview, last view" : "Live control preview"}
      data-zoomed={zoomed || undefined}
      data-slide-anchor="end"
      tabIndex={-1}
      className="control-preview-card outline-none group pointer-events-auto relative shrink-0 overflow-hidden bg-background text-popover-foreground"
    >
      <div
        data-control-preview-media=""
        style={mediaStyle}
        className={cn(
          "relative *:absolute *:inset-0 *:size-full",
          "transition-[filter,opacity] duration-300 ease-out motion-reduce:transition-none",
          paused && "opacity-80 saturate-[.35]"
        )}
      >
        {nativeWindow ? (
          <NativeControlPreview
            key={controlPreviewKey(preview)}
            sourceId={preview.activity.sourceId}
            id={id}
            poster={frame ?? undefined}
            className={media}
            onSize={onSize}
          />
        ) : video ? (
          <RemoteControlPreview
            key={controlPreviewKey(preview)}
            id={id}
            label={paused ? "Last view of the tab this task used" : "Live view of the tab this task is using"}
            className={media}
            onRate={setRate}
            onSize={onSize}
          />
        ) : preview?.page !== undefined && !paused ? (
          <DeskControlPreview
            key={controlPreviewKey(preview)}
            sourceId={preview.activity.sourceId}
            id={id}
            page={preview.page}
            frame={frame ?? undefined}
            label="Live view of the tab this task is using"
            className={media}
            onRate={setRate}
            onSize={onSize}
          />
        ) : (
          frame && (
            <ControlPreviewImage
              key={controlPreviewKey(preview)}
              frame={frame}
              label={paused ? "Last view of the tab this task used" : "Live view of the tab this task is using"}
              className={media}
              onRate={setRate}
            />
          )
        )}
        {/* The agent's pointer, for every kind (a tab's from its input, an app window's from the driver's clicks): a last
            child of this box, which is exactly the displayed picture, so it lands on the pixels it names. */}
        {activity ? <ControlPreviewPointer key={activity.sourceId} sourceId={activity.sourceId} id={id} live={!paused} /> : null}
      </div>
      {zoomed ? null : (
        <button
          ref={enlarge}
          type="button"
          aria-label="Enlarge preview"
          onClick={() => zoom(true)}
          className="absolute inset-0 cursor-zoom-in focus-visible:outline-none"
        />
      )}
      {/* Who drives it and how it stands, as the fin every Thread wears; the operation's name is its tooltip and
          accessible name, and words only when the card is enlarged or the view is not live. */}
      <div
        role="status"
        aria-label={label}
        title={label}
        className="control-preview-mark glass-control pointer-events-none absolute top-2 left-2 flex h-6 items-center gap-1.5 pr-2 pl-1 text-label text-muted-foreground"
      >
        <LiveMark state={mark} motion="tool" size={16} cut="var(--popover)" label={label}>
          {harness ? <HarnessIcon harness={harness} /> : null}
        </LiveMark>
        {failedAction && !paused ? <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-negative" /> : null}
        {paused ? <span>Last view</span> : null}
        {zoomed && operation && !paused ? (
          <span className="max-w-64 truncate first-letter:uppercase">{operation}</span>
        ) : null}
      </div>
      <div
        className={cn(
          "control-preview-mark glass-control absolute top-2 right-2 flex items-center",
          "transition-opacity duration-(--duration-tooltip) ease-out",
          zoomed
            ? "opacity-100"
            : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
        )}
      >
        {running && session !== undefined ? (
          <CardAction
            label="Stop"
            title="Stop this Thread’s turn"
            data-control-preview-stop=""
            disabled={canceling}
            onClick={() => void acp.cancelConversation(id)}
          >
            <SquareIcon className="fill-current" />
          </CardAction>
        ) : null}
        {zoomed ? (
          <CardAction label="Shrink preview" title="Shrink (Esc)" onClick={() => zoom(false)}>
            <Minimize2Icon />
          </CardAction>
        ) : (
          <>
            <CardAction label="Enlarge" title="Enlarge over the chat" tabIndex={-1} onClick={() => zoom(true)}>
              <Maximize2Icon />
            </CardAction>
            <CardAction label="Hide preview" title="Hide" onClick={hide}>
              <XIcon />
            </CardAction>
          </>
        )}
      </div>
      {caption && working && !error ? (
        <span
          key={caption}
          role="status"
          data-control-preview-say
          className="control-preview-mark control-preview-caption glass-control pointer-events-none absolute inset-x-2 bottom-2 mx-auto flex h-6 w-fit max-w-[calc(100%_-_1rem)] items-center px-2 text-label text-foreground"
        >
          <span className="min-w-0 truncate">{caption}</span>
        </span>
      ) : rate && !error && !paused && (
        <span
          data-control-preview-rate
          title={controlPreviewRateDescription(rate)}
          className="control-preview-mark glass-control tabular pointer-events-none absolute bottom-2 left-2 flex h-6 items-center px-2 text-label text-muted-foreground"
        >
          {rate.shown} of {rate.full} fps
        </span>
      )}
      {/* A look that failed leaves the view before it, said with the time it was taken; the next look replaces both. */}
      {error && preview?.frame ? (
        <span
          role="status"
          data-control-preview-stale
          className="control-preview-mark glass-control tabular pointer-events-none absolute bottom-2 left-2 flex h-6 items-center px-2 text-label text-muted-foreground"
        >
          {`As of ${new Date(preview.frame.capturedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}`}
        </span>
      ) : null}
      {working && (
        <span aria-hidden className="control-preview-rim">
          <span />
        </span>
      )}
    </section>
  )
}

/**
 * A control over the picture: `IconAction`'s ghost look at its smallest size, named by its title rather than a Radix
 * tooltip, which the card's moving, mounting and unmounting controls kept re-opening and closing in a render loop.
 */
function CardAction({ label, className, children, ...props }: ComponentProps<"button"> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      className={cn(
        "pressable flex size-6 items-center justify-center text-muted-foreground",
        "transition-[transform,background-color,color] duration-(--duration-press) ease-out",
        "hover:not-disabled:bg-fill-hover hover:not-disabled:text-foreground disabled:opacity-40",
        "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        "[&_svg]:pointer-events-none [&_svg]:size-3.5 [&_svg]:shrink-0",
        className
      )}
      {...props}
    >
      {children}
    </button>
  )
}
