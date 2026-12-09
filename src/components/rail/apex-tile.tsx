import { memo, useState } from "react"
import { threadName } from "@mako/host/contracts/thread-names"
import { projectFolder } from "@mako/host/contracts/worktree-paths"
import { useHarnessIdentity } from "@/lib/harness-label"
import { harnessLabel } from "@/components/rail/harness-meta"
import { ApexAvatar } from "@/components/rail/apex-avatar"
import { useApexProject } from "@/components/rail/apex-project"
import { StatusDot } from "@/components/rail/status-dot"
import { ThreadActions, ThreadContextMenu, type ThreadMenuProps } from "@/components/rail/thread-actions"
import { JumpCap } from "@/components/rail/work-status"
import { apexMark, threadMarkState, threadStatusLabel, waitingCount } from "@/lib/live-mark-state"
import { finNeedsYou } from "@/lib/rail-marks"
import { foldedThreadState, sameFoldedThreadState, type FoldedThread, type FoldRow } from "@/lib/thread-fold"
import { handleOfThread } from "@/lib/thread-handle"
import type { ThreadRef } from "@/lib/types"
import { cn } from "@/lib/utils"
import { acpForThread, activeAcp } from "@/state/acp"
import { useRailAcp } from "@/state/acp-state"
import { useApexFins, useShownApexAsk } from "@/state/fin-pips"
import { togglePinned, usePrefs } from "@/state/prefs"
import { useSession } from "@/state/session"
import { archivedThread, nativeThreadTarget, useThreadArchives, type ThreadTarget } from "@/state/thread-lifecycle"
import { rowThread, useThreadGroups } from "@/state/thread-groups"
import { useThreadMarks } from "@/state/thread-marks"
import { openFoldedThread } from "@/state/thread-sessions"
import { renameThreadTitle, useThreadTitles } from "@/state/thread-titles"
import { threadLiveKey } from "@/state/thread-status"
import { sameThreadStatus, threadStatus, threads, useThreads } from "@/state/threads"
import { useWorktrees } from "@/state/worktrees"

function foldRowTarget(row: FoldRow): ThreadTarget {
  return row.kind === "native" ? nativeThreadTarget(row.ref) : { kind: "live", id: row.key }
}

/**
 * A pinned Apex at the top of the rail's Apexes: its round avatar, larger, and its name under it, three to a row.
 * Its dot is the row's (the attention hue while a Fin asks and the Apex itself isn't at work, a ring while its Fins
 * work), and under the pointer it gives way to the row's own menu, where Unpin returns it to the list. A click opens
 * its conversation as its row does, and leaves the rail as it was.
 */
export const ApexTile = memo(function ApexTile({ threadRef: ref, folded }: { threadRef: ThreadRef; folded?: FoldedThread }) {
  useHarnessIdentity()
  useRailAcp((state) => threadLiveKey(state, ref))
  const ownStatus = useThreads((state) => threadStatus(ref, state), sameThreadStatus)
  const foldState = useThreads((state) => (folded ? foldedThreadState(folded.members, (member) => threadStatus(member, state)) : null), sameFoldedThreadState)
  const status = foldState?.status ?? ownStatus
  const thread = useThreadGroups((state) => folded?.thread ?? rowThread(ref, state.threadOf))
  const override = usePrefs((prefs) => prefs.titleOverrides[ref.path])
  const named = useThreadTitles((state) => (thread ? state.byThread[thread]?.title : undefined))
  const title = override ?? named ?? threadName(undefined, ref, harnessLabel)
  const [editing, setEditing] = useState<string | null>(null)
  const archived = useThreadArchives((state) => archivedThread(ref, state.keys))
  const fins = useApexFins(thread, true)
  const working = status.kind === "working"
  const ask = useShownApexAsk(thread, true, working)
  const markedUnread = useThreadMarks((state) => (thread ? state.byThread[thread]?.unreadAt != null : false))
  const quiet = status.kind === "idle" || (status.kind === "review" && !status.unread)
  const project = useApexProject(ref)
  const folder = useWorktrees((state) => projectFolder(ref.worktrees, ref.cwd) ?? (ref.cwd ? state.folderMap(ref.cwd) : undefined))
  const handle = handleOfThread(thread, folder ?? ref.cwd)
  const selectedPath = useThreads((state) => state.opening?.ref.path ?? state.viewing?.ref.path)
  const active = useSession((state) => state.meta?.sessionFile === ref.path)
  const livePath = useRailAcp((state) => activeAcp(state)?.threadPath)
  const selectedLive = useRailAcp((state) => Boolean(state.activeKey && acpForThread(state, ref)?.key === state.activeKey))
  const draftOpen = useThreadGroups((state) => state.open !== null && state.open === thread)
  const focusedPath = selectedPath ?? livePath
  const lit = draftOpen || (folded
    ? selectedPath ? folded.members.some((member) => member.kind === "native" && member.ref.path === selectedPath) : selectedLive
    : selectedPath ? selectedPath === ref.path : selectedLive || (focusedPath ? focusedPath === ref.path : active))
  const open = () => {
    if (folded) openFoldedThread(folded.thread, folded.members)
    else void threads.view(ref)
  }
  const statusLabel = threadStatusLabel(status, ref.harness)
  // The row's states: its Fins asking while it rests, an answer marked to read again, its own; its Fins at work turn
  // its dot as they do its row's (`apexMark`), the one ring, and the corner keeps a still dot to itself.
  const mark = apexMark(ask ? "needs" : markedUnread && quiet ? "unread" : threadMarkState(status), ask ? finNeedsYou(ask.text) : statusLabel, fins.counts, waitingCount(status))
  const menu: ThreadMenuProps = {
    target: nativeThreadTarget(ref),
    title,
    archived,
    running: working || status.kind === "external-active" || status.kind === "needs-permission",
    // Its menu stops a run; the tile's corner holds only the menu, never a Stop over the avatar.
    controlled: false,
    path: ref.path,
    thread,
    handle,
    cwd: ref.cwd,
    archiveTargets: folded?.members.map(foldRowTarget),
    pinned: true,
    onPin: () => togglePinned(ref.path),
    onRename: () => setEditing(title),
  }
  return (
    <ThreadContextMenu {...menu}>
      <div
        role="button"
        tabIndex={0}
        onClick={open}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return
          event.preventDefault()
          open()
        }}
        data-tip={[title, mark.fins === "dot" ? mark.label : ask ? finNeedsYou(ask.text) : quiet ? undefined : statusLabel, project?.name, fins.label, "Pinned"].filter(Boolean).join("\n")}
        data-thread-row
        data-apex-tile={thread}
        data-thread-id={thread}
        data-flip-key={`tile:${ref.path}`}
        data-active={lit || undefined}
        className="rail-calm group pressable relative flex min-w-0 flex-col items-center gap-1 px-1 pt-2 pb-1.5 transition-colors duration-100 hover:bg-fill-hover data-[state=open]:bg-fill-hover data-active:bg-raised data-active:hover:bg-raised"
      >
        <ApexAvatar project={project} size={34} />
        {editing !== null ? (
          <input
            autoFocus
            value={editing}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => setEditing(event.target.value)}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === "Enter") {
                void renameThreadTitle({ thread, path: ref.path, title: editing, shown: title, native: ref.title })
                setEditing(null)
              }
              if (event.key === "Escape") setEditing(null)
            }}
            onBlur={() => setEditing(null)}
            className="w-full min-w-0 bg-raised px-1 text-center text-label text-foreground ring-1 ring-hairline focus:outline-none"
          />
        ) : (
          <span data-row-title className={cn("w-full truncate text-center text-label", lit || ask ? "text-foreground" : "text-foreground/75")}>{title}</span>
        )}
        {/* Its dot (or ⌘N while ⌘ is held) at the tile's corner, which gives way to its menu under the pointer. */}
        <span data-row-end className="absolute top-1 right-1 flex items-center transition-opacity duration-100 group-hover:opacity-0 [.group:has(:focus-visible)_&]:opacity-0">
          <StatusDot state={mark.state} label={mark.label} fins={mark.fins === "dot"} />
          <JumpCap />
        </span>
        <span data-tip-quiet className="rail-row-actions absolute top-0 right-0 opacity-0 transition-opacity duration-100 group-hover:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100" onClick={(event) => event.stopPropagation()}>
          <ThreadActions {...menu} />
        </span>
      </div>
    </ThreadContextMenu>
  )
})
