import { standalonePage, useInboxView } from "@/state/inbox-view"
import { claimOpen } from "@/state/screen-origin"
import type { ReactNode } from "react"
import { IconAction } from "@/components/ui/kit"
import { Slot } from "@/extend/slot"
import { formatChord } from "@/extend/commands"
import { actions, useSession } from "@/state/session"
import { togglePref, usePrefs } from "@/state/prefs"
import { stage, useStage } from "@/state/stage"
import { useTabs } from "@/state/tabs"
import { TitleBarStatus } from "@/components/shell/title-bar-status"
import { search } from "@/state/search"
import { composerTurnRunning } from "@/lib/composer-action"
import { activeAcp, useAcp } from "@/state/acp"
import { useThreads } from "@/state/threads"
import { cn } from "@/lib/utils"
import {
  PanelLeftIcon,
  PanelRightIcon,
  PlusIcon,
  SearchIcon,
  SquareIcon,
} from "lucide-react"

/**
 * The title strip.
 *
 * Its left segment *is* the sidebar's header — same width, the same shell,
 * so the two read as one column rather than as two stacked bars each with
 * their own "new session" button. That duplication was the whole reason the
 * chrome looked wrong: a window has one header, not one per panel.
 *
 * When the rail is closed the segment collapses to just the toggle and the
 * traffic-light inset. The focused tab already names the session, so the
 * bar itself carries no title.
 */
export function TitleBar() {
  const page = useInboxView(standalonePage)
  const builtinRunning = useSession(
    (state) => state.meta?.isStreaming ?? false
  )
  const livePresent = useAcp((state) => activeAcp(state) !== null)
  const liveRunning = useAcp((state) => {
    const active = activeAcp(state)
    return (
      active?.kind === "starting" || active?.session.status === "running"
    )
  })
  const liveThreadPath = useAcp((state) => activeAcp(state)?.threadPath)
  const viewingPath = useThreads((state) => state.viewing?.ref.path)
  const viewingRunning = useThreads(
    (state) => state.run?.status === "running"
  )
  const streaming = composerTurnRunning({
    builtinRunning,
    livePresent,
    liveRunning,
    liveThreadPath,
    viewingPath,
    viewingRunning,
  })
  const activeTab = useTabs((state) => state.activeId)
  const companionOpen = useStage((state) => Boolean(state.byTab[activeTab]?.companion))
  const railOpen = usePrefs((prefs) => prefs.railOpen)

  return (
    <TitleStrip
      className="drag-region"
      inset
      leading={
        <>
          <RailToggle />
          {/* With the rail open, its New thread row is the doorway. */}
          {railOpen ? null : (
            <IconAction
              label="New thread"
              keys={formatChord("mod+n")}
              onClick={() => void actions.newSession(claimOpen())}
            >
              <PlusIcon />
            </IconAction>
          )}

          <Slot name="titlebar.leading" />
        </>
      }
      trailing={page ? <TitleBarStatus /> : (
        <>
          <TitleBarStatus />
          <Slot name="titlebar.trailing" />
          {/* The turn running, as the composer's own stop draws it: a solid square on a tint, not a red outline. */}
          {streaming ? (
            <IconAction
              label="Stop"
              keys={formatChord("mod+escape")}
              tone="tonal"
              data-title-stop
              className="mx-1 [&_svg]:size-2.5"
              onClick={() => void actions.stopCurrentTurn()}
            >
              <SquareIcon className="fill-current" strokeWidth={0} />
            </IconAction>
          ) : null}
          {/* Search is the one thing here with no other doorway. The palette
              is Cmd+K, which is the most-known shortcut a desk has and needs no
              glyph arguing for it, and Settings is a row in the identity menu
              the rail's footer already carries. A titlebar is not a toolbar. */}
          <IconAction
            label="Search this project"
            keys={formatChord("mod+shift+f")}
            onClick={() => search.open()}
          >
            <SearchIcon />
          </IconAction>
          <IconAction
            label={companionOpen ? "Hide the right sidebar" : "Show the right sidebar"}
            keys={formatChord("mod+alt+b")}
            data-on={companionOpen}
            onClick={() => stage.toggleCompanion()}
          >
            <PanelRightIcon />
          </IconAction>
        </>
      )}
    />
  )
}

/**
 * The strip itself: its left segment the rail's header, as wide as the rail
 * and ruled off where the rail is, and its right cluster. `inset` keeps
 * room for a window's own controls (macOS's traffic lights, Windows's caption buttons); a browser's
 * page has none, so the web's desk draws the same strip without it.
 */
export function TitleStrip({
  leading,
  trailing,
  inset = false,
  className,
}: {
  leading: ReactNode
  trailing: ReactNode
  inset?: boolean
  className?: string
}) {
  const railOpen = usePrefs((prefs) => prefs.railOpen)
  const railWidth = usePrefs((prefs) => prefs.railWidth)
  return (
    <header data-chrome className={cn("relative flex h-[38px] shrink-0 items-center bg-shell", inset ? "window-controls-end" : "pr-2", className)}>
      <div
        style={railOpen ? { width: railWidth } : undefined}
        className={cn(
          "flex h-full shrink-0 items-center gap-1 pr-2",
          inset ? "window-inset" : "pl-2",
        )}
      >
        {leading}
      </div>

      <div className="ml-auto flex items-center gap-0.5 pl-2">{trailing}</div>
    </header>
  )
}

/** Shows or hides the rail, as ⌘B does. */
export function RailToggle() {
  const railOpen = usePrefs((prefs) => prefs.railOpen)
  return (
    <IconAction
      label={railOpen ? "Hide sessions" : "Show sessions"}
      keys={formatChord("mod+b")}
      data-on={railOpen}
      onClick={() => togglePref("railOpen")}
    >
      <PanelLeftIcon />
    </IconAction>
  )
}
