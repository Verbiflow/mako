import { useCloudHold } from "@/state/cloud-recovery"
import { CloudRecoveryLine } from "./cloud-recovery-line"
import { COMPOSER_COLUMN } from "@/components/composer/composer-frame"
import { useMoveInFlight } from "@/state/cloud-moves"
import { useHarnessIdentity, useHarnessLabels } from "@/lib/harness-label"
import { everyWhileShown } from "@/lib/window-shown"
import { quietly } from "@/lib/quiet-retry"
import { latestPendingQuestion } from "@mako/host/contracts/live-questions"
import { promptAuthors } from "@/state/person-prompts"
import { carriedHistories, promptDelivery, recoveriesByPlace, makoPrompts, turnStops } from "@/state/prompt-delivery"
import { FailureRow } from "@/components/transcript/failure-row"
import { FailedRequestsContext } from "@/components/transcript/failed-requests"
import { agentActivity, copyComing, startLabel, switchLabel } from "@/state/agent-activity"
import { useProviders } from "@/state/providers"
import { shallowEqual } from "@/state/store"
import { ActivityMark } from "@/components/ui/activity-mark"
import { useLasting } from "@/components/ui/use-lasting"
import { Shimmer } from "@/components/ui/shimmer"
import { durationText } from "@mako/sessions/events"
import { useHostConnection } from "@/state/host-connection"
import { MendLine } from "@/components/ui/kit"
import { copyRefusals } from "@mako/host/contracts/copy-history"
import { hydrateLive, loadEarlierLive, retryLiveRead, useLiveFailures } from "@/state/live-recovery"
import { CATCH_UP_STALLED, CATCHING_UP, useRepairStalled } from "@/state/transcript-owner"
import { continueTurn, turnUnderWay } from "@/state/acp-queue"
import { checkStart, skipWorktree } from "@/state/acp-start"
import { WorktreeOpening } from "@/components/viewer/worktree-opening"
import { rowThread, useThreadGroups } from "@/state/thread-groups"
import { useStartedWorktree } from "@/state/worktrees"
import { BackgroundWorkLine } from "./background-work-line"
import { TurnWaitLineView } from "./turn-wait-line"
import { ShiverCard } from "./shiver-card"
import { ActivityPill, WaitingLine } from "./waiting-line"
import { useEffect, useMemo, useState } from "react"
import { ConversationTimeline } from "@/components/transcript/conversation-timeline"
import { useKeptEntries } from "@/components/transcript/use-kept-entries"
import { usePacedProjection } from "./paced-projection"
import { acp, acpStore, activeLiveAcp, useAcp } from "@/state/acp"
import { heldAnswerWords, takeBackAnswer, useAnswerHeld, useAnswerSending } from "@/state/live-approvals"
import { awaitingPeerHistory } from "@/state/acp-state"
import { scopedAcp, scopedLiveAcp, useConversationScope } from "@/state/conversation-scope"
import { useThreads } from "@/state/threads"
import { asksInSession, descriptorFor } from "@/state/descriptors"
import { usePlanDecision } from "@/state/plan-mode"
import { viewerHandedOff } from "@/state/thread-viewing"
import type { LivePermissionRequest, LiveRequest } from "@/lib/types"
import { usageLimitSources } from "@/state/usage-limit-wait"
import { quietRequests, withoutQuietRuns, withoutWaitingLimitNotes } from "@/lib/exchanges"
import { harnessLabel } from "@/lib/harness-label"
import { cn } from "@/lib/utils"
import { bareCommand, identifyTool } from "@mako/sessions/tool-identity"
import { ToolGlyph } from "@/components/transcript/tool-views"
import {
  CheckCheckIcon,
  CheckIcon,
  CircleAlertIcon,
  PlayIcon,
  ShieldQuestionIcon,
  XIcon,
} from "lucide-react"
import { Orb } from "@/components/ui/orb/orb"
import { AgentAsksSlot } from "@/components/composer/agent-asks-slot"
import { AskCard, AskChoice, AskQuiet } from "@/components/composer/ask-stepper"
import { QuestionFormSlot } from "@/components/composer/question-form-slot"
import { ExitScene } from "@/components/ui/exit"
import { useExit } from "@/components/ui/exit-motion"

/**
 * A foreign agent, live.
 *
 * This is the difference between reading another harness's session and
 * *driving* it: tokens stream as they are generated, tool calls appear as
 * they run, and when the agent wants a permission its mode does not grant,
 * the question lands here — with the agent's own options, not a yes/no we
 * invented. A Claude Code thread opened this way is the same session its CLI
 * would resume, not a copy. The one composer below the column does the
 * talking; this surface is the transcript, the permission question, and the
 * agent's own modes.
 */

const EMPTY_QUEUE: never[] = []
const NO_RECOVERIES = { onTurns: new Map<string, LiveRequest>(), apart: EMPTY_QUEUE }

/**
 * `asks`: whether the panel draws the agent's approval and question under the transcript. The phone pins them in its
 * own dock above its composer instead (`web-client/dock.tsx`), and says so with `false`. `compact`: the phone's Shiver
 * card in reach of a thumb, where the panel has one.
 */
export function AcpPanel({ asks = true, compact = false }: { asks?: boolean; compact?: boolean } = {}) {
  const scope = useConversationScope()
  const session = useAcp((state) => scopedLiveAcp(state, scope)?.session ?? null)
  const starting = useAcp((state) => scopedAcp(state, scope)?.kind === "starting")
  // The reader was already looking at this conversation's history when it
  // went live: the same turns stay where they are, so the panel does not
  // arrive as a new surface. Read once per conversation, so moving focus
  // between panes never replays the entrance while switching to another
  // conversation still plays it. The timeline owns the entrance; a second
  // one on this frame compounded its fade.
  const identity = useAcp((state) => scopedAcp(state, scope)?.draftKey)
  const inPlace = useContinuedInPlace()
  const [arrival, setArrival] = useState({ identity, continued: inPlace })
  if (arrival.identity !== identity) setArrival({ identity, continued: inPlace })
  const continued = arrival.identity === identity ? arrival.continued : inPlace

  if (starting) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-surface">
        <Blocks starting continued={continued} compact={compact} />
      </div>
    )
  }
  if (!session) return null

  return (
    <div data-live-conversation={session.id} className="flex min-h-0 flex-1 flex-col bg-surface">
      <Blocks continued={continued} compact={compact} />
      {/* What the agent asks sits over the composer in its column, edge to edge with its box, not across the pane. */}
      <div className={COMPOSER_COLUMN}>
        <div className="mx-3">
          <CloudRecoveryLine key={session.id} id={session.id} />
          <RefreshConversation id={session.id} />
          {scope ? (
            <PaneWaiting />
          ) : !asks ? null : (
            // Another conversation in this pane puts its asks away at once; one answered here leaves (`exit.tsx`).
            <ExitScene scene={session.id}>
              <Permission />
              <SessionQuestion />
              <AgentAsksSlot />
            </ExitScene>
          )}
        </div>
      </div>
    </div>
  )
}

function RefreshConversation({ id }: { id: string }) {
  const failed = useLiveFailures((state) => state.byId.get(id))
  const device = useAcp((state) => {
    const conversation = state.conversations[id]
    return conversation?.parent && conversation.elsewhere
  })
  const reading = useAcp(state => awaitingPeerHistory(state.conversations[id]))
  // A page this window kept is drawn while the owner answers: a line under it would go as the answer lands and move
  // every turn on screen, and the composer already says it's loading.
  const drawn = useAcp((state) => {
    const conversation = state.conversations[id]
    return conversation?.kind === "live" && (Boolean(conversation.base?.entries.length) || conversation.blocks.length > 0)
  })
  const connected = useHostConnection((state) => state.kind === "connected")
  const held = useCloudHold(id)
  const stalled = useRepairStalled()
  if (held || !connected) return null
  if (!failed) return reading && !drawn ? (
    <p role="status" className="py-2 text-center text-label text-faint">Loading history from {reading}…</p>
  ) : null
  // Refused while this computer reads the account's list again: it loads by itself once it has, with nothing to press,
  // unless that read stalled: then reading it again reads the list again too (`repairStalled`).
  if (failed.waiting && stalled) return <MendLine className="justify-center py-2" mend={{
    line: CATCH_UP_STALLED,
    label: "Try again",
    run: () => { void hydrateLive(id, false, false, false, "retry") },
  }} />
  if (failed.waiting) return drawn ? null : (
    <p role="status" data-view-waiting className="py-2 text-center text-label text-faint">{CATCHING_UP}</p>
  )
  if (device && failed.description.includes(copyRefusals.none(device)))
    return <MendLine className="justify-center py-2" mend={{
      line: `${device} is off. This Fin will load when it reconnects.`,
      label: "Try again",
      run: () => { void hydrateLive(id, false, false, false, "retry") },
    }} />
  if (reading && !failed.transient)
    return <MendLine className="justify-center py-2" mend={{
      line: `Couldn’t load history from ${reading}.`,
      label: "Try again",
      run: () => { void hydrateLive(id, false, false, false, "retry") },
    }} />
  if (!failed.transient) return null
  return <MendLine className="justify-center py-2" mend={{
    line: "Couldn’t refresh this conversation.",
    label: "Try again",
    run: () => retryLiveRead(id),
  }} />
}

function useContinuedInPlace(): boolean {
  const scope = useConversationScope()
  const threadPath = useAcp((state) => scopedAcp(state, scope)?.threadPath)
  const viewed = useThreads((state) => threadPath !== undefined && state.viewing?.ref.path === threadPath)
  // A pane opening beside another grows in; its transcript doesn't enter again.
  // The viewer may already have let go of the transcript in the same update
  // that mounted this panel, so its handoff counts as having viewed it.
  return scope !== null || viewed || viewerHandedOff(threadPath)
}

/** A pane without focus says the agent is waiting; the answer is given once the pane has focus. */
function PaneWaiting() {
  const scope = useConversationScope()
  const waiting = useAcp((state) => {
    const live = scopedLiveAcp(state, scope)
    if (!live) return false
    return Boolean(live.permission) || Boolean(live.control && latestPendingQuestion(live.control, live.requests ?? EMPTY_QUEUE))
  })
  if (!waiting) return null
  return (
    <p className="flex shrink-0 items-center gap-1.5 px-4 py-2 text-label text-attention">
      <ShieldQuestionIcon className="size-3.5 shrink-0" />
      Waiting for your answer. Click here to answer.
    </p>
  )
}

/**
 * The top of a conversation whose earlier turns the host reads from their
 * session rather than its journal: a read under way, or one that found
 * nothing. Holds the history edge's single row.
 */
function HistoryReadNote({ state }: { state: "reading" | { failed: string } }) {
  if (state === "reading")
    return (
      <span role="status" className="animate-enter mx-auto flex items-center gap-2 text-label text-faint">
        <Orb state="breathing" size={20} />
        <span>Reading earlier turns…</span>
      </span>
    )
  return (
    <span title={state.failed} className="animate-enter mx-auto flex min-w-0 items-center gap-1.5 text-label text-caution">
      <CircleAlertIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">Couldn’t read the earlier turns. New messages still continue this conversation.</span>
    </span>
  )
}

function Blocks({ starting = false, continued = false, compact = false }: { starting?: boolean; continued?: boolean; compact?: boolean }) {
  const scope = useConversationScope()
  const session = useAcp((state) => scopedLiveAcp(state, scope)?.session ?? null)
  // Paced while an answer streams: each batch the host sends drew the whole transcript again.
  const projection = usePacedProjection(scope)
  const history = useAcp((state) => scopedAcp(state, scope)?.base)
  const historyWindow = useAcp((state) => scopedAcp(state, scope)?.history)
  // Stable from the first keystroke of a start through promotion and any
  // later binding: the transcript keeps its scroll position and its turns.
  const identity = useAcp((state) => scopedAcp(state, scope)?.draftKey ?? "none")
  const requests = useAcp((state) => scopedAcp(state, scope)?.requests ?? EMPTY_QUEUE)
  const copy = useAcp(state => scopedLiveAcp(state, scope)?.copy)
  const sessionId = session?.id
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const loadEarlier = useMemo(
    () =>
      sessionId === undefined
        ? undefined
        : async () => {
            setLoadingEarlier(true)
            try {
              await quietly("earlier turns", () => loadEarlierLive(sessionId))
            } catch (error) {
              // Still offered: reaching the top asks again. The host's words go to its log.
              console.warn(`Earlier turns didn't load ${JSON.stringify({ error: error instanceof Error ? error.message : String(error) })}`)
            } finally {
              setLoadingEarlier(false)
            }
          },
    [sessionId]
  )
  const preparing = useAcp((state) => {
    const current = scopedLiveAcp(state, scope)
    return Boolean(
      current &&
      (current.requests?.some((request) => request.status === "dispatching") ||
        promptDelivery(current).starting)
    )
  })
  const running =
    starting ||
    preparing ||
    session?.status === "starting" ||
    session?.status === "running"
  // Each of these is made again whenever the requests change (a turn starting, ending, settling its changes), and
  // kept as the objects they were for the turns they say the same of: a new object drew that turn again.
  const moving = useMoveInFlight(sessionId)
  const interruptedRequests = useKeptEntries(useMemo(() => turnStops(requests, running, moving), [requests, running, moving]))
  const earlierRequests = useAcp((state) => scopedLiveAcp(state, scope)?.history?.earlierRequests)
  // Only a conversation with a message to recover reads its turns for where each was said, and only it follows them:
  // the blocks change with every batch the host sends.
  const recovering = requests.some((request) => request.status === "failed" || request.status === "uncertain" || request.status === "interrupted")
  const blocks = useAcp((state) => (recovering ? scopedLiveAcp(state, scope)?.blocks : undefined) ?? EMPTY_QUEUE)
  const recoveries = useMemo(
    () => recovering ? recoveriesByPlace({ blocks, history: earlierRequests ? { earlierRequests } : undefined, requests, copy }) : NO_RECOVERIES,
    [recovering, blocks, earlierRequests, requests, copy]
  )
  const authors = useKeptEntries(useMemo(() => promptAuthors(requests), [requests]), Object.is)
  const madeByMako = useKeptEntries(useMemo(() => makoPrompts(requests), [requests]))
  const carried = useKeptEntries(useMemo(() => carriedHistories(requests), [requests]))
  const askedAt = useKeptEntries(useMemo(() => new Map(requests.flatMap((request) => (request.createdAt === undefined ? [] : [[request.id, request.createdAt] as const]))), [requests]), Object.is)
  // The turn the person's newest message opened: not one Mako or an agent sent, nor a digest of Fins' news.
  const sentId = useMemo(() => {
    const sent = requests.findLast((request) => (!request.actor || request.actor.kind === "person") && !request.digest && !request.joined?.length && !request.continues)
    return sent ? `acp-request-${sent.id}` : undefined
  }, [requests])
  const waitingLimits = useMemo(() => copy ? new Set<string>() : usageLimitSources(requests), [requests, copy])
  // An automation's quiet run in a standing Thread is folded out of what's drawn (`LiveRequest.quiet`).
  const quietKey = useMemo(() => [...quietRequests(requests)].join(" "), [requests])
  const quiet = useMemo(() => new Set(quietKey ? quietKey.split(" ") : []), [quietKey])
  const exchanges = useMemo(() => withoutWaitingLimitNotes(withoutQuietRuns(projection?.exchanges ?? EMPTY_QUEUE, quiet), waitingLimits), [projection?.exchanges, quiet, waitingLimits])
  const unread = useAcp((state) => scopedLiveAcp(state, scope)?.hydrated === false)
  const lastExchangeId = exchanges.at(-1)?.id
  const row = useAcp((state) => {
    const current = scopedAcp(state, scope)
    return { threadId: current?.threadId, sessionId: current?.sessionId, cwd: scopedLiveAcp(state, scope)?.session.cwd ?? current?.cwd }
  }, shallowEqual)
  const worktree = useStartedWorktree(useThreadGroups((state) => rowThread(row, state.threadOf)), row.cwd)
  const historyState = useAcp((state) => {
    const current = scopedAcp(state, scope)
    if (!current?.baseSource || current.hydrated === false || current.base) return null
    return current.historyFailure ? { failed: current.historyFailure } : "reading"
  }, shallowEqual)
  const historyNote = historyState ? <HistoryReadNote state={historyState} /> : null

  return (
    <FailedRequestsContext value={recoveries.onTurns}>
    <ConversationTimeline
      source={{ liveId: sessionId, historyFrom: historyWindow ? { blocks: historyWindow.blockStart, base: history?.start ?? 0 } : undefined }}
      identity={identity}
      entrance={!continued}
      hasEarlier={Boolean(historyWindow?.before || history?.hasEarlier)}
      loadingEarlier={loadingEarlier}
      onLoadEarlier={loadEarlier}
      exchanges={exchanges}
      streamingId={running ? lastExchangeId : undefined}
      interruptedRequests={interruptedRequests}
      makoPrompts={madeByMako}
      promptAuthors={authors}
      carriedHistories={carried}
      askedAt={askedAt}
      sentId={sentId}
      failedId={session?.status === "failed" ? lastExchangeId : undefined}
      opening={historyNote ?? (worktree?.start ? <WorktreeOpening worktree={worktree} start={worktree.start} /> : undefined)}
      empty={unread ? null : historyState === "reading" ? (
        <div className="mx-auto flex w-full max-w-content px-6 py-6 pt-14">{historyNote}</div>
      ) : (
        <div className="mx-auto flex w-full max-w-content flex-col gap-4 px-6 py-6">
          {historyNote}
          <p className="pt-8 text-center text-ui leading-relaxed text-faint">
            {copy ? "No conversation history is available in this copy." : session?.status === "failed"
              ? requests.some((request) => request.status === "failed" || request.status === "uncertain")
                ? "Saved conversation"
                : session.error || "The provider could not open this session."
              : session?.connection === "disconnected"
                ? "Saved conversation. The provider is not currently connected."
                : running
                  ? "Connecting to the provider. Your message is being kept until it is ready."
                  : "The session is loaded. Anything you send continues it — same conversation, same working directory."}
          </p>
          <AcpActivity
            running={running}
            starting={starting || session?.status === "starting"}
            preparing={preparing && session?.status !== "running"}
          />
        </div>
      )}
      beside={<ActivityPill />}
      footer={
        <>
          {sessionId && recoveries.apart.length ? (
            <div className="flex flex-col gap-3">
              {recoveries.apart.map((request) => (
                <FailureRow key={request.id} conversationId={sessionId} request={request} quoted />
              ))}
            </div>
          ) : null}
          <AcpActivity
            running={running}
            starting={starting || session?.status === "starting"}
            preparing={preparing && session?.status !== "running"}
            hosted={exchanges.length > 0}
          />
          {/* The Fins stand through every turn and transition; only the background line waits for the turn's end. */}
          {/* What an Apex waits on, by name, once its turn has ended; the card under it is every Fin as it stands. */}
          {running ? null : <WaitingLine />}
          <ShiverCard compact={compact} fallback={running ? null : <BackgroundWorkLine />} />
          {/* The wait its agent armed for when its turn ends: said once the turn has. */}
          {running ? null : <TurnWaitLineView />}
        </>
      }
    />
    </FailedRequestsContext>
  )
}

/**
 * What a conversation is doing before its turn can say it: starting the
 * harness, making its worktree, sending. Once a turn is on screen
 * (`hosted`), its own live row says what it is doing (`live-step.tsx`), so
 * this row speaks only for those waits; with no turn yet it says it all.
 */
function AcpActivity({
  running,
  starting = false,
  preparing = false,
  hosted = false,
}: {
  running: boolean
  starting?: boolean
  preparing?: boolean
  hosted?: boolean
}) {
  const scope = useConversationScope()
  const activityAt = useAcp((state) => scopedLiveAcp(state, scope)?.activityAt)
  const quietForMs = useQuietFor(running ? activityAt : undefined)
  const making = useAcp((state) => {
    const current = scopedAcp(state, scope)
    return current?.kind === "starting" && current.worktree === "making" ? current.key : undefined
  })
  const worktreeStep = useAcp((state) => {
    const current = scopedAcp(state, scope)
    return current?.kind === "starting" ? current.worktreeStep : undefined
  })
  const makingWorktree = useLasting(making, MAKING_WORKTREE_SHOWN_AFTER_MS)
  // The message being sent waits for this Mac to hear its account after it was away (`LiveRequest.ownerCheck`).
  const checkingFor = useAcp((state) => {
    const live = scopedLiveAcp(state, scope)
    const next = live ? promptDelivery(live).starting : null
    return next?.ownerCheck ? next.id : undefined
  })
  const checkingOwner = useLasting(checkingFor, OWNER_CHECK_SHOWN_AFTER_MS)
  const conversationKey = useAcp((state) => scopedAcp(state, scope)?.key)
  const slowWorktree = useLasting(making, SLOW_WORKTREE_MS)
  const labels = useHarnessLabels()
  // Mako's copy of the harness, while a start waits for it to come down: its row says how far it got.
  const startingHarness = useAcp((state) => {
    const current = scopedAcp(state, scope)
    return current?.kind === "starting" ? current.harness : current?.kind === "live" ? current.session.harness : undefined
  })
  const copy = useProviders((state) => startingHarness ? copyComing(state.runtimeUpdates?.[startingHarness]) : undefined, shallowEqual)
  const startingAs = useAcp((state) => {
    const current = scopedAcp(state, scope)
    if (current?.kind === "starting") return startLabel(labels[current.harness], current.cloudStep, copy)
    return current?.kind === "live" ? startLabel(labels[current.session.harness], undefined, copy) : undefined
  })
  const switching = useAcp((state) => {
    const live = scopedLiveAcp(state, scope)
    return live ? switchLabel(live, (harness) => labels[harness]) : undefined
  })
  const activity = useAcp((state) => {
    const live = scopedLiveAcp(state, scope)
    const approval = live?.control?.approvalResponses?.find(receipt => receipt.id === live.permission?.id)
    // The approval notice, or the plan bar for a plan's approval, owns this
    // status; do not repeat it in the transcript.
    if (approval || live?.permission?.implementsPlan) return { kind: "idle" as const, label: "" }
    const switchingAccount = Boolean(live?.requests?.some((request) => request.status === "queued" && request.accountSwitch))
    return agentActivity({ blocks: live?.blocks ?? EMPTY_QUEUE, waiting: Boolean(live?.permission), connecting: starting, starting: startingAs, switching, makingWorktree, worktreeStep, preparing, checkingOwner, switchingAccount, quietForMs, native: live?.nativeActivity, harness: live?.session.harness })
  }, shallowEqual)
  const uncertain = useAcp(state => {
    const current = scopedAcp(state, scope)
    return current?.kind === "starting" && current.unconfirmedStart ? current.key : undefined
  })
  const held = useCloudHold(conversationKey)
  const waiting = running && activity.kind === "connecting" && !uncertain && !held
  // The wait ended (it started, or the send went): the next one is timed afresh.
  useEffect(() => {
    if (!waiting && conversationKey) waitsBegan.delete(conversationKey)
  }, [waiting, conversationKey])
  if (uncertain) return (
    <div role="status" className="flex min-h-8 items-center gap-2 text-ui text-muted-foreground">
      {held ? "This cloud Thread needs recovery. Its start wasn’t confirmed." : "Waiting for confirmation that the Thread started"}
      <button type="button" className="pressable px-2 py-1 text-label text-foreground hover:bg-fill-hover" onClick={() => checkStart(uncertain)}>
        Check status
      </button>
    </div>
  )
  return !held && running && activity.kind !== "responding" && activity.kind !== "idle" && (!hosted || activity.kind === "connecting") ? (
    <div role="status" data-agent-activity={activity.kind} className="flex min-h-8 min-w-0 items-center gap-2 py-1 text-ui text-muted-foreground">
      <ActivityMark state={activity.kind} size={20} />
      {activity.since === undefined ? (
        <>
          <span key={activity.label} className="truncate animate-in fade-in-0 duration-200 ease-[var(--ease-out)]">{activity.label}</span>
          {activity.kind === "connecting" && !making ? <WaitClock waitKey={conversationKey} /> : null}
          {making && slowWorktree && (
            <button
              type="button"
              onClick={() => skipWorktree(making)}
              className="pressable ml-1 shrink-0 px-1.5 py-0.5 text-label text-faint animate-in fade-in-0 duration-200 ease-[var(--ease-out)] hover:bg-fill-hover hover:text-foreground"
            >
              Use the project folder instead
            </button>
          )}
        </>
      ) : (
        <span data-native-activity className="flex min-w-0 items-baseline gap-1">
          <Shimmer text={activity.label} className="shrink-0" />
          {activity.detail ? <span className="truncate text-faint">· {activity.detail}</span> : null}
          <NativeClock since={activity.since} retryAt={activity.retryAt} />
        </span>
      )}
    </div>
  ) : null
}

/** A wait this short reads as instant and shows no clock; one longer shows how long, and past `WAIT_LONG_MS`, that it is. */
const WAIT_CLOCK_MS = 3_000
const WAIT_LONG_MS = 20_000
/**
 * When each conversation began waiting to start or send, kept across the panel's remounts (a tab switch), so a wait
 * that goes on isn't shown as just begun. One per conversation; cleared when the wait ends.
 */
const waitsBegan = new Map<string, number>()

/**
 * How long a start or a send has waited, for a person: nothing for the first seconds, then a quiet count, then that
 * it's taking longer than usual. A cloud Thread waking or starting reads like any other wait: never its machinery.
 */
function WaitClock({ waitKey }: { waitKey: string | undefined }) {
  const [now, setNow] = useState(() => Date.now())
  const began = waitKey ? (waitsBegan.get(waitKey) ?? now) : now
  useEffect(() => {
    if (waitKey && !waitsBegan.has(waitKey)) waitsBegan.set(waitKey, began)
    return everyWhileShown(1_000, () => setNow(Date.now()))
  }, [waitKey, began])
  const waited = now - began
  if (waited < WAIT_CLOCK_MS) return null
  return (
    <span className="flex min-w-0 shrink items-baseline gap-1 text-faint animate-in fade-in-0 duration-200 ease-[var(--ease-out)]">
      {waited >= WAIT_LONG_MS ? <span className="truncate">· taking longer than usual</span> : null}
      <span className="tabular shrink-0">· {durationText(waited)}</span>
    </span>
  )
}

/**
 * How long the provider has been at it, or how long until its next attempt.
 * Only this span ticks, once a second, while the row is shown.
 */
function NativeClock({ since, retryAt }: { since: number; retryAt?: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => everyWhileShown(1_000, () => setNow(Date.now())), [])
  const text = retryAt !== undefined && retryAt > now
    ? `next try in ${durationText(retryAt - now + 999)}`
    : now - since >= 1_000 ? durationText(now - since) : undefined
  return text ? <span className="tabular shrink-0 text-faint">· {text}</span> : null
}

/** A spare worktree is ready in well under this; only a checkout made on the spot is worth naming. */
const MAKING_WORKTREE_SHOWN_AFTER_MS = 400
/** A start still making its worktree after this offers to go ahead in the project folder. */
const SLOW_WORKTREE_MS = 2_000
/** The account's word after a wake usually comes in a second or so; a message waiting longer says what it waits for. */
const OWNER_CHECK_SHOWN_AFTER_MS = 600

/** Time since `activityAt`, read again when it moves and every few seconds while it is set. */
function useQuietFor(activityAt: number | undefined): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (activityAt === undefined) return
    const read = () => setNow(Date.now())
    const first = setTimeout(read, 0)
    const stop = everyWhileShown(5_000, read)
    return () => {
      clearTimeout(first)
      stop()
    }
  }, [activityAt])
  return activityAt === undefined ? 0 : Math.max(0, now - activityAt)
}

/**
 * The agent's question, with the agent's answers.
 *
 * Choices and structured questions come from the agent and render without
 * inventing a second permission vocabulary. This should read as a question,
 * not an alert.
 */
function Permission() {
  const permission = useAcp((state) => activeLiveAcp(state)?.permission ?? null)
  const receipt = useAcp(state => {
    const live = activeLiveAcp(state)
    return live?.control?.approvalResponses?.find(item => item.id === live.permission?.id)
  })
  // The process that asked has exited: the host marks it, and a dropped connection says so before the host does.
  const gone = useAcp((state) => Boolean(activeLiveAcp(state)?.permission?.gone) || activeLiveAcp(state)?.session.connection === "disconnected")
  // A plan approval is answered from the plan bar above the composer.
  const planApproval = usePlanDecision()?.approval?.id
  // Answered, it leaves as it hides; a refusal that renews it brings it back (`exit.tsx`).
  const exit = useExit<HTMLDivElement>(permission ? `permission:${permission.id}` : undefined, { transcript: true, hidden: Boolean(receipt) })
  if (!permission || planApproval === permission.id) return null
  if (gone) return <GonePermission permission={permission} />
  // Keep a structured draft mounted while its answer is in flight. A proven
  // refusal can renew the public occurrence without clearing the user's input.
  return <div ref={exit} hidden={Boolean(receipt)}>
    <PermissionInput key={permission.origin ? JSON.stringify(permission.origin) : permission.id} permission={permission} />
  </div>
}

/**
 * A request whose agent process has gone: no answer can reach it, so it
 * offers none. It says so, names what was asked, and offers what still
 * works: Continue turn starts the agent again on this turn, which asks
 * again if it still needs to; Stop puts the request away.
 */
export function GonePermission({ permission }: { permission: LivePermissionRequest }) {
  useHarnessIdentity()
  const key = useAcp((state) => activeLiveAcp(state)?.key)
  const harness = useAcp((state) => activeLiveAcp(state)?.harness)
  const canceling = useAcp((state) => activeLiveAcp(state)?.canceling ?? false)
  // While a turn runs nothing is to be picked up: Continue turn would only queue Mako's words behind it.
  const underWay = useAcp((state) => {
    const live = activeLiveAcp(state)
    return live ? turnUnderWay(live) : false
  })
  const moving = useMoveInFlight(key)
  const [continuing, setContinuing] = useState(false)
  const provider = harness ? harnessLabel(harness) : "The agent"
  const tool = identifyTool({ acpKind: permission.kind, title: permission.title })
  const makoTool = tool.server === "mako" && tool.kind === "mcp" ? tool.label : undefined
  const exit = useExit<HTMLDivElement>(`permission-gone:${permission.id}`, { transcript: true })
  if (moving) return null
  return (
    <div ref={exit} data-permission-gone={permission.id} className="animate-enter shrink-0 bg-surface/60 px-4 py-2.5">
      <p className="flex items-center gap-1.5 text-ui text-foreground/90">
        <CircleAlertIcon aria-hidden className="size-3.5 shrink-0 text-caution" />
        <span className="min-w-0 truncate">{provider} stopped before you answered</span>
      </p>
      <p className="pt-0.5 pb-2 pl-5 text-label text-muted-foreground">
        It asked about <span className={cn(!makoTool && !permission.detail && "font-mono")}>{makoTool ?? permission.title}</span>. Nothing can answer it now; continue the turn and it asks again if it still needs to.
      </p>
      <div className="flex flex-wrap gap-1.5 pl-5">
        {underWay ? null : <button
          type="button"
          disabled={!key || continuing}
          onClick={() => {
            if (!key) return
            setContinuing(true)
            void continueTurn(key, "provider-exited").finally(() => setContinuing(false))
          }}
          className="pressable flex h-7 items-center gap-1.5 bg-foreground px-2 text-label text-background hover:opacity-90 disabled:opacity-50"
        >
          <PlayIcon className="size-3 fill-current" strokeWidth={0} />
          {continuing ? "Continuing…" : "Continue turn"}
        </button>}
        <button
          type="button"
          disabled={canceling}
          onClick={() => void acp.cancel()}
          className="pressable h-7 bg-fill-hover px-2 text-label text-foreground hover:bg-fill-selected disabled:opacity-50"
        >
          Stop
        </button>
      </div>
    </div>
  )
}

/** Approvals the harness asked together are answered in turn; the count says more follow this one. */
function ApprovalsBehind() {
  const behind = useAcp((state) => activeLiveAcp(state)?.approvalsBehind)
  if (!behind) return null
  return <span data-approvals-behind={behind} className="tabular shrink-0 text-label text-faint">{behind} more waiting</span>
}

function PermissionInput({ permission }: { permission: LivePermissionRequest }) {
  // Answered, and not yet taken where it was asked: held while the link to that device is down.
  const sending = useAnswerSending(permission.id)
  const held = useAnswerHeld(permission.id)
  const elsewhere = useAcp((state) => activeLiveAcp(state)?.elsewhere)
  const answer = (option: string | null, answers?: Record<string, string[]>) => {
    if (sending || activeLiveAcp(acpStore.get())?.permission !== permission) return
    // The answer that consents to a page opens it here, where the person chose it.
    if (permission.link && option === permission.link.opens) window.open(permission.link.url, "_blank", "noopener,noreferrer")
    acp.answerPermission(option, answers)
  }
  if (permission.questions)
    return <QuestionFormSlot permission={permission} onAnswer={answers => answer(null, answers ?? undefined)} />
  // Devin and Codex ask to run `mako: app_start`; the row names Mako's own tools in words.
  const tool = identifyTool({ acpKind: permission.kind, title: permission.title })
  const makoTool = tool.server === "mako" && tool.kind === "mcp" ? tool.label : undefined
  const asked = makoTool ?? bareCommand(permission.title)
  return (
    <AskCard
      askKey={`permission:${permission.id}`}
      data-permission={permission.id}
      summary={sending ? `Sending your answer: ${asked}` : `Waiting for your answer: ${asked}`}
      nav={<ApprovalsBehind />}
      busy={sending}
      head={
        <>
          {permission.kind ? (
            <ToolGlyph kind={tool.kind} className="size-3.5 shrink-0 text-attention/90" />
          ) : (
            <ShieldQuestionIcon className="size-3.5 shrink-0 text-attention/90" />
          )}
          <span className={cn("min-w-0 truncate", !makoTool && !permission.detail && "font-mono")}>{asked}</span>
        </>
      }
      footer={
        held ? (
          // Held while the device that asked can't be reached: taken back, the card asks again.
          <AskQuiet data-answer-take-back onClick={() => void takeBackAnswer(permission.id)}>Take back</AskQuiet>
        ) : permission.kind === "authentication" ? (
          <AskQuiet onClick={() => answer(null)}>Cancel sign-in</AskQuiet>
        ) : null
      }
    >
      {permission.link ? (
        <a data-request-link href={permission.link.url} target="_blank" rel="noreferrer noopener" className="max-w-prose truncate text-label text-muted-foreground underline underline-offset-2 hover:text-foreground">
          {permission.link.url}
        </a>
      ) : null}
      {permission.detail ? (
        <p data-request-detail className="max-w-prose text-label text-muted-foreground">{permission.detail}</p>
      ) : permission.kind === "authentication" ? (
        <p className="text-label text-faint">Continue with the provider's sign-in flow. Your prompt waits until sign-in succeeds.</p>
      ) : permission.options.some((option) => option.kind === "allow_always") ? (
        // Said only where there is a "how long" to choose: a plain Allow or Deny says it all.
        <p className="text-label text-faint">Choose how long to allow it.</p>
      ) : null}
      {sending ? <p data-answer-sending className="text-label text-faint">{held ? heldAnswerWords(elsewhere) : "Sending your answer…"}</p> : null}
      <div className="flex flex-wrap gap-1.5">
        {permission.options.map((option, index) => {
          const allow = option.kind?.startsWith("allow") === true
          const always = option.kind === "allow_always"
          return (
            <AskChoice
              key={option.optionId}
              n={index + 1}
              tone={allow && !always ? "primary" : always ? "quiet" : "refuse"}
              data-permission-option={option.kind ?? "other"}
              disabled={sending}
              onClick={() => answer(option.optionId)}
            >
              {always ? <CheckCheckIcon className="size-3" /> : allow ? <CheckIcon className="size-3" /> : <XIcon className="size-3" />}
              {option.name}
            </AskChoice>
          )
        })}
      </div>
    </AskCard>
  )
}

/** Registered against `questions` asked in the session: the harness must declare that form for the card to draw. */
function SessionQuestion() {
  const harness = useAcp(state => activeLiveAcp(state)?.harness)
  const inSession = useThreads(state => asksInSession(descriptorFor(state, harness)))
  const control = useAcp(state => activeLiveAcp(state)?.control)
  const requests = useAcp(state => activeLiveAcp(state)?.requests ?? EMPTY_QUEUE)
  const blocking = useAcp(state => activeLiveAcp(state)?.permission)
  const question = useMemo(() => inSession && control && !blocking ? latestPendingQuestion(control, requests) : undefined, [inSession, control, requests, blocking])
  if (!question) return null
  return <QuestionFormSlot key={question.id} permission={{
    id: question.id, sessionId: question.bindingId, title: "Question", options: [], questions: question.native.questions.filter(item => !question.answered?.includes(item.id)),
  }} onAnswer={answers => acp.answerQuestion(question.id, answers)} />
}
