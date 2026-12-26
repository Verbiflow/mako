import { personNow } from "@/state/screen-origin"
import { drivePath } from "@mako/protocol/local-folder"
import { IconAction } from "@/components/ui/kit"
import { ShareButton } from "@/components/share/share-button"
import { StillMark } from "@/components/transcript/message-avatar"
import { MakoMark } from "@/components/ui/mako-mark"
import { SessionTabList } from "@/components/stage/session-tabs"
import { OpenFinTab } from "@/components/stage/child-tabs"
import { useApexView } from "@/state/apex-fins"
import { Fragment, useCallback, useMemo, type ReactNode, type Ref } from "react"
import { observeVisibleRead } from "@/lib/visible-read"
import { threadAppDriver } from "@/state/thread-app"
import { BackgroundCheckout, CheckoutChip } from "@/components/stage/checkout-chip"
import { AppControl } from "@/components/stage/app-control"
import { onScreenTab, useOnScreen, useThreadTabs, type OnScreen } from "@/state/thread-sessions"
import { closeWorkbenchPane } from "@/state/session-panes"
import { activeAcp, useAcp } from "@/state/acp"
import { useSession } from "@/state/session"
import { useRemoteProjectDraft } from "@/state/run-place"
import { useWorktrees, workingFolder } from "@/state/worktrees"
import { useThreads } from "@/state/threads"
import { AGENT_TAB_ID, viewer, useViewer } from "@/state/viewer"
import { cn } from "@/lib/utils"
import { ClipboardListIcon, Columns2Icon, Rows2Icon, ScrollTextIcon, XIcon } from "lucide-react"

export function StageStrip({
  paneId,
  canClosePane,
}: {
  paneId: string
  canClosePane: boolean
}) {
  const pane = useViewer((state) =>
    state.panes.find((candidate) => candidate.id === paneId)
  )
  const documents = useViewer((state) => state.documents)
  const split = useViewer((state) => state.split)
  const hasSecondPane = useViewer((state) => state.panes.length === 2)
  const viewing = useThreads((state) => state.viewing?.ref)
  const liveHarness = useAcp((state) => activeAcp(state)?.harness)
  const liveTitle = useAcp((state) => activeAcp(state)?.title)
  const liveThreadPath = useAcp((state) => activeAcp(state)?.threadPath)
  const nativeTitle = useSession((state) => state.meta?.sessionName)
  const active = useOnScreen()
  const bound = pane?.session
  // A Fin opened from its Apex's strip keeps that strip: the Apex's Sessions, none of them selected, and its tab.
  const inApex = useApexView((state) => (!bound && state.open && state.open.child === active.thread ? state.open : null))
  // A chat without focus shows its own Session, and so do its tabs.
  const here = useMemo<OnScreen>(
    () => (bound ? { thread: bound.thread, session: bound.tab } : inApex ? { thread: inApex.apex, cwd: active.cwd } : active),
    [active, bound, inApex]
  )
  const sessionTabs = useThreadTabs(here)
  const workspaceCwd = useSession((state) => state.meta?.cwd)
  const remote = useRemoteProjectDraft()
  // A pane without focus names only its Thread and tab; its folder is the tab's.
  const shownTab = sessionTabs.find((tab) => tab.id === onScreenTab(here))
  const shownRef = shownTab?.kind === "session" ? shownTab.ref : undefined
  const refCwd = useWorktrees((state) => (shownRef ? workingFolder(state, shownRef) : undefined))
  const reportedCwd =
    here.cwd ??
    (shownTab?.kind === "draft" ? shownTab.draft.cwd : refCwd ?? shownTab?.presence?.cwd) ??
    (bound || remote?.workspace === workspaceCwd ? undefined : workspaceCwd)
  // A tab's presence can come from a device on an older build, in a harness's extended spelling (`\\?\C:\…`).
  const checkoutCwd = reportedCwd && drivePath(reportedCwd)
  // A remote path can happen to name a different local checkout.
  const elsewhere = bound ? shownTab?.kind === "session" && shownTab.presence?.elsewhere : active.elsewhere
  // Observe the existing strip, which has geometry even before its app's first answer.
  const followApp = useCallback((element: HTMLDivElement | null) => {
    if (element && checkoutCwd) return observeVisibleRead(element, () => threadAppDriver()?.watch?.(checkoutCwd))
  }, [checkoutCwd])

  if (!pane) return null
  const canSplit = pane.activeId !== AGENT_TAB_ID
  const viewingOwnsAgent = Boolean(
    viewing && (!liveHarness || viewing.path !== liveThreadPath)
  )
  const agentHarness = viewingOwnsAgent ? viewing?.harness : liveHarness
  // Before the Session is placed in the strip, show the same name as its row.
  const agentTitle =
    here.title ??
    (viewingOwnsAgent ? viewing?.title : liveTitle) ??
    nativeTitle ??
    "New thread"

  return (
    <WorkbenchStrip
      ref={followApp}
      end={
        <>
          <ShareButton />
          <AppControl cwd={checkoutCwd} focused={!bound} />
          {bound ? (!elsewhere && checkoutCwd ? <BackgroundCheckout cwd={checkoutCwd} /> : null) : (
            <CheckoutChip cwd={checkoutCwd} device={active.elsewhere} />
          )}
          {!canClosePane ? (
            <div className="flex shrink-0 items-center gap-0.5 px-1">
              <IconAction
                label="Split right"
                size="xs"
                disabled={!canSplit}
                data-on={hasSecondPane && split === "right"}
                onClick={() => viewer.splitPane(personNow(), "right")}
              >
                <Columns2Icon />
              </IconAction>
              <IconAction
                label="Split down"
                size="xs"
                disabled={!canSplit}
                data-on={hasSecondPane && split === "down"}
                onClick={() => viewer.splitPane(personNow(), "down")}
              >
                <Rows2Icon />
              </IconAction>
            </div>
          ) : (
            <IconAction
              label="Close pane"
              size="xs"
              className="m-1"
              onClick={() => closeWorkbenchPane(personNow(), pane.id)}
            >
              <XIcon />
            </IconAction>
          )}
        </>
      }
    >
      {pane.tabIds.map((id) => {
        const document = documents[id]
        const agent = id === AGENT_TAB_ID
        if (!agent && !document) return null
        const active = id === pane.activeId
        if (agent && sessionTabs.length > 0)
          return (
            <Fragment key={`${id}:${here.thread ?? ""}`}>
              <SessionTabList
                tabs={sessionTabs}
                here={here}
                paneId={pane.id}
                agentActive={active}
              />
              {here.thread && !bound ? <OpenFinTab thread={here.thread} /> : null}
            </Fragment>
          )
        const title = agent ? agentTitle : document.title
        const pinned = agent || document.pinned
        const named = !agent && document.kind === "transcript" ? `Transcript of ${document.title}` : !agent && document.kind === "plan" ? `Plan: ${document.title}` : document?.path
        return (
          <div
            key={id}
            data-active={active || undefined}
            className={cn(
              "group relative flex h-7 w-56 min-w-16 max-w-56 shrink items-center gap-0.5 overflow-hidden",
              active
                ? "bg-raised text-foreground"
                : "bg-shell text-faint hover:bg-fill-hover hover:text-muted-foreground"
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              data-tab-id={id}
              title={
                agent
                  ? title
                  : pinned
                    ? named
                    : `${named} · preview, double-click to pin`
              }
              onMouseDown={(event) => {
                if (event.button === 0 && event.detail > 0) {
                  viewer.activate(personNow(), pane.id, id)
                }
              }}
              onClick={(event) => {
                if (event.detail === 0) viewer.activate(personNow(), pane.id, id)
              }}
              onKeyDown={(event) => {
                if (
                  !["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                    event.key
                  )
                ) {
                  return
                }
                event.preventDefault()
                const index = pane.tabIds.indexOf(id)
                const next =
                  event.key === "Home"
                    ? pane.tabIds[0]
                    : event.key === "End"
                      ? pane.tabIds.at(-1)
                      : pane.tabIds[
                          (index +
                            (event.key === "ArrowRight" ? 1 : -1) +
                            pane.tabIds.length) %
                            pane.tabIds.length
                        ]
                if (!next) return
                viewer.activate(personNow(), pane.id, next)
                const list = event.currentTarget.closest('[role="tablist"]')
                requestAnimationFrame(() => {
                  list
                    ?.querySelector<HTMLButtonElement>(
                      `[data-tab-id="${CSS.escape(next)}"]`
                    )
                    ?.focus()
                })
              }}
              onAuxClick={(event) => {
                if (!agent && event.button === 1) viewer.closeTab(personNow(), pane.id, id)
              }}
              onDoubleClick={() => {
                if (!agent) viewer.pin(id)
              }}
              className="flex h-full min-w-0 flex-1 items-center gap-1.5 truncate px-1.5 text-left text-ui font-medium"
            >
              {agent ? (
                agentHarness ? (
                  <StillMark harness={agentHarness} kind="thread" size={18} />
                ) : (
                  <MakoMark className="size-4" />
                )
              ) : document.kind === "transcript" ? (
                <ScrollTextIcon className="size-3.5 shrink-0" />
              ) : document.kind === "plan" ? (
                <ClipboardListIcon className="size-3.5 shrink-0" />
              ) : null}
              <span className="truncate">{title}</span>
            </button>
            {!agent ? (
              <button
                type="button"
                aria-label={`Close ${title}`}
                onClick={() => viewer.closeTab(personNow(), pane.id, id)}
                className={cn(
                  "pressable -ml-1 flex size-5 shrink-0 items-center justify-center text-faint hover:bg-fill-hover hover:text-foreground",
                  active
                    ? "opacity-80"
                    : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-80"
                )}
              >
                <XIcon className="size-3" />
              </button>
            ) : null}
          </div>
        )
      })}
    </WorkbenchStrip>
  )
}

/**
 * The workbench's strip: its tabs, scrolling sideways when they don't fit
 * (each gives way to its least width first), and what stands at its end.
 * The web's desk draws a Thread's Session tabs in it, as the desktop does.
 */
export function WorkbenchStrip({ children, end, ref }: { children: ReactNode; end?: ReactNode; ref?: Ref<HTMLDivElement> }) {
  return (
    // Chrome on the shell's tone atop its pane, which a sliding sidebar's fill leaves be (`side-slide.ts`).
    <div ref={ref} data-slide-chrome="" className="flex h-10 shrink-0 items-center bg-shell">
      <div
        role="tablist"
        className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto px-2"
      >
        {children}
      </div>
      {end ? (
        <div data-slide-anchor="end" className="flex max-w-[75%] shrink-0 items-center">
          {end}
        </div>
      ) : null}
    </div>
  )
}
