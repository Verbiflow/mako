import { ProjectRecord } from "@/components/project/project-record"
import { readProject } from "@/state/project-coordination"
import { useCallback, useMemo } from "react"
import { ProjectView } from "@/components/project/project-view"
import { Action } from "@/components/ui/kit"
import { useAccountList } from "./account-list"
import { foldThreads, projectOf } from "./threads"

export default function ProjectScreen({ anchor, onBack, onNew, onThread }: {
  anchor: string
  onBack: () => void
  onNew: (folder: string) => void
  onThread: (id: string) => void
}) {
  const list = useAccountList(state => state)
  const { threads, placed } = useMemo(() => foldThreads(list), [list])
  const rows = [...threads, ...placed]
  const read = useCallback(() => readProject(anchor), [anchor])
  const selected = rows.find(row => row.id === anchor)
  const folder = selected?.projectFolder
  if (!folder || !selected) return <div className="flex flex-1 flex-col items-center justify-center gap-3 text-ui text-muted-foreground">
    {list.phase === "starting" ? "Opening project…" : "This project isn’t listed here."}
    <Action onClick={onBack}>Back</Action>
  </div>
  return <ProjectView name={projectOf(folder) ?? folder} onBack={onBack} onNew={() => onNew(folder)} onThread={onThread}
    work={rows.filter(row => row.projectFolder === folder && row.workStatus !== "done").map(row => ({
      id: row.id, title: row.title, where: row.where, status: row.quietSince ? "offline" : row.standing,
    }))}
  >
    <ProjectRecord key={JSON.stringify([list.accountId, anchor, folder])} read={read} onThread={onThread} />
  </ProjectView>
}
