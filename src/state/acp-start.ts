import { cloudHold, holdCloud, releaseCloud } from "./cloud-recovery"
import { asWindow, type Origin } from "@/state/screen-origin"
import { MARKER, readMessage } from "@/lib/context/wire"
import { consumeStartAccount, reserveStartAccount, settleStartAccount, startAccountFor } from "@/state/start-account"
import { accountsStore } from "@/state/accounts"
import { readLiveSnapshot } from "@/state/live-history"
import { stagePrompt } from "@/state/acp-pending"
import { revealWorkedProject } from "@/state/rail-projects"
import { chosenAccessModes } from "@/state/access-choices"
import { projectAcp } from "@/state/live-projection"
import {
  currentSettingsTarget,
  settingsForSend,
  type ComposerTarget,
} from "@/state/composer-settings"
import { applyLiveSnapshot, readLive } from "@/state/live-recovery"
import { getMako } from "@/lib/bridge"
import type { Entry } from "@mako/sessions/entries"
import { hostInterruption, isHostReconnectingError } from "@mako/host/contracts/host-connection"
import type { ThreadPurposeKind } from "@mako/host/contracts/thread-purposes"
import type { WorktreeStep } from "@mako/host/contracts/thread-worktrees"
import { startFailure, type CloudStartStep } from "@mako/host/contracts/cloud-threads"
import type { LiveStartOptions, LiveSnapshot, PromptAttachment } from "@/lib/types"
import {
  acpStore,
  removeAcpConversation,
  replaceAcpConversation,
  updateAcpConversation,
  type LiveAcpConversation,
  type StartingAcpConversation,
} from "@/state/acp-state"
import { threadsStore } from "@/state/thread-store"
import { parseThreadReferenceAppendix } from "@/lib/thread-references"
import { toast } from "sonner"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { accountId } from "./run-place"
import { cloudAccountStore } from "./cloud-account"
import { sendRecoveryStore, takeInterruptedSend } from "./send-recovery"
import { savedAttachment } from "@/lib/draft-persistence"
import { newDraftKey, projectApexId, type ProjectDraft } from "./project-draft"
import { draftsStore, projectDraftKey, restoreEmptyDraft, retainRejectedDraft } from "@/state/drafts"
import { restorePendingPlan, takePendingPlan, withNativePlan } from "@/state/plan-choice"
import { beginDelivery, commandId, deliveryState, durableAttachments, hasMessageReceipt, messageRequestId, pendingMessages, refusedDelivery, saveMessage, settleMessage, startRecovery, type OutboxCommand } from "@/state/message-outbox"

export type AcpStartOptions = Omit<
  NonNullable<Parameters<ReturnType<typeof getMako>["liveStart"]>[2]>,
  "conversationId"
>

const MAX_PROMPT_TITLE = 60

/**
 * The first line of a prompt, as the rail names every other thread. A
 * referenced conversation reads as its title; attachment markers aren't
 * words, and a prompt that is only attachments takes the first one's name.
 */
export function titleFromPrompt(
  prompt: string,
  attachmentNames: readonly string[] = []
): string | undefined {
  // A chip's marker reads as its label; an older prompt's placeholders as the titles they stood for.
  const wire = readMessage(prompt)
  const { body, references } = wire.items.length
    ? { body: wire.body.replace(MARKER, (_match, _noun: string, _n: string, label?: string) => label ?? ""), references: [] }
    : parseThreadReferenceAppendix(prompt)
  const text =
    body
      .split("\n")
      .map((line) =>
        line
          .replace(/\[Referenced conversation (\d+)\]/g, (_match, number: string) => references[Number(number) - 1]?.title ?? "")
          .replace(/\[Attachment \d+\]/g, "")
          .replace(/\s+/g, " ")
          .trim()
      )
      .find((line) => line && !/^\[[^\]]+\]$/.test(line)) ?? attachmentNames[0]
  if (!text) return undefined
  return text.length > MAX_PROMPT_TITLE
    ? `${text.slice(0, MAX_PROMPT_TITLE - 1)}…`
    : text
}

interface BeginStartInput {
  replacement?: string
  projectDraft?: ProjectDraft
  settingsTarget?: ComposerTarget
  deviceTuning?: LiveStartOptions["tuning"]
  harness: string
  cwd: string
  title?: string
  threadPath?: string
  /** A `+` tab's Thread and the Session its first send starts in. */
  placement?: { thread: string; session: string }
  blocks: Entry[]
  hiddenUserPrompt: string | null
  worktree?: boolean
  purpose?: ThreadPurposeKind
  /** The goal the conversation starts with, shown until the host confirms it. */
  goal?: StartingAcpConversation["goal"]
}

/** A conversation starting, shown at once as `by`'s change: it addresses the composer until the host has it. */
export function beginStart(by: Origin, input: BeginStartInput): StartingAcpConversation {
  const now = Date.now()
  revealWorkedProject(input.cwd)
  const apex = input.projectDraft && projectApexId(input.projectDraft.key)
  const key = apex ? input.replacement ?? apex : crypto.randomUUID()
  const conversation: StartingAcpConversation = {
    kind: "starting",
    projectDraft: input.projectDraft,
    deviceTuning: input.deviceTuning,
    settingsTarget:
      input.settingsTarget ?? currentSettingsTarget(input.harness),
    key,
    draftKey: input.threadPath ?? key,
    harness: input.harness,
    cwd: input.cwd,
    title: input.title,
    threadPath: input.threadPath,
    threadId: input.placement?.thread,
    sessionId: input.placement?.session,
    blocks: input.blocks,
    queued: [],
    hiddenUserPrompt: input.hiddenUserPrompt,
    createdAt: now,
    updatedAt: now,
  }
  if (input.worktree) conversation.worktree = "making"
  if (input.purpose) conversation.purpose = input.purpose
  if (input.goal) conversation.goal = input.goal
  conversation.projection = projectAcp(conversation)
  replaceAcpConversation(key, conversation)
  by.apply(() => {
    acpStore.set({ activeKey: key })
    // The composer now addresses this conversation, so its pickers read this
    // agent's settings, not the one the composer had picked before.
    if (threadsStore.get().composerHarness !== input.harness) threadsStore.set({ composerHarness: input.harness })
  })
  return conversation
}

export function updateStarting(
  key: string,
  patch: Partial<Pick<StartingAcpConversation, "hiddenUserPrompt" | "blocks">>
): void {
  updateAcpConversation(key, (conversation) =>
    conversation.kind === "starting"
      ? {
          ...conversation,
          ...patch,
          updatedAt: Date.now(),
          projection: projectAcp({ ...conversation, ...patch }),
        }
      : conversation
  )
}

/** Where a new cloud Thread's start is, as its host says. */
export function cloudStepped(key: string, step: CloudStartStep, project: string): void {
  updateAcpConversation(key, (conversation) =>
    conversation.kind === "starting" ? { ...conversation, cloudStep: { step, project } } : conversation
  )
}

export function worktreeStepped(key: string, step: WorktreeStep): void {
  updateAcpConversation(key, (conversation) =>
    conversation.kind === "starting" && conversation.worktree === "making" ? { ...conversation, worktreeStep: step } : conversation
  )
}

/**
 * The person chose the project folder while the worktree was being made:
 * the host starts there at once and gives the worktree back.
 */
export function skipWorktree(key: string): void {
  worktreeMade(key)
  void getMako().skipWorktree(key).catch(() => {})
}

/** The host checked out the starting Thread's worktree; what's left is connecting. */
export function worktreeMade(key: string): void {
  updateAcpConversation(key, (conversation) =>
    conversation.kind === "starting" && conversation.worktree === "making" ? { ...conversation, worktree: "made" } : conversation
  )
}

export function failStart(key: string): void {
  removeAcpConversation(key)
}

// Several live conversations can share a transcript's draft key. Only this start or its receipt can name the owner.
const promotions = new Map<string, {
  promise: Promise<LiveAcpConversation | undefined>
  finish: (owner?: LiveAcpConversation) => void
}>()

export function waitForPromotion(key: string): Promise<LiveAcpConversation | undefined> {
  const existing = promotions.get(key)
  if (existing) return existing.promise
  const { promise, resolve } = Promise.withResolvers<LiveAcpConversation | undefined>()
  const finish = (owner?: LiveAcpConversation) => {
    unsubscribe()
    promotions.delete(key)
    resolve(owner)
  }
  const check = () => {
    const conversation = acpStore.get().conversations[key]
    if (conversation?.kind === "starting") return
    finish(conversation)
  }
  const unsubscribe = acpStore.subscribe(check)
  promotions.set(key, { promise, finish })
  check()
  return promise
}

export async function launch(
  starting: StartingAcpConversation,
  options: AcpStartOptions,
  prompt?: string,
  attachments: PromptAttachment[] = []
): Promise<boolean> {
  const requestId = messageRequestId(attachments)
  attachments = durableAttachments(attachments)
  if (prompt !== undefined) {
    const blocks = starting.blocks.map((block) =>
      block.type === "user" ? { ...block, requestId } : block
    )
    updateStarting(starting.key, { blocks })
    stagePrompt(starting.key, {
      id: requestId,
      text: prompt,
      attachments,
      displayText: starting.hiddenUserPrompt
        ? blocks
            .filter((block) => block.type === "user")
            .map((block) => block.text)
            .join("\n")
        : undefined,
    })
  }
  const plan = takePendingPlan(starting.settingsTarget, starting.key)
  try {
    // A start on another device runs on the account chosen there, never one of this Mac's.
    const draft = !options.account && !options.resume && !options.device && !options.purpose && !starting.threadPath
    const key = starting.projectDraft?.key ?? projectDraftKey(starting.cwd)
    const choice = draft ? startAccountFor(starting.harness, key) : undefined
    // Settings resolution reads the draft's choice too. Consume it only after validation, and
    // never take a later choice if a different draft replaced this one while resolving.
    const tuning = options.tuning ?? await settingsForSend(starting.settingsTarget)
    if (choice) {
      const catalog = accountsStore.get()
      const account = catalog.accounts.find((entry) => entry.harness === starting.harness && entry.name === choice.name)
      if (catalog.loadedAt && (!account || account.missing || account.removing || account.signedOut))
        throw new Error("Choose an available account before sending. Your draft is saved.")
    }
    if (draft && startAccountFor(starting.harness, key) !== choice)
      throw new Error("The account changed. Check the account and send again.")
    const input: LiveStartOptions = {
      ...options,
      ...(choice && { account: choice.name }),
      ...withNativePlan(plan, {
        modeId: options.modeId ?? chosenAccessModes()[starting.harness],
        tuning,
      }),
      ...(starting.projectDraft && projectApexId(starting.projectDraft.key) && { projectApexAccount: starting.projectDraft.account }),
      conversationId: starting.key,
      threadPath: starting.threadPath,
      session: starting.sessionId,
      displayPrompt: starting.hiddenUserPrompt
        ? starting.blocks
            .filter((block) => block.type === "user")
            .map((block) => block.text)
            .join("\n")
        : undefined,
      initialRequest:
        prompt === undefined
          ? undefined
          : { id: requestId, text: prompt, attachments },
    }
    const projectDraft = starting.projectDraft
    const copy = projectDraft && sendRecoveryStore.get().pending.get(requestId)
    const original = copy && copy.key === projectDraft?.key ? copy : undefined
    if (choice) reserveStartAccount(starting.harness, starting.key, choice.label)
    saveMessage({ kind: "start", args: [starting.harness, starting.cwd, input], draftKey: starting.draftKey, projectDraft,
      recovery: original && { ...original, attachments: original.attachments.map(savedAttachment) } })
    if (draft) consumeStartAccount(starting.harness, choice)
    return deliverStart(starting, input)
  } catch (error) {
    failStart(starting.key)
    restorePendingPlan(starting.settingsTarget, starting.key)
    toastStartFailure(error instanceof Error ? error.message : String(error))
    return false
  }
}

const startRetries = new Map<string, ReturnType<typeof setTimeout>>()
const startDeliveries = new Map<string, Promise<boolean>>()
const retryDelays = new Map<string, number>()

/** A durable start receipt confirms acceptance even when its state was overtaken while the read was out. */
function startAccepted(snapshot: LiveSnapshot | null, input: LiveStartOptions): boolean {
  return Boolean(snapshot && (!input.initialRequest || snapshot.requests.some((request) => request.id === input.initialRequest?.id) ||
    snapshot.control?.transfers.some((transfer) => transfer.input.id === input.initialRequest?.id)))
}

type KeptStart = Extract<OutboxCommand, { kind: "start" }>

function startOwner(command: KeptStart) {
  return command.projectDraft ? command.projectDraft.account : command.args[2].listedProject?.account
}

// Boot can read the outbox before the account arrives. Keep only the missing account ID and
// reread its outstanding commands, since another window may have settled them in the meantime.
const waitingForAccount = new Set<string | null>()
function waitingForOwner(owner: string | null | undefined): boolean {
  if (owner === undefined || owner === (accountId(cloudAccountStore.get()) ?? null)) return false
  if (waitingForAccount.has(owner)) return true
  waitingForAccount.add(owner)
  const stop = cloudAccountStore.subscribe(() => {
    if ((accountId(cloudAccountStore.get()) ?? null) !== owner) return
    stop()
    waitingForAccount.delete(owner)
    for (const command of pendingMessages()) {
      if (command.kind === "start" && startOwner(command) === owner) void restorePendingStart(command)
    }
  })
  return true
}

export async function restorePendingStart(command: KeptStart): Promise<void> {
  if (waitingForOwner(startOwner(command))) return
  // Feedback still needs its receipt watcher to retire only the accepted revisions.
  if (command.recovery && !command.recovery.attachments.some(item => item.feedback)) takeInterruptedSend(command.recovery.id)
  const [harness, cwd, input] = command.args
  const starting: StartingAcpConversation = { kind: "starting", key: input.conversationId, draftKey: command.draftKey, projectDraft: command.projectDraft,
    deviceTuning: input.device ? input.tuning ?? {} : undefined,
    settingsTarget: currentSettingsTarget(harness), harness, cwd, threadPath: input.threadPath, sessionId: input.session, title: input.title,
    blocks: [], queued: [], hiddenUserPrompt: null, createdAt: Date.now(), updatedAt: Date.now(), unconfirmedStart: input }
  const existing = acpStore.get().conversations[input.conversationId]
  if (cloudHold(input.conversationId)) {
    if (!existing) replaceAcpConversation(starting.key, starting)
    return
  }
  if (existing?.kind === "live" && deliveryState(commandId(command)) === "ready") {
    const snapshot = await readLive(existing.key, () => readLiveSnapshot(existing.key).catch(() => null), (snapshot) => {
      if (startAccepted(snapshot, input)) adoptStart(starting, snapshot, input)
    })
    if (startAccepted(snapshot, input)) {
      settleMessage(commandId(command))
      return
    }
  }
  if (!existing) replaceAcpConversation(starting.key, starting)
  await deliverStart(starting, input)
}

function adoptStart(starting: StartingAcpConversation, snapshot: LiveSnapshot, input: LiveStartOptions): void {
  settleStartAccount(starting.harness, starting.key)
  const selected = acpStore.get().activeKey === starting.key
  const bindingId = input.resume
    ? snapshot.control?.bindings.find((binding) => binding.provider === starting.harness && binding.nativeId === input.resume)?.id
    : input.conversationId
  // Another desk may already have converted a queued command in storage. Bind its staged row here too.
  const pending = updateAcpConversation(starting.key, current =>
    current.kind === "starting" && current.pendingPrompts?.length
      ? { ...current, pendingPrompts: current.pendingPrompts.map(prompt => ({ ...prompt, bindingId })) }
      : current
  )?.pendingPrompts
  applyLiveSnapshot(snapshot, bindingId)
  updateAcpConversation(snapshot.session.id, (current) => ({ ...current, draftKey: starting.draftKey }))
  // Persist the winning target before acknowledging the start. A reload at any
  // point can recover either the original start or these resolved follow-ups.
  for (const command of pendingMessages()) {
    if (command.kind !== "queued" || command.startId !== starting.key) continue
    saveMessage({ kind: "prompt", conversationId: snapshot.session.id, requestId: command.requestId,
      text: command.text, attachments: command.attachments, tuning: command.tuning, bindingId })
    updateAcpConversation(snapshot.session.id, (current) => ({ ...current,
      pendingPrompts: current.pendingPrompts?.filter((prompt) => prompt.id !== command.requestId),
    }))
    stagePrompt(snapshot.session.id, { id: command.requestId, text: command.text, attachments: command.attachments,
      bindingId, delivery: { tuning: command.tuning }, unconfirmed: true })
  }
  // What the window holds once it took the answer: the batches that came while the start was out, replayed on it, can
  // carry a prompt the answer doesn't (its request, or a steer the host took), and one staged beside it shows twice.
  const held = acpStore.get().conversations[snapshot.session.id] ?? snapshot
  for (const prompt of pending ?? []) if (!hasMessageReceipt(held, prompt.id)) stagePrompt(snapshot.session.id, prompt)
  if (snapshot.session.id === starting.key) return
  const owner = acpStore.get().conversations[snapshot.session.id]
  if (owner?.kind === "live") promotions.get(starting.key)?.finish(owner)
  // The host named the start: the window shows the same conversation under its name, as its own bookkeeping, so an
  // ask the person made while it was out still stands.
  asWindow(() => {
    removeAcpConversation(starting.key)
    if (selected) acpStore.set({ activeKey: snapshot.session.id })
  })
}

function deliverStart(starting: StartingAcpConversation, input: LiveStartOptions, check = false): Promise<boolean> {
  const deliveryKey = input.projectApexAccount !== undefined && input.initialRequest ? input.initialRequest.id : starting.key
  const existing = startDeliveries.get(deliveryKey)
  if (existing) return existing
  const delivery = attemptStart(starting, input, check).finally(() => startDeliveries.delete(deliveryKey))
  startDeliveries.set(deliveryKey, delivery)
  return delivery
}

/** The first message is part of liveStart. An absent startup receipt cannot authorize a new start. */
export function checkStart(key: string): void {
  const current = acpStore.get().conversations[key]
  if (current?.kind === "starting" && current.unconfirmedStart) void deliverStart(current, current.unconfirmedStart, true)
}

async function attemptStart(starting: StartingAcpConversation, input: LiveStartOptions, check: boolean): Promise<boolean> {
  clearTimeout(startRetries.get(starting.key))
  startRetries.delete(starting.key)
  const id = input.initialRequest?.id ?? input.conversationId
  const state = deliveryState(id)
  const owner = starting.projectDraft ? starting.projectDraft.account : input.listedProject?.account
  if (!state || (!check && cloudHold(starting.key)) || waitingForOwner(owner)) return true
  if (state === "refused" && owner !== undefined) return restoreStartDraft(starting, input)
  let failure: Error | undefined
  try {
    if (!check && await beginDelivery(id)) {
      if (waitingForOwner(owner)) {
        refusedDelivery(id, "start", true)
        return true
      }
      await readLive(input.conversationId, () => getMako().liveStart(starting.harness, starting.cwd, input), (snapshot) => adoptStart(starting, snapshot, input))
      settleMessage(id)
      retryDelays.delete(starting.key)
      return true
    }
  } catch (error) {
    const held = holdCloud(starting.key, { error }, true)
    if (held) {
      if (held.unconfirmed) {
        updateAcpConversation(starting.key, current => current.kind === "starting" ? { ...current, unconfirmedStart: input } : current)
        return true
      }
      return restoreStartDraft(starting, input)
    }
    failure = error instanceof Error ? error : new Error(String(error))
    if (!input.listedProject && hostInterruption(failure)?.unconfirmed === false) refusedDelivery(id, "start")
  }
  // The receipt confirms the operation separately from whether its snapshot can update the window's state.
  // A newer batch may overtake it while it is out; that must not turn a durably accepted start into a failure.
  const adopt = (snapshot: LiveSnapshot) => {
    if (startAccepted(snapshot, input)) adoptStart(starting, snapshot, input)
  }
  let snapshot = await readLive(starting.key, () => readLiveSnapshot(starting.key, check ? "check" : false).catch(() => null), adopt)
  if (!cloudHold(starting.key) && !startAccepted(snapshot, input) && input.resume && input.threadPath) {
    const path = input.threadPath
    snapshot = await readLive(undefined, async () => {
      const resolved = await getMako().resolveContinuation(path).catch(() => null)
      return resolved?.transport === "attached" ? resolved.snapshot : null
    }, adopt)
  }
  if (startAccepted(snapshot, input)) {
    if (cloudHold(starting.key)) releaseCloud(starting.key)
    settleMessage(id)
    retryDelays.delete(starting.key)
    return true
  }
  // A listed device that definitely refused the start returns the words to its own composer.
  const refused = input.listedProject && failure && hostInterruption(failure)?.unconfirmed === false
  if (!failure || (!refused && (hostInterruption(failure) || isHostReconnectingError(failure)))) {
    updateAcpConversation(starting.key, (current) => current.kind === "starting"
      ? { ...current, unconfirmedStart: input } : current)
    // Retain the complete original command. The owner may have accepted it
    // under a different conversation ID while two hosts raced to resume.
    const delay = retryDelays.get(starting.key) ?? 2_000
    if (cloudHold(starting.key) || (delay > 8_000 && deliveryState(id) === "checking")) return true
    retryDelays.set(starting.key, Math.min(delay * 2, 30_000))
    const timer = setTimeout(() => {
      const current = acpStore.get().conversations[starting.key]
      if (current) void deliverStart({ ...starting, unconfirmedStart: input }, input)
    }, delay)
    startRetries.set(starting.key, timer)
    return true
  }
  toastStartFailure(failure.message)
  return restoreStartDraft(starting, input)
}

function restoreStartDraft(starting: StartingAcpConversation, input: LiveStartOptions): false {
  const id = input.initialRequest?.id ?? input.conversationId
  const original = startRecovery(id)
  const draftKey = starting.projectDraft?.key ?? projectDraftKey(starting.cwd)
  let returned = true
  // A sibling window's successful start can already have replaced this placeholder.
  if (input.projectApexAccount === undefined || acpStore.get().conversations[starting.key]?.kind === "starting") failStart(starting.key)
  restorePendingPlan(starting.settingsTarget, starting.key)
  // A late refusal gives the original chips back exactly once. Never turn expanded notes into another draft.
  const { pending, interrupted } = sendRecoveryStore.get()
  const copy = pending.get(id) ?? interrupted.find(draft => draft.id === id)
  const feedback = copy?.attachments.some(item => item.feedback)
  // The active composer restores an immediate refusal. A late refusal must find its own durable draft.
  if (starting.projectDraft ? starting.unconfirmedStart : !feedback) {
    if (original) takeInterruptedSend(original.id)
    const project = starting.projectDraft ?? (input.listedProject && {
      key: newDraftKey(), folder: starting.cwd, account: input.listedProject.account, cloud: false,
    })
    const key = project?.key ?? draftKey
    const text = original?.text ?? input.initialRequest?.text ?? ""
    // Files return through the unsent message notice. Never pin a newer draft occupying this slot.
    returned = projectApexId(key) ? false : original?.attachments.length
      ? !draftsStore.get().drafts.some(draft => draft.key === key)
      : restoreEmptyDraft(key, text, original?.plans, project)
    if (project && (original?.attachments.length || !returned))
      retainRejectedDraft(key, text, original?.attachments ?? [], original?.plans, project)
  }
  settleStartAccount(starting.harness, starting.key, returned && input.account ? { name: input.account, draftKey } : undefined)
  settleMessage(id)
  return false
}

/**
 * Why a start didn't go. A cloud Thread whose repository Mako's GitHub App can't read yet offers the GitHub page that
 * gives it access, as the turn-on card does; the message waits in the composer to send again once it's given.
 */
function toastStartFailure(message: string): void {
  const { said, install } = startFailure(message)
  // Keyed by what it says: a send tried again after the same failure says it once, never a stack of the same notice.
  const id = `start-failed:${said}`
  if (!install) return void toast.error(said, { id })
  toast.error(said, { id, duration: ACTION_TOAST_MS, action: { label: "Give access", onClick: () => void getMako().openUrl(install) } })
}
