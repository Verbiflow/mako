import type { Origin } from "@/state/screen-origin"

/**
 * Every change to what's on screen takes where it came from (`screen-origin.ts`) as its first argument, and the type
 * checker holds it: a call without one doesn't compile, so a late change can't quietly land as the person's through a
 * helper, an alias or a callback. Checked by `npm run typecheck` (the scripts project), so nothing here runs: a
 * primitive whose origin went missing or became optional fails to compile.
 */

type Acp = typeof import("@/state/acp").acp
type Viewer = typeof import("@/state/viewer").viewer
type Threads = typeof import("@/state/threads").threads
type Viewing = typeof import("@/state/thread-viewing").threadViewingActions
type Continuation = typeof import("@/state/thread-continuation").threadContinuationActions
type Actions = typeof import("@/state/session").actions

/** True when `T` is `any`, which would take an origin and anything else alike. */
type IsAny<T> = 0 extends 1 & T ? true : false

/** True only when `F` takes a required `Origin` first: not optional, not `any`. */
type OriginFirst<F> = F extends (...args: infer A) => void
  ? A extends [infer First, ...unknown[]]
    ? IsAny<First> extends true ? false : [First] extends [Origin] ? ([Origin] extends [First] ? true : false) : false
    : false
  : false

/** Fails to compile unless every primitive named takes its origin first. */
type All<T extends object> = { [K in keyof T]: OriginFirst<T[K]> }[keyof T] extends true ? true : false

const screen: All<{
  open: Acp["open"]
  activate: Acp["activate"]
  activateThread: Acp["activateThread"]
  openThread: Acp["openThread"]
  deactivate: Acp["deactivate"]
  close: Acp["close"]
  openInteractive: Acp["openInteractive"]
  startFresh: Acp["startFresh"]
  startThread: Acp["startThread"]
  startWith: Acp["startWith"]
  startSetup: Acp["startSetup"]
  resumeAndSend: Acp["resumeAndSend"]
  resumeWith: Acp["resumeWith"]
  view: Threads["view"]
  closeViewer: Viewing["closeViewer"]
  viewThread: Viewing["view"]
  leaveViewerForLive: typeof import("@/state/thread-viewing").leaveViewerForLive
  beginStart: typeof import("@/state/acp-start").beginStart
  openSessionTab: typeof import("@/state/thread-sessions").openSessionTab
  newSessionInThread: typeof import("@/state/thread-sessions").newSessionInThread
  startInThread: typeof import("@/state/thread-sessions").startInThread
  openTabInPane: typeof import("@/state/session-panes").openTabInPane
  openInPane: typeof import("@/state/session-panes").openInPane
  focusWorkbenchPane: typeof import("@/state/session-panes").focusWorkbenchPane
  closeWorkbenchPane: typeof import("@/state/session-panes").closeWorkbenchPane
  openConversation: typeof import("@/state/window-open").openConversation
  openAutomations: typeof import("@/state/automations-view").openAutomations
  showAutomation: typeof import("@/state/automations-view").showAutomation
  showDraft: typeof import("@/state/thread-sessions").showDraft
  showDraftBeside: typeof import("@/state/thread-sessions").showDraftBeside
  personMoves: typeof import("@/state/open-when-listed").personMoves
  openWhenListed: typeof import("@/state/open-when-listed").openWhenListed
  openTab: Actions["openTab"]
  newConversationIn: Actions["newConversationIn"]
  newSession: Actions["newSession"]
  startHere: Actions["startHere"]
  projectHere: Actions["projectHere"]
  pickWorkspace: Actions["pickWorkspace"]
  resumeProjectDraft: Actions["resumeProjectDraft"]
  reconnect: Actions["reconnect"]
  openProject: typeof import("@/state/open-project").openProject
  startClone: typeof import("@/state/open-project").startClone
  createProject: typeof import("@/state/open-project").createProject
  startNewThread: typeof import("@/state/new-thread-start").startNewThread
  startReview: typeof import("@/state/reviews").startReview
  recoverFresh: Acp["recoverFresh"]
  submitTransfer: typeof import("@/state/live-transfers").submitTransfer
  viewerOpen: Viewer["open"]
  viewerOpenDiff: Viewer["openDiff"]
  viewerOpenTranscript: Viewer["openTranscript"]
  viewerOpenPlan: Viewer["openPlan"]
  viewerOpenInNewTab: Viewer["openInNewTab"]
  viewerRetry: Viewer["retry"]
  viewerShowAgent: Viewer["showAgent"]
  viewerActivate: Viewer["activate"]
  viewerFocusPane: Viewer["focusPane"]
  viewerSplitPane: Viewer["splitPane"]
  viewerOpenAgentPane: Viewer["openAgentPane"]
  viewerBindPanes: Viewer["bindPanes"]
  viewerCloseTab: Viewer["closeTab"]
  viewerClosePane: Viewer["closePane"]
  viewerClose: Viewer["close"]
}> = true

/** A send, a steer, a reply or a Stop lets a held ask go, as the person's while they opened nothing since. */
const acts: All<{
  send: Acp["send"]
  steer: Acp["steer"]
  steerQueued: Acp["steerQueued"]
  interruptWith: Acp["interruptWith"]
  handoff: Acp["handoff"]
  personActed: typeof import("@/state/open-when-listed").personActed
  reply: Continuation["reply"]
  moveAndSend: Continuation["moveAndSend"]
  forkAt: Continuation["forkAt"]
  continueWith: Continuation["continueWith"]
  sendToApex: typeof import("@/state/apex-fins").sendToApex
  sendGoalLine: typeof import("@/state/goal-commands").sendGoalLine
  continueOnHarness: typeof import("@/web-client/harness-switch").continueOnHarness
}> = true

declare const acp: Acp
declare const viewer: Viewer

/** Never run: the calls only need to compile, or not. */
export function unmarked(): void {
  // @ts-expect-error a change to the screen says where it came from
  acp.open("conversation")
  // @ts-expect-error so does the viewer's
  viewer.showAgent()
  // @ts-expect-error one that takes anything as its origin doesn't say where it came from
  const loose: All<{ open: (by: any, key: string) => boolean }> = true
  void loose
  // @ts-expect-error an origin is made only by `WINDOW`, `personNow` or `claimOpen`, never by its shape
  const forged: Origin = { mine: () => true, apply: (change: () => void) => change() }
  void forged
}

export { acts, screen }
