import { ChevronRightIcon, FolderIcon } from "lucide-react"
import { CONTEXT_HEADING, projectBrief } from "@/lib/project-request"
import { inboxView } from "@/state/inbox-view"
import { readProject } from "@/state/project-coordination"
import { openLocalProjectDraft, openProjectChat, useLocalProjectDraft, type ProjectChat } from "@/state/project-request"
import { useProjectRead } from "./use-project-read"

interface ChatProps {
  chat: ProjectChat
  draft: string
  update: (text: string) => void
}

export function ProjectRequest(props: ChatProps) {
  const { chat } = props
  const local = useLocalProjectDraft(chat)
  const anchor = chat.thread ?? chat.anchor
  if (chat.recovering) return <div data-project-recovery className="flex items-center gap-2 px-4 pt-2 text-label text-muted-foreground">
    <span className="truncate">{chat.name} · Local draft</span>
    <button type="button" className="ml-auto h-6 shrink-0 hover:text-foreground"
      onClick={() => void openProjectChat({ name: chat.name, cwd: chat.cwd })}>Back to project</button>
  </div>
  return <div data-project-chat className="px-4 pt-2 text-label text-muted-foreground">
    <div className="flex items-center gap-2">
      <FolderIcon className="size-3.5 shrink-0" />
      <span data-project-title className="truncate text-ui font-semibold text-foreground">{chat.name}</span>
      <span className="shrink-0">Project Apex</span>
      <button type="button" data-project-details className="ml-auto flex h-6 shrink-0 items-center gap-1 hover:text-foreground"
        onClick={() => inboxView.project(chat)}>Project details <ChevronRightIcon className="size-3" /></button>
    </div>
    {local && <button type="button" data-open-local-draft className="h-6 font-medium hover:text-foreground"
      onClick={() => void openLocalProjectDraft(chat)}>Open local draft</button>}
    {anchor && <Context key={anchor} {...props} anchor={anchor} />}
  </div>
}

function Context({ anchor, draft, update }: ChatProps & { anchor: string }) {
  const { data, status, refresh } = useProjectRead(readProject, anchor)
  const text = draft.trim()
  const prepared = text.includes(CONTEXT_HEADING)
  if (status === "stale") return <button type="button" className="py-1 hover:text-foreground" onClick={refresh}>Decisions unavailable · Retry</button>
  const decision = data?.decisions.at(-1)
  return <>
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
