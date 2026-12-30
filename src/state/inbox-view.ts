import { claimOpen, moveIntent, type Origin } from "@/state/screen-origin"
import { createHook, createStore } from "@/state/store"

/**
 * What covers the conversation: the Inbox, Automations, a project or Pull requests, each independent of its background readings.
 * One at a time; whatever leaves the Inbox for a Thread (a row, a notification, a new Thread) leaves the others too.
 */
export interface ProjectPage {
  cwd: string
  name: string
  remote?: string
}

export const inboxViewStore = createStore<{ open: boolean; automations: boolean; pulls: boolean; project?: ProjectPage }>({ open: false, automations: false, pulls: false })
export function standalonePage(state: ReturnType<typeof inboxViewStore.get>): boolean {
  return state.open || state.automations || state.pulls || !!state.project
}

export const useInboxView = createHook(inboxViewStore)

/**
 * Claim an explicit open before resolving its target, without hiding Inbox for an invalid target: the origin its open
 * lands as, the person's while they open nothing else (`claimOpen` in `screen-origin.ts`).
 */
function pendingOpen(): Origin {
  return claimOpen()
}

/**
 * An open of `by`'s leaves what covers the conversation, while it's still theirs: false, and the covers kept, once they
 * opened something since `by` was taken.
 */
function leaveFor(by: Origin): boolean {
  if (!by.mine()) return false
  inboxViewStore.set({ project: undefined, open: false, automations: false, pulls: false })
  return true
}

/** Leave at input time; a delayed completion lands as this origin, and drops its open once it isn't theirs. */
function beginOpen(): Origin {
  const by = pendingOpen()
  inboxViewStore.set({ project: undefined, open: false, automations: false, pulls: false })
  return by
}

export const inboxView = {
  project: (project: ProjectPage) => {
    moveIntent()
    inboxViewStore.set({ project, open: false, automations: false, pulls: false })
  },
  open: () => {
    moveIntent()
    inboxViewStore.set({ project: undefined, open: true, automations: false, pulls: false })
  },
  close: () => {
    beginOpen()
  },
  beginOpen,
  leaveFor,
  pendingOpen,
  toggle: () => {
    moveIntent()
    inboxViewStore.set({ project: undefined, open: !inboxViewStore.get().open, automations: false, pulls: false })
  },
}

/** Automations over the conversation, as the Inbox is: opening it closes the Inbox, and leaving for a Thread closes it. */
export const automationsPane = {
  open: () => {
    moveIntent()
    inboxViewStore.set({ project: undefined, open: false, automations: true, pulls: false })
  },
  close: () => {
    moveIntent()
    inboxViewStore.set({ automations: false })
  },
}

/**
 * Where the Inbox's keyboard stands, kept while it's closed so it comes back where it was: the selected row, and
 * whether "Read today" is folded.
 */
export const inboxListStore = createStore<{ selected?: string; readFolded: boolean }>({ readFolded: true })
export const useInboxList = createHook(inboxListStore)

/** Pull requests across every project over the conversation, as Automations is. */
export const pullsPane = {
  open: () => {
    moveIntent()
    inboxViewStore.set({ project: undefined, open: false, automations: false, pulls: true })
  },
  close: () => {
    moveIntent()
    inboxViewStore.set({ pulls: false })
  },
}
