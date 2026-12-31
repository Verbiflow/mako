import { localProjectThreads } from "@/state/project-request"
import { ProjectOwner } from "./project-owner"
import { ProjectMail } from "./project-mail"
import { canManageLocalProject } from "@/state/project-coordination"
import { useCloudAccount } from "@/state/cloud-account"
import { ProjectStaging } from "./project-staging"
import { ProjectRules } from "./project-record"
import { threadName } from "@mako/host/contracts/thread-names"
import { harnessLabel } from "@/components/rail/harness-meta"
import { threadFolderKey } from "@/lib/thread-folders"
import { selectAcpPresence } from "@/state/acp-presence"
import { agentAskDetail } from "@/state/agent-asks"
import { finAskLine } from "@/state/fin-asks"
import { useRailAcp } from "@/state/acp-state"
import { inboxView, useInboxView, type ProjectPage } from "@/state/inbox-view"
import { useRailProjects } from "@/state/rail-projects"
import { actions } from "@/state/session"
import { rowThread, useThreadGroups } from "@/state/thread-groups"
import { useThreadMarks } from "@/state/thread-marks"
import { openIndexedThread } from "@/state/thread-index"
import { useThreadTitleLookup } from "@/state/thread-titles"
import { threadStatus, useThreads } from "@/state/threads"
import { ProjectView, type ProjectWork } from "./project-view"

const priority = { waiting: 4, failed: 2, working: 3, moving: 3, idle: 1, offline: 0 }

export function DesktopProject() {
  const project = useInboxView(state => state.project)
  return project ? <Project key={project.cwd} project={project} /> : null
}

function Project({ project }: { project: ProjectPage }) {
  const { folderMap } = useRailProjects()
  const listing = useThreads(state => state)
  const rail = useRailAcp(state => state)
  const live = selectAcpPresence(rail)
  const threadOf = useThreadGroups(state => state.threadOf)
  const titleOf = useThreadTitleLookup()
  const marks = useThreadMarks(state => state.byThread)
  const account = useCloudAccount(({ account }) => account?.state.status === "signed-in" ? account.state.account.id : undefined)
  const work = new Map<string, ProjectWork>()
  for (const row of [...live, ...listing.threads]) {
    if (threadFolderKey(row, folderMap) !== project.cwd) continue
    const id = rowThread(row, threadOf)
    if (!id || marks[id]?.status === "done") continue
    const catalog = "path" in row ? threadStatus(row, listing) : undefined
    const session = "path" in row ? undefined : rail.conversations[row.key]
    const current = session?.kind === "live" ? session : undefined
    const status = "path" in row ? catalog?.kind ?? "idle" : row.status
    const standing = !("path" in row) && row.quietSince ? "offline" : status === "needs-permission" ? "waiting" : status === "failed" ? "failed"
      : ["running", "starting", "background", "working", "external-active"].includes(status) ? "working" : "idle"
    const previous = work.get(id)
    const activityAt = catalog?.kind === "failed" ? catalog.at : "path" in row
      ? Date.parse(row.updatedAt ?? "") || undefined : row.movedAt ?? current?.activityAt ?? current?.updatedAt
    if (previous && (priority[previous.status] > priority[standing] ||
      (previous.status === standing && (previous.activityAt ?? 0) >= (activityAt ?? 0)))) continue
    work.set(id, {
      id, title: previous?.title ?? titleOf(id, "path" in row ? row.path : row.threadPath) ?? threadName("path" in row ? undefined : row.threadTitle, row, harnessLabel),
      where: "path" in row ? undefined : row.elsewhere,
      status: standing, activityAt,
      fin: previous?.fin || Boolean(current?.parent),
      request: catalog?.kind === "needs-permission" ? catalog.detail : standing === "waiting" && current
        ? current.permission?.title ?? finAskLine(rail, current) ?? agentAskDetail(current) ?? current.waitingOn : undefined,
      failure: catalog?.kind === "failed" ? catalog.detail : current?.session.error,
    })
  }
  const anchor = localProjectThreads(live.filter(row => threadFolderKey(row, folderMap) === project.cwd))[0]?.thread
  const open = (thread: string) => void openIndexedThread({ thread })
  return <ProjectView anchor={project.remote ? undefined : anchor} account={account} name={project.name} work={[...work.values()]}
    onThread={open}
    onBack={() => {
      inboxView.close()
      document.querySelector<HTMLElement>(`[data-open-project="${CSS.escape(project.cwd)}"]`)?.focus({ preventScroll: true })
    }}
    onNew={() => void actions.newConversationIn(inboxView.beginOpen(), project.cwd, project.remote ? "remote" : "rail")}
  >
    {!project.remote && <>
      {canManageLocalProject() && <section aria-label="Project controls" className="bg-fill-hover p-1">
        <ProjectOwner key={JSON.stringify([account, project.cwd])} name={project.name} folder={project.cwd} account={account} />
        {anchor && <>
          <ProjectMail key={JSON.stringify([account, anchor])} anchor={anchor} />
          <ProjectStaging key={account ?? "local"} threads={[...work.values()].filter(row => !row.where)} />
        </>}
      </section>}
      <ProjectRules key={account} folder={project.cwd} onThread={open} />
    </>}
  </ProjectView>
}
