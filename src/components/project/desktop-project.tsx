import { threadName } from "@mako/host/contracts/thread-names"
import { harnessLabel } from "@/components/rail/harness-meta"
import { threadFolderKey } from "@/lib/thread-folders"
import { sameAcpPresence, selectAcpPresence } from "@/state/acp-presence"
import { useRailAcp } from "@/state/acp-state"
import { inboxView, useInboxView, type ProjectPage } from "@/state/inbox-view"
import { useRailProjects } from "@/state/rail-projects"
import { actions } from "@/state/session"
import { rowThread, useThreadGroups } from "@/state/thread-groups"
import { useThreadMarks } from "@/state/thread-marks"
import { openThreadById } from "@/state/thread-sessions"
import { useThreadTitleLookup } from "@/state/thread-titles"
import { useThreads } from "@/state/threads"
import { ProjectView, type ProjectWork } from "./project-view"

export function DesktopProject() {
  const project = useInboxView(state => state.project)
  return project ? <Project key={project.cwd} project={project} /> : null
}

function Project({ project }: { project: ProjectPage }) {
  const { folderMap } = useRailProjects()
  const refs = useThreads(state => state.threads)
  const live = useRailAcp(selectAcpPresence, sameAcpPresence)
  const threadOf = useThreadGroups(state => state.threadOf)
  const titleOf = useThreadTitleLookup()
  const marks = useThreadMarks(state => state.byThread)
  const work = new Map<string, ProjectWork>()
  for (const row of [...live, ...refs]) {
    if (threadFolderKey(row, folderMap) !== project.cwd) continue
    const id = rowThread(row, threadOf)
    if (!id || marks[id]?.status === "done") continue
    const status = "path" in row ? "idle" : row.status
    const previous = work.get(id)
    if (previous && (previous.status !== "idle" || status === "idle")) continue
    work.set(id, {
      id, title: titleOf(id, "path" in row ? row.path : row.threadPath) ?? threadName("path" in row ? undefined : row.threadTitle, row, harnessLabel),
      where: "path" in row ? undefined : row.elsewhere,
      status: status === "needs-permission" ? "waiting" : status === "failed" ? "failed" : status === "running" || status === "starting" || status === "background" ? "working" : "idle",
    })
  }
  return <ProjectView name={project.name} folder={project.remote ? undefined : project.cwd} work={[...work.values()]}
    onThread={openThreadById}
    onBack={() => {
      inboxView.close()
      document.querySelector<HTMLElement>(`[data-open-project="${CSS.escape(project.cwd)}"]`)?.focus({ preventScroll: true })
    }}
    onNew={() => void actions.newConversationIn(inboxView.beginOpen(), project.cwd, project.remote ? "remote" : "rail")}
  />
}
