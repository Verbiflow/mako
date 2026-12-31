import { z } from "zod"
import { CHILDREN_BINDING, type NativeAgent } from "@mako/host/contracts/native-agents"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { createContext } from "react"
import { accountListStore } from "./account-list"
import { sessionOf, type WebSession } from "./threads"

/** The Apex whose Fin the phone shows, for the line over its composer: what's said there, the Apex hears too. */
export const FinOfApexContext = createContext<string | undefined>(undefined)

/** How the phone opens an Apex's Fin in place, for its chips and its Agents sheet's rows alike. */
export const OpenChildContext = createContext<((agent: NativeAgent) => void) | undefined>(undefined)

/**
 * A Fin as the desk opens it: its own live conversation, on its Apex's device, listed as its Apex's Session is.
 * Undefined while its device holds no conversation for it (queued, or never started).
 */
export function childSession(apex: WebSession, agent: NativeAgent): WebSession | undefined {
  const child = agent.child
  if (!child?.conversation) return undefined
  return {
    ...apex,
    row: { ...apex.row, conversation: child.conversation, session: child.session ?? apex.row.session, thread: child.thread, harness: agent.provider, title: agent.title, waitingOn: undefined, waitingFor: undefined, capture: undefined },
    summary: {
      ...apex.summary,
      session: { ...apex.summary.session, id: child.conversation, harness: agent.provider, title: agent.title, ...(child.nativeId && { nativeId: child.nativeId }) },
      threadId: child.thread,
      ...(child.session && { sessionId: child.session }),
      parent: { thread: apex.row.thread, session: apex.row.session },
    },
    waiting: [],
  }
}

/**
 * A Fin placed on another device, as that device lists it: the row the account holds for its Thread, which is that
 * device's own Session of it. Undefined for a Fin of its Apex's own device, whose conversation is its Apex's to open.
 */
export function placedSessionOf(agent: NativeAgent): WebSession | undefined {
  const list = accountListStore.get()
  const matches = list.rows.filter(each => each.thread === agent.child?.thread &&
    (!agent.child?.conversation || each.conversation === agent.child.conversation))
  const row = matches.length === 1 ? matches[0] : undefined
  return row && sessionOf(row, list)
}

/** Only the host knows the journal of a Fin shown in the compact roster. Never infer it from a Thread ID. */
export const FinAddress = z.object({
  parent: z.object({ thread: z.string().uuid(), session: z.string().uuid() }),
  agent: z.object({
    bindingId: z.literal(CHILDREN_BINDING),
    provider: z.string().min(1),
    title: z.string(),
    child: z.object({
      thread: z.string().uuid(),
      session: z.string().uuid(),
      conversation: z.string().min(1),
      place: z.never().optional(),
    }),
  }),
})

export function localFinSession(parent: WebSession, address: z.infer<typeof FinAddress>): WebSession {
  const { child, provider, title } = address.agent
  const row: ListedSession = {
    conversation: child.conversation, thread: child.thread, session: child.session, harness: provider, title,
    folder: parent.row.folder, runsOn: parent.row.runsOn, generation: parent.row.generation,
    state: "idle", createdAt: parent.row.createdAt, activityAt: parent.row.activityAt, listedAt: parent.row.listedAt,
  }
  const session = sessionOf(row, accountListStore.get())
  // live-history checks the exact journal, Session and parent of a remote Fin on the returning page.
  delete session.summary.accountListed
  session.summary.parent = address.parent
  return session
}
