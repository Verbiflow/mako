import { getMako, hasBridge } from "@/lib/bridge"
import type {
  TerminalEvent,
  TerminalSession,
  TerminalSnapshot,
} from "@/lib/types"
import {
  MAX_TERMINAL_PANES,
  reconcileTerminalGroups,
  terminalGroupFor,
  type TerminalGroup,
} from "@/lib/terminal-layout"
import { prefsStore, setPref } from "@/state/prefs"
import { createStore } from "@/state/store"
import { causeText } from "@/lib/mend"
import { TERMINAL_NOT_ON_MACHINE } from "@mako/host/contracts/terminal"
import { pressedAnchor, type PressedPlace } from "@/lib/pressed-anchor"

export interface TerminalOutput {
  sessionId: string
  sequence: number
  data: string
}
export interface TerminalState {
  phase: "idle" | "connecting" | "ready" | "error"
  sessions: TerminalSession[]
  groups: TerminalGroup[]
  activeId?: string
  snapshots: Record<string, TerminalSnapshot | undefined>
  faults: Record<string, string | undefined>
  closingId?: string
  /** The control pressed to close it: the ask opens there (`pressedAnchor`). */
  closingAnchor?: Element | PressedPlace | null
  fault?: string
  /** A cloud conversation whose machine can't open a shell: its words, which its Terminal panel says beside Bring back. */
  unplaced: Record<string, string | undefined>
  creating: boolean
}
export const terminalStore = createStore<TerminalState>({
  phase: "idle",
  sessions: [],
  groups: prefsStore.get().terminalGroups,
  snapshots: {},
  faults: {},
  unplaced: {},
  creating: false,
})
interface Stream {
  sequence: number
  recent: TerminalOutput[]
  characters: number
  attachment?: Promise<void>
}
const streams = new Map<string, Stream>()
const outputListeners = new Map<string, Set<(output: TerminalOutput) => void>>()
let subscribers = 0
let unsubscribe: (() => void) | undefined
let connectionLost = false
let loadGeneration = 0
/** The folder a window wants a shell in, and the cloud conversation whose machine has it, if it's one. */
type Workspace = { cwd: string; conversation?: string }
let desiredWorkspace: Workspace | undefined
let creatingWorkspace = false
const MAX_RECENT_OUTPUT_CHARACTERS = 512 * 1024
/**
 * By shell, whether it takes a paste whole (bracketed paste, `ESC[?2004h`), as its output last said: a shell at its
 * prompt in zsh or bash 5.1 does, and turns it off while a command runs. Read from what this window was sent of it.
 */
const pasteModes = new Map<string, boolean>()
/** By shell, when this window was last sent output of it: a new shell is at its prompt once it has gone quiet. */
const heardAt = new Map<string, number>()

export function replayTerminalOutput(
  sessionId: string,
  listener: (output: TerminalOutput) => void
) {
  for (const output of streams.get(sessionId)?.recent ?? []) listener(output)
}
export function subscribeTerminalOutput(
  sessionId: string,
  listener: (output: TerminalOutput) => void
) {
  const listeners = outputListeners.get(sessionId) ?? new Set()
  outputListeners.set(sessionId, listeners)
  listeners.add(listener)
  replayTerminalOutput(sessionId, listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) outputListeners.delete(sessionId)
  }
}
function remember(stream: Stream, output: TerminalOutput) {
  stream.recent.push(output)
  stream.characters += output.data.length
  while (
    stream.characters > MAX_RECENT_OUTPUT_CHARACTERS &&
    stream.recent.length > 1
  )
    stream.characters -= stream.recent.shift()!.data.length
}
function hear(sessionId: string, data: string) {
  if (!data) return
  heardAt.set(sessionId, Date.now())
  const on = data.lastIndexOf("\x1b[?2004h")
  const off = data.lastIndexOf("\x1b[?2004l")
  if (on >= 0 || off >= 0) pasteModes.set(sessionId, on > off)
}
function visibleIds() {
  const state = terminalStore.get()
  return terminalGroupFor(state.groups, state.activeId)?.sessionIds ?? []
}
/** Whether a shell is the workspace's: at its folder, on the computer that has it (this one, or a cloud machine). */
export function inWorkspace(session: TerminalSession, cwd: string, conversation?: string) {
  return session.cwd === cwd && session.conversation === conversation
}
export function runningTerminalForWorkspace(
  sessions: TerminalSession[],
  cwd: string,
  conversation?: string
) {
  return sessions.find(
    (session) => session.status === "running" && inWorkspace(session, cwd, conversation)
  )
}
function setSessions(sessions: TerminalSession[]) {
  const groups = reconcileTerminalGroups(terminalStore.get().groups, sessions)
  terminalStore.set({ sessions, groups })
  setPref("terminalGroups", groups)
}
function upsert(session: TerminalSession) {
  setSessions(
    [
      session,
      ...terminalStore
        .get()
        .sessions.filter((entry) => entry.id !== session.id),
    ].sort((a, b) => b.createdAt - a.createdAt)
  )
}
/** A failure in the words a person reads, the cause written to the log where it's looked for. */
function worded(line: string, cause: unknown): string {
  console.warn(`${line} ${JSON.stringify({ error: causeText(cause) })}`)
  return line
}

function setSessionFault(sessionId: string, fault?: string) {
  if (!terminalStore.get().sessions.some((session) => session.id === sessionId))
    return
  terminalStore.set((state) => ({
    faults: { ...state.faults, [sessionId]: fault },
  }))
}
function applySnapshot(snapshot: TerminalSnapshot) {
  const id = snapshot.session.id
  const stream = streams.get(id)
  if (!stream) return
  const pending = stream.recent.filter(
    (output) => output.sequence > snapshot.sequence
  )
  stream.recent = []
  stream.characters = 0
  stream.sequence = snapshot.sequence
  hear(id, snapshot.data)
  upsert(snapshot.session)
  terminalStore.set((state) => ({
    snapshots: { ...state.snapshots, [id]: snapshot },
    faults: { ...state.faults, [id]: undefined },
  }))
  for (const output of pending) receiveOutput(output)
}
function attach(sessionId: string): Promise<void> {
  let stream = streams.get(sessionId)
  if (stream?.attachment) return stream.attachment
  if (!stream) {
    stream = { sequence: 0, recent: [], characters: 0 }
    streams.set(sessionId, stream)
  }
  const owner = stream
  const promise = getMako()
    .terminalAttach(sessionId)
    .then(
      (snapshot) => {
        if (streams.get(sessionId) !== owner || owner.attachment !== promise)
          return
        owner.attachment = undefined
        applySnapshot(snapshot)
      },
      (error) => {
        if (streams.get(sessionId) !== owner || owner.attachment !== promise)
          return
        owner.attachment = undefined
        setSessionFault(sessionId, worded("This terminal stopped answering.", error))
      }
    )
  owner.attachment = promise
  return promise
}
function syncVisible() {
  const visible = new Set(visibleIds())
  for (const id of streams.keys()) {
    if (visible.has(id)) continue
    streams.delete(id)
    terminalStore.set((state) => ({
      snapshots: { ...state.snapshots, [id]: undefined },
    }))
    void getMako()
      .terminalDetach(id)
      .catch(() => {})
  }
  if (!subscribers || terminalStore.get().phase !== "ready") return
  for (const id of visible) if (!streams.has(id)) void attach(id)
}
function receiveOutput(output: TerminalOutput) {
  const stream = streams.get(output.sessionId)
  if (!stream || output.sequence <= stream.sequence) return
  if (stream.attachment) {
    remember(stream, output)
    return
  }
  if (output.sequence !== stream.sequence + 1) {
    remember(stream, output)
    void attach(output.sessionId)
    return
  }
  stream.sequence = output.sequence
  remember(stream, output)
  hear(output.sessionId, output.data)
  for (const listener of outputListeners.get(output.sessionId) ?? [])
    listener(output)
  // Output never publishes React state. Only the terminal renderer sees frames.
}
function applyEvent(event: TerminalEvent) {
  if (event.type === "output") {
    receiveOutput(event)
    return
  }
  if (event.type === "wake") {
    for (const id of visibleIds()) void attach(id)
    return
  }
  if (event.type === "connection") {
    if (event.state === "ready") {
      // Listing and reattachment finish the recovery. A socket handshake alone
      // must not invite workspace creation against an empty/stale catalog.
      if (connectionLost) {
        connectionLost = false
        void load()
      }
      return
    }
    if (event.state === "disconnected") {
      connectionLost = true
      streams.clear()
      loadGeneration++
    }
    terminalStore.set({
      phase: event.state === "connecting" ? "connecting" : "error",
      fault: event.error ? worded("The terminal service disconnected.", event.error) : undefined,
    })
    return
  }
  if (event.type === "snapshot") {
    if (!streams.get(event.snapshot.session.id)?.attachment)
      applySnapshot(event.snapshot)
    return
  }
  if (event.type === "status") {
    upsert(event.session)
    const stream = streams.get(event.session.id)
    if (
      stream &&
      event.session.status !== "running" &&
      event.session.sequence > stream.sequence
    )
      void attach(event.session.id)
    return
  }
  if (event.type === "removed") {
    const state = terminalStore.get()
    const previousGroup = terminalGroupFor(state.groups, event.sessionId)
    streams.delete(event.sessionId)
    pasteModes.delete(event.sessionId)
    heardAt.delete(event.sessionId)
    setSessions(
      state.sessions.filter((session) => session.id !== event.sessionId)
    )
    terminalStore.set({
      activeId:
        state.activeId !== event.sessionId
          ? state.activeId
          : (previousGroup?.sessionIds.find((id) => id !== event.sessionId) ??
            terminalStore
              .get()
              .sessions.find(
                (session) =>
                  session.cwd ===
                  state.sessions.find((s) => s.id === event.sessionId)?.cwd
              )?.id),
      snapshots: { ...state.snapshots, [event.sessionId]: undefined },
      faults: { ...state.faults, [event.sessionId]: undefined },
      closingId:
        state.closingId === event.sessionId ? undefined : state.closingId,
    })
    syncVisible()
  }
}
async function load() {
  const generation = ++loadGeneration
  try {
    const sessions = (await getMako().terminalList()).sort(
      (a, b) => b.createdAt - a.createdAt
    )
    if (generation !== loadGeneration || !subscribers) return
    setSessions(sessions)
    const current = terminalStore.get().activeId
    const activeId =
      sessions.find((session) => session.id === current)?.id ??
      (desiredWorkspace
        ? runningTerminalForWorkspace(sessions, desiredWorkspace.cwd, desiredWorkspace.conversation)?.id
        : undefined) ??
      sessions.find((session) => session.status === "running")?.id ??
      sessions[0]?.id
    terminalStore.set({ phase: "ready", activeId, fault: undefined })
    syncVisible()
  } catch (error) {
    if (generation === loadGeneration)
      terminalStore.set({
        phase: "error",
        fault: worded("Terminals weren't read.", error),
      })
  }
}

export const terminalActions = {
  mount() {
    subscribers++
    if (subscribers === 1) {
      if (!hasBridge())
        terminalStore.set({
          phase: "error",
          fault: "The terminal is available in the desktop app.",
        })
      else {
        terminalStore.set({ phase: "connecting", fault: undefined })
        const stopTerminal = getMako().onTerminalEvent(applyEvent)
        const stopHost = getMako().onEvent((event) => {
          if (event.type === "host-disconnected")
            applyEvent({
              type: "connection",
              state: "disconnected",
              error: event.message,
            })
          if (event.type === "host-reconnected")
            applyEvent({ type: "connection", state: "ready" })
        })
        unsubscribe = () => {
          stopTerminal()
          stopHost()
        }
        void load()
      }
    }
    return () => {
      if (--subscribers !== 0) return
      loadGeneration++
      unsubscribe?.()
      for (const id of streams.keys())
        void getMako()
          .terminalDetach(id)
          .catch(() => {})
      streams.clear()
    }
  },
  refresh() {
    for (const id of streams.keys())
      void getMako()
        .terminalDetach(id)
        .catch(() => {})
    streams.clear()
    terminalStore.set({ phase: "connecting", fault: undefined })
    return load()
  },
  /** A shell for the workspace in front, `conversation` naming the cloud conversation whose machine has the folder. */
  async ensureWorkspace(cwd: string, conversation?: string) {
    desiredWorkspace = { cwd, ...(conversation && { conversation }) }
    if (
      terminalStore.get().phase !== "ready" ||
      creatingWorkspace ||
      terminalStore.get().creating
    )
      return
    creatingWorkspace = true
    try {
      while (desiredWorkspace) {
        const target = desiredWorkspace
        desiredWorkspace = undefined
        const state = terminalStore.get()
        const selected = state.sessions.find(
          (session) => session.id === state.activeId && inWorkspace(session, target.cwd, target.conversation)
        )
        if (selected) continue
        const existing =
          runningTerminalForWorkspace(state.sessions, target.cwd, target.conversation) ??
          state.sessions.find((s) => inWorkspace(s, target.cwd, target.conversation))
        if (existing) terminalActions.activate(existing.id)
        // A machine that can't open a shell isn't asked again by itself: its panel offers what fixes it.
        else if (!target.conversation || !state.unplaced[target.conversation])
          await terminalActions.create(target.cwd, { conversation: target.conversation })
      }
    } finally {
      creatingWorkspace = false
    }
  },
  activate(sessionId: string) {
    if (!terminalStore.get().sessions.some((s) => s.id === sessionId)) return
    terminalStore.set({ activeId: sessionId })
    syncVisible()
  },
  /** A new shell at `cwd`: on this computer, or on the machine of the cloud `conversation` whose folder it is. */
  async create(
    cwd: string,
    {
      cols = 80,
      rows = 24,
      split,
      conversation,
    }: {
      cols?: number
      rows?: number
      split?: { sessionId: string; orientation: TerminalGroup["orientation"] }
      conversation?: string
    } = {}
  ) {
    if (terminalStore.get().creating) return
    if (
      split &&
      (terminalGroupFor(terminalStore.get().groups, split.sessionId)?.sessionIds
        .length ?? 0) >= MAX_TERMINAL_PANES
    )
      return
    terminalStore.set({ creating: true })
    try {
      const session = await getMako().terminalCreate({ cwd, cols, rows, ...(conversation && { conversation }) })
      upsert(session)
      const group =
        split && terminalGroupFor(terminalStore.get().groups, split.sessionId)
      if (group && group.sessionIds.length < MAX_TERMINAL_PANES) {
        const groups = terminalStore
          .get()
          .groups.filter((g) => !g.sessionIds.includes(session.id))
          .map((g) =>
            g.id === group.id
              ? {
                  ...g,
                  orientation: split.orientation,
                  sessionIds: [...g.sessionIds, session.id],
                }
              : g
          )
        terminalStore.set({ groups })
        setPref("terminalGroups", groups)
      }
      terminalActions.activate(session.id)
      await streams.get(session.id)?.attachment
      return session.id
    } catch (error) {
      if (conversation && error instanceof Error && error.message.includes(TERMINAL_NOT_ON_MACHINE))
        terminalStore.set((state) => ({ unplaced: { ...state.unplaced, [conversation]: TERMINAL_NOT_ON_MACHINE } }))
      else
        terminalStore.set({
          fault: worded(conversation ? "The shell didn't start on its cloud machine." : "The terminal didn't start.", error),
        })
    } finally {
      terminalStore.set({ creating: false })
      if (desiredWorkspace)
        void terminalActions.ensureWorkspace(desiredWorkspace.cwd, desiredWorkspace.conversation)
    }
  },
  split(
    orientation: TerminalGroup["orientation"],
    sessionId = terminalStore.get().activeId
  ) {
    const session = terminalStore.get().sessions.find((s) => s.id === sessionId)
    if (session)
      return terminalActions.create(session.cwd, {
        cols: session.cols,
        rows: session.rows,
        split: { sessionId: session.id, orientation },
        conversation: session.conversation,
      })
  },
  unsplit(sessionId: string) {
    const state = terminalStore.get()
    const groups = reconcileTerminalGroups(
      state.groups.map((g) => ({
        ...g,
        sessionIds: g.sessionIds.filter((id) => id !== sessionId),
      })),
      state.sessions
    )
    terminalStore.set({ groups, activeId: sessionId })
    setPref("terminalGroups", groups)
    syncVisible()
  },
  resync(sessionId = terminalStore.get().activeId) {
    if (sessionId) void attach(sessionId)
  },
  acknowledge(sessionId: string, sequence: number) {
    if (!streams.has(sessionId)) return
    void getMako()
      .terminalAcknowledge(sessionId, sequence)
      .catch(() => {
        if (streams.has(sessionId) && terminalStore.get().phase === "ready")
          void attach(sessionId)
      })
  },
  write(data: string, sessionId = terminalStore.get().activeId) {
    if (
      !sessionId ||
      terminalStore.get().phase !== "ready" ||
      !streams.has(sessionId) ||
      streams.get(sessionId)?.attachment
    )
      return
    if (
      terminalStore.get().sessions.find((s) => s.id === sessionId)?.status !==
      "running"
    )
      return
    void getMako()
      .terminalWrite(sessionId, data)
      .catch((error) =>
        setSessionFault(sessionId, worded("This terminal stopped answering.", error))
      )
  },
  resize(cols: number, rows: number, sessionId = terminalStore.get().activeId) {
    if (!sessionId) return
    void getMako()
      .terminalResize(sessionId, cols, rows)
      // A size that didn't take is taken by the next one; nothing to show.
      .catch((error) => worded("A terminal's size wasn't set.", error))
  },
  requestClose(sessionId = terminalStore.get().activeId) {
    const session = terminalStore.get().sessions.find((s) => s.id === sessionId)
    if (!session) return
    if (session.status === "running")
      terminalStore.set({ closingId: session.id, closingAnchor: pressedAnchor() })
    else void terminalActions.kill(session.id)
  },
  cancelClose() {
    terminalStore.set({ closingId: undefined })
  },
  async kill(sessionId: string) {
    try {
      await getMako().terminalKill(sessionId)
      applyEvent({ type: "removed", sessionId })
    } catch (error) {
      setSessionFault(sessionId, worded("This terminal didn't close.", error))
    }
  },
}

/**
 * What Run (`terminal-run.ts`, loaded on its click) reads of the shells this module follows, and how it holds the
 * window's own pick of a shell for the workspace in front (`ensureWorkspace`) while it places its command's.
 */
export const terminalRuns = {
  /** Whether the shell takes a paste whole, as its output last said. */
  pasteMode: (sessionId: string) => pasteModes.get(sessionId) === true,
  /** When this window was last sent output of the shell. */
  heardAt: (sessionId: string) => heardAt.get(sessionId),
  /** Once the shell's attachment settles: whether this window follows it, so input reaches it. */
  async attached(sessionId: string) {
    await streams.get(sessionId)?.attachment
    return streams.has(sessionId) && !streams.get(sessionId)?.attachment
  },
  /** Whether a shell is being picked or opened for the workspace in front, or by another Run. */
  busy: () => creatingWorkspace || terminalStore.get().creating,
  /** Holds the window's pick while Run places a shell; the pick waiting for it is dropped, as Run's shell is shown. */
  hold() {
    creatingWorkspace = true
  },
  release() {
    creatingWorkspace = false
    desiredWorkspace = undefined
  },
  /** Every shell, as the daemon lists them now: what each runs in its foreground with them. */
  async listNow() {
    setSessions((await getMako().terminalList()).sort((a, b) => b.createdAt - a.createdAt))
  },
  worded,
}
