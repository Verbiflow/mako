import { claimOpen } from "@/state/screen-origin"
import { useState } from "react"
import { legacyProjectDraft } from "@/state/project-draft"
import { PencilLineIcon } from "lucide-react"
import { draftView } from "@/lib/draft-view"
import { threadLabelMap } from "@/lib/thread-references"
import { useReferenceLabelKey } from "@/state/reference-names"
import { workspaceName } from "@/lib/format"
import { useCloudAccount } from "@/state/cloud-account"
import { accountId, composerDraftKey, projectTab, projectVisible, useRunPlace } from "@/state/run-place"
import { useDrafts, type SessionDraft } from "@/state/drafts"
import { activeAcp } from "@/state/acp"
import { useRailAcp } from "@/state/acp-state"
import { actions, useSession } from "@/state/session"
import { useSendRecovery } from "@/state/send-recovery"
import { useTabs } from "@/state/tabs"
import { useThreads } from "@/state/threads"

export function DraftThreads() {
  const tabs = useTabs((state) => state.tabs)
  const activeTabId = useTabs((state) => state.activeId)
  const viewingPath = useThreads((state) => state.opening?.ref.path ?? state.viewing?.ref.path)
  const liveKey = useRailAcp((state) => activeAcp(state)?.draftKey)
  const cwd = useSession((state) => state.meta?.cwd ?? "")
  const blank = useRunPlace(place => composerDraftKey(cwd, place))
  const activeDraftKey = liveKey ?? viewingPath ?? blank
  const [expanded, expand] = useState(false)
  const drafts = useDrafts(
    (state) =>
      state.drafts
        .filter(draft => draft.key !== activeDraftKey)
        .sort((left, right) => right.updatedAt - left.updatedAt),
    (left, right) => left.length === right.length && left.every((item, index) => item === right[index])
  )
  const account = useCloudAccount(accountId)
  const rejected = useDrafts(state => state.rejected)
  const interrupted = useSendRecovery(state => state.interrupted)
  const visible = drafts.slice()
  for (const copy of [...interrupted, ...rejected]) {
    if (copy.project && copy.key !== activeDraftKey && !visible.some(item => item.key === copy.key))
      visible.push({ ...copy, updatedAt: 0 })
  }
  const rows = visible.flatMap((draft) => {
    const target = draft.project ?? legacyProjectDraft(draft.key)
    if (!projectVisible(target, account) || (target && target.key !== draft.key)) return []
    const project = target?.folder ?? (draft.key.startsWith("project:") ? draft.key.slice(8) : undefined)
    const id = target && projectTab(target.key)
    const tab = id && id !== activeTabId ? tabs.find(candidate => candidate.id === id) : undefined
    return project ? [{ draft, tab, project, target }] : []
  })
  if (!rows.length) return null
  return (
    <section className="pt-1 pb-2">
      <p className="flex h-7 items-center gap-1.5 px-1.5 text-label font-medium text-faint">
        <PencilLineIcon className="size-3 opacity-60" />
        Drafts
      </p>
      {(expanded ? rows : rows.slice(0, 4)).map(({ draft, tab, project, target }) => (
        <DraftRow
          key={draft.key}
          draft={draft}
          project={project}
          open={() => void (tab ? actions.switchTab(tab.id) : target ? actions.resumeProjectDraft(claimOpen(), target) : actions.newConversationIn(claimOpen(), project))}
        />
      ))}
      {rows.length > 4 && <button type="button" className="px-2 text-label text-faint" onClick={() => expand(!expanded)}>
        {expanded ? "Show less" : `Show ${rows.length - 4} more`}
      </button>}
    </section>
  )
}

function DraftRow({ draft, project, open }: { draft: SessionDraft; project: string; open: () => void }) {
  const names = useReferenceLabelKey(draft.text)
  const text = names ? draftView(draft.text, threadLabelMap(names)).text : draft.text
  return (
    <button
      type="button"
      onClick={open}
      data-tip={text}
      className="group flex h-7 w-full items-center gap-2 px-1.5 text-left transition-colors duration-100 hover:bg-fill-hover"
    >
      <PencilLineIcon className="size-3 shrink-0 text-faint" />
      <span className="min-w-0 flex-1 truncate text-ui text-foreground/85">
        {text.split("\n", 1)[0] || (draft.plans?.length ? "Plan" : "Attachments")}
      </span>
      <span className="max-w-20 shrink-0 truncate text-label text-faint/70">
        {workspaceName(project)}
      </span>
    </button>
  )
}
