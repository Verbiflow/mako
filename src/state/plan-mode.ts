import type { ProposedPlan } from "@mako/sessions/content"
import type { ModelOption, SessionSettings } from "@mako/sessions/settings"
import type { ComposerSettingsView } from "@/components/composer/use-composer-settings"
import { hasBridge } from "@/lib/bridge"
import { harnessLabel } from "@/lib/harness-label"
import { appendPlanContext, proposedPlanReply } from "@/lib/proposed-plan"
import type { Entry } from "@mako/sessions/entries"
import type { LivePermissionRequest, LiveSessionMode, LiveSessionState, ThreadRef } from "@/lib/types"
import type { LivePermissionResponse } from "@mako/host/contracts/providers-acp"
import { useMemo } from "react"
import { acp, useAcp } from "@/state/acp"
import { acpForThread, acpStore, activeLiveAcp, type AcpConversation, type AcpState } from "@/state/acp-state"
import {
  chooseComposerOption,
  composerSettingsInput,
  currentSettingsTarget,
  liveSettingsTarget,
  newTabSettingsTarget,
  settingsConversation,
  settingsTargetKey,
  threadSettingsTarget,
  type ComposerTarget,
} from "@/state/composer-settings"
import { draftText, rememberDraft, rememberDraftPlan } from "@/state/drafts"
import { answerLiveApproval } from "@/state/live-approvals"
import { personMoves } from "@/state/open-when-listed"
import { personNow } from "@/state/screen-origin"
import { shownMode, switchLiveMode, useSwitching } from "@/state/live-mode"
import {
  planChoiceStore,
  rememberReturnMode,
  returnMode,
  setPendingPlan,
  usePlanChoice,
  type NativePlan,
} from "@/state/plan-choice"
import { buildOnce, recordPlanBuild, usePlanBuilds, type PlanBuildTarget } from "@/state/plan-builds"
import { shallowEqual } from "@/state/store"
import { chosenAccessModes, useAccessChoices } from "@/state/access-choices"
import {
  chooseThreadMode,
  providerAccessModes,
  providerDefaultMode,
  savedProviderMode,
  threadAccessMode,
} from "@/state/provider-access"
import { sessionDraftKey } from "@/state/thread-groups"
import { keepDraftBeside, placeOf, showDraftBeside, type SessionPlace } from "@/state/thread-sessions"
import { windowRoutesStore } from "@/state/window-routes"
import type { ThreadsState } from "@/state/thread-state"
import { threadsStore, useThreads } from "@/state/thread-store"
import { threads } from "@/state/threads"

/**
 * Plan mode: the agent investigates and writes a plan before it changes
 * anything, and the plan arrives as a Markdown document to build from. Mako
 * shows one control over two native shapes:
 *
 * - `setting`: the harness plans independently of access (Codex's
 *   collaboration mode), a per-session setting sent with each turn. Planning
 *   with full access stays full access.
 * - `mode`: planning is one of the harness's access modes (Claude's `plan`
 *   permission mode, OpenCode's plan agent, Devin's and Grok's plan modes).
 *   Entering it replaces the access level; leaving returns to the level the
 *   session had.
 *
 * A harness with neither has no plan mode in Mako; Cursor runs as Agent and
 * still proposes plans with its own plan tool.
 */
type PlanControl =
  | { kind: "none" }
  | { kind: "setting"; option: string; active: boolean; locked?: string }
  | { kind: "mode"; mode: LiveSessionMode; active: boolean; locked?: string }

/** Where the session the composer answers is: running, starting, resumed from a thread, or not started. */
type PlanPhase = "live" | "starting" | "thread" | "new"

interface PlanInputs {
  phase: PlanPhase
  options: readonly ModelOption[]
  settings: SessionSettings
  modes: readonly LiveSessionMode[]
  currentMode: string | null
  /** For a session not started, the plan chosen for it; for a starting one, the plan it launched with. */
  chosen?: NativePlan
}

export function planControl(input: PlanInputs): PlanControl {
  const option = input.options.find((entry) => entry.role === "plan" && entry.kind === "boolean")
  const notStarted = input.phase === "new" || input.phase === "starting"
  const starting = input.phase === "starting" ? "Plan mode can change once the session has started." : undefined
  if (option)
    return {
      kind: "setting",
      option: option.id,
      active: notStarted ? input.chosen !== undefined : input.settings.options?.[option.id] === true,
      locked: starting ?? option.disabledReason,
    }
  const mode = input.modes.find((entry) => entry.access === "plan")
  if (!mode) return { kind: "none" }
  return {
    kind: "mode",
    mode,
    active: notStarted ? input.chosen !== undefined : input.currentMode === mode.id,
    locked:
      starting ??
      (input.phase === "live" && mode.enforcement === "launch" ? "Plan mode is set when a session starts." : undefined),
  }
}

export function nativePlan(control: Exclude<PlanControl, { kind: "none" }>): NativePlan {
  return control.kind === "setting" ? { kind: "setting", option: control.option } : { kind: "mode", mode: control.mode.id }
}

/**
 * The access mode a mode-backed plan returns to: the one the running session
 * says Plan replaced, else the level its process launched at, else the one
 * this window saw it leave, else the person's saved level, else the level the
 * harness declares its default; none past that. The session's own word comes
 * first: it holds after a reload, on the web or a phone, and a launch-only
 * harness (OpenCode, Grok) can only return to the level its process launched
 * at. A provider's list of modes is never read for its order: its first level
 * that isn't planning can be its widest (bypass), and leaving plan mode must
 * not hand out more access than anyone chose.
 */
export function leavePlanMode(input: {
  modes: readonly LiveSessionMode[]
  plan: string
  /** The live session's `planReturn`, else its `launchMode`. */
  kept?: string
  remembered?: string
  saved: string | null
  defaulted: string | null
}): string | undefined {
  const usable = (id: string | null | undefined) =>
    id && id !== input.plan && input.modes.some((mode) => mode.id === id) ? id : undefined
  return (
    usable(input.kept) ??
    usable(input.remembered) ??
    usable(input.saved) ??
    usable(input.defaulted)
  )
}

/** Everything a plan toggle needs about one composer target. */
export interface PlanContext extends PlanInputs {
  target: ComposerTarget
  /** The live or starting conversation answering the target. */
  conversation?: string
  /** The mode the live session says leaving Plan returns to (`leavePlanMode`). */
  kept?: string
  saved: string | null
  defaulted: string | null
  control: PlanControl
}

interface PlanSources {
  target: ComposerTarget
  options: readonly ModelOption[]
  settings: SessionSettings
  conversation?: { key: string; starting: boolean; modes?: readonly LiveSessionMode[]; currentMode?: string | null; kept?: string }
  providerModes: readonly LiveSessionMode[]
  threadMode: string | null
  saved: string | null
  defaulted: string | null
  pending?: NativePlan
  launched?: NativePlan
}

function planContext(sources: PlanSources): PlanContext {
  const { target, conversation } = sources
  const phase: PlanPhase = conversation
    ? conversation.starting ? "starting" : "live"
    : target.kind === "thread" ? "thread" : "new"
  const live = phase === "live"
  const inputs: PlanInputs = {
    phase,
    options: sources.options,
    settings: sources.settings,
    modes: live ? (conversation?.modes ?? []) : sources.providerModes,
    currentMode: live
      ? (conversation?.currentMode ?? null)
      : phase === "thread" ? (sources.threadMode ?? sources.saved) : sources.saved,
    chosen: phase === "new" ? sources.pending : phase === "starting" ? sources.launched : undefined,
  }
  const context: PlanContext = { ...inputs, target, conversation: conversation?.key, saved: sources.saved, defaulted: sources.defaulted, control: planControl(inputs) }
  if (live && conversation?.kept) context.kept = conversation.kept
  return context
}

/** What a live session says leaving Plan returns to: the mode Plan replaced, else the level its process launched at. */
function keptMode(session: LiveSessionState): string | undefined {
  return session.planReturn ?? session.launchMode
}

function conversationSource(conversation: AcpConversation | null | undefined, harness: string): PlanSources["conversation"] {
  if (!conversation || liveSettingsTarget(conversation).harness !== harness) return undefined
  return conversation.kind === "live"
    ? { key: conversation.key, starting: false, modes: conversation.session.modes, currentMode: shownMode(conversation.key, conversation.session.currentMode), kept: keptMode(conversation.session) }
    : { key: conversation.key, starting: true }
}

function threadRef(state: ThreadsState, path: string): ThreadRef | undefined {
  return [state.opening?.ref, state.viewing?.ref].find((ref) => ref?.path === path) ??
    state.threads.find((ref) => ref.path === path)
}

/** The plan context of `target` now, outside React. */
export function planContextFor(target: ComposerTarget, conversation = settingsConversation(target)): PlanContext {
  const state = threadsStore.get()
  const { options, resolved } = composerSettingsInput(target)
  const providerModes = providerAccessModes(state, target.harness)
  const choices = planChoiceStore.get()
  const live = conversationSource(conversation, target.harness)
  return planContext({
    target,
    options,
    settings: resolved.settings,
    conversation: live,
    providerModes,
    threadMode: target.kind === "thread" ? threadAccessMode(threadRef(state, target.path), providerModes, target.harness) : null,
    saved: savedProviderMode(chosenAccessModes(), providerModes, target.harness),
    defaulted: providerDefaultMode(state, providerModes, target.harness),
    pending: choices.pending[settingsTargetKey(target)],
    launched: live ? choices.launched[live.key] : undefined,
  })
}

/** The composer's plan context, subscribed to the facts it reads and nothing streaming. */
export function usePlanContext(view: ComposerSettingsView): PlanContext {
  const { target } = view
  const harness = target.harness
  const key = view.conversation
  const kind = useAcp((state) => (key ? state.conversations[key]?.kind : undefined))
  const modes = useAcp((state) => {
    const conversation = key ? state.conversations[key] : undefined
    return conversation?.kind === "live" ? conversation.session.modes : undefined
  })
  const sessionMode = useAcp((state) => {
    const conversation = key ? state.conversations[key] : undefined
    return conversation?.kind === "live" ? conversation.session.currentMode : undefined
  })
  const kept = useAcp((state) => {
    const conversation = key ? state.conversations[key] : undefined
    return conversation?.kind === "live" ? keptMode(conversation.session) : undefined
  })
  // A pick on its way shows as made (`live-mode.ts`).
  const currentMode = useSwitching((state) => (key ? state.pending.get(key)?.mode : undefined)) ?? sessionMode
  const providerModes = useThreads((state) => providerAccessModes(state, harness))
  const threadMode = useThreads((state) =>
    target.kind === "thread" ? threadAccessMode(threadRef(state, target.path), providerModes, harness) : null
  )
  const defaulted = useThreads((state) => providerDefaultMode(state, providerModes, harness))
  const saved = useAccessChoices((choices) => savedProviderMode(choices.modes, providerModes, harness))
  const pending = usePlanChoice((state) => state.pending[settingsTargetKey(target)])
  const launched = usePlanChoice((state) => (key ? state.launched[key] : undefined))
  return planContext({
    target,
    options: view.options,
    settings: view.resolved.settings,
    conversation: key && kind ? { key, starting: kind === "starting", modes, currentMode, kept } : undefined,
    providerModes,
    threadMode,
    saved,
    defaulted,
    pending,
    launched,
  })
}

/** Put the session `context` describes into plan mode or take it out. */
export async function setPlanMode(context: PlanContext, on: boolean): Promise<void> {
  const { control, target } = context
  if (control.kind === "none") throw new Error(`${harnessLabel(target.harness)} has no plan mode in Mako.`)
  if (control.active === on) return
  if (control.locked) throw new Error(control.locked)
  if (context.phase === "new") {
    setPendingPlan(target, on ? nativePlan(control) : null)
    return
  }
  if (control.kind === "setting") {
    chooseComposerOption(target, control.option, on)
    return
  }
  const next = on
    ? control.mode.id
    : leavePlanMode({ modes: context.modes, plan: control.mode.id, kept: context.kept, remembered: returnMode(target), saved: context.saved, defaulted: context.defaulted })
  if (!next) throw new Error("There's no access level to go back to from plan mode. Choose one under Access.")
  if (on && context.currentMode && context.currentMode !== control.mode.id) rememberReturnMode(target, context.currentMode)
  if (context.phase === "live" && context.conversation) {
    if (!hasBridge()) return
    const change = await switchLiveMode(context.conversation, next)
    if (change.kind === "refused") throw new Error(change.reason)
    return
  }
  if (target.kind === "thread") chooseThreadMode({ path: target.path, harness: target.harness }, next, false)
}

/** The palette: flip plan mode for the composer's session. Null when its harness has none. */
export async function togglePlanMode(context = planContextFor(currentSettingsTarget())): Promise<boolean | null> {
  if (context.control.kind === "none") return null
  const on = !context.control.active
  await setPlanMode(context, on)
  return on
}

/* ------------------------------------------------------------------ */
/* Building a plan                                                     */
/* ------------------------------------------------------------------ */

/** Where a plan card was rendered: a live conversation or a catalogued thread. */
export interface PlanSource {
  liveId?: string
  threadPath?: string
}

function sourceConversation(state: AcpState, source: PlanSource): AcpConversation | undefined {
  return (source.liveId ? state.conversations[source.liveId] : undefined) ??
    (source.threadPath ? (acpForThread(state, { path: source.threadPath }) ?? undefined) : undefined)
}

function planIn(blocks: readonly Entry[], id?: string): ProposedPlan | undefined {
  for (let index = blocks.length - 1; index >= 0; index--) {
    const block = blocks[index]
    if (block?.type === "proposed-plan" && (id === undefined || block.id === id)) return block
  }
  return undefined
}

/** The plan of the latest turn: none once a message follows it. */
function pendingIn(blocks: readonly Entry[]): ProposedPlan | undefined {
  for (let index = blocks.length - 1; index >= 0; index--) {
    const block = blocks[index]
    if (block?.type === "user") return undefined
    if (block?.type === "proposed-plan") return block
  }
  return undefined
}

const latestIn = (blocks: readonly Entry[]) => planIn(blocks)?.id

function latestPlan(source: PlanSource, conversation: AcpConversation | undefined): string | undefined {
  const viewing = threadsStore.get().viewing
  return (conversation ? latestIn(conversation.blocks) : undefined) ??
    (source.threadPath && viewing?.ref.path === source.threadPath ? latestIn(viewing.entries) : undefined)
}

/**
 * A plan as its conversation has it now, revised or still streaming, or
 * undefined once neither the open conversation nor the viewed Thread holds it.
 */
export function useSourcePlan(source: PlanSource, id: string): ProposedPlan | undefined {
  const live = useAcp((state) => {
    const conversation = sourceConversation(state, source)
    return conversation ? planIn(conversation.blocks, id) : undefined
  })
  const viewed = useThreads((state) =>
    source.threadPath && state.viewing?.ref.path === source.threadPath ? planIn(state.viewing.entries, id) : undefined
  )
  return live ?? viewed
}

/** The plan waiting on the user in the conversation the composer talks to. */
export interface PlanDecision {
  source: PlanSource
  plan: ProposedPlan
  /** The harness's own approval of this plan, when it waits on one. */
  approval?: LivePermissionRequest
  harness?: string
}

/**
 * The plan of the composer's conversation that still needs a decision: from
 * its latest turn, complete, not built, and either that turn has ended or
 * the harness is waiting on its approval.
 */
export function usePlanDecision(): PlanDecision | null {
  const live = useAcp((state) => {
    const active = activeLiveAcp(state)
    if (!active) return null
    const plan = pendingIn(active.blocks)
    const approval = plan ? planApproval(active, plan) : undefined
    const settled = active.session.status !== "running" && active.session.status !== "starting"
    return {
      liveId: active.session.id,
      harness: active.harness,
      threadPath: active.threadPath,
      plan: plan && (approval || settled) ? plan : undefined,
      approval,
    }
  }, shallowEqual)
  // A viewed Thread other than the live conversation's owns the composer.
  const viewed = useThreads((state) => {
    const viewing = state.viewing
    if (!viewing?.ref.path || (live && viewing.ref.path === live.threadPath)) return null
    const plan = state.run?.status === "running" ? undefined : pendingIn(viewing.entries)
    return { threadPath: viewing.ref.path, plan, harness: viewing.ref.harness }
  }, shallowEqual)
  const plan = viewed ? viewed.plan : live?.plan
  const built = usePlanBuilds((state) => (plan ? state.builds[plan.id] : undefined))
  const viewedPath = viewed?.threadPath
  const liveId = live?.liveId
  const source = useMemo<PlanSource>(
    () => (viewedPath ? { threadPath: viewedPath } : { liveId }),
    [viewedPath, liveId]
  )
  if (!plan || built || plan.status !== "proposed" || plan.truncated) return null
  return viewed
    ? { source, plan, harness: viewed.harness }
    : { source, plan, approval: live?.approval, harness: live?.harness }
}

/** The harness's own "keep planning" answer: a one-time refusal before any lasting one. */
export function planRejection(approval: LivePermissionRequest) {
  return approval.options.find((option) => option.kind === "reject_once") ??
    approval.options.find((option) => option.kind?.startsWith("reject"))
}

/** Whether the harness takes the person's words inside its "keep planning" answer. */
export function planTakesFeedback(approval: LivePermissionRequest): boolean {
  return approval.feedbackOption !== undefined && approval.feedbackOption === planRejection(approval)?.optionId
}

/**
 * Turn down the plan the harness is waiting on, with its own "keep
 * planning" answer. `feedback` goes with it only when `planTakesFeedback`;
 * otherwise the composer sends what was typed as the next message. True when
 * the host took the answer.
 */
export async function keepPlanning(decision: PlanDecision, feedback?: string): Promise<boolean> {
  const approval = decision.approval
  const conversation = sourceConversation(acpStore.get(), decision.source)
  const reject = approval ? planRejection(approval) : undefined
  if (!approval || !conversation || !reject) return false
  const response: LivePermissionResponse = { kind: "choice", optionId: reject.optionId }
  const words = feedback?.trim()
  if (words && planTakesFeedback(approval)) response.feedback = words
  return answerLiveApproval(conversation.key, approval.id, response)
}

/**
 * The newest plan of the conversation a card belongs to. Only it builds in
 * the session that wrote it: that session's context and any approval it
 * waits on belong to its newest plan, so an earlier revision builds only in
 * a new session.
 */
export function useLatestPlan(source: PlanSource): string | undefined {
  const live = useAcp((state) => {
    const conversation = sourceConversation(state, source)
    return conversation ? latestIn(conversation.blocks) : undefined
  })
  const viewed = useThreads((state) =>
    source.threadPath && state.viewing?.ref.path === source.threadPath ? latestIn(state.viewing.entries) : undefined
  )
  return live ?? viewed
}

function planApproval(conversation: AcpConversation | undefined, plan: ProposedPlan): LivePermissionRequest | undefined {
  const permission = conversation?.kind === "live" ? conversation.permission : null
  return permission?.implementsPlan?.plan === plan.id &&
    permission.options.some((option) => option.optionId === permission.implementsPlan?.approve)
    ? permission
    : undefined
}

/** The source's pending native approval implements this plan; Build answers it. */
export function usePlanAwaitingApproval(source: PlanSource, plan: ProposedPlan): boolean {
  return useAcp((state) => planApproval(sourceConversation(state, source), plan) !== undefined)
}

function assertBuildable(plan: ProposedPlan): void {
  if (plan.status !== "proposed" || plan.truncated) throw new Error("Wait for the complete plan before building it.")
}

/**
 * Build the plan in the session that wrote it: answer its native plan
 * approval when it is waiting on one, else leave plan mode and send the
 * implementation request with the whole plan attached. The composer's draft
 * is untouched.
 */
export async function buildPlan(source: PlanSource, plan: ProposedPlan): Promise<void> {
  assertBuildable(plan)
  // Its request goes once plan mode is off and the build is claimed, seconds later on a slow link: as the person's
  // while they opened nothing since (`Origin`).
  const by = personNow()
  const conversation = sourceConversation(acpStore.get(), source)
  const approval = planApproval(conversation, plan)
  if (conversation && approval?.implementsPlan) {
    await answerLiveApproval(conversation.key, approval.id, { kind: "choice", optionId: approval.implementsPlan.approve })
    return
  }
  const latest = latestPlan(source, conversation)
  if (latest !== undefined && latest !== plan.id)
    throw new Error("This is an earlier revision. Build it in a new session from the plan's menu.")
  if (conversation?.kind === "live" && conversation.permission?.implementsPlan)
    throw new Error("The agent is waiting on its newest plan. Build or answer that one first.")
  const ref = source.threadPath ? threadRef(threadsStore.get(), source.threadPath) : undefined
  const target = conversation ? liveSettingsTarget(conversation) : ref ? threadSettingsTarget(ref) : undefined
  if (!target) throw new Error("Open the plan's conversation before building it.")
  const context = planContextFor(target, conversation)
  if (context.control.kind !== "none") await setPlanMode(context, false)
  const request = appendPlanContext(proposedPlanReply(plan, "implement"), [plan])
  const sent = conversation
    ? await buildOnce(plan, { conversation: conversation.key }, () => {
        if (acpStore.get().activeKey !== conversation.key) acp.activate(by, conversation.key, false)
        return acp.send(by, request)
      })
    : ref ? await buildOnce(plan, { thread: ref.path }, () => threads.reply(by, ref, request, [])) : false
  if (!sent) throw new Error("The implementation request was not sent.")
}

/** An agent's plan mode, and the mode leaving it returns to (`leavePlanMode`), if it plans through a mode. */
function planLeaving(target: ComposerTarget, conversation?: AcpConversation): { plan: string; to?: string } | undefined {
  const context = planContextFor(target, conversation)
  const { control } = context
  if (control.kind !== "mode") return undefined
  return { plan: control.mode.id, to: leavePlanMode({ modes: context.modes, plan: control.mode.id, kept: context.kept, remembered: returnMode(target), saved: context.saved, defaulted: context.defaulted }) }
}

/**
 * A build's place, out of plan mode: its Thread's access, except plan mode, which gives way to the mode leaving it
 * returns to (`leavePlanMode`), or to the default for new conversations where there's none. The planning session runs
 * in plan mode, and so may a tab the Thread kept (pressed + while planning): a tab started there would plan again. That
 * tab is judged by its own agent's plan mode, which a pick in it can make another than the build's.
 */
function outOfPlan(place: SessionPlace, target: ComposerTarget, conversation: AcpConversation | undefined): SessionPlace {
  const own = planLeaving(target, conversation)
  const planning = own !== undefined && place.access?.harness === target.harness && place.access.mode === own.plan
  return {
    ...place,
    access: !planning ? place.access : own.to ? { harness: target.harness, mode: own.to } : undefined,
    outOfPlan: (harness, access) => {
      if (access.harness !== harness) return undefined
      const leaving = harness === target.harness ? own : planLeaving(newTabSettingsTarget(harness))
      if (!leaving || access.mode !== leaving.plan) return undefined
      return { access: leaving.to ? { harness, mode: leaving.to } : undefined }
    },
  }
}

/**
 * Record the plans a sent message builds: those attached to it whose
 * implementation request the message still carries. A revision request
 * attaches the plan too, and builds nothing.
 */
export function recordSentPlanBuilds(text: string, plans: readonly ProposedPlan[] | undefined, target: PlanBuildTarget): void {
  for (const plan of plans ?? [])
    if (text.includes(proposedPlanReply(plan, "implement"))) recordPlanBuild(plan, target)
}

/**
 * Build the plan in a new session of the same Thread. The planning session
 * is settled first — a turn still running or waiting on its plan approval is
 * stopped — so it cannot carry on beside the build. The new tab opens beside
 * the plan's own Thread, whatever is on screen, with the implementation
 * request and the plan attached, not in plan mode, on the same agent; pick
 * another before sending if you like.
 */
export async function buildPlanInNewSession(source: PlanSource, plan: ProposedPlan): Promise<void> {
  assertBuildable(plan)
  // The press's own origin, taken before the stop it waits on (`personMoves`).
  const by = personNow()
  // A window that routes (the web desk) draws none of the desktop's new tabs: refused before the planning turn stops.
  if (windowRoutesStore.get().routes) throw new Error("This window can't open a new session beside it. Build it here instead.")
  const conversation = sourceConversation(acpStore.get(), source)
  const ref = source.threadPath ? threadRef(threadsStore.get(), source.threadPath) : undefined
  // The agent it replies through (`replyAgent`), which the tab starts on too: plan mode is left for that one.
  const target = conversation ? liveSettingsTarget(conversation) : ref ? threadSettingsTarget(ref) : undefined
  // The plan's own Thread, read from the plan, never the screen: a plan's tab stays open over other Threads.
  const thread = placeOf(conversation, ref)
  if (!thread) throw new Error("This conversation isn't in a Thread, so there's no place to start one beside it.")
  const place = target ? outOfPlan(thread, target, conversation) : thread
  // Stopping a running turn takes seconds on a slow link. It stops that conversation by its key, so nothing here moves
  // the screen; whatever the person opens meanwhile stays, and the build waits as a new tab beside the plan's Thread.
  const person = personMoves(by)
  try {
    if (conversation?.kind === "live" && (conversation.session.status === "running" || conversation.permission))
      await acp.cancelConversation(conversation.key)
  } finally {
    person.stop()
  }
  const shown = !person.moved()
  const draft = shown ? showDraftBeside(by, place) : keepDraftBeside(place)
  const key = sessionDraftKey(draft)
  if (!key) throw new Error("The draft beside this Thread didn't open.")
  // Plan mode stays off where the tab will start, shown now or opened later.
  if (draft.harness) setPendingPlan(newTabSettingsTarget(draft.harness), null)
  rememberDraftPlan(key, plan)
  const request = proposedPlanReply(plan, "implement")
  const current = draftText(key)
  if (!current.includes(request)) rememberDraft(key, current.trim() ? `${current}\n\n${request}` : request)
  if (shown) window.dispatchEvent(new CustomEvent("mako:focus-composer"))
}
