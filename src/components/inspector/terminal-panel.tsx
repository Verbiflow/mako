import { useEffect, useState } from "react"
import { TerminalSquareIcon } from "lucide-react"
import { dockButton } from "./terminal/dock-tab-style"
import { Blank } from "@/components/ui/kit"
import { AnchoredPopover, AnchoredTitle } from "@/components/ui/anchored"
import { terminalGroupFor } from "@/lib/terminal-layout"
import { TerminalGroup } from "./terminal/terminal-group"
import { TerminalToolbar } from "./terminal/terminal-toolbar"
import { usePrefs } from "@/state/prefs"
import { useWorkspaceFocus } from "@/components/stage/workspace-focus-context"
import { createHook } from "@/state/store"
import { stage } from "@/state/stage"
import { inWorkspace, terminalActions, terminalStore } from "@/state/terminal"
import { bringBack } from "@/state/cloud-moves"
import { localWords } from "@mako/protocol/computer-words"
import { TerminalTabs } from "./terminal/terminal-tabs"
import { AppOutputTabs, AppOutputView } from "./app-output"
import { outputsOf, useThreadApp } from "@/state/thread-app"

const useTerminal = createHook(terminalStore)

export function TerminalPanel() {
  // A cloud conversation's folder (`elsewhere`) is its machine's: its shells run there.
  const { cwd, elsewhere } = useWorkspaceFocus()
  const unplaced = useTerminal((state) => (elsewhere ? state.unplaced[elsewhere] : undefined))
  const phase = useTerminal((state) => state.phase)
  const sessions = useTerminal((state) => state.sessions)
  const groups = useTerminal((state) => state.groups)
  const closingId = useTerminal((state) => state.closingId)
  const closingAnchor = useTerminal((state) => state.closingAnchor)
  const closeFault = useTerminal((state) =>
    state.closingId ? state.faults[state.closingId] : undefined
  )
  const activeId = useTerminal((state) => state.activeId)
  const fault = useTerminal((state) => state.fault)
  const titles = usePrefs((prefs) => prefs.terminalTitles)
  const appOutput = useThreadApp((state) => {
    const view = state.byCwd[cwd ?? ""]
    const key = state.shown?.cwd === cwd ? state.shown?.key : undefined
    if (!key || view?.kind !== "ready") return undefined
    // An output that ended (an install that finished) gives way to the app's first process.
    const outputs = outputsOf(view, key)
    return outputs.some((output) => output.key === key) ? key : outputs.find((output) => output.key.startsWith("process:"))?.key
  })
  const active = sessions.find((session) => session.id === activeId)
  // A cloud Thread's panel never shows one of this Mac's shells in place of its own.
  const shown = active && (!elsewhere || (cwd !== undefined && inWorkspace(active, cwd, elsewhere))) ? active : undefined
  const activeGroup = terminalGroupFor(groups, activeId)
  const workspaceGroups = groups.filter((group) =>
    sessions.some(
      (session) => session.id === group.sessionIds[0] && cwd !== undefined && inWorkspace(session, cwd, elsewhere)
    )
  )
  const closing = sessions.find((session) => session.id === closingId)
  // Keep recent groups only while they fit the renderer budget. Visible splits
  // are never evicted; hidden shells continue in the daemon without a renderer.
  const [recentIds, setRecentIds] = useState<string[]>([])
  const retainedIds: string[] = []
  let retainedPanes = 0
  for (const id of new Set([activeGroup?.id, ...recentIds])) {
    const group = groups.find((entry) => entry.id === id)
    if (!group) continue
    if (retainedPanes && retainedPanes + group.sessionIds.length > 3) continue
    retainedIds.push(group.id)
    retainedPanes += group.sessionIds.length
  }
  if (activeGroup && recentIds[0] !== activeGroup.id) setRecentIds(retainedIds)
  useEffect(() => terminalActions.mount(), [])
  useEffect(() => {
    if (cwd) void terminalActions.ensureWorkspace(cwd, elsewhere)
  }, [cwd, elsewhere, phase])

  if (phase === "connecting" && sessions.length === 0) {
    return (
      <Blank
        icon={<TerminalSquareIcon />}
        title="Connecting to terminals"
        body="The local terminal service is starting. Existing shells will reattach automatically."
      />
    )
  }

  if (phase === "error" && sessions.length === 0) {
    return (
      <Blank
        icon={<TerminalSquareIcon />}
        title="Terminal unavailable"
        body={fault ?? "The local terminal service disconnected."}
        action={
          <Action
            label="Retry"
            onClick={() => void terminalActions.refresh()}
          />
        }
      />
    )
  }

  return (
    <div
      data-terminal-panel
      className="relative flex h-full min-h-0 min-w-0 flex-col bg-terminal"
    >
      <header
        onDoubleClick={(event) => {
          if (event.target === event.currentTarget) stage.toggleDockExpanded()
        }}
        className="relative flex h-9 shrink-0 items-stretch bg-shell shadow-[inset_0_-1px_0_var(--hairline)]"
      >
        <AppOutputTabs cwd={cwd} shown={appOutput} />
        <TerminalTabs
          groups={workspaceGroups}
          sessions={sessions}
          activeId={appOutput ? undefined : activeId}
          titles={titles}
        />
        <div
          aria-hidden
          className="h-full min-w-4 flex-1"
          onDoubleClick={() => stage.toggleDockExpanded()}
        />
        <TerminalToolbar />
      </header>

      <div className="flex min-h-0 min-w-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {appOutput && cwd ? <AppOutputView cwd={cwd} outputKey={appOutput} /> : null}
          {shown ? (
            groups
              .filter((group) => retainedIds.includes(group.id))
              .map((group) => (
                <TerminalGroup
                  key={group.id}
                  group={group}
                  sessions={sessions}
                  visible={!appOutput && group.id === activeGroup?.id}
                  activeId={activeId}
                />
              ))
          ) : appOutput ? null : elsewhere && unplaced ? (
            <Blank
              icon={<TerminalSquareIcon />}
              title="Its shell isn't on its machine yet"
              body={`${unplaced} ${localWords("Bring it back to this Mac to use a shell here.")}`}
              action={<Action label={localWords("Bring back to this Mac")} onClick={() => void bringBack(elsewhere)} />}
            />
          ) : (
            <Blank
              icon={<TerminalSquareIcon />}
              title="No terminals"
              body={
                elsewhere
                  ? "Start a shell on its cloud machine, in its folder there. It keeps running while the machine is awake."
                  : "Start a shell in the current workspace. It will keep running if this window closes."
              }
              action={
                cwd ? (
                  <Action
                    label="New terminal"
                    onClick={() => void terminalActions.create(cwd, { conversation: elsewhere })}
                  />
                ) : undefined
              }
            />
          )}
        </div>
      </div>
      <AnchoredPopover
        open={Boolean(closing)}
        onOpenChange={(open) => {
          if (!open) terminalActions.cancelClose()
        }}
        anchor={closingAnchor}
        className="w-[min(22rem,calc(100vw-24px))] px-4 pt-3.5 pb-3"
        data-terminal-close=""
      >
        <AnchoredTitle>
          Close {closing ? (titles[closing.id] ?? closing.title) : "terminal"}?
        </AnchoredTitle>
        <p className="mt-0.5 text-ui leading-relaxed text-muted-foreground">
          This stops the shell and its running processes and removes its
          scrollback. Hide the terminal to keep them running.
        </p>
        {closeFault ? (
          <p role="alert" className="mt-2 text-label text-negative">
            {closeFault}
          </p>
        ) : null}
        <div className="mt-3 flex justify-end gap-2">
          <button
            type="button"
            autoFocus
            onClick={() => terminalActions.cancelClose()}
            className="pressable h-7 px-3 text-ui bg-fill-hover hover:bg-fill-selected"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => closing && void terminalActions.kill(closing.id)}
            className="pressable h-7 bg-negative/12 px-3 text-ui text-negative hover:bg-negative/20"
          >
            Close terminal
          </button>
        </div>
      </AnchoredPopover>
      {phase === "connecting" && shown ? (
        <div
          role="status"
          className="flex h-8 shrink-0 items-center bg-shell px-3 text-ui text-muted-foreground"
        >
          Reconnecting to shell…
        </div>
      ) : null}
      {(fault || phase === "error") && shown ? (
        <div className="dock-alert flex h-10 shrink-0 items-center gap-3 bg-shell pr-1.5 pl-3 text-ui">
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {fault ?? "Terminal connection lost. Reconnecting…"}
          </span>
          <button
            type="button"
            onClick={() => void terminalActions.refresh()}
            className={dockButton("plain")}
          >
            Reconnect
          </button>
        </div>
      ) : null}
    </div>
  )
}

function Action({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="pressable mt-1 bg-raised px-2.5 py-1.5 text-ui font-medium text-foreground hover:bg-foreground/15"
    >
      {label}
    </button>
  )
}
