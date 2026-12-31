import { search } from "@/state/search"
import type { ProjectPreview } from "@mako/host/contracts/synced-project"
import { availableProject, listedProject, prepareRecentProjects, refreshProjectLinks, type ProjectDevice } from "./synced-project"
import { windowRoutesStore } from "@/state/window-routes"
import { cloudHold, holdCloud } from "./cloud-recovery"
import { invalidateSavedWorktree } from "./saved-worktree"
import { deviceTrust } from "@/state/device-trust"
import { finDefaultsStore } from "./fin-defaults"
import { followWindowShown, type WindowShownFollower } from "@/state/window-hidden"
import { accounts } from "@/state/accounts"
import { toolStepped } from "@/state/tool-steps"
import { buildWaited } from "@/state/build-waits"
import { isHostReadTimeout, quietly } from "@/lib/quiet-retry"
import { errorMessage, type FailureBoundary } from "@mako/host/contracts/error-message"
import { handOff } from "@/state/handoff"
import { conversationSettings } from "@/state/conversation-settings"
import { keepAwake } from "@/state/keep-awake"
import { revealWorkedProject } from "@/state/rail-projects"
import { revealFolder } from "@/state/rail-ranks"
import { playFeedback } from "@/state/feedback"
import { repairStalled, transcriptOwner } from "./transcript-owner"
import { workspaceTransitionStore } from "@/state/workspace-transition"
import { applyThreadArchives, threadLifecycle } from "@/state/thread-lifecycle"
import { applyThreadGroupChange, loadThreadGroups } from "@/state/thread-groups"
import { applyThreadPurposes, loadThreadPurposes } from "@/state/thread-purposes"
import { applyStoreFormats, loadStoreFormats } from "@/state/store-formats"
import { applyFileEvents, loadFileEvents } from "@/state/file-events"
import { applyMcpSignIns, loadMcpSignIns } from "@/state/mcp-sign-ins"
import { loadUnopened } from "@/state/unopened-conversations"
import { applyThreadTitles, loadThreadTitles } from "@/state/thread-titles"
import { applyThreadMarks, loadThreadMarks } from "@/state/thread-marks"
import { applyDoneBuilds, loadDoneBuilds } from "@/state/done-builds"
import { applyApexes, applyApexPlan, applyApexRules, loadApexes } from "@/state/apexes"
import { applyPauseAll, loadPauseAll } from "@/state/pause-all"
import { applyWorktreeSummaries, applyWorktreeSummaryChanges, refreshWorktrees, refreshWorktreeSummaries, worktreeSizesWereMeasured } from "@/state/worktrees"
import { github, githubStore } from "@/state/github"
import { applyWorkspaceMoves, loadWorkspaceMoves, moveReviews, workspaceMoved } from "@/state/workspace-moves"
import { applyPlanBuilds, loadPlanBuilds } from "@/state/plan-builds"
import { applyAccessChoices, loadAccessChoices } from "@/state/access-choices"
import { heldAnswersChanged, heldAnswersRead } from "@/state/live-approvals"
import { chatFoldersStore, chatGroupOf, followChatFolders, refreshChatFolders } from "@/state/chat-folders"
import { applyCheckoutHeads, refollowCheckouts } from "@/state/checkout-heads"
import { watchThreadSessions } from "@/state/thread-sessions"
import { applyThreadParents, watchApexView } from "@/state/apex-fins"
import { watchSessionPanes } from "@/state/session-panes"
import { watchLiveResidency } from "@/state/live-residency"
import { receiveControlActivity } from "@/state/control-preview"
import { receiveControlPointer } from "@/state/control-pointer"
import { hostConnectionStore, hostDisconnected } from "@/state/host-connection"
import { hostWords, mend, type Mend } from "@/lib/mend"
import { isHostReconnectingError, PEER_FILES_DENIED, PEER_WORKSPACE_CHANGED, peerReadRefusal } from "@mako/host/contracts/host-connection"
import { UNSTATED_MACHINE_OFFER, type MachineOffer } from "@mako/host/contracts/machine-offer"
import { bootMachine } from "@mako/host/contracts/desktop-boot"
import { localProjectPath } from "@mako/protocol/local-folder"
import type { ProjectDraft } from "./project-draft"
import { accountId, projectVisible, showTabPlace, forgetTabPlace, runPlaceStore, type ProjectTab } from "./run-place"
import type { ProcessPlatform } from "@mako/host/contracts/platform"
import { hostSaidPlatform } from "@mako/protocol/computer-words"
import { admitProfile, admitRuntimeUpdates, providers } from "@/state/providers"
import { providerConnectionsStore } from "@/state/provider-connections"
import { cloudAccountStore, heardAccountEvent, receivedAccount } from "@/state/cloud-account"
import { offerCloudProjects } from "@/state/cloud-projects"
import { cloudTurnOn } from "@/state/cloud-turn-on"
import { simulatorSetup } from "@/state/simulator-setup"
import { applyLiveAhead, applyLiveBatch, refreshAfterGap, hydrateLiveSummaries, hydrateLive, refreshReconnectedOwner, retryLiveRead, refreshSelectedCopy, listLive, markLiveOwnerDisconnected, unlistLive } from "@/state/live-recovery"
import { heldMessagesChanged, recoverPendingPrompts, restorePendingMessages } from "@/state/acp-queue"
import { watchPendingMessages } from "@/state/message-outbox"
import { createHook, createStore, shallowEqual } from "@/state/store"
import { inboxView } from "@/state/inbox-view"
import type {
  Capabilities,
  BootPayload,
  GitStatus,
  HostEvent,
  ModelInfo,
  ChatMessage,
  SessionMeta,
  SessionState,
  TabSnapshot,
  ThinkingLevel,
  TreeNode,
} from "@/lib/types"
import { getMako, hasBridge } from "@/lib/bridge"
import { REWIND_CUT_SHORT, type NoticeAction } from "@mako/host/contracts/host-events-boot"
import { reconcileMessages } from "@/lib/reconcile"
import { composerTurnRunning } from "@/lib/composer-action"
import {
  addTab,
  cacheOf,
  dropCache,
  hydrate,
  patchTab,
  refresh,
  removeTab,
  tabsStore,
  titleFor,
  writeCache,
  type TabCache,
} from "@/state/tabs"
import { workspaceName } from "@/lib/format"
import { viewer, viewerStore } from "@/state/viewer"
import { stage } from "@/state/stage"
import { applyUpdate, updates } from "@/state/updates"
import { application, applicationStore, sayAutomaticInstall } from "@/state/application"
import { runCommand } from "@/extend/commands"
import {
  applyAutomationsChanged,
  applyAutomationsElsewhere,
  automations,
  noteAutomationRun,
} from "@/state/automations"
import {
  applyThreadActivity,
  applyThreadEntries,
  applyThreadRef,
  applyThreadRemoved,
  applyThreadRun,
  applyThreads,
  threads,
  threadsStore,
} from "@/state/threads"
import { acp, acpStore, activeAcp, activeLiveAcp } from "@/state/acp"
import { openWhenListed } from "@/state/open-when-listed"
import { personNow, WINDOW, type Origin } from "@/state/screen-origin"
import { cloudStepped, worktreeMade, worktreeStepped } from "@/state/acp-start"
import { awayHeld, checkoutStayed, followStopped, threadMoveStepped, threadReturnStepped } from "@/state/cloud-moves"
import { threadContinueStepped } from "@/state/cloud-continues"
import { machineHeard, machineNoticed } from "@/state/cloud-machines"
import { cloudArchiveStepped } from "@/state/cloud-archive"
import { notificationName } from "@/state/notification-title"
import { noteOutcome, openSubjectId, retireSubject, subjectId } from "@/state/notifications"
import { toast } from "sonner"
import { recoverThreadReader, rereadFailedOpening } from "@/state/thread-viewing"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { mcpStore } from "@/state/mcp"
import { openSettings } from "@/lib/open-settings"

/** The preferences that follow the account, loaded beside the window rather than in its start: nothing draws on them first. */
const accountPreferences = () => import("@/state/account-preferences")

export type Phase = "booting" | "ready" | "detached"

export interface SessionStore {
  phase: Phase
  fault?: string
  meta?: SessionMeta
  messages: ChatMessage[]
  /** The in-flight assistant message. Isolated so tokens touch one subtree. */
  stream: ChatMessage | null
  tree: TreeNode[]
  git?: GitStatus
  gitFailure?: Mend & { transient: boolean; workspace?: boolean }
  /** The cloud conversation whose folder the workspace is, read on its machine; none for a folder on this Mac. */
  elsewhere?: string
  workspaceOwner?: number
  models: ModelInfo[]
  capabilities: Capabilities
  platform: ProcessPlatform | "unknown"| "unknown"
  /** What the host's machine and this client do for the person: actions it leaves out are hidden. */
  machine: MachineOffer
  /** Mako's own source tree, when it is editable — development only. */
  sourceRoot?: string
}

const empty: Capabilities = { tools: [], commands: [], skills: [] }
let workspaceGeneration = 0
let openingWorkspace: { folder: string; elsewhere: string | undefined; owner: number | undefined; generation: number; done: Promise<void> } | undefined
let gitRefreshGeneration = 0
let readingGit: (() => boolean) | undefined

/** Cloud clones can have the same path. A reply, a failure and its retry all belong to one opening. */
function beginGitRead() {
  const tab = tabsStore.get().activeId
  const generation = ++gitRefreshGeneration
  const workspace = workspaceGeneration
  const { meta, elsewhere, workspaceOwner } = store.get()
  return () => generation === gitRefreshGeneration && workspace === workspaceGeneration &&
    tabsStore.get().activeId === tab && store.get().meta?.cwd === meta?.cwd && store.get().elsewhere === elsewhere &&
    (!elsewhere || transcriptOwner(elsewhere).generation === workspaceOwner)
}

export const store = createStore<SessionStore>({
  phase: "booting",
  messages: [],
  stream: null,
  tree: [],
  models: [],
  capabilities: empty,
  platform: "unknown",
  machine: UNSTATED_MACHINE_OFFER,
})

let githubOwner: string | undefined
store.subscribe(() => {
  const owner = store.get().elsewhere
  if (githubOwner === owner) return
  githubOwner = owner
  github.changedOwner()
})

export const useSession = createHook(store)

/** Whether "Show the folder" and its kin can do anything here; hidden where the host has no file manager. */
export function useCanReveal(): boolean {
  return useSession((state) => state.machine.fileManager !== null)
}

/** Whether a folder can be picked through this client; hidden where neither it nor the host's machine has a chooser. */
export function useCanChooseFolder(): boolean {
  return useSession((state) => state.machine.chooseFolder)
}
export { shallowEqual }

export function currentTurnRunning(): boolean {
  const acpState = acpStore.get()
  const active = activeAcp(acpState)
  const live = activeLiveAcp(acpState)
  return composerTurnRunning({
    builtinRunning: store.get().meta?.isStreaming ?? false,
    livePresent: Boolean(active),
    liveRunning:
      active?.kind === "starting" || live?.session.status === "running",
    liveThreadPath: active?.threadPath,
    viewingPath: threadsStore.get().viewing?.ref.path,
    viewingRunning: threadsStore.get().run?.status === "running",
  })
}

/* ------------------------------------------------------------------ */
/* event application                                                   */
/* ------------------------------------------------------------------ */

/**
 * Route one host event.
 *
 * Several agents are running, so the first question is always "whose is this?".
 * Events for the tab on screen land in the store and repaint. Events for a
 * background tab go into its cache and touch nothing but its entry in the tab
 * strip — a conversation you are not looking at costs one small object write,
 * not a render.
 */
let connectionEpoch = 0
/** What tells the host whether this window shows, for the boot that's attached; a new stream is told again through it. */
let shownFollower: WindowShownFollower | undefined
/** A built-in tab's notification identity. */
function tabSubject(id: string, cache: TabCache) {
  const tab = tabsStore.get().tabs.find((entry) => entry.id === id)
  const path = tab?.sessionFile ?? cache.meta?.sessionFile
  const ref = path ? threadsStore.get().threads.find((entry) => entry.path === path) : undefined
  const title = tab?.title ?? titleFor(cache.meta, cache.messages)
  return {
    id: subjectId({ kind: "tab", id }),
    target: { kind: "tab" as const, id },
    ...(path ? notificationName({ path, harness: ref?.harness ?? "Agent", threadId: ref?.threadId, title }) : { title }),
    agent: cache.meta?.model?.name ?? "Agent",
    workspace: cache.meta?.cwd ? workspaceName(cache.meta.cwd) : undefined,
  }
}

function tabWorking(meta: SessionMeta | undefined): boolean {
  return Boolean(meta?.isStreaming || meta?.isCompacting)
}

function lastReplyOf(messages: ChatMessage[]): string {
  const parts: string[] = []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.role === "user") break
    if (message.role !== "assistant") continue
    for (const block of message.blocks)
      if (block.type === "text") parts.push(block.text)
  }
  return parts.toReversed().join("\n\n")
}

/** A tab's turn ended (or began): the attention centre hears about it once. */
function noteTabTurn(id: string, before: SessionMeta | undefined, cache: TabCache) {
  const after = cache.meta
  if (!before || !after) return
  if (tabWorking(after) && !tabWorking(before)) {
    retireSubject(subjectId({ kind: "tab", id }))
    return
  }
  if (!tabWorking(before) || tabWorking(after)) return
  noteOutcome({
    kind: "finished",
    subject: tabSubject(id, cache),
    marker: `turn:${after.messageCount}:${after.leafId ?? ""}`,
    detail: lastReplyOf(cache.messages),
  })
}

/**
 * What the host is sending other devices, read as this window starts and after each reconnect: answers on their way and
 * messages held after their answer was lost. A host from before held writes holds none.
 */
async function readHeldWrites(): Promise<void> {
  const held = await getMako().heldWrites().catch(() => [])
  heldMessagesChanged(held)
  await heldAnswersRead(held)
}

function apply(event: HostEvent) {
  if (event.type === "live-owner-connection") {
    if (event.connected) {
      void Promise.all(event.ids.map(async (id) => await refreshReconnectedOwner(id) ? id : null)).then((ids) => {
        const restored = ids.filter((id): id is string => id !== null)
        return recoverPendingPrompts(restored, new Set(restored))
      })
    } else markLiveOwnerDisconnected(event.ids)
    return
  }
  if (event.type === "notification-activated") {
    openSubjectId(event.subject)
    return
  }
  if (event.type === "thread-archives") {
    search.closeHistory()
    applyThreadArchives(event.snapshot)
    return
  }
  if (event.type === "cloud-archive-step") {
    cloudArchiveStepped(event.step)
    return
  }
  if (event.type === "checkout-heads") {
    applyCheckoutHeads(event.heads)
    return
  }
  if (event.type === "worktree-summaries") {
    applyWorktreeSummaries(event.summaries)
    return
  }
  if (event.type === "worktree-summary-changes") {
    applyWorktreeSummaryChanges(event)
    return
  }
  if (event.type === "worktree-sizes") {
    worktreeSizesWereMeasured()
    return
  }
  if (event.type === "worktree-ready") {
    worktreeMade(event.conversationId)
    return
  }
  if (event.type === "tool-steps") {
    toolStepped(event.conversationId, event.steps)
    return
  }
  if (event.type === "build-wait") {
    buildWaited(event.conversationId, event.wait)
    return
  }
  if (event.type === "worktree-step") {
    worktreeStepped(event.conversationId, event.step)
    return
  }
  if (event.type === "cloud-start-step") {
    cloudStepped(event.conversationId, event.step, event.project)
    return
  }
  if (event.type === "thread-return-step") {
    threadReturnStepped(event.conversationId, event.move, event.step)
    return
  }
  if (event.type === "cloud-machine-notice") {
    machineNoticed(event.conversationIds, event.notice)
    return
  }
  if (event.type === "cloud-machine") {
    machineHeard(event.conversations, event.machine)
    if (event.machine === "awake") {
      const active = acpStore.get().activeKey
      if (active && event.conversations.includes(active)) retryLiveRead(active)
      const { elsewhere, gitFailure } = store.get()
      if (gitFailure?.transient && elsewhere && event.conversations.includes(elsewhere)) gitFailure.run()
    }
    return
  }
  if (event.type === "thread-move-step") {
    threadMoveStepped(event.conversationId, event.move, event.step)
    return
  }
  if (event.type === "thread-continue-step") {
    threadContinueStepped(event.conversationId, event.op, event.step)
    return
  }
  if (event.type === "away-held") {
    awayHeld(event.conversations)
    return
  }
  if (event.type === "checkout-stayed") {
    checkoutStayed(event)
    return
  }
  if (event.type === "thread-follow-stopped") {
    followStopped(event)
    return
  }
  if (event.type === "worktrees-changed") {
    void loadWorktrees()
    return
  }
  if (event.type === "github-changed") {
    const { root, branch } = githubStore.get()
    if (root) void github.refresh(root, branch)
    void refreshWorktreeSummaries().catch(() => {})
    return
  }
  if (event.type === "account-catalog") {
    accounts.changed(event.harness, event.name)
    return
  }
  if (event.type === "account-cooldown") {
    accounts.cooldownChanged(event.harness, event.name)
    return
  }
  if (event.type === "account-usage-spent") {
    accounts.spent(event.harness, event.name)
    return
  }
  if (event.type === "account-usage") {
    accounts.observed(event.harness, event.name, event.usage)
    return
  }
  if (event.type === "account-limit") {
    accounts.offered(event.offer)
    return
  }
  if (event.type === "account-auto-reset") {
    accounts.autoReset(event.harness, event.name, event.reset, event.until)
    return
  }
  if (event.type === "account-removal") {
    // The window that asked already said it is waiting.
    if (event.event.status !== "pending") accounts.removal(event.harness, event.name, event.event)
    else accounts.changed(event.harness)
    return
  }
  if (event.type === "workspace-moves") {
    applyWorkspaceMoves(event.moves)
    return
  }
  if (event.type === "plan-builds") {
    applyPlanBuilds(event.builds)
    return
  }
  if (event.type === "access-choices") {
    applyAccessChoices(event.choices)
    return
  }
  if (event.type === "preferences") {
    void accountPreferences().then(({ applyPreferences }) => applyPreferences(event.values))
    return
  }
  if (event.type === "workspace-moved") {
    void workspaceMoved(event)
    return
  }
  if (event.type === "workspace-move-adjusted") {
    moveReviews.adjusted(event.conversationId, event.outcome)
    return
  }
  if (event.type === "thread-group") {
    applyThreadGroupChange(event.change)
    return
  }
  if (event.type === "thread-purposes") {
    applyThreadPurposes(event.purposes)
    return
  }
  if (event.type === "store-formats") {
    applyStoreFormats(event.formats)
    return
  }
  if (event.type === "file-events-service") {
    applyFileEvents(event.service)
    return
  }
  if (event.type === "mcp-sign-ins") {
    applyMcpSignIns(event.reading)
    return
  }
  if (event.type === "thread-marks") {
    applyThreadMarks(event.marks)
    return
  }
  if (event.type === "done-builds") {
    applyDoneBuilds(event.report)
    return
  }
  if (event.type === "thread-parents") {
    applyThreadParents(event.changes)
    return
  }
  if (event.type === "apexes") {
    applyApexes(event.apexes)
    return
  }
  if (event.type === "pause-all") {
    applyPauseAll(event.paused)
    return
  }
  if (event.type === "apex-plan") {
    applyApexPlan(event.thread, event.plan)
    return
  }
  if (event.type === "apex-rules") {
    applyApexRules()
    return
  }
  if (event.type === "thread-titles") {
    applyThreadTitles(event.titles)
    return
  }
  if (event.type === "host-reconnected") {
    // The stream attached, so the host is there. The boot brings the window up to date; on a busy host that took 18 s,
    // and it isn't an outage. One that fails says so itself.
    hostConnectionStore.set({ kind: "connected" })
    shownFollower?.renewed()
    accounts.changed()
    void actions.reconnect(personNow())
    return
  }
  if (event.type === "host-disconnected") {
    connectionEpoch++
    hostDisconnected(event.message, event.gone)
    return
  }
  if (event.type === "control-activity") {
    receiveControlActivity(event.activity)
    return
  }
  if (event.type === "control-pointer") {
    receiveControlPointer(event.pointer)
    return
  }
  if (event.type === "browser-control") {
    mcpStore.set({ browsers: event.browsers })
    return
  }
  if (event.type === "live-stream-gap") {
    refreshAfterGap(event.id)
    return
  }
  if (event.type === "live-batch") {
    applyLiveBatch(event.batch)
    return
  }
  if (event.type === "live-ahead") {
    applyLiveAhead(event.ahead)
    return
  }
  if (event.type === "live-listed") {
    if ("copyChanged" in event && event.copyChanged) return refreshSelectedCopy(event.copyChanged)
    listLive(event.summaries, "ownerBack" in event && event.ownerBack === true)
    return
  }
  if (event.type === "live-unlisted") {
    unlistLive(event.ids)
    return
  }
  if (event.type === "held-writes") {
    heldAnswersChanged(event.held, event.ended)
    heldMessagesChanged(event.held, event.ended)
    return
  }
  if (event.type === "live-repair") {
    repairStalled(event.stalled)
    return
  }
  if (event.type === "harness-profile") {
    admitProfile(event.profile, event.cwd ?? "")
    return
  }
  if (event.type === "harness-descriptors") {
    threadsStore.set({ descriptors: event.descriptors })
    return
  }
  if (event.type === "provider-connections") {
    providerConnectionsStore.set({ connections: event.connections, loadedAt: Date.now() })
    void threads.refreshCapabilities()
    return
  }
  if (event.type === "fin-defaults") {
    finDefaultsStore.set({ reading: event.reading, failed: false })
    return
  }
  if (event.type === "saved-worktree-changed") return invalidateSavedWorktree()
  if (event.type === "device-trust-changed" ||
      (event.type === "cloud-account-event" && event.event.type === "device-removed")) invalidateSavedWorktree()
  if (event.type === "project-sync-changed") return refreshProjectLinks(event.conversation)
  if (event.type === "cloud-history-invalidated") {
    search.closeHistory()
    return
  }
  if (event.type === "cloud-account") {
    const before = cloudAccountStore.get().account?.state
    const after = event.account.state
    if (after.status !== "signed-in" || after.connection !== "connected" || !after.account.entitlements.includes("cloud") ||
        before?.status !== "signed-in" || before.account.id !== after.account.id || before.device.id !== after.device.id)
      search.closeHistory()
    receivedAccount(event.account)
    offerCloudProjects(event.account)
    return
  }
  if (event.type === "cloud-account-event") {
    if (event.event.type === "device-removed") search.closeHistory()
    heardAccountEvent(event)
    return
  }
  if (event.type === "cloud-sign-ins") {
    cloudAccountStore.set({ signIns: event.signIns })
    return
  }
  if (event.type === "cloud-turn-on") {
    cloudTurnOn.heard(event.turnOn)
    return
  }
  if (event.type === "simulator-setup") {
    simulatorSetup.heard(event.setup)
    return
  }
  if (event.type === "handoff-settings") {
    handOff.settled(event.settings)
    return
  }
  if (event.type === "conversation-settings") {
    conversationSettings.settled(event.settings)
    return
  }
  if (event.type === "keep-awake") {
    keepAwake.settled(event.state)
    return
  }
  if (event.type === "device-trust-changed") {
    search.closeHistory()
    deviceTrust.changed()
    return
  }
  if (event.type === "runtime-updates") {
    admitRuntimeUpdates(event.updates)
    return
  }
  const active = tabsStore.get().activeId
  if (event.tabId && event.tabId !== active) {
    if (!tabsStore.get().tabs.some((tab) => tab.id === event.tabId)) return
    absorb(event.tabId, event)
    return
  }
  const metaBefore = store.get().meta
  applyToActive(event)
  if (event.type === "meta" || event.type === "session") {
    const state = store.get()
    noteTabTurn(active, metaBefore, {
      meta: state.meta,
      messages: state.messages,
      stream: state.stream,
      tree: state.tree,
    })
  }
  if (
    event.tabId &&
    (event.type === "meta" ||
      event.type === "session" ||
      event.type === "messages")
  ) {
    const state = store.get()
    writeCache(event.tabId, { meta: state.meta })
    refresh(event.tabId, { ...cacheOf(event.tabId), messages: state.messages })
  }
}

/** Fold a background tab's event into its cache, and update its strip entry. */
function absorb(id: string, event: HostEvent) {
  const entry = cacheOf(id)
  switch (event.type) {
    case "session":
      writeCache(id, {
        meta: event.session.meta,
        messages: event.session.messages,
        tree: event.session.tree,
        stream: null,
      })
      break
    case "meta":
      writeCache(id, { meta: event.meta, git: entry.git?.cwd === event.meta.cwd ? entry.git : undefined })
      break
    case "messages":
      writeCache(id, { messages: event.messages })
      break
    case "tree":
      writeCache(id, { tree: event.tree })
      break
    case "git":
      if (event.elsewhere || entry.elsewhere || entry.meta?.cwd !== event.git.cwd) return
      writeCache(id, { git: event.git })
      break
    case "capabilities":
      writeCache(id, { capabilities: event.capabilities })
      break
    case "notice":
      // Errors from a hidden tab still surface — a failure you never see is
      // worse than an interruption — but they say which conversation raised it.
      if (event.level === "error") notice(event)
      return
    default:
      return
  }

  const previous = entry.meta
  const next = cacheOf(id)
  refresh(id, next)
  // Finished while you were elsewhere: that is worth a dot on the tab.
  const wasWorking = tabWorking(previous)
  const nowWorking = tabWorking(next.meta)
  if (wasWorking && !nowWorking) patchTab(id, { unread: true })
  noteTabTurn(id, previous, next)
}

/** Re-read the open file when the agent's last turn touched it. */
function followEdits(git: GitStatus) {
  const path = viewerStore.get().path
  if (!path) return
  if (git.files.some((file) => file.path === path)) viewer.refresh()
}

/**
 * The menu bar's row for an agent at work (`electron/menu-bar.ts`): opened as the person's own open, once this window
 * lists it. A window the row just opened may not have read its conversations yet, and another device's is listed here
 * only once the account's word reaches this host, seconds later on a slow link.
 */
function openConversationFromMenuBar(id: string): void {
  openWhenListed(inboxView.pendingOpen(), id, "menu-bar", (key, by) => acp.open(by, key))
}

function applyToActive(event: HostEvent) {
  switch (event.type) {
    case "session":
      store.set({
        meta: event.session.meta,
        git: store.get().git?.cwd === event.session.meta.cwd ? store.get().git : undefined,
        messages: reconcileMessages(
          store.get().messages,
          event.session.messages
        ),
        tree: event.session.tree,
        stream: null,
      })
      break
    case "meta":
      store.set({ meta: event.meta, git: store.get().git?.cwd === event.meta.cwd ? store.get().git : undefined })
      break
    case "messages":
      // Reuse the objects for turns that did not change, so a tool result
      // re-renders one turn instead of the whole transcript.
      store.set({
        messages: reconcileMessages(store.get().messages, event.messages),
      })
      break
    case "stream":
      store.set({ stream: event.message })
      break
    case "tree":
      store.set({ tree: event.tree })
      break
    case "git":
      if (store.get().meta?.cwd !== event.git.cwd || store.get().elsewhere !== event.elsewhere ||
          workspaceTransitionStore.get().kind !== "ready" ||
          event.elsewhere && transcriptOwner(event.elsewhere).generation !== store.get().workspaceOwner) return
      if (readingGit?.()) gitRefreshGeneration++
      store.set({ git: event.git, gitFailure: undefined })
      // The agent just wrote something. If it wrote the file you happen to be
      // reading, the version on screen is now wrong — and a stale file is
      // worse than no file, because nothing about it looks stale.
      if (event.cause !== "index") followEdits(event.git)
      break
    case "capabilities":
      store.set({ capabilities: event.capabilities })
      break
    case "application-lifecycle":
      applicationStore.set({ lifecycle: event.lifecycle })
      break
    case "installation":
      applicationStore.set({ installation: event.installation })
      sayAutomaticInstall(event.installation)
      break
    case "app-command":
      runCommand(event.command)
      break
    case "app-open-project":
      // Asked from outside the window (the Dock, Finder or a link): an explicit open of the person's.
      void actions.newConversationIn(inboxView.pendingOpen(), event.path)
      break
    case "app-open-conversation":
      openConversationFromMenuBar(event.id)
      break
    case "app-shutdown":
      void application.shutdown(event.requestId)
      break
    case "update":
      applyUpdate(event.update)
      break
    case "automations-changed":
      applyAutomationsChanged(event.reading)
      break
    case "automations-elsewhere":
      applyAutomationsElsewhere(event.elsewhere)
      break
    case "threads":
      applyThreads(event.threads)
      acp.bindThreads(event.threads)
      break
    case "thread-ref":
      applyThreadRef(event.ref)
      acp.bindThreads([event.ref])
      break
    case "thread-removed":
      search.closeHistory()
      applyThreadRemoved(event.path)
      acp.bindThreads(threadsStore.get().threads)
      break
    case "thread-activity":
      applyThreadActivity(event.path, event.activity)
      break
    case "thread-reader-reset":
      void recoverThreadReader(event.path)
      break
    case "thread-entries":
      applyThreadEntries(
        event.path,
        event.entries,
        event.replace,
        event.replaceFrom
      )
      break
    case "native-requests":
      threadsStore.set({ nativeRequests: event.requests })
      break
    case "thread-run":
      applyThreadRun(event.run)
      break
    case "file-changed":
      void viewer.refresh(event.path)
      break
    case "automation-run":
      // Its toasts, a run the person started and one that didn't make it, are the store's.
      noteAutomationRun(event.run)
      break
    case "notice":
      notice(event)
      break
  }
}

/* ------------------------------------------------------------------ */
/* actions — every mutation the UI can perform, in one place           */
/* ------------------------------------------------------------------ */

/**
 * A failed action, in the host's words. No button: there's nothing one press fixes (Diagnostics, which a
 * "Troubleshoot" button opened whatever the failure, fixes none of them).
 */
function report(message: string) {
  toast.error(message, { duration: ACTION_TOAST_MS })
}

/** What a notice's one button does (`NoticeAction`). */
function act(action: NoticeAction): void {
  if (action.does === "recover-rewinds") {
    void getMako().liveRecoverRewinds().then(
      () => toast.success("The rewind finished."),
      (error: Error) => {
        console.warn(`The rewind still didn't finish ${JSON.stringify({ error: error.message })}`)
        toast.error(REWIND_CUT_SHORT, { duration: ACTION_TOAST_MS, description: "It still didn't finish.", action: { label: "Try again", onClick: () => act(action) } })
      },
    )
    return
  }
  if (action.does === "free-done-builds") {
    // A notice from an older host names no reviewed folders.
    openSettings("storage")
    return
  }
  if (action.does === "restart") void updates.relaunch()
  else openSettings(action.does === "open-storage" ? "storage" : "updates")
}

/** A host's notice: news, or something to do with its one button. What Mako handled or nobody can act on isn't sent. */
function notice(event: Extract<HostEvent, { type: "notice" }>): void {
  const options = event.action ? { duration: ACTION_TOAST_MS, action: { label: event.action.does === "free-done-builds" ? "Review storage" : event.action.label, onClick: () => act(event.action!) } } : undefined
  if (event.level === "error") toast.error(event.message, options ?? { duration: ACTION_TOAST_MS })
  else if (event.level === "success") toast.success(event.message, options)
  else toast(event.message, options)
}

/** Reject after `ms`, so no await can strand the interface in a skeleton. */
function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

async function guard<T>(run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run()
  } catch (error) {
    // The host left mid-call. The reconnect banner already says so; a second
    // alarm per refresh would only bury it.
    if (error instanceof Error && isHostReconnectingError(error)) return undefined
    report(error instanceof Error ? error.message : String(error))
    return undefined
  }
}

/**
 * Which session file a tab is showing.
 *
 * The active tab's is in the store, not the cache — the cache for the tab you
 * are looking at is only written when you leave it — so both have to be read.
 */
function sessionFileOf(id: string): string | undefined {
  if (id === tabsStore.get().activeId) return store.get().meta?.sessionFile
  return cacheOf(id).meta?.sessionFile
}

/** Put a fresh session state on screen and keep the tab strip in step with it. */
function adoptState(next: SessionState) {
  store.set({
    meta: next.meta,
    git: store.get().git?.cwd === next.meta.cwd ? store.get().git : undefined,
    messages: reconcileMessages(store.get().messages, next.messages),
    tree: next.tree,
    stream: null,
  })
  const id = tabsStore.get().activeId
  if (id) {
    writeCache(id, { meta: next.meta })
    refresh(
      id,
      { ...cacheOf(id), meta: next.meta, messages: next.messages },
      { unread: false }
    )
  }
}

/** Keep the device identity, never a remote Git result that can outlive its grant. */
function cacheActiveTab() {
  const { activeId } = tabsStore.get()
  const { meta, messages, stream, tree, git, capabilities, elsewhere } = store.get()
  if (activeId) writeCache(activeId, { meta, messages, stream, tree, git: elsewhere ? undefined : git, capabilities, elsewhere })
}

function adoptSnapshot(next: TabSnapshot, elsewhere?: string, workspaceOwner?: number) {
  store.set({
    elsewhere, workspaceOwner,
    meta: next.session.meta,
    messages: reconcileMessages(store.get().messages, next.session.messages),
    tree: next.session.tree,
    stream: null,
    git: next.git,
    capabilities: next.capabilities,
  })
  writeCache(next.id, {
    elsewhere,
    meta: next.session.meta,
    messages: next.session.messages,
    tree: next.session.tree,
    git: next.git,
    capabilities: next.capabilities,
  })
  refresh(next.id, cacheOf(next.id), { unread: false })
}

let stopOutboxWatch: (() => void) | undefined
let stopThreadWatch: (() => void) | undefined
let stopLeadWatch: (() => void) | undefined
let stopPaneWatch: (() => void) | undefined
let stopResidencyWatch: (() => void) | undefined
/** The host's first boot, taken in; `by`: the origin the window's start took as it began, which its restore lands as. */
function adoptBoot(boot: BootPayload, by: Origin) {
  const active = boot.tabs.find((tab) => tab.id === boot.activeTabId) ?? boot.tabs[0]
  if (!active) throw new Error("The host started without a conversation")
  hydrate(boot.tabs, boot.activeTabId)
  if (boot.archives) applyThreadArchives(boot.archives)
  hydrateLiveSummaries(boot.live, { restore: by })
  stopOutboxWatch ??= watchPendingMessages(() => { void restorePendingMessages() })
  stopThreadWatch ??= watchThreadSessions()
  stopLeadWatch ??= watchApexView()
  stopPaneWatch ??= watchSessionPanes()
  stopResidencyWatch ??= watchLiveResidency()
  void restorePendingMessages()
  hostSaidPlatform(boot.platform)
  store.set({
    phase: "ready",
    fault: undefined,
    meta: active.session.meta,
    messages: active.session.messages,
    tree: active.session.tree,
    git: active.git,
    gitFailure: undefined,
    models: boot.models,
    capabilities: active.capabilities,
    platform: boot.platform,
    ...bootMachine(boot),
  })
  hostConnectionStore.set({ kind: "connected" })
  void actions.refreshGit()
  void updates.load()
  void application.load()
  void automations.load(true)
  void threads.load()
  void loadGroups()
  void loadWorktrees()
  void loadWorkspaceMoves().catch(() => {})
  void loadPlanBuilds().catch(() => {})
  void loadAccessChoices().catch(() => {})
  void readHeldWrites()
  void accountPreferences().then(({ loadPreferences }) => loadPreferences()).catch(() => {})
  followChatFolders()
  refollowCheckouts()
  if (!boot.archives) void threadLifecycle.load()
}

/**
 * What the rail reads beside the list as a window starts and after each reconnect. Each is asked again once if the
 * connection failed it; one that still fails leaves the rail as it can be without it (separate rows, agents' names)
 * until the next reconnect reads it again, and goes to the host's log, not to the person: they can't do anything about it.
 */
function unread(what: string, failure: FailureBoundary): void {
  console.warn(`The rail went without ${what} ${JSON.stringify({ error: errorMessage(failure) })}`)
}

async function loadGroups() {
  // Each its own read, asked at once: one after another, each waited out whatever held the host's loop before it, and
  // a host busy as it starts held the rail's groups and titles for the sum of them.
  await Promise.all([
    quietly("Thread groups", loadThreadGroups).catch((error) => unread("Thread groups", { error })),
    quietly("Thread purposes", loadThreadPurposes).catch((error) => unread("Thread purposes", { error })),
    // Which shared stores a newer Mako changed; the rail and Diagnostics say so. An older host without the method has none to say.
    loadStoreFormats().catch(() => undefined),
    // fseventsd's health, for the notice above the desk; a host without the reading says nothing.
    loadFileEvents().catch(() => undefined),
    // The MCP servers that need sign-in, said in the rail; a host without the reading has none to say.
    loadMcpSignIns().catch(() => undefined),
    // Saved conversations the host couldn't open, for the rail and Diagnostics; a host without the reading has none.
    loadUnopened().catch(() => undefined),
    quietly("Thread titles", loadThreadTitles).catch((error) => unread("Thread titles", { error })),
    quietly("Thread marks", loadThreadMarks).catch((error) => unread("Thread marks", { error })),
    // What Done Threads' build output freed, for the rail's "N done"; a host without the reading has none to say.
    loadDoneBuilds().catch(() => undefined),
    quietly("Apexes", loadApexes).catch((error) => unread("Apexes", { error })),
    quietly("Pause all", loadPauseAll).catch((error) => unread("Pause all", { error })),
  ])
}

async function loadWorktrees() {
  await quietly("worktrees", refreshWorktrees).catch((error) => unread("worktrees", { error }))
}

/** The system's folder chooser, for the open `by` claimed: a folder chosen once the person opened another is dropped. */
async function chooseWorkspace(by: Origin, defaultPath?: string) {
  const { machine, platform } = store.get()
  if (!machine.chooseFolder) {
    toast(machine.missing ?? "No folder chooser is available here.", { id: "machine-missing" })
    return
  }
  const folder = await guard(() => getMako().pickFolder(defaultPath))
  if (folder && by.mine() && (platform === "unknown" || localProjectPath(folder, platform === "win32"))) return folder
}

/** A delayed attachment belongs only to the new tab that asked for it. */
export function draftStillOpen(folder: string) {
  const tab = tabsStore.get().activeId
  const generation = workspaceGeneration
  return () => generation === workspaceGeneration && tab === tabsStore.get().activeId &&
    store.get().meta?.cwd === folder && !activeAcp(acpStore.get()) && !threadsStore.get().viewing
}

/** A new Thread's tab in `folder`, opened once the host has opened it. */
/**
 * A new Thread in `folder`, as `by`, the origin the person's press took before anything was awaited: a folder chosen,
 * the chats' folder read, an issue read. Once they opened something since, it opens nothing.
 */
async function openNewThread(by: Origin, folder: string, project?: ProjectTab): Promise<boolean> {
  if (!inboxView.leaveFor(by)) return false
  const opened = await actions.openTab(by, { cwd: folder }, project)
  if (!opened) return false
  const cwd = store.get().meta?.cwd
  if (cwd !== folder) {
    report(
      `The new thread opened in ${cwd ?? "an unknown folder"} instead of ${folder}. Check the folder still exists before sending a prompt.`
    )
    return false
  }
  if (!project || project.local) revealWorkedProject(folder)
  revealFolder(project?.folder ?? folder, tabsStore.get().activeId || null)
  viewer.close(by)
  stage.close()
  requestAnimationFrame(() => {
    if (by.mine()) window.dispatchEvent(new CustomEvent("mako:focus-composer"))
  })
  return true
}

export const actions = {
  /**
   * `by`: the origin taken as the host said it was back, which a start that failed and is begun again here puts back
   * what it showed as, giving way to what the person opens meanwhile. `attempt`: how many tries in a row have failed
   * since.
   */
  async reconnect(by: Origin, attempt = 0) {
    const epoch = ++connectionEpoch
    const cwd = store.get().meta?.cwd
    try {
      const bridge = getMako()
      // A remote placement must be reopened from the fresh listing. A missing owner must not block boot.
      if (cwd && !store.get().elsewhere) await bridge.setCwd(cwd)
      const boot = await bridge.boot()
      if (epoch !== connectionEpoch) return
      if (store.get().phase !== "ready") {
        adoptBoot(boot, by)
        return
      }
      if (boot.archives) applyThreadArchives(boot.archives)
      hydrateLiveSummaries(boot.live, "reconnect")
      const conversation = acpStore.get().activeKey
      const hydrated = conversation && await hydrateLive(conversation, false, false, false, "reconnect") ? conversation : undefined
      if (epoch !== connectionEpoch) return
      // One recovery pass covers both the visible queue and commands left by another desk.
      void restorePendingMessages(hydrated)
      if (store.get().meta?.cwd === cwd) {
        hydrate(boot.tabs, boot.activeTabId)
        const active = boot.tabs.find((tab) => tab.id === boot.activeTabId)
        if (active && !store.get().elsewhere) store.set({ meta: active.session.meta, git: active.git, capabilities: active.capabilities, models: boot.models })
      }
      hostConnectionStore.set({ kind: "connected" })
      if (!store.get().elsewhere) void actions.refreshGit()
      void providers.loadAll()
      void providers.loadRuntimeUpdates()
      void threads.load()
      // A conversation whose read the outage broke is read again, not left on its error.
      rereadFailedOpening()
      void loadGroups()
      void loadPlanBuilds().catch(() => {})
      void loadAccessChoices().catch(() => {})
      void readHeldWrites()
      void accountPreferences().then(({ loadPreferences }) => loadPreferences()).catch(() => {})
      if (!boot.archives) void threadLifecycle.load()
    } catch (error) {
      if (epoch !== connectionEpoch) return
      hostDisconnected(error instanceof Error ? error.message : "The shared host could not be restored")
      // The host said it is back and nothing will say so again: a boot that failed on the way is tried again, not
      // left on the banner until the person reloads. A new outage or boot moves the epoch on and ends the retries.
      setTimeout(() => { if (epoch === connectionEpoch) void actions.reconnect(by, attempt + 1) }, Math.min(30_000, 1_000 * 2 ** attempt))
    }
  },
  async boot() {
    if (!hasBridge()) {
      store.set({
        phase: "detached",
        fault:
          "The agent host is not attached. Launch the desktop app with `npm run desktop`.",
      })
      return () => {}
    }
    const bridge = getMako()
    // The renderer hot-reloads through Vite; the engine does not. When this
    // window is newer than the engine it woke up inside — the bridge missing
    // an API this build requires — nothing works *subtly*, which is the
    // worst way for nothing to work. Refuse loudly, with the fix.
    if (!Object.hasOwn(bridge, "daemonStatus")) {
      store.set({
        phase: "detached",
        fault:
          "This window is newer than the engine it is connected to — the interface hot-reloaded past the running app. Quit the app and run `npm run desktop` again to rebuild and restart the engine.",
      })
      return () => {}
    }
    const stopProjects = prepareRecentProjects()
    const unsubscribeEvents = bridge.onEvent(apply)
    shownFollower?.stop()
    const following = shownFollower = followWindowShown(bridge)
    const unsubscribe = () => {
      stopProjects()
      unsubscribeEvents()
      following.stop()
      if (shownFollower === following) shownFollower = undefined
    }
    const epoch = ++connectionEpoch
    // The window's start: what it puts back once the host answers gives way to what the person opens meanwhile.
    const by = personNow()
    void providers.loadAll()
    // Settings paints versions the moment it opens; the host has been reading them since it started.
    void providers.loadRuntimeUpdates()
    try {
      await withTimeout(
        bridge.boot().then((boot) => {
          // A timeout is a warning, not cancellation. Accept a late answer
          // unless a newer connection attempt has superseded this one.
          if (epoch === connectionEpoch) adoptBoot(boot, by)
        }),
        45_000,
        "Mako is still waiting for the agent host after 45 seconds. This window will recover when it answers. You can also retry."
      )
    } catch (error) {
      if (epoch === connectionEpoch) store.set({
        phase: "detached",
        fault: error instanceof Error ? error.message : String(error),
      })
    }
    return () => {
      if (epoch === connectionEpoch) connectionEpoch++
      unsubscribe()
    }
  },

  /* ---------------------------------------------------------------- tabs */

  /**
   * Show a different tab.
   *
   * The conversation you are leaving is written to its cache and the one you
   * are entering is read back from it, so the swap is a single synchronous
   * paint. The host is told afterwards — it will re-push authoritative state,
   * which arrives a frame or two later and reconciles into what is already on
   * screen rather than replacing it.
   */
  async switchTab(id: string) {
    const by = inboxView.beginOpen()
    const { activeId } = tabsStore.get()
    if (id === activeId) return
    workspaceGeneration += 1
    workspaceTransitionStore.set({ kind: "ready" })
    cacheActiveTab()
    const next = cacheOf(id)
    threads.closeViewer(by)
    if (!next.meta?.sessionFile || !acp.activateThread(by, { path: next.meta.sessionFile }))
      acp.deactivate(by)
    showTabPlace(id)
    tabsStore.set({ activeId: id })
    patchTab(id, { unread: false })
    store.set({
      elsewhere: next.elsewhere,
      workspaceOwner: undefined,
      meta: next.meta,
      messages: next.messages,
      stream: next.stream,
      tree: next.tree,
      git: next.git,
      gitFailure: undefined,
      capabilities: next.capabilities ?? empty,
    })
    dropCache(id)
    window.dispatchEvent(new CustomEvent("mako:close-settings"))
    await guard(() => getMako().activateTab(id))
  },

  /** Open another conversation beside this one, as `by`, the open its action claimed as it began. */
  async openTab(by: Origin, options: { cwd?: string; sessionPath?: string } = {}, project?: ProjectTab): Promise<boolean> {
    workspaceGeneration += 1
    workspaceTransitionStore.set({ kind: "ready" })
    cacheActiveTab()
    const tab = await guard(() => getMako().openTab(options))
    if (!tab || !by.mine()) return false
    threads.closeViewer(by)
    if (
      !tab.session.meta.sessionFile ||
      !acp.activateThread(by, { path: tab.session.meta.sessionFile })
    )
      acp.deactivate(by)
    showTabPlace(tab.id, options.cwd, project)
    addTab(tab)
    window.dispatchEvent(new CustomEvent("mako:close-settings"))
    store.set({
      elsewhere: undefined,
      workspaceOwner: undefined,
      meta: tab.session.meta,
      messages: tab.session.messages,
      stream: null,
      tree: tab.session.tree,
      git: tab.git,
      gitFailure: undefined,
      capabilities: tab.capabilities,
    })
    void actions.refreshGit()
    return true
  },

  async closeTab(id: string) {
    // The host closes it, seconds later on a slow link: what it leaves on screen is the person's while they opened nothing since.
    const by = personNow()
    const result = await guard(() => getMako().closeTab(id))
    if (!result) return
    const wasActive = tabsStore.get().activeId === id
    if (wasActive) showTabPlace(result.activeId)
    forgetTabPlace(id)
    removeTab(id, result.activeId)
    stage.drop(id)
    if (result.opened) addTab(result.opened)
    if (!wasActive) return
    threads.closeViewer(by)
    const opened = result.opened?.id === result.activeId ? result.opened : null
    workspaceGeneration += 1
    workspaceTransitionStore.set({ kind: "ready" })
    const next: TabCache = opened
      ? {
          meta: opened.session.meta,
          messages: opened.session.messages,
          stream: null,
          tree: opened.session.tree,
          git: opened.git,
          capabilities: opened.capabilities,
        }
      : cacheOf(result.activeId)
    if (!next.meta?.sessionFile || !acp.activateThread(by, { path: next.meta.sessionFile })) acp.deactivate(by)
    store.set({
      elsewhere: next.elsewhere,
      workspaceOwner: undefined,
      meta: next.meta,
      messages: next.messages,
      stream: next.stream,
      tree: next.tree,
      git: next.git,
      gitFailure: undefined,
      capabilities: next.capabilities ?? empty,
    })
    dropCache(result.activeId)
    patchTab(result.activeId, { unread: false })
  },

  async refreshModels() {
    const models = await guard(() => getMako().listModels())
    if (models) store.set({ models })
  },

  /**
   * Send a prompt. Resolves `true` only if the host accepted it.
   *
   * The composer clears optimistically so typing feels instant, and it can
   * only put the draft back if it can tell success from failure — which a
   * `void`-returning call cannot. The agent rejects a prompt outright when no
   * model is selected or no key is available, and losing a paragraph to that
   * is not an acceptable way to find out.
   */
  async send(
    text: string,
    mode?: "steer" | "followUp",
    images?: Array<{ mimeType: string; data: string }>
  ): Promise<boolean> {
    try {
      await getMako().prompt(text, mode, images)
      revealWorkedProject(store.get().meta?.cwd)
      return true
    } catch (error) {
      report(error instanceof Error ? error.message : String(error))
      return false
    }
  },

  abort() {
    return guard(() => getMako().abort())
  },

  async stopCurrentTurn() {
    const active = activeAcp(acpStore.get())
    const live = activeLiveAcp(acpStore.get())
    const viewing = threadsStore.get().viewing?.ref
    const viewingOwnsComposer = Boolean(
      viewing &&
      active?.kind !== "starting" &&
      (!active || viewing.path !== active.threadPath)
    )
    if (viewingOwnsComposer && viewing) return threads.abortReply(viewing)
    if (active?.kind === "starting") return acp.close(personNow())
    if (live?.session.status === "running") return acp.cancel()
    if (store.get().meta?.isStreaming) {
      await actions.abort()
      return true
    }
    return false
  },

  clearQueue() {
    return guard(() => getMako().clearQueue())
  },

  /** Reopen the saved composer. Refresh alternatives, but never substitute a newer owner for the saved one. */
  async resumeProjectDraft(by: Origin, resume: ProjectDraft, replacement?: string) {
    if (!projectVisible(resume, accountId(cloudAccountStore.get())) || windowRoutesStore.get().routes) return false
    const { folder, local, owner } = resume
    if (local && store.get().platform !== "unknown" && !localProjectPath(local, store.get().platform === "win32")) return false
    const devices = listedProject(folder)?.devices.filter(item => item.source.device !== resume.device) ?? []
    const choices = owner ? [owner, ...devices] : devices
    if (!local && !chatFoldersStore.get().root) await guard(() => refreshChatFolders())
    const workspace = local ?? chatFoldersStore.get().root
    if (!workspace || !projectVisible(resume, accountId(cloudAccountStore.get()))) return false
    return openNewThread(by, workspace, { resume, local, folder, devices: choices, replacement })
  },

  /**
   * Start a fresh thread in `folder`. The current view stays put until the
   * host has actually opened a tab there: tearing it down first would leave
   * the previous tab's empty launcher on screen after a failed open, which
   * looks exactly like a new thread — in the wrong project. `by`: the open the person's press claimed.
   */
  async newConversationIn(by: Origin, folder: string, from?: "rail" | "remote"): Promise<boolean> {
    // A routed window owns its composer and cannot confirm a local destination for scoped callers.
    const { routes } = windowRoutesStore.get()
    if (routes) {
      routes.newThreadIn(folder)
      return false
    }
    const { platform } = store.get()
    const project = folder && folder !== "/" && folder !== chatFoldersStore.get().root
    const listed = project && listedProject(folder)
    const foreign = platform !== "unknown" && !localProjectPath(folder, platform === "win32")
    if (project && (listed || from)) {
      const local = foreign || from === "remote" ? undefined : listed ? listed.local : folder
      if (local && !from) return openNewThread(by, local)
      // A device's path must never become this host's workspace. Keep the blank tab in the
      // projectless space until a local folder is explicitly opened. The composer owns its route.
      if (!local && !chatFoldersStore.get().root) {
        await guard(() => refreshChatFolders())
        if (!by.mine()) return false
      }
      const workspace = local ?? chatFoldersStore.get().root
      if (!workspace) return false
      const opened = await openNewThread(by, workspace, { folder, local, devices: listed ? listed.devices : [] })
      // Only a confirmed local project may receive a recipe, issue or setup from a scoped caller.
      return opened && (!!local || !!from)
    }
    if (project && foreign) {
      const chosen = await chooseWorkspace(by)
      // A different folder gets a blank Thread, never the requested project's recipe, issue or setup.
      return chosen ? await openNewThread(by, chosen) && chosen === folder : false
    }
    return openNewThread(by, folder)
  },

  async startHere(by: Origin, folder?: string) {
    const chosen = folder ?? await chooseWorkspace(by)
    if (!chosen || !localProjectPath(chosen, store.get().platform === "win32")) return false
    // A separate project draft keeps both the source message and any older draft for this folder intact.
    return openNewThread(by, chosen, { folder: chosen, local: chosen, devices: [] })
  },

  async projectSync(folder: string, remote: boolean, enabled?: boolean) {
    const state = cloudAccountStore.get().account?.state
    if (state?.status !== "signed-in") return
    const listed = listedProject(folder)
    const roots = listed?.devices.map(place => ({ device: place.source.device, folder: place.folder })) ?? []
    if (!remote) roots.push({ device: state.device.id, folder: listed?.local ?? folder })
    if (!roots.length) return
    return getMako().projectSync({ account: state.account.id, device: state.device.id, roots }, enabled)
  },

  /** Start here never retargets a draft that already has a destination. */
  async projectHere(by: Origin, choice: ProjectDevice, approved?: ProjectPreview) {
    const { source, folder } = choice
    const place = runPlaceStore.get()
    const before = cloudAccountStore.get().account?.state
    const proposed = place.device ?? (place.project?.devices.length === 1 && !place.project.local && place.project.devices[0]?.source.device)
    if (before?.status !== "signed-in" || proposed !== source.device || !availableProject(choice, acpStore.get(), cloudAccountStore.get().account?.state))
      throw new Error("Reopen the project and check the device.")
    const result = await getMako().projectHere({ source, folder }, approved)
    const state = cloudAccountStore.get().account?.state
    const device = "preview" in result ? result.preview.device : approved?.device ?? before.device.id
    if (place !== runPlaceStore.get() || !availableProject(choice, acpStore.get(), state) || state?.status !== "signed-in" || device !== state.device.id)
      throw new Error("Reopen the project and check the device.")
    if ("preview" in result) return result.preview
    if (!result.folder || !await actions.startHere(by, result.folder)) throw new Error("Choose the local folder to open this project.")
  },

  async newSession(by: Origin) {
    const cwd = store.get().meta?.cwd
    // A chat's folder is its own; a new Thread from a chat is a new chat.
    const folder = cwd && (chatGroupOf(cwd) ?? cwd)
    return folder ? actions.newConversationIn(by, folder) : inboxView.leaveFor(by) && actions.openTab(by)
  },

  /** A new Thread outside any project; its first send gives it a folder of its own under Chats. */
  async newChat() {
    const by = inboxView.pendingOpen()
    if (!chatFoldersStore.get().root) await guard(() => refreshChatFolders())
    if (!by.mine()) return false
    const root = chatFoldersStore.get().root
    return root ? actions.newConversationIn(by, root) : false
  },

  /**
   * Show a thread. `inNewTab` keeps the current one running beside it, which is
   * what a modifier-click means everywhere else.
   */
  async openSession(path: string, { inNewTab = false } = {}) {
    // Already open somewhere? Go there. Two tabs on one session file would be
    // two views of one runtime fighting over it, and the rail giving you a
    // duplicate instead of the thing you can see is the wrong answer anyway.
    const existing = tabsStore
      .get()
      .tabs.find((tab) => sessionFileOf(tab.id) === path)
    if (existing) return actions.switchTab(existing.id)
    if (inNewTab) return actions.openTab(inboxView.beginOpen(), { sessionPath: path })
    const by = inboxView.beginOpen()
    acp.deactivate(by)
    threads.closeViewer(by)
    // Picking a thread means "show me that thread" — so any full-window view
    // standing in front of the transcript steps aside first.
    window.dispatchEvent(new CustomEvent("mako:close-settings"))
    const next = await guard(() => getMako().openSession(path))
    if (!next || !by.mine()) return
    adoptState(next)
  },

  /** The system's folder chooser, opened at `defaultPath` when given; the folder picked gets a new Thread. */
  async pickWorkspace(by: Origin, defaultPath?: string): Promise<boolean> {
    const folder = await chooseWorkspace(by, defaultPath)
    return folder ? openNewThread(by, folder) : false
  },

  /**
   * Point the agent at a folder by path, without a dialog. `elsewhere`: the cloud conversation whose folder it is,
   * so its files and Git are read on its machine.
   */
  async openWorkspace(folder: string, elsewhere?: string) {
    const owner = elsewhere ? transcriptOwner(elsewhere).generation : undefined
    const pending = openingWorkspace
    if (pending && pending.generation === workspaceGeneration && pending.folder === folder &&
        pending.elsewhere === elsewhere && pending.owner === owner) return pending.done
    // A repeated local focus can keep showing the current checkout while its watcher catches up.
    const { meta, git } = store.get()
    if (!elsewhere && !store.get().elsewhere && workspaceTransitionStore.get().kind === "ready" &&
        folder === meta?.cwd && git?.cwd === folder) return actions.refreshGit("focus")
    const mine = ++workspaceGeneration
    const bind = async () => {
      const current = () => mine === workspaceGeneration && (!elsewhere || transcriptOwner(elsewhere).generation === owner)
      const remote = elsewhere || store.get().elsewhere
      // A file tab belongs to the folder it was read from: the window closes it as the folder changes, whoever changed it.
      if (remote) viewer.close(WINDOW)
      workspaceTransitionStore.set({ kind: "loading", cwd: folder })
      store.set({ git: undefined, gitFailure: undefined })
      let next: TabSnapshot
      try {
        next = await getMako().setCwd(folder, elsewhere)
      } catch (error) {
        if (current()) workspaceTransitionStore.set({ kind: "failed", cwd: folder, message: error instanceof Error ? error.message : "The project could not be opened." })
        return
      }
      if (!current()) return
      if (!remote) viewer.close(WINDOW)
      adoptSnapshot(next, elsewhere, owner)
      workspaceTransitionStore.set({ kind: "ready" })
      void actions.refreshGit()
      void actions.refreshModels()
    }
    const done = bind()
    openingWorkspace = { folder, elsewhere, owner, generation: mine, done }
    try { await done }
    finally { if (openingWorkspace?.generation === mine) openingWorkspace = undefined }
  },

  /**
   * Branch at a past turn into a new session, in a tab of its own.
   *
   * Both halves matter. The new session means the original is not rewound and
   * abandoned; the new *tab* means both lines of enquiry are on screen at once,
   * which is the only reason to want two of them. The prompt that was forked
   * from comes back so it can go straight into the composer — retyping it is
   * the one thing the feature exists to avoid.
   */
  async fork(entryId: string, position: "before" | "at" = "before") {
    cacheActiveTab()
    const result = await guard(() => getMako().fork(entryId, position))
    if (!result || result.cancelled) return
    showTabPlace(result.tab.id)
    addTab(result.tab)
    store.set({
      elsewhere: undefined,
      workspaceOwner: undefined,
      gitFailure: undefined,
      meta: result.tab.session.meta,
      messages: result.tab.session.messages,
      stream: null,
      tree: result.tab.session.tree,
      git: result.tab.git,
      capabilities: result.tab.capabilities,
    })
    if (result.text) {
      window.dispatchEvent(
        new CustomEvent("mako:compose", { detail: { text: result.text } })
      )
    }
  },

  async navigate(nodeId: string) {
    const next = await guard(() => getMako().navigateTree(nodeId))
    if (!next) return
    adoptState(next)
  },

  rename(name: string) {
    return guard(() => getMako().setName(name))
  },

  setModel(provider: string, id: string) {
    return guard(() => getMako().setModel(provider, id))
  },

  setThinking(level: ThinkingLevel) {
    return guard(() => getMako().setThinking(level))
  },

  compact(instructions?: string) {
    if (activeLiveAcp(acpStore.get())) return acp.compact()
    return guard(() => getMako().compact(instructions))
  },

  setAutoCompaction(enabled: boolean) {
    return guard(() => getMako().setAutoCompaction(enabled))
  },

  setActiveTools(names: string[]) {
    return guard(() => getMako().setActiveTools(names))
  },

  runCommand(name: string, args?: string) {
    return guard(() => getMako().runCommand(name, args))
  },

  async selectGitRepository(root: string) {
    const snapshot = store.get().git
    if (!snapshot) return
    const current = beginGitRead()
    const git = await getMako().selectGitRepository(snapshot.cwd, root)
    if (current()) {
      store.set({ git, gitFailure: undefined })
      viewer.close(WINDOW)
    }
  },

  async refreshGit(reason?: "focus") {
    if (reason === "focus") {
      // A saved transcript leaves the previous tab's checkout bound. It has no live Git panel to refresh.
      const live = activeLiveAcp(acpStore.get())
      const viewing = threadsStore.get().opening?.ref ?? threadsStore.get().viewing?.ref
      if (live?.rail?.source && (live.copy || live.readRefusal) && (!viewing || viewing.path === live.threadPath)) return
    }
    const owner = store.get().elsewhere
    if (owner && (cloudHold(owner) || transcriptOwner(owner).generation !== store.get().workspaceOwner)) return
    const failure = store.get().gitFailure
    if (workspaceTransitionStore.get().kind !== "ready" || (reason === "focus" && (readingGit?.() || failure?.workspace || failure?.line === PEER_WORKSPACE_CHANGED))) return
    const current = beginGitRead()
    readingGit = current
    // A retry must not briefly advertise the checkout whose last read failed.
    if (failure) store.set({ git: undefined, gitFailure: undefined })
    try {
      const git = await getMako().gitStatus()
      if (current() && owner && git.cwd !== store.get().meta?.cwd) throw new Error("This Thread’s folder changed. Reopen it from the sidebar.")
      if (current()) store.set({ git })
    } catch (error) {
      if (!current() || (owner && holdCloud(owner, { error }))) return
      const transient = error instanceof Error && (isHostReadTimeout(error) || isHostReconnectingError(error))
      const words = hostWords(error)
      const folder = store.get().meta?.cwd
      const sharing = !!owner && !!folder && !!peerReadRefusal(words)
      const workspace = sharing || (!!owner && words.endsWith(PEER_FILES_DENIED))
      const line = sharing ? "Check access to this Thread’s workspace." : workspace ? PEER_FILES_DENIED : transient ? "Couldn’t refresh changes." : words
      const retry = mend(line, error, sharing ? "Refresh Thread" : workspace ? "Check access" : "Refresh changes", async () => {
        if (!current()) return
        // A stale selection belongs to the old opening. Recheck the folder before choosing a member again.
        if (owner && folder && words === PEER_WORKSPACE_CHANGED) return actions.openWorkspace(folder, owner)
        if (!sharing) return actions.refreshGit()
        if (acpStore.get().activeKey !== owner || !await hydrateLive(owner)) return
        // A confirmation notice may already have rebound every panel.
        if (current() && acpStore.get().activeKey === owner) await actions.openWorkspace(folder, owner)
      })
      store.set({ ...(owner && !transient && { git: undefined }), gitFailure: { ...retry, transient, workspace } })
    } finally {
      if (readingGit === current) readingGit = undefined
    }
  },

  async copy(
    text: string,
    {
      notify = true,
      rich,
    }: {
      notify?: boolean
      /**
       * The copy in Mako's own form, its attachments with it (`copyWithAttachments`): `text` is what other apps paste,
       * `html` what a composer reads the chips back from.
       */
      rich?: { text: string; html: string }
    } = {}
  ): Promise<boolean> {
    try {
      if (rich) {
        try {
          await navigator.clipboard.write([new ClipboardItem({
            "text/plain": new Blob([rich.text], { type: "text/plain" }),
            "text/html": new Blob([rich.html], { type: "text/html" }),
          })])
        } catch {
          await getMako().copy(rich.text)
        }
      } else await getMako().copy(text)
      toast.dismiss("clipboard-error")
      if (notify)
        toast.success("Copied", { id: "clipboard-success", duration: 1600 })
      playFeedback("copy")
      return true
    } catch {
      toast.dismiss("clipboard-success")
      toast.error("Could not copy", {
        id: "clipboard-error",
        duration: ACTION_TOAST_MS,
        action: { label: "Retry", onClick: () => void actions.copy(text, { notify, rich }) },
      })
      return false
    }
  },
}
