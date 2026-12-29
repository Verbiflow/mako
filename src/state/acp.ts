import { refsByPath } from "@/state/thread-store"
import { stopLive, stopTask } from "./live-stop"
import { answerLiveApproval } from "./live-approvals"
import { inboxView } from "@/state/inbox-view"
import { personNow, type Origin } from "@/state/screen-origin"
import { personActed } from "@/state/open-when-listed"
import type { WorktreeStart } from "@mako/host/contracts/thread-worktrees"
import type { TurnFileWriters, TurnUndoPreview, TurnUndoResult, TurnUndoScope } from "@mako/host/contracts/turn-review"
import { durableAttachments, messageRequestId, saveMessage, settleMessage } from "@/state/message-outbox"
import { stagePrompt } from "@/state/acp-pending"
import { autoContinuePending } from "@/state/prompt-delivery"
import { projectAcp } from "@/state/live-projection"
import {
  chooseProviderMode,
  providerDefaultMode,
  providerAccessModes,
  savedProviderMode,
  threadAccessMode,
} from "@/state/provider-access"
import { descriptorFor } from "@/state/descriptors"
import {
  currentSettingsTarget,
  liveSettingsTarget,
  threadSettingsTarget,
  settingsForSend,
  type ComposerTarget,
} from "@/state/composer-settings"
import { goalKeeper, startingGoal } from "@/state/goals"
import { harnessLabel } from "@/lib/harness-label"
import type { GoalCommand, StartGoal } from "@mako/host/contracts/live-goals"
import { reviewTargetLabel, type ReviewTarget } from "@mako/host/contracts/live-reviews"
import type { SideQuestionCommand } from "@mako/host/contracts/live-side-questions"
import { submitTransfer } from "@/state/live-transfers"
import { performLiveAction } from "@/state/live-actions"
import { HARNESS_TURN } from "@mako/host/contracts/live-actions"
import { closeLiveConversation, forgetLive, hydrateLive, readContinuation, readLive, readLives, refreshOnOpen } from "@/state/live-recovery"
import { listedDraftKey } from "@/state/drafts"
import { getMako, hasBridge } from "@/lib/bridge"
import type {
  ContextBreakdown,
  ContinuationResolution,
  GitDiff,
  GitFile,
  MessageAnchor,
  PromptAttachment,
  ThreadRef,
  TransferInput,
  RewindInput,
  RewindPreview,
} from "@/lib/types"
import { activeIs, stoppedTurn, updateLive } from "@/state/acp-live"
import { modeSettled, refusedNarrowing, switchLiveMode } from "@/state/live-mode"
import { sendTo, steerTo, takesSteer } from "@/state/acp-queue"
import {
  beginStart,
  failStart,
  launch,
  updateStarting,
  waitForPromotion,
  type AcpStartOptions,
  titleFromPrompt,
} from "@/state/acp-start"
import {
  acpForThread,
  acpStore,
  activeAcp,
  activeLiveAcp,
  liveAcpConversations,
  liveAcpForThread,
  removeAcpConversation,
  replaceAcpConversation,
  replyAgent,
  updateAcpConversation,
  useAcp,
  type AcpConversation,
  type AcpQueuedPrompt,
  type AcpState,
  type LiveAcpConversation,
  type StartingAcpConversation,
} from "@/state/acp-state"
import { prefsStore, setPref } from "@/state/prefs"
import { chosenAccessModes } from "@/state/access-choices"
import { sendingCloudDraft } from "@/state/prewarm"
import { availableProject } from "./synced-project"
import { cloudAccountStore } from "./cloud-account"
import { accountId, projectDestination, projectVisible, runPlaceStore } from "@/state/run-place"
import { chooseWorktreeStart, refreshWorktrees, worktreeStartChoices } from "@/state/worktrees"
import {
  markThreadReviewed,
  setThreadAttention,
  setThreadRunning,
  threadsStore,
  threads,
  withConversion,
} from "@/state/threads"
import { toast } from "sonner"

export {
  acpForThread,
  acpStore,
  activeAcp,
  activeLiveAcp,
  liveAcpForThread,
  useAcp,
}
export type {
  AcpConversation,
  AcpQueuedPrompt,
  AcpState,
  LiveAcpConversation,
  StartingAcpConversation,
}

/**
 * The answer a fork follows. One still in the live record is named by its
 * request; one the panel shows from native history, read after a checkpoint,
 * by its message.
 */
export type ForkAnswer =
  | { kind: "run"; requestId: string }
  | { kind: "native"; anchor: MessageAnchor }

/** What a conversation starts with in place of a first message. */
export type StartFirst = { goal: StartGoal } | { review: ReviewTarget }
/** Where a new conversation starts in a Thread (a `+` tab's Session), and the mode it starts under when one was carried. */
interface StartPlacement {
  thread: string
  session: string
  modeId?: string
}

/**
 * A title Mako chose rather than read from the prompt stays the Thread's
 * name: agents that title their own sessions (Grok, Devin) would replace it.
 */
function keepTitle(key: string, title: string): void {
  const kept = (): boolean => {
    const conversation = acpStore.get().conversations[key]
    if (!conversation) return true
    if (!conversation.threadPath) return false
    const { titleOverrides } = prefsStore.get()
    if (!titleOverrides[conversation.threadPath])
      setPref("titleOverrides", { ...titleOverrides, [conversation.threadPath]: title })
    return true
  }
  if (kept()) return
  const stop = acpStore.subscribe(() => {
    if (kept()) stop()
  })
}

/** `acp.activate`'s change, made as its origin says (`apply`). */
function activateNow(key: string, conversation: AcpConversation, refresh: boolean): boolean {
  // Batches it took while it wasn't shown are drawn now, from what it last drew: the turns they left alone are the
  // objects they were, and their rows draw nothing again.
  if (conversation.hydrated && !conversation.projection)
    replaceAcpConversation(key, {
      ...conversation,
      projection: projectAcp(conversation),
      behind: undefined,
    })
  acpStore.set({ activeKey: key })
  if (conversation.kind === "live" && refresh)
    refreshOnOpen(key)
  threadsStore.set({ composerHarness: replyAgent(conversation) })
  // Opening the conversation acknowledges its failure, the way opening a
  // thread acknowledges an unread answer; the rail row and its folder's
  // chip go back to showing time.
  if (
    conversation.kind === "live" &&
    conversation.session.status === "failed" &&
    !conversation.failureSeen
  )
    updateLive(key, (current) => ({ ...current, failureSeen: true }))
  const path = conversation.threadPath
  if (path) markThreadReviewed(path)
  if (threadsStore.get().viewing?.ref.path === path) return true
  threadsStore.set({
    viewing: null,
    opening: null,

    run: null,
  })
  return true
}

interface MissingRecord {
  conversation: LiveAcpConversation
  harness: string
  nativeId: string
}

/** Remember only the Sessions missing from the catalog. When several stores match, the first one wins. */
function movedRecords(refs: readonly ThreadRef[], missing: readonly MissingRecord[]) {
  const records = new Map<string, Map<string, ThreadRef | null>>()
  for (const { harness, nativeId } of missing) {
    let byId = records.get(harness)
    if (!byId) {
      byId = new Map()
      records.set(harness, byId)
    }
    byId.set(nativeId, null)
  }
  for (const ref of refs) {
    const byId = records.get(ref.harness)
    const id = ref.nativeId
    if (byId?.get(id) === null) byId.set(id, ref)
  }
  return records
}

export const acp = {
  /** Whether a message can go into the active turn now: running, or starting, when the host gives it to the run. */
  canSteer(): boolean {
    const live = activeLiveAcp(acpStore.get())
    return acp.steers() && Boolean(live && takesSteer(live))
  },

  /** Whether the active live session's harness takes a message into a running turn, running now or not. */
  steers(): boolean {
    const live = activeLiveAcp(acpStore.get())
    return Boolean(live && descriptorFor(threadsStore.get(), live.harness)?.capabilities.steering.state === "implemented")
  },

  /**
   * Send a queued message into the running turn instead of after it. The
   * queue entry leaves once a durable action owns the input, including an
   * uncertain outcome. A refused steer leaves the message in line.
   */
  async steerQueued(by: Origin, requestId: string): Promise<boolean> {
    personActed(by)
    const live = activeLiveAcp(acpStore.get())
    const queued = live?.requests?.find(
      (item) =>
        item.id === requestId &&
        (item.status === "queued" || item.status === "held")
    )
    if (!live || !queued) return false
    const running = live.requests?.find((item) => item.status === "dispatching")
    // A turn its harness started by itself (Claude Code woken by a background command) has no message of Mako's
    // running: the host steers into it all the same, or sends this first once it ends.
    if (!running && live.session.status !== "running") return false
    return performLiveAction(live.key, {
      kind: "steer-queued",
      id: crypto.randomUUID(),
      requestId: running?.id ?? HARNESS_TURN,
      queuedRequestId: queued.id,
      text: queued.text,
      attachments: queued.attachments,
    })
  },

  /** Into the running turn, or as the next message once there's none to steer (`steerTo`), under `requestId`. */
  async steer(
    by: Origin,
    text: string,
    attachments: PromptAttachment[] = [],
    requestId?: string
  ): Promise<boolean> {
    personActed(by)
    const live = activeLiveAcp(acpStore.get())
    if (!live) return false
    return steerTo(live.key, text, attachments, requestId)
  },

  /** The person's "interrupt and send": the running turn stops and these words start the next one. */
  async interruptWith(by: Origin, text: string, attachments: PromptAttachment[] = []): Promise<boolean> {
    personActed(by)
    const live = activeLiveAcp(acpStore.get())
    if (!live) return false
    return steerTo(live.key, text, attachments, undefined, true)
  },

  async compact(requestId?: string): Promise<boolean> {
    const live = activeLiveAcp(acpStore.get())
    if (!live) return false
    return performLiveAction(live.key, {
      kind: "compact",
      id: crypto.randomUUID(),
      requestId,
    })
  },

  async recoverFresh(by: Origin, conversationId: string, requestId: string): Promise<boolean> {
    const current = acpStore.get().conversations[conversationId]
    if (current?.kind !== "live") return false
    const request = current.requests?.find((item) => item.id === requestId && item.status === "failed")
    if (!request) return false
    return acp.startFresh(by, current.harness, current.cwd, request.text, request.attachments)
  },

  /** The person's explicit open; activation by recovery or an operation's completion is not navigation. */
  open(by: Origin, key: string, refresh = true): boolean {
    if (!acpStore.get().conversations[key]) return false
    return by.apply(() => {
      inboxView.close()
      return acp.activate(by, key, refresh)
    })
  },

  activate(by: Origin, key: string, refresh = true): boolean {
    const conversation = acpStore.get().conversations[key]
    if (!conversation) return false
    return by.apply(() => activateNow(key, conversation, refresh))
  },
  activateThread(by: Origin, ref: ThreadRef | { path: string }): boolean {
    const conversation = acpForThread(acpStore.get(), ref)
    return conversation ? acp.activate(by, conversation.key) : false
  },

  /**
   * A Thread's row opened: the conversation this window holds of it, shown as it's held, with a reply going where the
   * conversation is now, whichever of its records the row shows. False when it holds none, and its owner is asked.
   */
  openThread(by: Origin, ref: ThreadRef): boolean {
    const conversation = acpForThread(acpStore.get(), ref)
    if (!conversation) return false
    if (conversation.replyBindingId) updateAcpConversation(conversation.key, (current) => ({ ...current, replyBindingId: undefined }))
    return acp.activate(by, conversation.key)
  },

  deactivate(by: Origin): void {
    by.apply(() => acpStore.set({ activeKey: null }))
  },

  bindThreads(refs: ThreadRef[]): void {
    const state = acpStore.get()
    const active = activeLiveAcp(state)
    if (active && !active.elsewhere && active.session.status !== "running") {
      const ref = refs.find((candidate) => candidate.path === (active.threadPath ?? active.base?.ref.path))
      if (ref && (!active.base || ref.revision !== active.base.ref.revision ||
          ref.bytes !== active.base.ref.bytes || ref.updatedAt !== active.base.ref.updatedAt))
        void hydrateLive(active.key, false, false, false, "native-changed")
    }
    const catalog = threadsStore.get().threads
    const single = refs.length === 1 ? refs[0] : undefined
    const missing: MissingRecord[] = []
    for (const conversation of Object.values(state.conversations)) {
      // A peer's native paths and IDs belong to its own catalog.
      if (conversation.kind !== "live" || conversation.elsewhere) continue
      const { harness, nativeId } = conversation.session
      if (!nativeId) continue
      // Most updates name one record. Rule out unrelated Sessions before reading the catalog.
      if (single && (single.harness !== harness || single.nativeId !== nativeId || single.path === conversation.threadPath)) continue
      // Never jump to another store under the same id while the original is listed.
      if (conversation.threadPath && refsByPath(catalog).has(conversation.threadPath)) continue
      missing.push({ conversation, harness, nativeId })
    }
    if (!missing.length) return
    const incoming = single ? undefined : movedRecords(refs, missing)
    let claimedPaths: Set<string> | undefined
    for (const { conversation, harness, nativeId } of missing) {
      const ref = single ?? incoming?.get(harness)?.get(nativeId)
      if (!ref || ref.path === conversation.threadPath) continue
      claimedPaths ??= new Set(liveAcpConversations(state).map(other => other.threadPath).filter((path): path is string => Boolean(path)))
      if (claimedPaths.has(ref.path)) continue
      claimedPaths.add(ref.path)
      void readLive(conversation.key, () => getMako().liveBind(conversation.key, ref.path))
        .catch((error) => toast.error(String(error)))
      // Its words are the Thread's from now on (`listedDraftKey`), where a view of it by its path finds them.
      const draftKey = conversation.draftKey === conversation.key ? listedDraftKey(conversation.key, ref.path) : conversation.draftKey
      const next = updateLive(conversation.key, (current) => ({
        ...current,
        threadPath: ref.path,
        draftKey,
        title: ref.title ?? current.title,
        updatedAt: Date.now(),
      }))
      if (!next) continue
      const continuing = autoContinuePending(next.requests)
      setThreadRunning(ref.path, next.session.status === "running" || continuing)
      if (next.session.status === "failed")
        setThreadAttention(
          ref.path,
          activeIs(next.key) || next.failureSeen || continuing
            ? null
            : { kind: "failed", at: Date.now(), detail: next.session.error }
        )
      else if (
        next.session.status === "ready" &&
        next.session.lastStop &&
        !stoppedTurn(next.session.lastStop)
      )
        setThreadAttention(
          ref.path,
          activeIs(next.key)
            ? null
            : { kind: "review", at: Date.now(), unread: true }
        )
    }
  },

  async openInteractive(by: Origin, ref: ThreadRef): Promise<boolean> {
    if (!hasBridge()) return false
    let canResume: boolean
    try {
      const resolved = await readContinuation(ref.path)
      if (resolved.transport === "attached") return acp.activate(by, resolved.conversationId, false)
      if (resolved.transport === "refused" || resolved.transport === "unavailable") throw new Error(resolved.reason)
      canResume = resolved.transport === "live"
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      return false
    }
    const harness = canResume ? ref.harness : threadsStore.get().composerHarness
    const starting = beginStart(by, {
      settingsTarget: canResume
        ? threadSettingsTarget(ref)
        : { kind: "new", harness, cwd: ref.cwd ?? "" },
      harness,
      cwd: ref.cwd ?? "",
      title: ref.title,
      threadPath: ref.path,
      blocks: [],
      hiddenUserPrompt: null,
    })
    try {
      let contextPrompt: string | null = null
      if (!canResume) {
        const prepared = await withConversion(
          ref.harness,
          harness,
          ref.title,
          async () => {
            const [artifact] = await getMako().threadContexts([ref.path])
            return artifact
          }
        )
        if (!prepared)
          throw new Error("This conversation could not be prepared")
        contextPrompt = prepared.note
        updateStarting(starting.key, { hiddenUserPrompt: contextPrompt })
      }
      const options: AcpStartOptions = {
        title: ref.title,
      }
      if (canResume) options.resume = ref.nativeId
      return launch(starting, options, contextPrompt ?? undefined)
    } catch (error) {
      failStart(starting.key)
      toast.error(error instanceof Error ? error.message : String(error))
      return false
    }
  },

  async resumeAndSend(
    by: Origin,
    ref: ThreadRef,
    prompt: string,
    attachments: PromptAttachment[] = [],
    resolution?: ContinuationResolution
  ): Promise<boolean> {
    if (!hasBridge()) return false
    try {
      // One handed in was read, and its snapshot taken, by whoever resolved it (`readContinuation`).
      const resolved = resolution ?? await readContinuation(ref.path)
      if (resolved.transport === "attached") {
        acp.activate(by, resolved.conversationId, false)
        return sendTo(resolved.conversationId, prompt, attachments, undefined, resolved.bindingId)
      }
      if (resolved.transport !== "live") {
        if (resolved.transport === "refused" || resolved.transport === "unavailable") throw new Error(resolved.reason)
        return false
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      return false
    }
    setThreadRunning(ref.path, true)
    const starting = beginStart(by, {
      settingsTarget: threadSettingsTarget(ref),
      harness: ref.harness,
      cwd: ref.cwd ?? "",
      title: ref.title,
      threadPath: ref.path,
      blocks: [{ type: "user", text: prompt }],
      hiddenUserPrompt: null,
    })
    // The tier the thread last ran under travels with the reply; the host
    // applies its own memory of it too, so a stale ref cannot lose it.
    const modeId = threadAccessMode(
      ref,
      providerAccessModes(threadsStore.get(), ref.harness),
      ref.harness
    )
    const options: AcpStartOptions = { title: ref.title, resume: ref.nativeId }
    if (modeId) options.modeId = modeId
    const sent = await launch(starting, options, prompt, attachments)
    if (!sent) setThreadRunning(ref.path, false)
    return sent
  },

  /** Reopens a conversation from its native session and sets its goal or starts its review, as `resumeAndSend` does with a message. */
  async resumeWith(by: Origin, ref: ThreadRef, first: StartFirst): Promise<boolean> {
    if (!hasBridge()) return false
    const act = "goal" in first ? "set its goal" : "start the review"
    try {
      const resolved = await readContinuation(ref.path)
      if (resolved.transport === "attached") {
        acp.activate(by, resolved.conversationId, false)
        return "goal" in first
          ? acp.goal({ kind: "set", ...first.goal }, resolved.conversationId)
          : acp.review(first.review, resolved.conversationId)
      }
      if (resolved.transport === "refused" || resolved.transport === "unavailable") throw new Error(resolved.reason)
      if (resolved.transport === "handoff")
        throw new Error(`This conversation goes on in ${harnessLabel(resolved.provider)}. Send it a message first, then ${act}.`)
      if (resolved.transport !== "live") throw new Error(`Send a message to reopen this conversation, then ${act}.`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      return false
    }
    setThreadRunning(ref.path, true)
    const now = Date.now()
    const starting = beginStart(by, {
      settingsTarget: threadSettingsTarget(ref),
      harness: ref.harness,
      cwd: ref.cwd ?? "",
      title: ref.title,
      threadPath: ref.path,
      blocks: [],
      hiddenUserPrompt: null,
      ...("goal" in first && { goal: startingGoal(first.goal, goalKeeper(ref.harness), now) }),
    })
    const modeId = threadAccessMode(ref, providerAccessModes(threadsStore.get(), ref.harness), ref.harness)
    const options: AcpStartOptions = { title: ref.title, resume: ref.nativeId, ...first }
    if (modeId) options.modeId = modeId
    const sent = await launch(starting, options)
    if (!sent) setThreadRunning(ref.path, false)
    return sent
  },

  async startFresh(
    by: Origin,
    harness: string,
    cwd: string,
    prompt: string,
    attachments: PromptAttachment[] = [],
    displayPrompt = prompt,
    threadPath?: string,
    /** The Thread and Session it starts in, and the mode it starts under when the Thread beside it named one. */
    placement?: StartPlacement,
    /** Start in a new worktree of `cwd`'s repository; only a new Thread asks. */
    worktree = false,
    /** Where that worktree starts, when the person chose. */
    worktreeStart?: WorktreeStart,
    /** Run it on a cloud machine, in a clone of `cwd`'s GitHub repository; only a new Thread asks. */
    cloud = false,
    /** Run it on another of the account's devices, by its ID, in its checkout of `cwd`'s remote; only a new Thread asks. */
    destination?: { device: string; listedProject?: AcpStartOptions["listedProject"] }
  ): Promise<boolean> {
    personActed(by)
    if (!hasBridge()) return false
    const { device, listedProject } = destination ?? {}
    if (destination && (!device || threadPath || placement || cloud || (listedProject && listedProject.device !== device))) return false
    const existing = threadPath
      ? acpForThread(acpStore.get(), { path: threadPath })
      : null
    if (existing) {
      acp.activate(by, existing.key)
      return acp.send(by, prompt, attachments)
    }
    const place = runPlaceStore.get()
    const loadout = device ? await (await import("@/components/composer/start-elsewhere-code")).deviceStartLoadout(device, harness) : undefined
    if (device && (!loadout || runPlaceStore.get() !== place || place.device !== device)) return false
    if (!placement && !threadPath && !projectVisible(place.project, accountId(cloudAccountStore.get()))) return false
    if (listedProject) {
      const selected = place.project?.devices.find(choice => choice.source === listedProject) ?? (place.owner?.source === listedProject ? place.owner : undefined)
      if (!selected || selected.folder !== cwd || !availableProject(selected, acpStore.get(), cloudAccountStore.get().account?.state)) return false
    }
    // Named from the first prompt, the way every other thread is; the
    // provider's own title replaces it once the session file reports one.
    // The start says the title is only that, so the harness still writes its own.
    const title = titleFromPrompt(displayPrompt, attachments.map((item) => item.name))
    const starting = beginStart(by, {
      harness,
      cwd,
      title,
      threadPath,
      placement,
      deviceTuning: loadout?.tuning,
      ...(!placement && !threadPath && place.project && (listedProject || place.project.local === cwd) && { projectDraft: projectDestination(place) }),
      ...listedProject && { settingsTarget: { kind: "new" as const, harness, cwd } },
      blocks: displayPrompt ? [{ type: "user", text: displayPrompt }] : [],
      hiddenUserPrompt: displayPrompt === prompt ? null : prompt,
      worktree,
    })
    const options: AcpStartOptions = title ? { title, placeholderTitle: true } : {}
    if (placement?.modeId) options.modeId = placement.modeId
    if (worktree) options.worktree = true
    if (worktree && worktreeStart) options.worktreeStart = worktreeStart
    if (cloud) options.cloud = runPlaceStore.get().bring ? { bring: true } : {}
    if (loadout) Object.assign(options, loadout)
    if (listedProject) options.listedProject = listedProject
    const sent = await launch(starting, options, prompt, attachments)
    if (sent && worktree) void refreshWorktrees().catch(() => {})
    return sent
  },

  /**
   * A new Thread Mako starts to set a project up, named for its job and
   * recorded as a setup Thread; in a worktree of its own when asked,
   * whatever the choice for new Threads.
   */
  async startSetup(by: Origin, harness: string, cwd: string, prompt: string, title: string, worktree: boolean): Promise<boolean> {
    if (!hasBridge()) return false
    // Setup runs on the harness's defaults for new conversations, never on a
    // model picked for some open conversation.
    const settingsTarget: ComposerTarget = { kind: "new", harness, cwd: "" }
    const starting = beginStart(by, { harness, cwd, title, blocks: [{ type: "user", text: prompt }], hiddenUserPrompt: null, worktree, purpose: "setup", settingsTarget })
    const options: AcpStartOptions = { title, purpose: "setup" }
    if (worktree) options.worktree = true
    const sent = await launch(starting, options, prompt)
    if (sent) {
      if (worktree) void refreshWorktrees().catch(() => {})
      keepTitle(starting.key, title)
    }
    return sent
  },

  /**
   * A new Thread from the composer, in its own worktree when that's the
   * choice for new Threads, started where the person chose if they did.
   */
  async startThread(by: Origin, harness: string, cwd: string, prompt: string, attachments: PromptAttachment[] = []): Promise<boolean> {
    const { project, device, cloud, owner } = runPlaceStore.get()
    // A listed project's placement there, else that device's own folder of this folder's project (`identityOwners`).
    const choice = project ? project.devices.find(each => each.source.device === device) : owner?.source.device === device ? owner : undefined
    if (project && (project.workspace !== cwd || (!project.local && (!choice || cloud)))) return false
    if (cloud) {
      sendingCloudDraft(cwd)
      const sent = await acp.startFresh(by, harness, cwd, prompt, attachments, prompt, undefined, undefined, false, undefined, true)
      // Bringing the folder's changes is asked per start: the next one starts from what's pushed until asked again.
      if (sent) runPlaceStore.set({ bring: false })
      return sent
    }
    const own = prefsStore.get().newThreadsInWorktree
    // On another device: in its own folder of the project, else its checkout of the project's repositories, found or
    // cloned there; in a worktree of it when that's the choice here, started there from its newest (a branch chosen here
    // may not be there).
    if (device) return acp.startFresh(by, harness, choice?.folder ?? cwd, prompt, attachments, prompt, undefined, undefined, own, undefined, false,
      { device, ...(choice && { listedProject: choice.source }) })
    const chosen = own ? worktreeStartChoices.get().byFolder[cwd]?.start : undefined
    const sent = await acp.startFresh(by, harness, cwd, prompt, attachments, prompt, undefined, undefined, own, chosen)
    if (sent && chosen) chooseWorktreeStart(cwd, null)
    return sent
  },

  /** A new conversation that starts with a goal or a review in place of a first message; `placement` puts it in a `+` tab's Thread. */
  async startWith(by: Origin, harness: string, cwd: string, first: StartFirst, placement?: StartPlacement): Promise<boolean> {
    if (!hasBridge()) return false
    const { project, device } = runPlaceStore.get()
    if (!placement && project && (device || !project.local || project.workspace !== cwd)) return false
    const worktree = !placement && prefsStore.get().newThreadsInWorktree
    const chosen = worktree ? worktreeStartChoices.get().byFolder[cwd]?.start : undefined
    const title = "goal" in first ? titleFromPrompt(first.goal.objective, []) : `Review ${reviewTargetLabel(first.review)}`
    const now = Date.now()
    const starting = beginStart(by, {
      harness,
      cwd,
      title,
      placement,
      blocks: [],
      hiddenUserPrompt: null,
      worktree,
      ...("goal" in first && { goal: startingGoal(first.goal, goalKeeper(harness), now) }),
    })
    const options: AcpStartOptions = { ...first }
    if (placement?.modeId) options.modeId = placement.modeId
    // A goal's start is named from its objective, cut short, as a first prompt names one; a review's is Mako's name for it.
    if (title) Object.assign(options, { title }, "goal" in first && { placeholderTitle: true })
    if (worktree) options.worktree = true
    if (worktree && chosen) options.worktreeStart = chosen
    const sent = await launch(starting, options)
    if (sent && worktree) void refreshWorktrees().catch(() => {})
    if (sent && chosen) chooseWorktreeStart(cwd, null)
    return sent
  },

  /** Sets, pauses, resumes or clears a conversation's goal; one still starting takes it once it is live. */
  async goal(command: GoalCommand, key = activeAcp(acpStore.get())?.key): Promise<boolean> {
    const current = key ? acpStore.get().conversations[key] : undefined
    if (!current || !hasBridge()) return false
    const promoted = () => Object.values(acpStore.get().conversations).find((item) => item.draftKey === current.draftKey && item.kind === "live")
    const live = current.kind === "live" ? current : await waitForPromotion(current.draftKey).then((ready) => ready ? promoted() : undefined)
    if (live?.kind !== "live") return false
    try {
      const tuning = command.kind === "set" ? await settingsForSend(liveSettingsTarget(live)) : undefined
      const refusal = refusedNarrowing(live.key, await modeSettled(live.key))
      if (refusal) throw new Error(refusal)
      await readLive(live.key, () => getMako().liveGoal(live.key, command, tuning))
      return true
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      return false
    }
  },

  /** Starts a code review in the conversation; one still starting takes it once it is live. */
  async review(target: ReviewTarget, key = activeAcp(acpStore.get())?.key): Promise<boolean> {
    const current = key ? acpStore.get().conversations[key] : undefined
    if (!current || !hasBridge()) return false
    const promoted = () => Object.values(acpStore.get().conversations).find((item) => item.draftKey === current.draftKey && item.kind === "live")
    const live = current.kind === "live" ? current : await waitForPromotion(current.draftKey).then((ready) => ready ? promoted() : undefined)
    if (live?.kind !== "live") return false
    try {
      const tuning = await settingsForSend(liveSettingsTarget(live))
      const refusal = refusedNarrowing(live.key, await modeSettled(live.key))
      if (refusal) throw new Error(refusal)
      await readLive(live.key, () => getMako().liveReview(live.key, target, tuning))
      return true
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      return false
    }
  },

  /** Asks, stops or closes the side conversation beside a live conversation. */
  async sideQuestion(command: SideQuestionCommand, key = activeLiveAcp(acpStore.get())?.key): Promise<boolean> {
    const current = key ? acpStore.get().conversations[key] : undefined
    if (current?.kind !== "live" || !hasBridge()) return false
    try {
      await readLive(current.key, () => getMako().liveSideQuestion(current.key, command))
      return true
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      return false
    }
  },

  async openRelated(id: string): Promise<void> {
    const by = acpStore.get().conversations[id] ? inboxView.beginOpen() : inboxView.pendingOpen()
    await hydrateLive(id, false, false, false, "open")
    if (by.mine()) acp.open(by, id, false)
  },

  async mergeFork(): Promise<void> {
    const current = activeLiveAcp(acpStore.get())
    if (!current || !hasBridge()) return
    const id = crypto.randomUUID()
    try {
      await readLive(current.key, () => getMako().liveMergeFork(current.key, id))
      toast("Fork findings will be included in the parent's next turn")
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  },

  /**
   * A fork is a Thread of its own in this conversation's place (`docs/one-conversation.md`); the host decides, so
   * `thread` only matters to a host that still keeps several conversations in a Thread. It opens at once unless `open` is false
   * (the web app opens it as the Thread's new tab once its owner lists it). Its conversation, or undefined when it
   * wasn't made (the reason is said).
   */
  async fork(
    answer: ForkAnswer,
    thread: "parent" | "new" = "parent",
    current = activeLiveAcp(acpStore.get()),
    open = true
  ): Promise<string | undefined> {
    if (!current || !hasBridge()) return undefined
    const base = current.base
    const point = answer.kind === "run"
      ? { kind: "run" as const, requestId: answer.requestId }
      : base
        ? { kind: "native" as const, index: answer.anchor.index, revision: JSON.stringify([base.ref.revision, base.ref.bytes, base.ref.updatedAt]), anchor: answer.anchor }
        : undefined
    if (!point) return undefined
    // The person's open, from the click: a conversation held for its listing doesn't take the screen while the fork is
    // made (`open-when-listed.ts`).
    const by = open ? inboxView.pendingOpen() : undefined
    const shown = acpStore.get().activeKey
    try {
      const fork = crypto.randomUUID()
      const snapshot = await readLive(fork, () => getMako().liveFork(current.key, {
        id: fork,
        provider: current.harness,
        point,
        thread,
      }))
      // Landing late, it lands as the open it began as: one asked meanwhile still stands (`Origin`). As a rewind's, it
      // opens only while the screen still shows what it was made from, so it never takes the screen from a conversation
      // the person opened since.
      if (by && acpStore.get().activeKey === shown) acp.activate(by, snapshot.session.id)
      return snapshot.session.id
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      return undefined
    }
  },

  /**
   * The conversation goes on in a new worktree of its checkout: a fork after
   * its last answer, in this Thread, with the checkout's uncommitted changes
   * moved along; `changed` counts them for the announcement. The Local
   * session stays in the Thread as it was.
   */
  /**
   * What one finished turn changed in `workspace`: its request's record, or
   * for a turn from before Mako kept one, its checkpoints.
   */
  turnChanges(
    conversation: string,
    requestId: string,
    workspace?: string
  ): Promise<{ root: string; files: GitFile[] }> {
    return getMako().liveTurnChanges(conversation, requestId, workspace)
  },

  /** One file's diff over a turn; with `only`, the turn's own lines alone. */
  turnDiff(
    conversation: string,
    requestId: string,
    path: string,
    options?: { only?: boolean }
  ): Promise<GitDiff> {
    return getMako().liveTurnDiff(conversation, requestId, path, options)
  },

  /** Who wrote each changed line of a turn's diff of one file. */
  turnWriters(conversation: string, requestId: string, path: string): Promise<TurnFileWriters | null> {
    return getMako().liveTurnWriters(conversation, requestId, path)
  },

  turnUndoPreview(conversation: string, scope: TurnUndoScope): Promise<TurnUndoPreview> {
    return getMako().liveTurnUndoPreview(conversation, scope)
  },

  turnUndo(conversation: string, scope: TurnUndoScope, token: string): Promise<TurnUndoResult> {
    return getMako().liveTurnUndo(conversation, scope, token)
  },

  async previewRewind(
    requestId: string,
    position: "before" | "after"
  ): Promise<{ sourceId: string; preview: RewindPreview }> {
    const current = activeLiveAcp(acpStore.get())
    if (!current || !hasBridge())
      throw new Error("Open the conversation before rewinding")
    return {
      sourceId: current.key,
      preview: await getMako().liveRewindPreview(
        current.key,
        requestId,
        position
      ),
    }
  },

  async rewind(sourceId: string, input: RewindInput): Promise<void> {
    // The person's open, from the click, as a fork's: a conversation held for its listing doesn't take the screen while
    // the rewind is made, which on a slow link is seconds.
    const by = inboxView.pendingOpen()
    // Its answer is the fork the rewind makes (`input.id`), which the read is of.
    const snapshot = await readLive(input.id, () => getMako().liveRewind(sourceId, input))
    if (activeLiveAcp(acpStore.get())?.key === sourceId) acp.activate(by, snapshot.session.id)
  },

  /** What fills a live conversation's context, for a harness that itemizes it; null otherwise. */
  async contextBreakdown(conversationId: string): Promise<ContextBreakdown | null> {
    return hasBridge() ? getMako().liveContextBreakdown(conversationId) : null
  },

  async recoverRewinds(): Promise<number> {
    const snapshots = await readLives(() => getMako().liveRecoverRewinds())
    return snapshots.length
  },

  viewProviderHistory(path: string): void {
    const ref = threadsStore
      .get()
      .threads.find((candidate) => candidate.path === path)
    if (ref) void threads.view(personNow(), ref, "native")
    else toast.error("This provider history is not available in the catalog")
  },

  async handoff(
    by: Origin,
    harness: string,
    prompt: string,
    attachments: PromptAttachment[] = [],
    tuning?: TransferInput["tuning"]
  ): Promise<boolean> {
    personActed(by)
    const current = activeLiveAcp(acpStore.get())
    if (!current || !hasBridge()) return false
    const id = messageRequestId(attachments)
    try {
      const state = threadsStore.get()
      const modes = providerAccessModes(state, harness)
      const modeId =
        savedProviderMode(chosenAccessModes(), modes, harness) ??
        providerDefaultMode(state, modes, harness)
      const input: TransferInput = {
        id,
        provider: harness,
        text: prompt,
        attachments,
        tuning:
          tuning ?? (await settingsForSend(currentSettingsTarget(harness))),
      }
      if (modeId) input.modeId = modeId
      return submitTransfer(by, current.key, input)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      return false
    }
  },

  async send(by: Origin, text: string, attachments: PromptAttachment[] = []): Promise<boolean> {
    // Sent where the person is: an open the window held for its listing doesn't take the screen from them.
    personActed(by)
    const current = activeAcp(acpStore.get())
    if (!current) return Promise.resolve(false)
    if (current.kind === "starting") {
      const requestId = messageRequestId(attachments)
      attachments = durableAttachments(attachments)
      const tuning = current.deviceTuning ?? await settingsForSend(current.settingsTarget)
      const deliver = (promoted: LiveAcpConversation) => {
        updateAcpConversation(promoted.key, (conversation) => ({ ...conversation,
          pendingPrompts: conversation.pendingPrompts?.filter((prompt) => prompt.id !== requestId),
        }))
        stagePrompt(promoted.key, { id: requestId, text, attachments,
          bindingId: promoted.replyBindingId, delivery: { tuning } })
        return sendTo(promoted.key, text, attachments, requestId, promoted.replyBindingId)
      }
      const promoted = Object.values(acpStore.get().conversations).find((item) => item.draftKey === current.draftKey && item.kind === "live")
      if (promoted?.kind === "live") return deliver(promoted)
      if (!acpStore.get().conversations[current.key]) return false
      saveMessage({ kind: "queued", startId: current.key, requestId, text, attachments, tuning })
      stagePrompt(current.key, { id: requestId, text, attachments, delivery: { tuning } })
      return waitForPromotion(current.draftKey).then((ready) => {
        const promoted = Object.values(acpStore.get().conversations).find((item) => item.draftKey === current.draftKey && item.kind === "live")
        if (!ready || promoted?.kind !== "live") { settleMessage(requestId); return false }
        return deliver(promoted)
      })
    }
    return sendTo(current.key, text, attachments, undefined, current.replyBindingId)
  },

  async cancel(): Promise<boolean> {
    const current = activeLiveAcp(acpStore.get())
    return current ? acp.cancelConversation(current.key) : false
  },

  /**
   * Stops one conversation's turn, whichever conversation has focus: the composer stops the focused one, and a
   * surface inside a transcript (the live preview card) stops the one it belongs to.
   */
  cancelConversation: (key: string) => stopLive(key, false),

  /** Stop all work the provider still runs between turns. */
  stopBackground: (key: string) => stopLive(key, true),

  /** Stops one background task its provider can stop alone; the rest keeps running. */
  stopAgent: stopTask,

  async answerQuestion(questionId: string, answers: Record<string, string[]> | null): Promise<void> {
    const current = activeLiveAcp(acpStore.get())
    if (!current || !hasBridge()) return
    await answerLiveApproval(current.key, questionId, answers ? { kind: "answers", answers } : { kind: "choice", optionId: null })
  },

  answerPermission(
    optionId: string | null,
    answers?: Record<string, string[]>
  ): void {
    const current = activeLiveAcp(acpStore.get())
    if (!current?.permission || !hasBridge()) return
    void answerLiveApproval(current.key, current.permission.id,
      answers ? { kind: "answers", answers } : { kind: "choice", optionId })
  },

  async setMode(modeId: string): Promise<void> {
    const current = activeLiveAcp(acpStore.get())
    if (!current || !hasBridge()) return
    // Shown from now; the host's answer keeps it or puts it back (`live-mode.ts`).
    const change = await switchLiveMode(current.key, modeId)
    if (change.kind !== "taken") toast.error("The access wasn't changed", { description: change.reason })
    // Plan is this session's alone: the next one starts where the person's access was, not in Plan.
    else if (current.session.modes.find((mode) => mode.id === modeId)?.access !== "plan") chooseProviderMode(current.harness, modeId)
  },

  async unqueue(): Promise<void> {
    const current = activeLiveAcp(acpStore.get())
    if (current) await readLive(current.key, () => getMako().liveClearQueue(current.key))
  },

  /** The person's Stop or close of the conversation on screen: their own move, so a held ask is let go. */
  close(by: Origin): boolean {
    const active = activeAcp(acpStore.get())
    if (!active) return false
    personActed(by)
    if (active.kind === "starting") {
      if (active.threadPath) setThreadRunning(active.threadPath, false)
      removeAcpConversation(active.key)
      return true
    }
    if (hasBridge()) void getMako().liveClose(active.session.id)
    if (active.threadPath) {
      setThreadRunning(active.threadPath, false)
      setThreadAttention(active.threadPath, null)
    }
    closeLiveConversation(active.key, () => forgetLive(active.key))
    return true
  },
}
