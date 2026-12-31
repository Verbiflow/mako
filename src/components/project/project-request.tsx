import { useEffect, useMemo, useState } from "react"
import { ChevronRightIcon, FolderIcon } from "lucide-react"
import type { RouteAnswer } from "@mako/host/contracts/routing"
import { CONTEXT_HEADING, projectBrief, projectDestination, projectOwners } from "@/lib/project-request"
import { ROUTE_STILL_MS, routeWanted } from "@/lib/apex-route-chip"
import { addressApex, forgetRoute, routeDraft, unaddressApex, useApexAddressee, useApexList, useRouteDismissed } from "@/state/apexes"
import { inboxView } from "@/state/inbox-view"
import { readProject } from "@/state/project-coordination"
import type { ProjectChat } from "@/state/project-request"
import { useProjectRead } from "./use-project-read"

interface ChatProps {
  chat: ProjectChat
  draftKey: string
  draft: string
  update: (text: string) => void
}

export function ProjectRequest(props: ChatProps) {
  const { chat } = props
  const anchor = chat.thread ?? chat.anchor
  return <div data-project-chat className="px-4 pt-2 text-label text-muted-foreground">
    <div className="flex items-center gap-2">
      <FolderIcon className="size-3.5 shrink-0" />
      <span data-project-title className="truncate text-ui font-semibold text-foreground">{chat.name}</span>
      <span className="shrink-0">Project chat</span>
      <button type="button" data-project-details className="ml-auto flex h-6 shrink-0 items-center gap-1 hover:text-foreground"
        onClick={() => inboxView.project(chat)}>Project details <ChevronRightIcon className="size-3" /></button>
    </div>
    {anchor && <Context key={anchor} {...props} anchor={anchor} />}
  </div>
}

function Context({ anchor, chat, draft, draftKey, update }: ChatProps & { anchor: string }) {
  const { data, status, refresh } = useProjectRead(readProject, anchor)
  const apexes = useApexList()
  const addressed = useApexAddressee(state => state.to[draftKey])
  const dismissed = useRouteDismissed(state => state.drafts[draftKey])
  const [answer, setAnswer] = useState<{ text: string; route: RouteAnswer }>()
  const text = draft.trim()
  const owners = useMemo(() => data && chat.tab ? projectOwners(data, apexes, chat.available) : [], [data, apexes, chat])
  const result = chat.tab && data ? projectDestination(data, text, owners, answer?.text === text ? answer.route : undefined) : undefined
  const prepared = text.includes(CONTEXT_HEADING)
  const automatic = chat.tab && status === "ready" && !dismissed && !prepared && (!addressed || addressed.projectId)
  const asking = automatic && !result?.why && answer?.text !== text && routeWanted(text, owners)
  useEffect(() => {
    if (!asking) return
    let current = true
    const timer = setTimeout(() => {
      void routeDraft(text, chat.cwd).then(route => {
        if (current) setAnswer({ text, route })
      })
    }, ROUTE_STILL_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [asking, chat.cwd, text])

  const owner = automatic ? result?.owner : undefined
  useEffect(() => {
    if (!text && dismissed) forgetRoute(draftKey)
    if (addressed && !addressed.projectId) return
    if (owner && data) {
      if (addressed?.conversation !== owner.conversation)
        addressApex(draftKey, { thread: owner.thread, name: owner.name, conversation: owner.conversation, projectId: data.projectId, routed: result?.why })
    } else if (addressed?.projectId && (!prepared || status === "stale")) unaddressApex(draftKey)
  }, [text, dismissed, draftKey, owner, data, addressed, result?.why, prepared, status])
  if (status === "stale") return <button type="button" className="py-1 hover:text-foreground" onClick={refresh}>Decisions unavailable · Retry</button>
  const decision = data?.decisions.at(-1)
  return <>
    {result?.conflict && chat.tab && <p>{result.why}</p>}
    {decision && data && <details>
      <summary className="cursor-pointer truncate py-1 hover:text-foreground">Latest decision · {decision.summary}</summary>
      <p className="max-h-20 overflow-auto [overflow-wrap:anywhere]">{decision.summary}</p>
      {!prepared && <div className="flex flex-wrap gap-3 py-1 font-medium text-foreground">
        <button type="button" onClick={() => update(projectBrief(text, data, decision.id, false))}>Add handoff brief</button>
        <button type="button" onClick={() => update(projectBrief(text, data, decision.id, true))}>Add solo brief</button>
      </div>}
    </details>}
  </>
}
