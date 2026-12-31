import { toast } from "sonner"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { getMako } from "@/lib/bridge"
import { draftsStore, useDrafts } from "./drafts"
import { sendRecoveryStore, useSendRecovery } from "./send-recovery"
import { projectApexDraft, type ProjectDraft } from "./project-draft"
import { threadFolderKey } from "@/lib/thread-folders"
import { selectAcpPresence, type AcpPresence } from "./acp-presence"
import { acpStore, agentAccess, useAcp } from "./acp-state"
import { cloudAccountStore, useCloudAccount } from "./cloud-account"
import { inboxView, type ProjectPage } from "./inbox-view"
import { accountId } from "./run-place"
import { actions } from "./session"
import { createHook, createStore } from "./store"
import { rowThread, threadGroupsStore } from "./thread-groups"
import { acp } from "./acp"
import { stoppedTurn } from "./acp-live"
import { archivedLive, threadArchiveStore } from "./thread-lifecycle"
import { threadMarksStore } from "./thread-marks"

export interface ProjectChat extends ProjectPage {
  account?: string
  admission?: string
  ownerSession?: string
  localDraft?: string
  recovering?: true
  anchor?: string
  draft?: string
  thread?: string
  conversation?: string
}

const chats = createStore<{ current?: ProjectChat }>({})
const useChats = createHook(chats)

export function localProjectThreads(rows: readonly AcpPresence[]) {
  const { threadOf } = threadGroupsStore.get()
  const marks = threadMarksStore.get().byThread
  const archives = threadArchiveStore.get().keys
  const { conversations } = acpStore.get()
  return rows.flatMap(row => {
    if (row.elsewhere || row.apex || row.status === "closed" || archivedLive(row, archives)) return []
    const thread = rowThread(row, threadOf)
    if (!thread || marks[thread]?.status === "done") return []
    const live = conversations[row.key]
    const available = live?.kind === "live" && live.threadId === thread && !live.parent && agentAccess(live) === "local" &&
      live.session.connection === "connected" && (live.session.status === "ready" || live.session.status === "running") &&
      row.status !== "needs-permission" && !live.permission && !live.canceling && !live.stop && !live.readRefusal &&
      !stoppedTurn(live.session.lastStop) && !live.requests?.some(request => request.status === "held" && request.pause === "stop")
    return [{ thread, conversation: row.key, available }]
  })
}

function ready(conversation: string, thread: string, ownerSession?: string, opening = false) {
  if (ownerSession) {
    const live = acpStore.get().conversations[conversation]
    return live?.kind === "live" && !!live.elsewhere && live.accountListed && live.sessionId === ownerSession && live.threadId === thread &&
      !live.parent && !live.copy && live.quietSince === undefined && !live.readRefusal && !live.permission && !live.canceling && !live.stop &&
      !stoppedTurn(live.session.lastStop) && !live.requests?.some(request => request.status === "held") &&
      (live.session.status === "ready" || live.session.status === "running") &&
      (opening && !live.hydrated ? live.session.connection === "hibernated" : agentAccess(live) === "remote" && live.session.connection === "connected")
  }
  return localProjectThreads(selectAcpPresence(acpStore.get()).filter(row => row.key === conversation))
    .some(row => row.available && row.thread === thread)
}

export async function openProjectChat(page: ProjectPage, link?: string, replacement?: string) {
  const by = inboxView.pendingOpen()
  const account = accountId(cloudAccountStore.get())
  const current = () => by.mine() && account === accountId(cloudAccountStore.get())
  try {
    const target = await getMako().projectApex(page.cwd, account ?? null, undefined, link)
    const { thread, conversation, first, ownerSession } = target
    if (!current()) return
    if (replacement && replacement !== target.replacement) throw new Error("The project changed. Reopen it before sending.")
    if (target.replacement && !replacement) {
      toast("This project’s Apex was released", { description: "Start a new Apex with your next message. The previous Thread stays separate.",
        duration: ACTION_TOAST_MS, action: { label: "New Apex", onClick: () => {
          if (current()) void openProjectChat(page, undefined, target.replacement)
        } } })
      return
    }
    if (thread) {
      if (target.link) {
        toast("Use this Apex on your other devices?", { description: page.name, duration: ACTION_TOAST_MS,
          action: { label: "Link Apex", onClick: () => { if (current()) void openProjectChat(page, target.link) } } })
        return
      }
      if ((ownerSession && !target.admission) || !ready(conversation, thread, ownerSession, true) || !acp.open(by, conversation)) throw new Error("Check the original Thread in project details before continuing.")
      const draftKey = acpStore.get().conversations[conversation]?.draftKey
      const original = projectApexDraft(target.localDraft ?? first ?? conversation)
      const { rejected } = draftsStore.get()
      if (!ownerSession && !target.localDraft && draftKey && rejected.some(item => item.key === original)) {
        draftsStore.set({ rejected: rejected.map(item =>
          item.key === original && item.project?.account === (account ?? null) && item.project.local === page.cwd &&
            !item.attachments.some(file => file.feedback) ? { ...item, key: draftKey } : item) })
      }
      acpStore.set({ projectView: conversation })
      chats.set({ current: { ...page, account, thread, conversation, ownerSession, admission: target.admission, localDraft: target.localDraft ? original : undefined } })
      return
    }
    const draft = projectApexDraft(conversation)
    const anchor = localProjectThreads(selectAcpPresence(acpStore.get()).filter(row => threadFolderKey(row) === page.cwd))[0]?.thread
    const opened = await actions.resumeProjectDraft(by, { key: draft, account: account ?? null, folder: page.cwd, local: page.cwd, cloud: false }, replacement)
    if (opened && current()) chats.set({ current: { ...page, account, draft, anchor, conversation: replacement ?? conversation } })
  } catch (error) {
    if (!current()) return
    toast.error("Project Apex unavailable", { description: error instanceof Error ? error.message : "Reconnect and open this project again.",
      duration: ACTION_TOAST_MS,
      action: { label: "Project details", onClick: () => inboxView.project(page) } })
  }
}

/** Never attach local files or a recovery copy to the winning device's conversation. */
function matchesDraft(chat: ProjectChat) {
  return ({ key, project }: { key: string; project?: ProjectDraft }) =>
    key === chat.localDraft && project?.key === key && project.account === (chat.account ?? null) &&
    project.local === chat.cwd && project.folder === chat.cwd && !project.cloud && !project.device && !project.owner
}

export function useLocalProjectDraft(chat: ProjectChat) {
  const matches = matchesDraft(chat)
  const saved = useDrafts(state => !!chat.localDraft && (state.rejected.some(matches) || state.drafts.some(matches)))
  const interrupted = useSendRecovery(state => !!chat.localDraft && state.interrupted.some(matches))
  return saved || interrupted
}

export async function localDraftKey(folder: string, account?: string) {
  if (accountId(cloudAccountStore.get()) !== account) return
  const id = await getMako().projectApexDraft?.(folder, account ?? null).catch(() => undefined)
  if (id && accountId(cloudAccountStore.get()) === account) return projectApexDraft(id)
}

export async function openLocalProjectDraft(chat: ProjectChat) {
  const { account, cwd, localDraft: key } = chat
  if (!key) return
  const by = inboxView.pendingOpen()
  if (await localDraftKey(cwd, account) !== key || !by.mine()) return
  const matches = matchesDraft(chat)
  const { drafts, rejected } = draftsStore.get()
  if (!rejected.some(matches) && !drafts.some(matches) && !sendRecoveryStore.get().interrupted.some(matches)) return
  const opened = await actions.resumeProjectDraft(by, { key, account: account ?? null, local: cwd, folder: cwd, cloud: false })
  if (opened && by.mine() && accountId(cloudAccountStore.get()) === account)
    chats.set({ current: { name: chat.name, cwd, account, draft: key, recovering: true } })
}

export function useProjectChat(thread: string | undefined, conversation: string | undefined, draft: string | undefined) {
  const current = useChats(state => state.current)
  const account = useCloudAccount(accountId)
  const view = useAcp(state => state.projectView)
  if (!current || (current.thread ? view !== current.conversation : account !== current.account)) return
  if (draft ? current.draft === draft : conversation && conversation === current.conversation && (!current.thread || !thread || thread === current.thread)) return current
}

/** A reply stays in the Session the person saw, even if another window has changed the project. */
export async function checkProjectReply(chat: ProjectChat) {
  const target = await getMako().projectApex(chat.cwd, chat.account ?? null, chat.conversation)
  return chats.get().current === chat && chat.account === accountId(cloudAccountStore.get()) &&
    target.thread && target.conversation === chat.conversation && (!chat.thread || target.thread === chat.thread) &&
    target.admission === chat.admission && target.ownerSession === chat.ownerSession && ready(target.conversation, target.thread, target.ownerSession)
}
