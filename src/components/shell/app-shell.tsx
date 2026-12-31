import { DesktopProject } from "@/components/project/desktop-project"
import { loadMediaTypes } from "@/lib/media-types"
import { gitOnFocus } from "@/lib/focus-refresh"
import { HostConnectionNotice } from "./host-connection-notice"
import { ApexDialogSlot } from "@/components/apexes/apex-dialog-slot"
import { ShareDialogSlot } from "@/components/share/share-dialog"
import { readDeskPieces, readFirstControls } from "@/desk/pieces"
import { FileEventsNotice } from "./file-events-notice"
import { ApplicationDialogSlot } from "@/components/settings/application-dialog-slot"
import { ScreenViewLayer } from "@/components/shell/screen-view-layer"
import { ApplicationNotice } from "@/components/settings/application-notice"
import { Activity, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { TooltipProvider } from "@/components/ui/tooltip"
import { CommandPaletteSlot, OpenProjectPaletteSlot } from "@/components/palette/palette-slot"
import { Guide } from "@/components/onboarding/guide"
import { ConversionOverlay } from "@/components/viewer/conversion-overlay"
import { usePlugins } from "@/extend/use-plugins"
import { ConsoleRails } from "@/components/shell/console-rails"
import "./console-rails.css"
import { SessionRail } from "@/components/rail/session-rail"
import { TitleBar } from "@/components/shell/title-bar"
import { Divider } from "@/components/shell/divider"
import { useSideSlide } from "@/components/shell/side-slide"
import { InboxView } from "@/components/inbox/inbox-view"
import { AutomationsView } from "@/components/automations/automations-view"
import { PullsPageView } from "@/components/pulls/pulls-page"
import { standalonePage, useInboxView } from "@/state/inbox-view"
import { Stage } from "@/components/stage/stage"
import { Action, Blank } from "@/components/ui/kit"
import { useDeskCommands } from "@/desk/use-desk-commands"
import { actions, store, useSession } from "@/state/session"
import { applicationStore } from "@/state/application"
import { followFirstRunAgent } from "@/state/default-agent"
import { hostConnectionStore } from "@/state/host-connection"
import { WindowBackdrop } from "@/components/ui/window-backdrop"
import { bindTheme, prefsStore, setPref, usePrefs } from "@/state/prefs"
import { PlugZapIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { WorkspaceFocusProvider } from "@/components/stage/workspace-focus"
import { whenIdle } from "@/lib/idle"

/**
 * Settings, every section and what each imports (the plugin compiler among them), isn't part of a
 * launch: it loads once the window is idle, so the first open is as quick as before.
 */
const loadSettings = () => import("@/components/settings/settings-dialog")
const SettingsDialog = lazy(() => loadSettings().then((module) => ({ default: module.SettingsDialog })))
/** Settings' sections, for the palette to find them by their words. */
const loadSettingsSections = () => loadSettings().then((module) => module.SETTINGS_SECTIONS)

/** How long after the first paint the desk reads the pieces it painted without: past a start's first transcript. */
const PIECES_AFTER_MS = 2_000

export function AppShell() {
  const page = useInboxView(standalonePage)
  const bootHost = actions.boot
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Mounted from its first open on, so it closes with its animation and keeps its state.
  const [settingsMounted, setSettingsMounted] = useState(false)
  if (settingsOpen && !settingsMounted) setSettingsMounted(true)
  const [settingsSection, setSettingsSection] = useState("agents")
  const phase = useSession((state) => state.phase)
  const fault = useSession((state) => state.fault)
  const consoleRails = usePrefs((prefs) => prefs.chatStyle === "console")
  const railOpen = usePrefs((prefs) => prefs.railOpen)

  const railRef = useRef<HTMLDivElement>(null)
  const railGroup = useRef<HTMLDivElement>(null)
  const stageColumn = useRef<HTMLDivElement>(null)
  // The pane the rail's edge meets: the workbench, unless a sidebar on the right covers it.
  const workbench = useCallback(() => {
    const pane = stageColumn.current?.querySelector<HTMLElement>("[data-workbench]")
    return pane && pane.getClientRects().length > 0 ? pane : null
  }, [])
  const rail = useSideSlide({ open: railOpen, side: "left", panel: railGroup, pane: workbench })
  // The rail itself, the same element on every render: closing it re-renders the shell, never the rail's rows.
  const railBody = useMemo(() => <SessionRail />, [])

  useEffect(() => bindTheme(), [])
  useEffect(() => {
    const cancelIdle = whenIdle(() => {
      readFirstControls()
      void loadSettings()
      void loadMediaTypes()
    }, { timeout: 5_000 })
    // What the first paint draws without, read once the window has settled into its first transcript, so each opens in
    // the frame it's asked for, and none is evaluated while the host's first answers are being drawn.
    let cancelLater: (() => void) | undefined
    const settle = setTimeout(() => {
      cancelLater = whenIdle(readDeskPieces, { timeout: 5_000 })
    }, PIECES_AFTER_MS)
    return () => {
      cancelIdle()
      clearTimeout(settle)
      cancelLater?.()
    }
  }, [])
  useEffect(() => followFirstRunAgent(), [])

  useEffect(() => {
    let active = true
    let dispose: (() => void) | undefined
    queueMicrotask(() => {
      if (!active) return
      void bootHost().then((off) => {
        if (active) dispose = off
        else off()
      })
    })
    return () => {
      active = false
      dispose?.()
    }
  }, [bootHost])

  // The working tree changes outside our process when a terminal switches a
  // branch. Refresh on focus rather than polling. The thread catalog arrives
  // by push and reloads on reconnect, never on focus.
  useEffect(() => {
    const refresh = () => {
      if (gitOnFocus(store.get().phase, hostConnectionStore.get().kind, applicationStore.get().lifecycle?.operation.kind)) void actions.refreshGit("focus")
    }
    window.addEventListener("focus", refresh)
    return () => window.removeEventListener("focus", refresh)
  }, [])

  useDeskCommands()
  usePlugins()

  useEffect(() => {
    const open = (event: Event) => {
      if (
        event instanceof CustomEvent &&
        Object.prototype.toString.call(event.detail) === "[object String]"
      ) {
        setSettingsSection(String(event.detail))
      }
      setSettingsOpen(true)
    }
    const close = () => setSettingsOpen(false)
    window.addEventListener("mako:settings", open)
    window.addEventListener("mako:close-settings", close)
    return () => {
      window.removeEventListener("mako:settings", open)
      window.removeEventListener("mako:close-settings", close)
    }
  }, [])

  const resizeRail = useCallback((next: number) => {
    if (railRef.current) railRef.current.style.width = `${next}px`
  }, [])

  return (
    <TooltipProvider delayDuration={350}>
      <WorkspaceFocusProvider>
        <div data-window-shell data-console-rails={consoleRails || undefined} className="relative isolate flex h-svh flex-col overflow-hidden bg-shell text-foreground">
          <WindowBackdrop paused={settingsOpen} />
          <TitleBar />
          {/* What the window says of itself (the host's link, an update or quit, macOS's file-change service) floats
              under the title bar as the toasts do, narrow enough to leave theirs clear at the top right. It comes with
              the host's first answers, after the first paint, and in the column it pushed the whole desk 110 px down as
              the window loaded. */}
          <div data-window-notices className="pointer-events-none absolute inset-x-0 top-[38px] z-40 flex flex-col items-center gap-2 px-3 pt-2 [&>*]:pointer-events-auto [&>*]:w-full [&>*]:max-w-[clamp(20rem,calc(100vw-47rem),36rem)]">
            <HostConnectionNotice />
            <ApplicationNotice />
            <FileEventsNotice />
          </div>
          <div className="relative z-10 flex min-h-0 flex-1">
            {rail.present ? (
              <div
                ref={railGroup}
                data-rail-leaving={rail.leaving || undefined}
                className={cn("flex min-h-0 shrink-0", rail.leaving && "pointer-events-none absolute inset-y-0 left-0 z-20")}
              >
                <div
                  ref={railRef}
                  data-rail
                  style={{ width: prefsStore.get().railWidth }}
                  className="flex min-h-0 shrink-0 flex-col overflow-hidden"
                >
                  <ConsoleRails value={consoleRails}>{railBody}</ConsoleRails>
                </div>
                <Divider
                  side="left"
                  size={prefsStore.get().railWidth}
                  min={200}
                  max={420}
                  onResize={resizeRail}
                  onCommit={(next) => setPref("railWidth", next)}
                />
              </div>
            ) : null}

            {phase === "detached" ? (
              <main className="card relative m-2 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                <Blank
                  icon={<PlugZapIcon />}
                  title="Couldn’t load this window"
                  body={
                    fault ??
                    "Launch the desktop app so the agent runtime can connect."
                  }
                  action={
                    <Action
                      tone="tonal"
                      size="md"
                      className="mt-2"
                      onClick={() => location.reload()}
                    >
                      Retry
                    </Action>
                  }
                />
              </main>
            ) : (
              <div ref={stageColumn} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                {/* Keep tabs, drafts and scroll in place while disconnecting the workbench's window listeners. */}
                <Activity mode={page ? "hidden" : "visible"}>
                  <ConsoleRails value={consoleRails}><Stage /></ConsoleRails>
                </Activity>
                <InboxView />
                <AutomationsView />
                <PullsPageView />
                <DesktopProject />
              </div>
            )}
          </div>
        </div>
        <CommandPaletteSlot settings={loadSettingsSections} />
        <OpenProjectPaletteSlot />
        <ApexDialogSlot />
        <ShareDialogSlot />
        {/* Settings takes the whole window under the palette's z-50, so the
          palette can still open over it; Radix owns Escape and the focus trap. */}
        {settingsMounted && (
          <Suspense fallback={null}>
            <SettingsDialog
              open={settingsOpen}
              section={settingsSection}
              onOpenChange={(open) => {
                if (!open) setSettingsOpen(false)
              }}
              onSectionChange={setSettingsSection}
            />
          </Suspense>
        )}
        <Guide />
        <ConversionOverlay />
        <ApplicationDialogSlot />
        <ScreenViewLayer />
      </WorkspaceFocusProvider>
    </TooltipProvider>
  )
}
