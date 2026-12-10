import { useMemo } from "react"
import { useAccountList } from "./account-list"
import { foldThreads, threadById, type WebThread } from "./threads"

/** The Thread a route names, as the list stands now: one listed, or archived. */
export function useThread(id: string): WebThread | undefined {
  const list = useAccountList((state) => state)
  return useMemo(() => {
    // By its Mako Thread ID, or by the cloud Thread one of its Sessions runs on (a start from here names that one).
    const named = (thread: WebThread) => thread.id === id || thread.sessions.some((session) => session.row.runsOn.kind === "cloud" && session.row.runsOn.threadId === id)
    return threadById(foldThreads(list), named)
  }, [list, id])
}


/** The Thread a conversation is listed in, once its owner lists it: a fork made from here is a Thread of its own. */
export function useThreadOfConversation(conversation: string | undefined): string | undefined {
  const list = useAccountList((state) => (conversation ? state : undefined))
  return useMemo(() => {
    if (!conversation || !list) return undefined
    return threadById(foldThreads(list), (thread) => thread.sessions.some((session) => session.row.conversation === conversation))?.id
  }, [list, conversation])
}
