import { threadFolderKey } from "@/lib/thread-folders"
import { selectAcpPresence, type AcpPresence } from "./acp-presence"
import { acpStore, activeAcp, agentAccess } from "./acp-state"
import { apexesStore } from "./apexes"
import { cloudAccountStore, useCloudAccount } from "./cloud-account"
import { inboxView, type ProjectPage } from "./inbox-view"
import { readProject } from "./project-coordination"
import { draftsStore } from "./drafts"
import { accountId, runPlaceStore } from "./run-place"
import { actions } from "./session"
import { createHook, createStore } from "./store"
import { tabsStore, useTabs } from "./tabs"
import { rowThread, threadGroupsStore } from "./thread-groups"
import { openThreadById } from "./thread-sessions"
import { threadMarksStore } from "./thread-marks"

export interface ProjectChat extends ProjectPage {
  available: ReadonlySet<string>
  account?: string
  anchor?: string
  tab?: string
  thread?: string
  conversation?: string
}

const chats = createStore<{ current?: ProjectChat }>({})
const useChats = createHook(chats)
// A project returns to the conversation it started, never an arbitrary recent or failed row.
const openDrafts = new Map<string, string>()
const destinations = new Map<string, { thread?: string; conversation: string }>()
const scope = (chat: ProjectChat) => JSON.stringify([chat.account, chat.cwd])

export function localProjectThreads(rows: readonly AcpPresence[]) {
  const { threadOf } = threadGroupsStore.get()
  const marks = threadMarksStore.get().byThread
  return rows.flatMap(row => {
    if (row.elsewhere || row.apex || row.status === "closed") return []
    const thread = rowThread(row, threadOf)
    return thread && marks[thread]?.status !== "done" ? [{ thread, conversation: row.key, available: row.status !== "failed" && row.status !== "needs-permission" }] : []
  })
}

export async function openProjectChat(page: ProjectPage) {
  const local = localProjectThreads(selectAcpPresence(acpStore.get()).filter(row => threadFolderKey(row) === page.cwd))
  const chat = { ...page, available: new Set(local.filter(row => row.available).map(row => row.thread)), account: accountId(cloudAccountStore.get()), anchor: local[0]?.thread }
  const last = destinations.get(scope(chat))
  const previous = last && local.find(row => row.thread === last.thread || row.conversation === last.conversation)
  if (previous && openThreadById(previous.thread)) {
    chats.set({ current: { ...chat, thread: previous.thread, conversation: previous.conversation } })
    return
  }
  const key = openDrafts.get(scope(chat))
  const draft = key && draftsStore.get().drafts.find(row => row.key === key)?.project
  const by = inboxView.pendingOpen()
  const opened = draft ? await actions.resumeProjectDraft(by, draft) : await actions.newConversationIn(by, page.cwd, "rail")
  if (opened && by.mine()) {
    const project = runPlaceStore.get().project
    if (project) openDrafts.set(scope(chat), project.key)
    chats.set({ current: { ...chat, tab: tabsStore.get().activeId } })
  }
}

export function useProjectChat(thread: string | undefined, conversation: string | undefined, blank: boolean) {
  const current = useChats(state => state.current)
  const account = useCloudAccount(accountId)
  const tab = useTabs(state => state.activeId)
  if (!current || account !== current.account) return
  if (blank ? current.tab === tab : (thread && thread === current.thread) || (conversation && conversation === current.conversation)) return current
}

export function rememberProjectChat(chat: ProjectChat) {
  const active = activeAcp(acpStore.get())
  if (chats.get().current !== chat || !chat.tab || !active || chat.account !== accountId(cloudAccountStore.get())) return
  const target = { conversation: active.key, thread: active.threadId }
  openDrafts.delete(scope(chat))
  destinations.set(scope(chat), target)
  chats.set({ current: { ...chat, tab: undefined, ...target } })
}

export async function currentProjectOwner(owner: { thread: string; conversation: string }, projectId: string) {
  const record = await readProject(owner.thread).catch(() => undefined)
  const state = apexesStore.get()
  const live = acpStore.get().conversations[owner.conversation]
  return agentAccess(live) === "local" && live?.threadId === owner.thread && live.kind === "live" &&
    live.session.status !== "failed" && !live.permission &&
    record?.projectId === projectId && record.threads.some(row => row.threadId === owner.thread && !row.parentThreadId) &&
    !state.elsewhere[owner.thread] && state.byThread[owner.thread]?.conversation === owner.conversation
}
