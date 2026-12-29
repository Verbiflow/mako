import { useMemo } from "react"
import { folderName } from "@mako/host/contracts/folder-hold"
import { busyFins } from "@mako/host/contracts/thread-lifecycle"
import type { TidyProposal } from "@mako/host/contracts/tidy"
import { useRailAcp, type AcpConversation } from "@/state/acp-state"
import { useThreadTitleLookup } from "@/state/thread-titles"

interface Details {
  title?: string
  project?: string
  device?: string
  ownerElsewhere?: boolean
  blocked?: string
}

function protection(live: AcpConversation, proposal: TidyProposal): string | undefined {
  if (live.quietSince !== undefined) return "Device offline"
  if (live.kind === "starting") return "Work in progress"
  if (live.copy || live.readRefusal) return "Waiting for the owner"
  if (live.session.status === "running" || live.session.status === "starting" ||
    live.waitingOn || live.waitingFor || busyFins(live.children) || live.permission || live.queued.length) return "Work in progress"
  if (live.session.status === "failed" || Math.max(live.promptedAt ?? 0, live.movedAt ?? 0) > proposal.activity)
    return "Activity changed"
}

/** Use the rail's current names and availability. No device name, folder or title goes in a proposal. */
export function useTidyDetails(rows: readonly TidyProposal[]): ReadonlyMap<string, Details> {
  const title = useThreadTitleLookup(rows.length > 0)
  const conversations = useRailAcp(state => rows.length ? state.conversations : undefined)
  return useMemo(() => {
    const details = new Map<string, Details>()
    if (!conversations) return details
    const wanted = new Map(rows.map(row => [row.thread, row]))
    for (const live of Object.values(conversations)) {
      const thread = live.threadId
      const proposal = thread && wanted.get(thread)
      if (!thread || !proposal) continue
      const prior = details.get(thread)
      const folder = live.rail?.project?.folder ?? live.cwd
      details.set(thread, {
        title: prior?.title ?? title(thread, live.threadPath) ?? live.title ?? (live.kind === "live" ? live.session.title : undefined),
        project: prior?.project ?? (folder ? folderName(folder) : undefined),
        ownerElsewhere: !!prior?.ownerElsewhere || live.elsewhere !== undefined || !!live.copy,
        device: live.elsewhere ?? prior?.device ?? "This device",
        blocked: prior?.blocked ?? protection(live, proposal),
      })
    }
    for (const { thread } of rows) if (!details.has(thread))
      details.set(thread, { title: title(thread), blocked: "Waiting for the Thread" })
    return details
  }, [conversations, rows, title])
}
