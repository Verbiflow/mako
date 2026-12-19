import { memo, useCallback, useEffect, useRef, useState } from "react"
import { ComposerOrHistory } from "@/components/stage/apex-history"
import { Transcript } from "@/components/transcript/transcript"
import { ThreadViewer } from "@/components/viewer/thread-viewer"
import { AcpPanel } from "@/components/viewer/acp-panel"
import { FileViewer, type AgentSurfaceProps } from "@/components/viewer/file-viewer"
import { ConversationScopeContext, TranscriptPaneContext, useConversationScope } from "@/state/conversation-scope"
import { usePaneScope } from "@/state/session-panes"
import { PaneComposer } from "@/components/composer/pane-composer"
import { SearchView } from "@/components/search/search-view"
import { InboxView } from "@/components/inbox/inbox-view"
import { AutomationsView } from "@/components/automations/automations-view"
import { PullsPageView } from "@/components/pulls/pulls-page"
import { AutomationRunLine } from "@/components/automations/automation-run-line"
import { SessionDraftReceipt } from "@/components/stage/session-draft-receipt"
import { openSessionDraft, useThreadGroups } from "@/state/thread-groups"
import { Divider } from "@/components/shell/divider"
import { useSideSlide } from "@/components/shell/side-slide"
import { useSwitchFade } from "@/components/ui/use-switch-fade"
import { ErrorBoundary } from "@/components/shell/error-boundary"
import { useSurfaces, type SurfaceDefinition } from "@/extend/surfaces"
import { APEX_COMPANION, shownCompanion, stage, useStage } from "@/state/stage"
import { refreshingCopy, useRailAcp } from "@/state/acp-state"
import { apexOnScreen } from "@/state/agents-offered"
import { useTabs } from "@/state/tabs"
import { useThreads } from "@/state/threads"
import { activeAcp, useAcp } from "@/state/acp"
import { shallowEqual } from "@/state/store"
import { prefsStore, setPref, usePrefs } from "@/state/prefs"
import {
  clampCompanionWidth,
  clampDockHeight,
  COMPANION_DEFAULT,
  COMPANION_MIN_DEFAULT,
  fitsBeside,
} from "@/components/stage/stage-width"
import { cn } from "@/lib/utils"
import { useRemoteProjectDraft } from "@/state/run-place"
import { refreshOnOpen } from "@/state/live-recovery"
import { ArrowLeftIcon, LaptopIcon, LockIcon, MapPinOffIcon, MoonIcon, RefreshCwIcon } from "lucide-react"
import type { QuietWhy } from "@mako/protocol/thread-listing"
import { ago, quietFix, quietTitle } from "@/lib/quiet-device"
import { deskWakeCode } from "@/desk/pieces"
import { Ticking } from "@/components/ui/ticking"
import { confirmContinue } from "@/components/composer/continue-notice"
import { useCloudContinues } from "@/state/cloud-continues"
import { useSession } from "@/state/session"
import { Action, Blank } from "@/components/ui/kit"
import { PaneNotice } from "@/components/stage/pane-notice"
import { useWorkspaceFocus } from "@/components/stage/workspace-focus-context"
import { ChildBreadcrumb } from "@/components/stage/child-view"
import { ThreadOriginCrumb } from "@/components/stage/thread-origin"
import { SavedWorktree } from "@/components/files/saved-worktree"
import { PeerWorkspaceRefresh } from "@/components/stage/peer-workspace-refresh"
import { SideRail } from "@/components/stage/side-rail"
import { useStageLayoutWatch } from "@/components/stage/use-stage-layout-watch"
import type { TabStage } from "@/state/stage"

/** Identity-stable fallback so the selector never allocates per render. */
const NO_COMPANION: TabStage = {
  companion: null,
  dock: null,
  presentation: "beside",
}

/**
 * The stage: a central tab workbench, the right rail, and an independent dock.
 *
 * The workbench is rendered first, in a stable position, and is *hidden*
 * rather than unmounted when the sidebar covers the stage — opening a panel
 * must never cost the transcript or file tabs their state. This
 * container selects only the stage layout itself; git, meta, and messages
 * belong to the cards, so a token or a git flush cannot re-render the frame.
 */
export function Stage() {
  const activeId = useTabs((state) => state.activeId)
  const tabStage = useStage((state) => state.byTab[activeId] ?? NO_COMPANION)
  const surfaces = useSurfaces()
  const sideSurfaces = surfaces.filter(
    (surface) => surface.placement !== "bottom"
  )
  const surfaceWidths = usePrefs((prefs) => prefs.surfaceWidths)
  const surfaceHeights = usePrefs((prefs) => prefs.surfaceHeights)

  // The stage measures itself so the clamp and the beside→over degradation
  // are render-time facts, not stored state. Resizes are rare and the two
  // cards are memoized, so the re-render is cheap.
  const stageRef = useRef<HTMLDivElement>(null)
  const [available, setAvailable] = useState<
    { width: number; height: number } | undefined
  >(undefined)
  useEffect(() => {
    const node = stageRef.current
    if (!node) return
    const observer = new ResizeObserver((entries) => {
      const bounds = entries[0]?.contentRect
      if (!bounds?.width || !bounds.height) return
      setAvailable((current) =>
        current?.width === bounds.width && current.height === bounds.height
          ? current
          : { width: bounds.width, height: bounds.height }
      )
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  // On first boot, restore the companion you usually work with. Tab ids do
  // not survive a relaunch, so this is the only cross-launch memory needed.
  // The stage is laid out by now: in a window too narrow for both, a
  // companion nobody asked for this launch would cover the Thread, so it
  // stays closed there and the title bar's toggle brings it back.
  const seeded = useRef(false)
  // The launch's own opening of the remembered companion: it's there, not asked for, so it doesn't slide in.
  const restoring = useRef(false)
  useEffect(() => {
    if (seeded.current || !activeId) return
    seeded.current = true
    const last = prefsStore.get().lastCompanion
    const remembered = surfaces.find((surface) => surface.id === last)
    // Not a pick: an Apex on screen at boot opens on its own, over what the rail last showed.
    if (remembered && remembered.placement !== "bottom") {
      const least = Math.max(COMPANION_MIN_DEFAULT, ...surfaces.filter((surface) => surface.placement !== "bottom").map((surface) => surface.minWidth ?? 0))
      const wide = stageRef.current?.getBoundingClientRect().width
      if (!wide || fitsBeside(wide, least)) {
        restoring.current = true
        stage.open(remembered.id, { remember: false })
      }
    } else if (last) setPref("lastCompanion", null)
  }, [activeId, surfaces])

  useStageLayoutWatch(stageRef)
  const companionRef = useRef<HTMLDivElement>(null)
  const dockRef = useRef<HTMLDivElement>(null)
  const workbenchRef = useRef<HTMLDivElement>(null)
  // An Apex opens on its Overview, or on what the person picked for that Thread; a pick no longer registered is no pick.
  const apex = useRailAcp(apexOnScreen)
  const chosen = usePrefs((prefs) => (apex ? prefs.apexCompanions[apex] : undefined))
  const companion = shownCompanion(tabStage, apex, chosen)
  const sideSurface = companion
    ? (surfaces.find((entry) => entry.id === companion) ??
      surfaces.find((entry) => entry.id === (apex ? APEX_COMPANION : tabStage.companion)))
    : undefined
  const dockSurface = tabStage.dock
    ? surfaces.find((entry) => entry.id === tabStage.dock)
    : undefined
  const min = Math.max(
    COMPANION_MIN_DEFAULT,
    ...sideSurfaces.map((surface) => surface.minWidth ?? 0)
  )
  const width = sideSurface
    ? clampCompanionWidth({
        width: surfaceWidths["right-sidebar"] ?? COMPANION_DEFAULT,
        available: available?.width,
        min,
      })
    : 0
  const dockExpanded = Boolean(dockSurface && tabStage.dockExpanded)
  const dockMin = dockSurface?.minHeight ?? 180
  const dockMax = clampDockHeight({
    height: 9999,
    available: available?.height,
    min: dockMin,
  })
  const dockHeight = dockSurface
    ? clampDockHeight({
        height: surfaceHeights[dockSurface.id] ?? 280,
        available: available?.height,
        min: dockMin,
      })
    : 0
  // A split that cannot afford both minimums renders as "over" without
  // rewriting the stored preference; widening the window restores it.
  const wantsCover = Boolean(
    sideSurface &&
    (tabStage.presentation === "over" || !fitsBeside(available?.width, min))
  )
  const covered = wantsCover

  // The right sidebar slides in beside the workbench and out over it. It doesn't when it comes with another tab or
  // Apex (an Apex opens on its Overview by itself), or while it covers the workbench, where it simply arrives.
  const companionGroup = useRef<HTMLDivElement>(null)
  const workbenchPane = useCallback(() => {
    const pane = workbenchRef.current
    return pane && pane.getClientRects().length > 0 ? pane : null
  }, [])
  const quietCompanion = useCallback(() => {
    const quiet = restoring.current || companionGroup.current?.dataset.covered !== undefined
    restoring.current = false
    return quiet
  }, [])
  const [kept, setKept] = useState<{ surface: NonNullable<typeof sideSurface>; width: number; covered: boolean } | undefined>(undefined)
  if (sideSurface && (kept?.surface !== sideSurface || kept.width !== width || kept.covered !== covered)) setKept({ surface: sideSurface, width, covered })
  const companionSlide = useSideSlide({
    open: Boolean(sideSurface),
    side: "right",
    panel: companionGroup,
    pane: workbenchPane,
    context: `${activeId}\u0000${apex ?? ""}`,
    quiet: quietCompanion,
  })
  const shownSide = sideSurface ?? (companionSlide.leaving ? kept?.surface : undefined)
  const shownWidth = sideSurface ? width : (kept?.width ?? width)
  const leaving = companionSlide.leaving && !sideSurface
  // Another of its tabs: the body fades up under the same bar.
  const companionBody = useRef<HTMLDivElement>(null)
  useSwitchFade(companionBody, shownSide?.id)
  const coveredNow = sideSurface ? covered : Boolean(kept?.covered)

  return (
    <div
      ref={stageRef}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div
        className={cn(
          "relative flex min-h-0 min-w-0 flex-1",
          dockExpanded && "hidden"
        )}
      >
        <FileViewer
          AgentSurface={AgentSurface}
          workspaceRef={workbenchRef}
          className={cn("flex-1", covered && "hidden")}
        />

        {shownSide ? (
          <div
            ref={companionGroup}
            data-companion-leaving={leaving || undefined}
            data-covered={coveredNow || undefined}
            className={cn(
              "flex min-h-0",
              coveredNow ? "min-w-0 flex-1" : "shrink-0",
              leaving && "pointer-events-none absolute inset-y-0 right-0 z-20"
            )}
          >
            {!coveredNow ? (
              <Divider
                side="right"
                size={shownWidth}
                min={min}
                max={available ? Math.max(available.width - 450 - 1, min) : 9999}
                onResize={(next) => {
                  if (companionRef.current)
                    companionRef.current.style.width = `${next}px`
                }}
                onCommit={(next) =>
                  setPref("surfaceWidths", {
                    ...prefsStore.get().surfaceWidths,
                    ["right-sidebar"]: next,
                  })
                }
              />
            ) : null}
            <div
              ref={companionRef}
              data-chrome
              style={coveredNow ? undefined : { width: shownWidth }}
              className={cn(
                "companion-panel relative flex min-h-0 flex-col overflow-hidden bg-shell",
                coveredNow && "animate-enter min-w-0 flex-1"
              )}
            >
              {coveredNow ? (
                <div className="flex h-8 shrink-0 items-center justify-end px-2 text-label text-faint">
                  <button
                    type="button"
                    onClick={() => stage.close()}
                    className="pressable flex items-center gap-1 px-1.5 py-0.5 text-muted-foreground hover:bg-fill-hover hover:text-foreground"
                  >
                    <ArrowLeftIcon className="size-3" />
                    Workbench
                  </button>
                </div>
              ) : null}
              <SideRail surfaces={sideSurfaces} activeId={shownSide.id} />
              <div ref={companionBody} className="flex min-h-0 min-w-0 flex-1 flex-col">
                <SideBody surface={shownSide} />
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {dockSurface ? (
        <>
          {!dockExpanded ? (
            <Divider
              side="bottom"
              size={dockHeight}
              min={dockMin}
              max={dockMax}
              onResize={(next) => {
                if (dockRef.current) dockRef.current.style.height = `${next}px`
              }}
              onCommit={(next) =>
                setPref("surfaceHeights", {
                  ...prefsStore.get().surfaceHeights,
                  [dockSurface.id]: next,
                })
              }
            />
          ) : null}
          <div
            ref={dockRef}
            style={{ height: dockExpanded ? "100%" : dockHeight }}
            className="terminal-panel relative flex shrink-0 flex-col overflow-hidden bg-surface"
          >
            <ErrorBoundary key={dockSurface.id} surface={dockSurface.label}>
              <CompanionBody render={dockSurface.render} />
            </ErrorBoundary>
          </div>
        </>
      ) : null}
    </div>
  )
}

const AgentSurface = memo(function AgentSurface({ session, composer, paneId }: AgentSurfaceProps) {
  const scope = usePaneScope(session)
  return (
    <main data-slide-anchor="center" className="agent-surface relative isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {composer ? <ChildBreadcrumb /> : null}
      {composer ? <ThreadOriginCrumb /> : null}
      {composer ? <AutomationRunLine /> : null}
      <ConversationScopeContext.Provider value={scope}>
        <TranscriptPaneContext value={paneId ?? null}>
          <ConversationSurface />
          {!composer && (scope?.kind === "live" || scope?.kind === "history") ? (
            <PaneComposer />
          ) : null}
        </TranscriptPaneContext>
      </ConversationScopeContext.Provider>
      {composer ? (
        <>
          <ComposerOrHistory />
          <SearchView />
          <InboxView />
          <AutomationsView />
          <PullsPageView />
        </>
      ) : null}
    </main>
  )
})

function SideBody({ surface }: { surface: SurfaceDefinition }) {
  const focus = useWorkspaceFocus()
  // A single offline catalog serves both panels. Live panels retain their own error boundaries.
  const saved = focus.off && focus.peer && (surface.id === "files" || surface.id === "changes")
  return (
    <ErrorBoundary key={saved ? "saved-worktree" : surface.id} surface={surface.label}>
      <CompanionBody render={surface.render} panel={surface.id} />
    </ErrorBoundary>
  )
}

const CompanionBody = memo(function CompanionBody({
  render: Render,
  panel,
}: {
  panel?: string
  render: React.ComponentType<Record<never, never>>
}) {
  const focus = useWorkspaceFocus()
  const off = focus.off
  // The computer that has the conversation's folder is off. What the panels read of that folder before it went stays
  // (design.md, State), under one line of how old it is; read never, they say once that it shows when it's back.
  // A saved peer transcript has no current permission to reopen the file tree behind a disabled panel.
  const kept = useSession((state) => Boolean(off && !focus.peer && state.git?.cwd === focus.cwd && state.elsewhere === focus.elsewhere))
  const why = useAcp(state => {
    const active = activeAcp(state)
    if (active?.kind === "live" && active.readRefusal) return active.readRefusal === "sharing" ? "sharing" : "placement"
    if (active?.kind === "live") return refreshingCopy(active) ? "refresh" : active.quietWhy
  })
  const key = useAcp(state => activeAcp(state)?.key)
  // A narrow window shows this panel alone, so it carries the notice's Refresh too.
  const refresh = key ? <Action onClick={() => refreshOnOpen(key)}>Refresh</Action> : undefined
  const draft = useRemoteProjectDraft()
  if (draft && focus.identity === `workspace:${draft.workspace}`)
    return <Blank icon={<LaptopIcon />} title="No checkout selected here" body="Files and changes appear when the Thread starts on its device." />
  // A live peer Thread's folder changes there with nothing telling this window: its panels ask again while on screen.
  if (!off) return <>{focus.peer && focus.ready && (panel === "files" || panel === "changes") && <PeerWorkspaceRefresh />}<Render /></>
  // The same words as the notice over the composer, whose Refresh is the one action. Neither claims the device is off.
  if (why === "sharing")
    return <div data-access-closed className="h-full"><Blank icon={<LockIcon />} title={`${off} isn’t sharing this Thread`} body="Its changes and files show here once it’s shared again." action={refresh} /></div>
  if (why === "placement")
    return <div data-access-closed className="h-full"><Blank icon={<MapPinOffIcon />} title="The devices disagree about where this Thread runs" body="Its changes and files show here after a refresh finds it." action={refresh} /></div>
  // The roster comes from the conversation, independently of its folder. Folding and opening a Fin
  // still work while the owner is off. The panel checks the roster's own owner before offering actions.
  if (panel === APEX_COMPANION) return <><QuietPanelLine device={off} why={why} refresh={refresh} /><div className="min-h-0 flex-1"><Render /></div></>
  if (kept)
    return (
      <div className="flex h-full min-h-0 flex-col">
        <QuietPanelLine device={off} why={why} refresh={refresh} />
        {/* Read, not acted on: a commit, a stage or a diff would ask the device that's off. */}
        <fieldset disabled className="m-0 flex min-h-0 min-w-0 flex-1 flex-col border-0 p-0">
          <Render />
        </fieldset>
      </div>
    )
  if (why === "refresh")
    return <div data-device-off className="h-full"><Blank icon={<RefreshCwIcon />} title={`Waiting for this Thread on ${off}`} body={`Its changes and files show here once ${off} answers.`} action={refresh} /></div>
  const unavailable = (
    <div data-device-off className="h-full">
      <Blank icon={<MoonIcon />} title={quietTitle(off, why)} body={`${quietFix(off, why)} Its changes and files show here once it's back.`} action={<WakeOrContinue device={off} />} />
    </div>
  )
  if (focus.peer && focus.elsewhere && (panel === "files" || panel === "changes"))
    return <SavedWorktree id={focus.elsewhere} panel={panel} device={off} fallback={unavailable} />
  return unavailable
})

/** Over a panel kept from a device that's off: that it's off, and as of when. Continue in the cloud is over the composer. */
function QuietPanelLine({ device, why, refresh }: { device: string; why: QuietWhy | "refresh" | undefined; refresh: React.ReactNode }) {
  const at = useAcp((state) => {
    const active = activeAcp(state)
    return active?.kind === "live" ? (active.quietSince ?? active.copy?.at) : undefined
  })
  if (why === "refresh")
    return (
      <div data-device-off="kept" className="flex h-8 shrink-0 items-center gap-2 px-2.5 text-label text-faint">
        <RefreshCwIcon className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate">Waiting for this Thread on {device}</span>
        {refresh}
      </div>
    )
  return (
    <div data-device-off="kept" className="flex h-8 shrink-0 items-center gap-2 px-2.5 text-label text-faint">
      <MoonIcon className="size-3 shrink-0" />
      <span className="min-w-0 truncate">
        <span className="text-muted-foreground">{quietTitle(device, why)}</span>
        {at !== undefined ? <Ticking words={(now) => ` · as of ${ago(at, now)}`} /> : null}
      </span>
    </div>
  )
}

/**
 * The off panel's actions: Wake, where another device is awake on its network (`deskWakeCode`, read as the panel
 * shows), and Continue in the cloud when its Thread may go.
 */
function WakeOrContinue({ device }: { device: string }) {
  const wake = deskWakeCode.use()
  useEffect(() => {
    void deskWakeCode.read().catch(() => undefined)
  }, [])
  return (
    <span className="flex flex-col items-center gap-2">
      {wake ? <wake.PanelWake device={device} /> : null}
      <ContinueFromPanel device={device} />
    </span>
  )
}

function ContinueFromPanel({ device }: { device: string }) {
  const offer = useAcp((state) => {
    const active = activeAcp(state)
    const choice = active?.kind === "live" && active.copy ? active.cloudContinue : undefined
    return choice && choice.refusal === undefined && !choice.continued ? { key: active!.key, working: choice.working === true } : undefined
  }, shallowEqual)
  const pressed = useCloudContinues((state) => (offer ? Boolean(state.continuing[offer.key]) : false))
  if (!offer || pressed) return null
  return (
    <Action tone="quiet" data-continue-panel onClick={() => void confirmContinue(offer.key, device, offer.working)}>
      Continue in the cloud
    </Action>
  )
}

/**
 * The chat column's middle. The composer below is the same for every
 * provider and routes to whoever owns the open conversation.
 */
function ConversationSurface() {
  const scope = useConversationScope()
  const viewingPath = useThreads((state) => state.viewing?.ref.path)
  const viewing = useThreads((state) => Boolean(state.viewing || state.opening))
  const live = useAcp((state) => activeAcp(state) !== null)
  const liveThreadPath = useAcp((state) => activeAcp(state)?.threadPath)
  // A reply from the viewer keeps the viewer — its history plus the echoed
  // prompt — until the provider has opened the session and reported the
  // conversation in full. Swapping to the live panel any earlier showed the
  // new prompt alone until the history arrived a moment later.
  const starting = useAcp((state) => activeAcp(state)?.kind === "starting")
  const draft = useThreadGroups(openSessionDraft)
  if (scope) {
    if (scope.kind === "live") return <AcpPanel />
    if (scope.kind === "history") return <ThreadViewer />
    return <PaneNotice scope={scope} />
  }
  if (
    viewing &&
    (!live || viewingPath !== liveThreadPath || (starting && viewingPath))
  )
    return <ThreadViewer />
  if (live) return <AcpPanel />
  if (draft) return <SessionDraftReceipt draft={draft} />
  return <Transcript />
}
