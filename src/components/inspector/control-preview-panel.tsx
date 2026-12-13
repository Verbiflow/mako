import { NativeControlPreview } from "./native-control-preview"
import { ControlPreviewImage } from "./control-preview-image"
import { RemoteControlPreview } from "./remote-control-preview"
import { DeskControlPreview } from "./desk-control-preview"
import { ControlPreviewPointer } from "./control-preview-pointer"
import { useEffect, useState } from "react"
import {
  controlPreviewRateDescription,
  type ControlPreviewRate,
} from "@/lib/control-preview-painter"
import { MonitorIcon, GlobeIcon, Maximize2Icon, SnowflakeIcon, SquareDashedMousePointerIcon } from "lucide-react"
import { Blank, IconAction } from "@/components/ui/kit"
import { Shimmer } from "@/components/ui/shimmer"
import { cn } from "@/lib/utils"
import { activeLiveAcp, useAcp } from "@/state/acp"
import { elementPicks, useElementPicks } from "@/state/element-picks"
import {
  controlPreviewKey,
  useControlPreview,
  watchControlPreview,
  zoomControlPreview,
} from "@/state/control-preview"

export function ControlPreviewPanel() {
  const conversationId = useAcp(
    (state) => activeLiveAcp(state)?.session.id ?? null
  )
  const preview = useControlPreview((state) =>
    conversationId ? state.previews[conversationId] : null
  )
  const error = useControlPreview((state) =>
    conversationId ? state.errors[conversationId] : null
  )
  useEffect(
    () => (conversationId ? watchControlPreview(conversationId) : undefined),
    [conversationId]
  )
  const [rate, setRate] = useState<ControlPreviewRate | null>(null)
  const activity = preview?.activity
  const frame = preview?.frame
  const browser = activity?.kind === "browser"
  const pickSource = preview?.pickSource
  const picking = useElementPicks((state) => Boolean(state.active))

  if (!frame && !activity)
    return (
      <section className="flex h-full flex-col" aria-label="Control preview">
        <Blank
          icon={<MonitorIcon />}
          title={conversationId ? "Nothing on screen yet" : "No live conversation"}
          body={
            conversationId
              ? "When the agent drives a browser tab or an app window, you watch it here."
              : "A running conversation's browser tab or app window shows here as the agent drives it."
          }
        />
      </section>
    )

  return (
    <section
      className="flex h-full min-h-0 flex-col"
      aria-label="Control preview"
    >
      <div data-control-header className="flex h-9 shrink-0 items-center gap-2 pr-2 pl-3 text-label">
        {browser ? (
          <GlobeIcon className="size-3.5 shrink-0 text-faint" />
        ) : (
          <MonitorIcon className="size-3.5 shrink-0 text-faint" />
        )}
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {browser ? "This task’s browser tab" : "This task’s app window"}
        </span>
        {activity ? (
          <span
            className={cn(
              "flex shrink-0 items-center gap-1.5",
              activity.status === "error" ? "text-negative" : "text-faint"
            )}
          >
            <span
              aria-hidden
              className={cn(
                "size-1.5 rounded-full",
                activity.status === "running"
                  ? "bg-positive"
                  : activity.status === "error"
                    ? "bg-negative"
                    : "bg-faint"
              )}
            />
            {activity.status === "running"
              ? <Shimmer text="Working" />
              : activity.status === "error"
                ? "Action failed"
                : "Last observed"}
          </span>
        ) : null}
        {browser && conversationId && pickSource && !error ? (
          <div className="flex items-center gap-0.5">
            <IconAction size="xs" label="Freeze and annotate" disabled={picking}
              onClick={() => void elementPicks.freeze({ conversation: conversationId, source: pickSource }, "This tab")}>
              <SnowflakeIcon />
            </IconAction>
            <IconAction
              size="xs"
              label={picking ? "Picking an element…" : "Pick an element"}
              tip={picking ? "Picking an element…" : "Pick an element: point at something in this tab to add it to your message"}
              data-control-pick
              data-on={picking || undefined}
              disabled={picking}
              onClick={() => void elementPicks.start({ conversation: conversationId, source: pickSource }, "this task’s tab")}
            >
              <SquareDashedMousePointerIcon />
            </IconAction>
          </div>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-1 pb-4">
        {conversationId && (preview?.window || frame || preview?.video) ? (
          <button
            type="button"
            aria-label="Enlarge over the chat"
            onClick={() => zoomControlPreview(conversationId)}
            className="group pressable relative block w-full cursor-zoom-in overflow-hidden bg-background [box-shadow:inset_0_0_0_0.5px_var(--hairline)]"
          >
            {preview?.window ? (
              <NativeControlPreview
                key={controlPreviewKey(preview)}
                sourceId={preview.activity.sourceId}
                id={conversationId}
                poster={frame ?? undefined}
                className="block h-auto w-full object-contain"
              />
            ) : preview?.video ? (
              <RemoteControlPreview
                key={controlPreviewKey(preview)}
                id={conversationId}
                className="block h-auto w-full object-contain"
                label="Browser tab on this task’s cloud machine"
                onRate={setRate}
              />
            ) : preview?.page !== undefined && !preview.paused ? (
              <DeskControlPreview
                key={controlPreviewKey(preview)}
                sourceId={preview.activity.sourceId}
                id={conversationId}
                page={preview.page}
                frame={frame ?? undefined}
                className="block h-auto w-full object-contain"
                label="Browser tab observed by this task"
                onRate={setRate}
              />
            ) : frame ? (
              <ControlPreviewImage
                key={controlPreviewKey(preview)}
                className="block h-auto w-full object-contain"
                frame={frame}
                label={`${browser ? "Browser tab" : "Application window"} observed by this task`}
                onRate={setRate}
              />
            ) : null}
            {/* Every kind: a tab's pointer comes from its input, an app window's from the driver's clicks. */}
            {activity ? <ControlPreviewPointer key={activity.sourceId} sourceId={activity.sourceId} id={conversationId} live={!preview?.paused} /> : null}
            <span
              aria-hidden
              className="glass-control absolute right-2 bottom-2 flex h-6 items-center gap-1 rounded-full px-2 text-label text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
            >
              <Maximize2Icon className="size-3" />
              Enlarge
            </span>
          </button>
        ) : null}
        <div className="mt-2.5 flex items-baseline gap-2 px-0.5 text-label">
          <span className="min-w-0 flex-1 truncate text-muted-foreground first-letter:uppercase">
            {activity
              ? activity.operation.replaceAll("_", " ")
              : "Waiting for the next observation"}
          </span>
          {rate ? (
            <span
              data-control-preview-rate
              title={controlPreviewRateDescription(rate)}
              className="tabular shrink-0 text-faint"
            >
              {rate.shown} of {rate.full} fps
            </span>
          ) : null}
          {frame ? (
            <span className="tabular shrink-0 text-faint" data-control-preview-stale={error ? "" : undefined}>
              {/* After a look that failed, the view on screen is the one before: its time says how old. */}
              {error ? "As of " : ""}
              {new Date(frame.capturedAt).toLocaleTimeString([], {
                hour: "numeric",
                minute: "2-digit",
                second: "2-digit",
              })}
            </span>
          ) : null}
        </div>

      </div>
    </section>
  )
}
