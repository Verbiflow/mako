import { useMentionCatalog } from "./use-mention-catalog"
import { useModelMenu } from "./model-menu"
import { useRailAcp } from "@/state/acp-state"
import { composerMention, referenceName, useReferenceLabelKey } from "@/state/reference-names"
import { GIT_CONFLICT_CONTEXT } from "@/lib/git-conflict-context"
import { enterWaitsQuietly, openingHeldNotice, sendWaitingWords, sendWaitsForFreshRead } from "@/lib/opening-send"
import { projectApexId } from "@/state/project-draft"
import { ProjectRequest } from "@/components/project/project-request"
import { checkProjectReply, useProjectChat } from "@/state/project-request"
import { addressApex, apexAddresseeStore, apexesStore, pickedApex, unaddressApex, useApexAddressee, useApexes } from "@/state/apexes"
import { ApexAddresseeNote, ApexRouteNote } from "@/components/apexes/apex-addressee"
import { remoteDestination, sendTo, takesSteer, type QueueTarget } from "@/state/acp-queue"
import { keepRoutedSend } from "@/state/routing"
import { ChildComposerNote } from "@/components/stage/child-view"
import { useApexStop } from "@/components/composer/stop-apex"
import { address, addresseeOf, addresseeStore, pickedFin, sendDirect, sendToApex, threadChildren, unaddress, useAddressee, type Addressee } from "@/state/apex-fins"
import { personNow, type Origin } from "@/state/screen-origin"
import { savedContinuation } from "@mako/host/contracts/turn-continuation"
import { FIN_WORD } from "@mako/host/contracts/agents"
import { useOnScreen } from "@/state/thread-sessions"
import { gitConflictAttachment } from "@/state/git-conflicts"
import { PULL_REQUEST_CONTEXT } from "@/lib/pull-request-context"
import { pullRequestAttachment } from "@/state/github"
import { APP_SETUP_CONTEXT } from "@/lib/app-setup-context"
import { appSetupAttachment } from "@/state/project-setup"
import { PinNotes } from "./pin-notes"
import { AttachmentStrip } from "./attachments"
import { useComposerClipboard } from "./composer-clipboard"
import {
  preserveSendingDraft,
  settleSendingDraft,
  interruptSendingDraft,
} from "@/state/send-recovery"
import { identifyMessage } from "@/state/message-outbox"
import { feedbackInFlight, finishFeedback, followFeedbackReceipts, recoverFeedback, revisePin, sameFeedbackDraft } from "@/state/feedback-delivery"
import { PromptQueue } from "./prompt-queue"
import { QueuedEditBar } from "./queued-edit-bar"
import { beginQueuedEdit, cancelQueuedEdit, editStanding, endQueuedEdit, heldMessage, markQueuedEditLoaded, queuedEditKey, queuedEditOf, saveQueuedEdit, useEditStanding, useQueuedEdit, type QueuedEdit } from "@/state/queued-edit"
import { draftOnlyCopy, useReadingCopy, WAITING_PLACEHOLDER } from "./copy-notice"
import { promptDelivery } from "@/state/prompt-delivery"
import { savedMessageDraft, type RestoreSavedMessageEvent, type RestoreUnsentEvent } from "@/lib/saved-message-draft"
import type { ProposedPlan } from "@mako/sessions/content"
import type { ContextInput } from "@/lib/context-detail"
import { parsePlanContext } from "@/lib/proposed-plan"
import { PlanContextChips } from "@/components/composer/plan-context"
import { ComposerSendsTo } from "@/components/composer/sends-to"
import { PartOfApexNote } from "@/components/apexes/part-of-apex"
import { PlanDecisionBar } from "@/components/composer/plan-decision"
import { hostConnectionStore, useHostConnection } from "@/state/host-connection"
import { toast } from "sonner"
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react"
import {
  attachmentReference,
  removeAttachmentReference,
  restoreAttachmentReferences,
} from "@/lib/attachment-references"
import { recordLabel, writeDraft } from "@/lib/context/draft"
import { bindPickComposer, type PickGuard } from "@/state/element-picks"
import { ComposerActionButton } from "@/components/composer/composer-action-button"
import { useComposerResume } from "@/components/composer/use-composer-resume"
import { ComposerPlace, ComposerRouting } from "@/components/composer/composer-routing"
import { ContextMeter } from "@/components/composer/context-meter"
import type { PlanHandle } from "@/components/composer/plan-toggle"
import { keepPlanning, planTakesFeedback, recordSentPlanBuilds, usePlanDecision } from "@/state/plan-mode"
import { steeringTitle } from "@/components/composer/steering"
import { ROUTING_COMPACT_LEVELS, useCompactRow } from "@/components/composer/use-compact-row"
import { COMPOSER_BOX, COMPOSER_COLUMN, COMPOSER_CONTROLS, COMPOSER_INPUT, COMPOSER_ROUTING, ComposerStatus } from "@/components/composer/composer-frame"

import { usePrefs } from "@/state/prefs"
import "@/components/transcript/console.css"
import { takeComposerFocus } from "@/state/session-panes"
import { ComposerAdditions } from "@/components/composer/composer-additions"
import { harnessTitle } from "@/components/composer/harness-title"
import { MentionMenuSlot } from "@/components/composer/mention-menu-slot"
import { ReferenceOverlay } from "@/components/composer/reference-overlay"
import { Chip, IconAction } from "@/components/ui/kit"
import { Slot } from "@/extend/slot"
import { ComposerNotices } from "@/components/composer/composer-notices"
import {
  useAttachments,
  type Attachment,
  type AttachmentInput,
} from "@/lib/attachments"
import {
  composerActionKind,
  composerEnterAction,
  composerRunningPlaceholder,
  composerTurnRunning,
  savedSessionPlaceholder,
} from "@/lib/composer-action"
import { textOf } from "@/lib/format"
import { browsingModels, replaceMention, type ActiveMention } from "@/lib/mentions"
import {
  prefetchThreadReferences,
  prepareThreadReferences,
  threadLabelMap,
} from "@/lib/thread-references"
import {
  chipLabel,
  draftView,
  editDraftView,
  spanInside,
  toDraftOffset,
  toViewOffset,
  type DraftView,
} from "@/lib/draft-view"
import { draftHistory, draftStepKind, historyKey, type DraftSelection, type DraftStepKind } from "@/lib/draft-history"
import type { PromptAttachment } from "@/lib/types"
import { promptAttachment } from "@/lib/attachment-staging"
import { cn } from "@/lib/utils"
import { refreshingCopy, stopLabel } from "@/state/acp-state"
import { cloudHold, useCloudHold } from "@/state/cloud-recovery"
import { acp, acpStore, activeAcp, activeLiveAcp, useAcp } from "@/state/acp"
import { RecipeApprovalCard } from "@/components/composer/recipe-approval-slot"
import { dismissSuggestion, usePromptSuggestion } from "@/state/prompt-suggestion"
import { SuggestionKey } from "@/components/composer/suggestion-key"
import { noteComposing } from "@/state/prewarm"
import { openSessionDraft, sessionDraftKey, threadGroupsStore, useThreadGroups } from "@/state/thread-groups"
import { asksBeforeSend, forgetAsking, receiveCarried, switchToNewest } from "@/state/stale-send"
import { currentOnScreen, startInThread, useThreadIsApex } from "@/state/thread-sessions"
import { composerDraftKey, projectDestination, runPlaceStore, useProjectVisible, useRunPlace } from "@/state/run-place"
import { startNewThread } from "@/state/new-thread-start"
import { useTabDrag } from "@/state/tab-drag"
import { readGoalLine } from "@/state/goals"
import { goalRoute, sendGoalLine } from "@/state/goal-commands"
import { FinAsks } from "@/components/composer/fin-asks"
import { GoalBar } from "@/components/composer/goal-bar"
import { SidePanel } from "@/components/composer/side-panel"
import { ReviewPickerSlot } from "@/components/composer/review-picker-slot"
import { readSideLine, sendSideLine } from "@/state/side-questions"
import { isReviewLine, openReviewPicker, REVIEW_COMMAND } from "@/state/reviews"
import {
  draftText,
  draftsStore,
  markProjectFiles,
  rememberDraft,
  clearCapturedDraft,
  restoreEmptyDraft,
  appendRecoveredDraft,
  removeDraftPlan,
  replaceDraftPlans,
  retainRejectedDraft,
  useDrafts,
} from "@/state/drafts"
import {
  actions,
  shallowEqual,
  store as sessionStore,
  useSession,
} from "@/state/session"
import { skills } from "@/state/skills"
import { threads, threadsStore, useThreads } from "@/state/threads"
import { freshViewedRef, openingHoldsSend } from "@/state/thread-viewing"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { useRestorePlans } from "@/state/restore-plan"
import { descriptorFor } from "@/state/descriptors"
import { XIcon, Maximize2Icon, Minimize2Icon } from "lucide-react"

/** How a message goes while a turn runs: into it (`steer`), after it (`followUp`), or by stopping it (`interrupt`). */
type SendMode = "steer" | "followUp" | "interrupt"

type ComposerTextEvent = CustomEvent<string>
type ComposerDraftEvent = CustomEvent<{
  text: string
  attachments?: Attachment[]
  plans?: ProposedPlan[]
}>

/** Files to attach, and the words that go with them, given the references they were filed under. */
type ComposerAttachEvent = CustomEvent<{
  files: AttachmentInput[]
  text: (references: string) => string
}>

interface RestorableDraft {
  plans?: ProposedPlan[]
  text: string
  attachments: Attachment[]
}

declare global {
  interface WindowEventMap {
    "mako:compose": ComposerDraftEvent
    "mako:insert": ComposerTextEvent
    "mako:attach": ComposerAttachEvent
  }
}

/**
 * Focus the composer on the next frame and place the caret — unless another
 * element has taken focus in the meantime, in which case leave it there.
 * A blind deferred focus once pulled focus back from the + menu the user had
 * opened in that same frame, and a non-modal popover reads that as focus
 * leaving, so it closed before its item could be clicked. Focus that moved
 * to nothing (the body, because the focused element unmounted) still counts
 * as ours to take.
 *
 * The caret is a place in the draft the field held when it was asked for
 * (`draftKey`), so it's dropped once the field holds another. A queued edit's
 * words put the caret at their end a frame later; an edit canceled or saved
 * before that frame drew brought the person's own draft back with its caret,
 * and the frame then moved it to where the edit's words ended, or to the end
 * of a shorter draft (CI, 2026-12-07).
 */
function focusComposerSoon(
  node: RefObject<HTMLTextAreaElement | null>,
  caret: number,
  view: RefObject<DraftView>,
  draftKey: RefObject<string>
): void {
  const before = document.activeElement
  const key = draftKey.current
  requestAnimationFrame(() => {
    const textarea = node.current
    const now = document.activeElement
    if (!textarea || draftKey.current !== key || (now && now !== before && now !== document.body)) return
    textarea.focus()
    const at = toViewOffset(view.current, caret)
    textarea.setSelectionRange(at, at)
  })
}

/** The menu for the reference being typed, never for a conversation the caret sits beside. */
function mentionIn(draft: string, view: DraftView, caret: number): ActiveMention | null {
  if (view.spans.some((span) => span.viewStart < caret && caret <= span.viewEnd)) return null
  return composerMention(draft, toDraftOffset(view, caret))
}

/** One notice for a send that can't go yet, so pressing again replaces it instead of stacking another. */
const SEND_HELD_TOAST = "composer-send-held"

/** How long a send waits for the fresh read of the conversation on screen before it goes by the transcript shown. */
const FRESH_ROUTE_PATIENCE_MS = 4_000

/** Says why the conversation being opened can't take a send yet, in the viewer's words, with its Retry. */
function sayOpeningHolds(held: NonNullable<ReturnType<typeof openingHoldsSend>>) {
  const notice = openingHeldNotice(held)
  if (notice.retry)
    toast.error(notice.title, {
      id: SEND_HELD_TOAST,
      description: notice.description,
      duration: ACTION_TOAST_MS,
      action: { label: notice.retry, onClick: () => void threads.view(personNow(), held.ref) },
    })
  else toast(notice.title, { id: SEND_HELD_TOAST })
}

/**
 * Whether a send can go by the conversation on screen. While its fresh read
 * lands, the ref shown is the last read's or the record's tail's. The host
 * routes a reply by path, so most sends go at once; a session that only goes
 * on from its transcript (`copyOnly`, `resumeUnavailable`) is routed here, so
 * that send waits a moment for the read to say so still, and goes by the
 * transcript shown when the read fails or is slow. False keeps the draft:
 * another conversation took the viewer, or nothing of it is left on screen.
 */
async function settleViewedRoute(waiting: (on: boolean) => void): Promise<boolean> {
  const { viewing } = threadsStore.get()
  if (!viewing || !sendWaitsForFreshRead(threadsStore.get())) return true
  waiting(true)
  try {
    await freshViewedRef(viewing.ref.path, FRESH_ROUTE_PATIENCE_MS)
  } finally {
    waiting(false)
  }
  const held = openingHoldsSend(threadsStore.get())
  if (held) sayOpeningHolds(held)
  return !held && threadsStore.get().viewing?.ref.path === viewing.ref.path
}


/**
 * The pieces around the box that read what they show from their own stores, never from the draft: drawn again only
 * when their props change, so a key typed draws the box and its send button, not every picker, chip and line around
 * them (134 components a key before, `npm run audit:desk`'s typing).
 */
const StillGoalBar = memo(GoalBar)
const StillFinAsks = memo(FinAsks)
const StillSidePanel = memo(SidePanel)
const StillReviewPickerSlot = memo(ReviewPickerSlot)
const StillPromptQueue = memo(PromptQueue)
const StillRecipeApprovalCard = memo(RecipeApprovalCard)
const StillComposerSendsTo = memo(ComposerSendsTo)
const StillComposerRouting = memo(ComposerRouting)
const StillComposerPlace = memo(ComposerPlace)

export function Composer() {
  const visible = useProjectVisible()
  const here = useOnScreen()
  if (!visible && !here.thread && !here.cwd && !here.draft)
    return <p className="p-4 text-ui">Sign back in to the original account to continue this draft, or open another project.</p>
  return <ComposerEditor here={here} />
}

function ComposerEditor({ here }: { here: ReturnType<typeof useOnScreen> }) {
  const hostConnected = useHostConnection((state) => state.kind === "connected")
  const workspaceCwd = useSession((state) => state.meta?.cwd ?? "")
  const viewingPath = useThreads(
    (state) => state.opening?.ref.path ?? state.viewing?.ref.path
  )
  // The conversation being opened holds a send only while nothing of it is on screen, or its read failed.
  const held = useThreads(openingHoldsSend)
  const [confirmingRoute, setConfirmingRoute] = useState(false)
  const liveDraftKey = useAcp((state) => activeAcp(state)?.draftKey)
  const newSessionKey = useThreadGroups((state) => sessionDraftKey(openSessionDraft(state)))
  // A draft from an Apex's `+` is a new conversation of it; from a plain Thread's, a new Thread beside it.
  const draftOnApex = useThreadIsApex(useThreadGroups((state) => openSessionDraft(state)?.thread))
  // The composer's own draft. A queued message being edited here has a draft of its own (`queued-edit.ts`), which the
  // field works on instead while this one waits, exactly as it was.
  const blankKey = useRunPlace(place => composerDraftKey(workspaceCwd, place))
  const projectDraft = useRunPlace(place => place.project?.key === blankKey)
  const ownDraftKey = liveDraftKey ?? viewingPath ?? newSessionKey ?? blankKey
  const queuedEdit = useQueuedEdit(ownDraftKey)
  const editStand = useEditStanding(queuedEdit)
  const draftKey = queuedEdit ? queuedEditKey(queuedEdit) : ownDraftKey
  const liveKey = useAcp((state) => activeAcp(state)?.key)
  const chat = useProjectChat(here.thread, liveKey, ownDraftKey === blankKey ? blankKey : undefined)
  const localRecovery = !!projectApexId(ownDraftKey) && (!chat || !!chat.recovering)
  const draftReady = Boolean(liveDraftKey || viewingPath || newSessionKey || workspaceCwd)
  const status = useSession(
    useCallback(
      (state) => ({
        streaming: state.meta?.isStreaming ?? false,
        compacting: state.meta?.isCompacting ?? false,
        queued:
          (state.meta?.queued.steering.length ?? 0) +
          (state.meta?.queued.followUp.length ?? 0),
      }),
      []
    ),
    shallowEqual
  )
  const meta = useSession((state) => state.meta)
  const cwd = meta?.cwd

  const savedDraft = useDrafts((state) =>
    state.drafts.find((entry) => entry.key === draftKey)
  )
  const attachments = useAttachments(draftKey)
  useEffect(followFeedbackReceipts, [])
  const files = attachments.items.length > 0
  useEffect(() => markProjectFiles(draftKey, files), [draftKey, files])
  const restoredMessages = useRef(new Set<string>())
  const { reattach, paste: pasteAttachments } = attachments
  const storedDraft = savedDraft?.text ?? ""
  const draft = restoreAttachmentReferences(storedDraft, attachments.items)
  // What the textarea holds: the draft with each conversation token shown as
  // its label (`draftView`). Everything else here works on the draft; offsets
  // cross between the two only at the textarea.
  const labelKey = useReferenceLabelKey(draft)
  const catalog = useMentionCatalog(workspaceCwd)
  const labels = useMemo(() => {
    const all = new Map([...catalog.labels, ...threadLabelMap(labelKey)])
    for (const record of attachments.items) all.set(attachmentReference(record), chipLabel(recordLabel(record)))
    return all
  }, [catalog, labelKey, attachments.items])
  const view = useMemo(() => draftView(draft, labels), [draft, labels])
  const viewRef = useRef(view)
  /**
   * While an IME composes, the field is the IME's: the draft waits for the commit, which is one edit, so nothing sets
   * the field's text or caret under it. A chip's spacing (`editDraftView`) is the edit's, so it lands with the commit.
   * Setting the field mid-composition ended the composition, and Japanese, Chinese or Korean typed straight after a
   * chip came out broken. `composingText` is the field's text meanwhile.
   */
  const composing = useRef(false)
  const [composingText, setComposingText] = useState<string | null>(null)
  const editFromFieldRef = useRef<(node: HTMLTextAreaElement) => void>(() => {})
  /** A caret for the textarea once its new text is in, when that text isn't what was typed. */
  const pendingCaret = useRef<number | null>(null)
  /** A selection, in the draft, for the textarea once an undo or redo's text is in. */
  const pendingSelection = useRef<DraftSelection | null>(null)
  /** The last selection, in the draft, kept across a label arriving under it. */
  const keptSelection = useRef<{ draft: string; start: number; end: number } | null>(null)
  const lastCaret = useRef<number | null>(null)
  const draftPlans = savedDraft?.plans
  const [mention, setMention] = useState<ActiveMention | null>(null)
  // Escape and a completed pick finish this trigger. A later space or caret
  // move inside the same phrase must not open it again.
  const dismissed = useRef<ActiveMention | null>(null)
  const offerMention = useCallback((next: ActiveMention | null) => {
    const closed = dismissed.current
    if (next && next.start === closed?.start && next.sigil === closed.sigil) return
    dismissed.current = null
    setMention(next)
  }, [])
  // The menu can be open with nothing to show (`$5`); then the textarea keeps
  // its keys, so Enter still sends.
  const [menuVisible, setMenuVisible] = useState(false)
  const [dragging, setDragging] = useState(false)
  // A conversation dragged from the sidebar is over the composer (`tab-drag.ts`).
  const referencing = useTabDrag((state) => state.zone !== null && "composer" in state.zone)
  const [expanded, setExpanded] = useState(false)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const routingRow = useRef<HTMLDivElement>(null)
  useCompactRow(routingRow, ROUTING_COMPACT_LEVELS)
  const filePicker = useRef<HTMLInputElement>(null)
  const activeAttachmentDraft = useRef(draftKey)
  const preparingSends = useRef(new Set<string>())
  useLayoutEffect(() => {
    dismissed.current = null
    activeAttachmentDraft.current = draftKey
  }, [draftKey])

  /**
   * Up-arrow prompt recall, the way every terminal taught your hands: with
   * the caret at the very start, ↑ steps back through what you asked in
   * this conversation — the open thread's turns, or the native session's —
   * and ↓ walks forward until your unfinished draft comes back. Typing
   * anything ends the walk.
   */
  const promptHistory = useRef<{
    list: string[]
    at: number
    stash: string
  } | null>(null)
  const collectPromptHistory = useCallback((): string[] => {
    const viewing = threadsStore.get().viewing
    if (viewing) {
      return viewing.entries
        .filter(
          (entry): entry is Extract<typeof entry, { type: "user" }> =>
            entry.type === "user"
        )
        .map((entry) => entry.text.trim())
        .filter(yourPrompt)
    }
    return sessionStore
      .get()
      .messages.filter((message) => message.role === "user")
      .map((message) => textOf(message.blocks).trim())
      .filter(yourPrompt)
  }, [])

  /** Insert the markers the attachments produced at the caret. */
  const attach = useCallback(
    async (files: AttachmentInput[]) => {
      if (files.length === 0) return
      const markers = attachments.add(files)
      if (markers && activeAttachmentDraft.current !== draftKey) {
        toast.info("Attachments were saved to the original task’s draft.")
        return
      }
      if (markers)
        window.dispatchEvent(
          new CustomEvent("mako:insert", { detail: `${markers} ` })
        )
    },
    [attachments, draftKey]
  )

  /** Drop an attachment and the marker that stands for it, from either surface. */
  const removeAttachment = (id: string) => {
    update(removeAttachmentReference(draft, attachments.items, id))
    attachments.remove(id)
    textarea.current?.focus()
  }

  // Swap in the draft belonging to whichever session just became active.
  const [lastDraftKey, setLastDraftKey] = useState(draftKey)
  if (lastDraftKey !== draftKey) {
    setLastDraftKey(draftKey)
    setMention(null)
  }

  const draftRef = useRef(draft)
  /**
   * The draft as the last edit left it, until it renders: two edits in one tick each start from the one before.
   * Apart from `draftRef`, which stays in step with `viewRef` for the offsets that cross between them.
   */
  const edited = useRef<string | null>(null)
  /**
   * Every edit of the draft goes through here and is a step of the composer's own undo (`draft-history.ts`): the
   * textarea's native history is gone whenever its text is set from the draft. `selection` is the one the edit
   * replaced, in the draft.
   */
  const update = useCallback(
    (value: string, step: DraftStepKind = "whole", selection?: DraftSelection) => {
      draftHistory(draftKey).record(edited.current ?? draftRef.current, value, step, selection)
      edited.current = value
      rememberDraft(draftKey, value)
      noteComposing(value)
    },
    [draftKey]
  )
  const updateRef = useRef(update)
  useEffect(() => {
    draftRef.current = draft
    edited.current = null
    updateRef.current = update
  }, [draft, update])
  /** The selection the next edit replaces, read before it lands, with the text it was read in and the edit's kind. */
  const replacing = useRef<{ start: number; end: number; text: string; inputType?: string } | null>(null)
  const noteReplacing = useCallback((node: HTMLTextAreaElement, inputType?: string) => {
    replacing.current = { start: node.selectionStart, end: node.selectionEnd, text: node.value, inputType }
  }, [])
  const clipboard = useComposerClipboard(
    attachments,
    () => ({ draft: draftRef.current, view: viewRef.current }),
    noteReplacing
  )
  /**
   * Undo and redo from the draft's own history: ⌘Z and ⇧⌘Z, the Edit menu (`mako:history`) and the system's undo
   * (`historyUndo`). A chip an undo brings back gets its record back, and one it takes out goes, as an edit's do.
   */
  const travel = (way: "undo" | "redo") => {
    const history = draftHistory(draftKey)
    if (history.composing) return false
    const current = edited.current ?? draftRef.current
    const moved = way === "undo" ? history.undo(current) : history.redo(current)
    if (!moved) return true
    promptHistory.current = null
    edited.current = moved.text
    rememberDraft(draftKey, moved.text)
    noteComposing(moved.text)
    attachments.restoreRemoved(moved.text)
    for (const id of clipboard.edit(moved.text)) attachments.remove(id)
    pendingSelection.current = moved.selection
    keptSelection.current = { draft: moved.text, ...moved.selection }
    setMention(null)
    return true
  }
  const travelRef = useRef(travel)
  useEffect(() => {
    travelRef.current = travel
  })
  useEffect(() => {
    const node = textarea.current
    if (!node) return
    const history = () => draftHistory(activeAttachmentDraft.current)
    const before = (event: InputEvent) => {
      if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
        if (travelRef.current(event.inputType === "historyUndo" ? "undo" : "redo")) event.preventDefault()
        return
      }
      // A composition replaces what was selected when it started, whatever it shows on the way.
      if (!composing.current || !replacing.current) noteReplacing(node, event.inputType)
    }
    // The Edit menu's Undo and Redo, sent to whatever has focus (`mako:edit` in `draft-history.ts`).
    const menu = (event: Event) => {
      if (event instanceof CustomEvent && (event.detail === "undo" || event.detail === "redo") && travelRef.current(event.detail))
        event.preventDefault()
    }
    const startComposing = () => {
      composing.current = true
      replacing.current = null
      history().startComposition()
    }
    // The commit is the draft's one edit, the chip's spacing with it, before the composition's step closes.
    const endComposing = () => {
      composing.current = false
      if (node.value !== viewRef.current.text) editFromFieldRef.current(node)
      setComposingText(null)
      history().endComposition()
    }
    const seal = () => history().seal()
    node.addEventListener("beforeinput", before)
    node.addEventListener("mako:history", menu)
    node.addEventListener("compositionstart", startComposing)
    node.addEventListener("compositionend", endComposing)
    node.addEventListener("pointerdown", seal)
    node.addEventListener("blur", seal)
    return () => {
      node.removeEventListener("beforeinput", before)
      node.removeEventListener("mako:history", menu)
      node.removeEventListener("compositionstart", startComposing)
      node.removeEventListener("compositionend", endComposing)
      node.removeEventListener("pointerdown", seal)
      node.removeEventListener("blur", seal)
    }
  }, [noteReplacing])
  // The attachment tiles are memoised; one callback for their lifetime keeps a
  // keystroke from rendering every tile again.
  const removeAttachmentRef = useRef(removeAttachment)
  useEffect(() => {
    removeAttachmentRef.current = removeAttachment
  })
  const removeAttachmentTile = useCallback((id: string) => removeAttachmentRef.current(id), [])
  // Files show as tiles above the words too; a comment, quote or pull request
  // is its chip alone.
  const stripItems = useMemo(
    () => attachments.items.filter((item) => !item.detail || item.stagedPath || item.pending),
    [attachments.items]
  )
  // A press on a chat pane's resting composer moved this composer there.
  useEffect(() => {
    if (!takeComposerFocus()) return
    const node = textarea.current
    node?.focus({ preventScroll: true })
    node?.setSelectionRange(node.value.length, node.value.length)
  }, [])

  /** Re-read the token under the caret after any caret move. */
  const syncMention = useCallback(() => {
    const node = textarea.current
    if (!node) return
    offerMention(node.selectionStart === node.selectionEnd
      ? mentionIn(draftRef.current, viewRef.current, node.selectionStart)
      : null)
  }, [offerMention])

  useLayoutEffect(() => {
    const before = viewRef.current
    viewRef.current = view
    const node = textarea.current
    if (!node || composing.current) return
    const selection = pendingSelection.current
    pendingSelection.current = null
    if (selection) {
      node.setSelectionRange(toViewOffset(view, selection.start, true), toViewOffset(view, selection.end))
      return
    }
    const pending = pendingCaret.current
    pendingCaret.current = null
    if (pending !== null) {
      node.setSelectionRange(pending, pending)
      return
    }
    // A label came in, or went, under an unchanged draft: the textarea's new
    // text put the caret at its end, so put back where it was.
    const kept = keptSelection.current
    if (before.text === view.text || !kept || kept.draft !== draft || document.activeElement !== node) return
    node.setSelectionRange(toViewOffset(view, kept.start, true), toViewOffset(view, kept.end))
  }, [view, draft])

  /*
   * Autogrow, measured in a layout effect so the row never flashes at the
   * wrong height between the keystroke and the paint.
   *
   * The textarea itself never scrolls — it is always exactly as tall as its
   * content, and the wrapper around it is what clips and scrolls. That is not
   * a style choice: the chips are painted on a layer *behind* a transparent
   * textarea, and if the textarea scrolled on its own the painted glyphs would
   * stay put while the real ones moved. Pasting anything over ~15 lines used to
   * tear the two layers apart completely. Both layers now live inside one
   * scroller, so they cannot drift by construction.
   */
  useLayoutEffect(() => {
    const node = textarea.current
    if (!node) return
    if (!CSS.supports("field-sizing", "content")) {
      node.style.height = "0px"
      node.style.height = `${node.scrollHeight}px`
    }

    // Keep the caret in view. After typing or pasting at the end — which is
    // nearly always — that means the bottom. Anywhere else and the browser has
    // already scrolled the wrapper to reveal it.
    const box = scroller.current
    if (box && (node.selectionStart ?? 0) >= node.value.length) {
      box.scrollTop = box.scrollHeight
    }
  }, [draft])

  useEffect(() => {
    const focus = () => textarea.current?.focus()
    const setText = (event: ComposerDraftEvent) => {
      const { detail } = event
      // Text from an older build may still carry its plans inline.
      const parsed = parsePlanContext(detail.text)
      const body = parsed.body
      const plans = detail.plans ?? parsed.plans
      if (detail.attachments) reattach(detail.attachments)
      updateRef.current(body)
      replaceDraftPlans(activeAttachmentDraft.current, plans)
      // The menu follows the token under the caret, whoever moved it. Text
      // set from outside never passes through the textarea's own key and
      // click handlers, so a menu opened for the old text stayed open over
      // the new one until the next keystroke.
      setMention(composerMention(body, body.length))
      focusComposerSoon(textarea, body.length, viewRef, activeAttachmentDraft)
      // Taken: whoever wrote it learns a composer has the words.
      event.preventDefault()
    }
    const insert = (event: ComposerTextEvent) => {
      const { detail } = event
      const node = textarea.current
      const current = draftRef.current
      const at = node ? toDraftOffset(viewRef.current, node.selectionStart ?? 0) : current.length
      const caret = at + detail.length
      const next = `${current.slice(0, at)}${detail}${current.slice(at)}`
      updateRef.current(next)
      setMention(composerMention(next, caret))
      focusComposerSoon(textarea, caret, viewRef, activeAttachmentDraft)
    }
    const restoreSaved = (event: RestoreSavedMessageEvent) => {
      const live = activeLiveAcp(acpStore.get())
      if (live?.key !== event.detail.conversationId || live.draftKey !== activeAttachmentDraft.current) return
      const request = live.requests?.find((entry) => entry.id === event.detail.requestId)
      if (!request || !["failed", "uncertain", "interrupted"].includes(request.status)) return
      const receipt = `${live.key}:${request.id}`
      // A handled event acknowledges draft preparation, never native delivery.
      event.preventDefault()
      if (restoredMessages.current.has(receipt)) return
      const saved = savedMessageDraft(request)
      const body = saved.text
      const plans = saved.plans
      const restored = pasteAttachments(body, saved.attachments)
      const text = [draftRef.current, restored].filter(Boolean).join("\n\n")
      appendRecoveredDraft(live.draftKey, { id: request.id, key: live.draftKey, text: restored, attachments: [], plans })
      updateRef.current(text)
      setMention(null)
      restoredMessages.current.add(receipt)
      const oldest = restoredMessages.current.values().next().value
      if (restoredMessages.current.size > 128 && oldest !== undefined)
        restoredMessages.current.delete(oldest)
      focusComposerSoon(textarea, text.length, viewRef, activeAttachmentDraft)
    }
    // A kept copy of a send goes after whatever is being typed, never over it.
    const restoreUnsent = (event: RestoreUnsentEvent) => {
      const feedback = event.detail.attachments.some(item => item.feedback)
      if (feedback && event.detail.key !== activeAttachmentDraft.current) return
      const recovered = feedback ? recoverFeedback(event.detail, attachments.items) : event.detail
      appendRecoveredDraft(activeAttachmentDraft.current, recovered)
      reattach(recovered.attachments)
      setMention(null)
      textarea.current?.focus()
    }
    window.addEventListener("mako:focus-composer", focus)
    window.addEventListener("mako:compose", setText)
    window.addEventListener("mako:insert", insert)
    window.addEventListener("mako:restore-saved-message", restoreSaved)
    window.addEventListener("mako:restore-unsent", restoreUnsent)
    return () => {
      window.removeEventListener("mako:focus-composer", focus)
      window.removeEventListener("mako:compose", setText)
      window.removeEventListener("mako:insert", insert)
      window.removeEventListener("mako:restore-saved-message", restoreSaved)
      window.removeEventListener("mako:restore-unsent", restoreUnsent)
    }
  }, [reattach, pasteAttachments, attachments.items])

  // Something on screen asked for a chip (`addContext`): a comment on lines,
  // a picked element, a quote, a pull request. It goes where the person
  // was typing, or at the end, with a space either side.
  const addRecord = attachments.addRecord
  useLayoutEffect(() => {
    const add = (event: WindowEventMap["mako:add-context"]) => {
      // A chip about one conversation is that conversation's composer's alone.
      if (event.conversation !== undefined && event.conversation !== activeAcp(acpStore.get())?.key) return
      if (event.defaultPrevented || (event.detail.feedback && feedbackInFlight(event.detail.feedback))) return
      const anchor = addRecord(event.detail)
      if (!anchor) return
      event.preventDefault()
      const current = draftRef.current
      const kept = keptSelection.current
      const at = kept && kept.draft === current ? kept.end : current.length
      const before = current.slice(0, at)
      const after = current.slice(at)
      const inserted = `${before && !/\s$/.test(before) ? " " : ""}${anchor}${event.detail.text ? ` ${event.detail.text}` : ""}${/^\s/.test(after) ? "" : " "}`
      const next = before + inserted + after
      updateRef.current(next)
      // Several chips can arrive in one moment (a pick of three elements):
      // each goes after the last, so the draft and caret move with them now,
      // not a render later.
      draftRef.current = next
      keptSelection.current = { draft: next, start: at + inserted.length, end: at + inserted.length }
      setMention(null)
      focusComposerSoon(textarea, at + inserted.length, viewRef, activeAttachmentDraft)
    }
    window.addEventListener("mako:add-context", add)
    return () => window.removeEventListener("mako:add-context", add)
  }, [addRecord])

  // The pencil took a queued message here: its words, files and chips go in the edit's own draft, once, and the field
  // is the person's to change. A reload finds them there, as they were left.
  const clearAttachments = attachments.clear
  useLayoutEffect(() => {
    if (!queuedEdit || queuedEdit.loaded || draftKey !== queuedEditKey(queuedEdit)) return
    const held = heldMessage(queuedEdit)
    if (!held) return
    const saved = savedMessageDraft({ id: queuedEdit.requestId, text: held.text, displayText: held.displayText, attachments: held.attachments })
    clearAttachments()
    const text = pasteAttachments(saved.text, saved.attachments)
    rememberDraft(draftKey, text)
    replaceDraftPlans(draftKey, saved.plans)
    markQueuedEditLoaded(queuedEdit.key)
    focusComposerSoon(textarea, text.length, viewRef, activeAttachmentDraft)
  }, [queuedEdit, draftKey, pasteAttachments, clearAttachments])
  // The composer's own draft back after an edit, the caret where it stood when the pencil was pressed.
  const caretAfterEdit = useRef<number | null>(null)
  useLayoutEffect(() => {
    const caret = caretAfterEdit.current
    if (caret === null || queuedEdit) return
    caretAfterEdit.current = null
    const node = textarea.current
    if (!node) return
    node.focus({ preventScroll: true })
    const at = toViewOffset(view, Math.min(caret, draft.length))
    node.setSelectionRange(at, at)
  }, [queuedEdit, view, draft])

  const addAttachments = attachments.add
  // A picture drawn on before sending, in its attachment's place.
  const replaceAttachment = useCallback((item: Attachment, file: File) => void addAttachments([{ ...item, file }], item), [addAttachments])
  useEffect(() => {
    const attach = (event: ComposerAttachEvent) => {
      const references = event.detail.files.length ? addAttachments(event.detail.files) : ""
      if (event.detail.files.length && !references) return
      // Taken: a sender that must know it landed (an Appshot from another app) dispatches it cancelable.
      event.preventDefault()
      const body = event.detail.text(references)
      const current = draftRef.current.trimEnd()
      const next = current ? `${current}\n\n${body}` : body
      updateRef.current(next)
      setMention(null)
      focusComposerSoon(textarea, next.length, viewRef, activeAttachmentDraft)
    }
    window.addEventListener("mako:attach", attach)
    return () => window.removeEventListener("mako:attach", attach)
  }, [addAttachments])

  const submitDraft = useCallback(
    /**
     * `deliver` takes the message instead of the routing below; false keeps the draft. `addressee`
     * sends it from the Apex's conversation straight to that Fin, which was handed nothing yet. `by`: the press that
     * sent it, taken before the awaits below (the route settling, attachments staging), so what the send opens lands
     * as theirs only while they opened nothing since.
     */
    async (by: Origin, mode?: SendMode, deliver?: (message: string, files: PromptAttachment[]) => Promise<boolean>, addressee?: { conversation: string; to: Addressee }, pick?: PickGuard) => {
      if (addressee) {
        const request = crypto.randomUUID()
        deliver = async (message, files) => Boolean(await sendDirect(addressee.conversation, addressee.to, request, message, files))
      }
      // A message to a live conversation waits in this device's outbox while the host is away (`sendTo`); a start needs the host.
      const awayLive = activeLiveAcp(acpStore.get())
      const destination = awayLive && remoteDestination(awayLive.key)
      const feedback = attachments.items.some(item => item.feedback)
      const approval = awayLive?.permission?.id
      const route = feedback ? currentOnScreen() : undefined
      const selectedHarness = threadsStore.get().composerHarness
      const addressed = apexAddresseeStore.get().to[draftKey]
      const awayViewed = threadsStore.get().viewing?.ref
      if (awayLive && (!awayViewed || awayViewed.path === awayLive.threadPath) && cloudHold(awayLive.key)) return
      if (!deliver && awayLive && draftOnlyCopy(awayLive) && (!awayViewed || awayViewed.path === awayLive.threadPath)) return
      const waitsInOutbox = !deliver && !addressee && awayLive?.harness === threadsStore.get().composerHarness &&
        (!awayViewed || awayViewed.path === awayLive.threadPath)
      if (hostConnectionStore.get().kind === "disconnected" && !waitsInOutbox) {
        toast.error(
          "Reconnect the Mako host before sending. Your draft is saved.",
          { id: SEND_HELD_TOAST }
        )
        return
      }
      const submittedDraftKey = draftKey
      const place = runPlaceStore.get()
      const projectStart = place.project?.key === submittedDraftKey
      const text = draft.trim()
      if (!text && attachments.items.length === 0) return
      const opening = openingHoldsSend(threadsStore.get())
      if (opening) {
        sayOpeningHolds(opening)
        return
      }
      if (!(await settleViewedRoute(setConfirmingRoute)) || (pick && !pick.current())) return
      if (!deliver && asksBeforeSend()) return

      const goalLine = deliver ? null : readGoalLine(text)
      if (projectStart && (projectApexId(submittedDraftKey) || place.device || !place.project?.local) && (goalLine || isReviewLine(text))) {
        toast.error("Start this Thread with a message before setting a goal or requesting a review on its device.")
        return
      }
      if (goalLine) {
        if (attachments.items.length > 0) {
          toast.error("A goal is words only. Remove the attachments to set it, or send them as a message.")
          return
        }
        if (await sendGoalLine(by, goalLine, goalRoute(cwd))) {
          clearCapturedDraft(submittedDraftKey, storedDraft, draftPlans)
          draftRef.current = draftText(submittedDraftKey)
          setMention(null)
        }
        return
      }

      if (!deliver && isReviewLine(text)) {
        if (attachments.items.length > 0) {
          toast.error("A review reads the changes in this checkout. Remove the attachments to start it, or send them as a message.")
          return
        }
        clearCapturedDraft(submittedDraftKey, storedDraft, draftPlans)
        draftRef.current = draftText(submittedDraftKey)
        setMention(null)
        openReviewPicker()
        return
      }

      const sideLine = deliver ? null : readSideLine(text)
      if (sideLine) {
        if (attachments.items.length > 0) {
          toast.error("A side question is words only. Remove the attachments to ask it, or send them as a message.")
          return
        }
        if (await sendSideLine(sideLine, (question, key) => acp.sideQuestion({ kind: "ask", question }, key))) {
          clearCapturedDraft(submittedDraftKey, storedDraft, draftPlans)
          draftRef.current = draftText(submittedDraftKey)
          setMention(null)
        }
        return
      }

      // One composer, routed. A live agent gets the message directly; an
      // open conversation resumes through the provider that owns it; a new
      // conversation starts through that provider's richest live protocol.
      // Attachments ride as staged file paths so every local CLI reads the
      // same bytes without base64 crossing IPC.
      const activeConversation = activeAcp(acpStore.get())
      const live = activeLiveAcp(acpStore.get())
      const liveSession = live?.session
      const liveThreadPath = activeConversation?.threadPath
      const viewingRef = threadsStore.get().viewing?.ref
      const viewingOwnsComposer = Boolean(
        viewingRef && viewingRef.path !== liveThreadPath
      )
      const harness = threadsStore.get().composerHarness
      const sessionDraft = openSessionDraft(threadGroupsStore.get())
      // Wait out staging — a screenshot mid-copy must not race the send
      // and leave a dead [Attachment N] marker with no file behind it —
      // then put even inline-shaped images on disk, since a CLI reads
      // files, not base64.
      const settledItems = attachments.items.some((item) => item.pending)
        ? await attachments.settled()
        : attachments.items
      if (pick && !pick.current()) return
      // A file needs its staged copy; a comment, quote or pull request is its detail.
      if (
        settledItems.some(
          (item) => item.pending || item.error || (!item.stagedPath && !item.detail)
        )
      ) {
        toast.error(
          "Your attachments are not ready. Wait for staging or remove the failed attachment."
        )
        return
      }
      const staged = settledItems
      if (staged.some(item => item.feedback?.kind === "pin" && (item.detail?.kind !== "element" || !item.detail.comment?.trim()))) {
        toast("Add a note to each pin or remove the empty pins.")
        return
      }
      // Skills: the provider that answers decides what each `/skill` needs,
      // and a body already carried into this conversation is pointed at, not
      // repeated. "This conversation" follows the routing below exactly: a
      // reply on the same harness continues one, and a handoff, a move to
      // another harness or a fresh start begins one that has been handed
      // nothing.
      const continuesViewing =
        viewingRef && (!liveSession || viewingOwnsComposer)
      const skillKey = addressee
        ? null
        : continuesViewing
        ? harness === viewingRef.harness &&
          !viewingRef.copyOnly &&
          !viewingRef.resumeUnavailable
          ? viewingRef.path
          : null
        : activeConversation && harness === activeConversation.harness
          ? activeConversation.key
          : null
      const liveCommands = new Set(
        liveSession?.commands?.map((command) => command.name)
      )
      const [conversations, resolvedSkills] = await Promise.all([
        prepareThreadReferences(text, threadsStore.get().threads, referenceName),
        skills.resolve(text, harness, skillKey, liveCommands),
      ])
      if (pick && (!pick.current() || !(await pick.verify()) || !pick.current())) return
      if ([...conversations.values()].some(item => item.unavailable)) {
        toast.error("Couldn’t verify a referenced conversation. Reconnect or replace the mention and send again. Your draft is saved.")
        return
      }
      if (resolvedSkills.failed !== undefined) {
        toast.error(
          `The skills in this message could not be resolved: ${resolvedSkills.failed.replace(/\.?$/, ".")} Your draft is saved.`
        )
        return
      }
      // One message: the words with a marker per chip, and one block saying
      // what each is (`src/lib/context/`).
      const written = writeDraft({
        draft: text,
        records: staged,
        conversations,
        plans: draftPlans,
        skills: resolvedSkills.items,
      })
      const full = written.text
      if (!full.trim()) return
      const acpAttachments = written.files.map(promptAttachment)
      // Preparing references can outlive the selection. Keep the original draft if the destination changed.
      if (projectStart && place !== runPlaceStore.get()) return
      if (!deliver && awayLive?.elsewhere) {
        const selected = activeLiveAcp(acpStore.get())
        if (selected?.key !== awayLive.key || destination !== remoteDestination(selected.key) ||
            selected.replyBindingId !== awayLive.replyBindingId || (awayLive.copy && !selected.copy) || draftOnlyCopy(selected)) return
      }
      if (feedback || staged.some(item => item.feedback) || attachments.current().some(item => item.feedback)) {
        const here = currentOnScreen()
        const selected = activeLiveAcp(acpStore.get())
        const saved = draftsStore.get().drafts.find(entry => entry.key === submittedDraftKey)
        if (addressee || addressed || apexAddresseeStore.get().to[submittedDraftKey] ||
            (awayLive && addresseeStore.get().to[awayLive.key])) {
          toast("Remove the recipient to send feedback in this Thread.")
          return
        }
        if (!route || activeAttachmentDraft.current !== submittedDraftKey ||
            here.thread !== route.thread || here.session !== route.session || here.cwd !== route.cwd ||
            here.elsewhere !== route.elsewhere || (selected && destination !== remoteDestination(selected.key)) ||
            selected?.key !== awayLive?.key || selected?.permission?.id !== approval ||
            selected?.replyBindingId !== awayLive?.replyBindingId || selectedHarness !== threadsStore.get().composerHarness ||
            (saved?.text ?? "") !== storedDraft || saved?.plans !== draftPlans ||
            !sameFeedbackDraft(attachments.items, staged) || !sameFeedbackDraft(staged, attachments.current()) ||
            staged.some(item => item.feedback && feedbackInFlight(item.feedback))) {
          toast("Review the feedback in the original draft before sending.")
          return
        }
      }
      if (chat?.draft && addressed !== apexAddresseeStore.get().to[submittedDraftKey]) return
      if (chat && !projectStart && !deliver && !addressee && !queuedEditOf(submittedDraftKey)) {
        const available = await checkProjectReply(chat)
        if (!by.mine() || draftText(submittedDraftKey) !== storedDraft) return
        if (chat.ownerSession && (continuesViewing || harness !== activeConversation?.harness || mode === "interrupt" || (mode === "steer" && acp.canSteer()))) {
          toast.error("Open the Thread directly to steer it or change its harness. Your draft is saved.")
          return
        }
        if (!available) {
          toast.error("Reopen the project to check its Apex. Your draft is saved.")
          return
        }
      }
      const recoveryId = preserveSendingDraft({
        conversation: feedback && waitsInOutbox ? awayLive?.key : undefined,
        key: submittedDraftKey,
        project: projectStart ? projectDestination(place) : undefined,
        text: draft,
        plans: draftPlans,
        attachments: staged,
      })
      if (!recoveryId) return
      if (feedback || projectStart) identifyMessage(acpAttachments, recoveryId)
      const restorableDraft: RestorableDraft = {
        text: draft,
        plans: draftPlans,
        attachments: attachments.detach(),
      }
      clearCapturedDraft(submittedDraftKey, storedDraft, draftPlans)
      draftRef.current = draftText(submittedDraftKey)
      setMention(null)
      let ok: boolean
      try {
        if (deliver) {
          ok = await deliver(full, acpAttachments)
        } else if (continuesViewing) {
          // A session its harness deleted resumes natively when Mako keeps
          // its records: the host restores them first. Only Mako's copy has
          // nothing to resume, and goes on from its transcript.
          ok =
            harness === viewingRef.harness &&
            !viewingRef.copyOnly &&
            !viewingRef.resumeUnavailable
              ? await threads.reply(by, viewingRef, full, acpAttachments)
              : await threads.moveAndSend(
                  by,
                  viewingRef,
                  harness,
                  full,
                  acpAttachments
                )
        } else if (activeConversation) {
          if (harness !== activeConversation.harness) {
            if (liveSession)
              ok = await acp.handoff(by, harness, full, acpAttachments)
            else {
              acp.deactivate(by)
              ok = await acp.startFresh(
                by,
                harness,
                cwd ?? activeConversation.cwd,
                full,
                acpAttachments
              )
            }
          } else {
            if (mode === "interrupt") {
              ok = await acp.interruptWith(by, full, acpAttachments)
            } else if (mode === "steer" && acp.canSteer()) {
              ok = await acp.steer(by, full, acpAttachments)
            } else {
              ok = await acp.send(by, full, acpAttachments, chat?.admission)
            }
          }
        } else if (sessionDraft) {
          ok = await startInThread(by, sessionDraft, harness, { prompt: full, attachments: acpAttachments })
        } else {
          ok = await startNewThread(by, harness, cwd ?? "", full, acpAttachments)
        }
      } catch (error) {
        interruptSendingDraft(recoveryId)
        const message = error instanceof Error ? error.message : String(error)
        // The draft comes back, so the person may send it again: the same failure says so once, in place.
        toast.error(message, { id: `send-failed:${message}` })
        return
      }
      if (ok) {
        attachments.discard(restorableDraft.attachments)
        skills.rememberHanded(skillKey, resolvedSkills.handed)
        recordSentPlanBuilds(text, draftPlans, continuesViewing
          ? { thread: viewingRef.path }
          : { conversation: activeAcp(acpStore.get())?.key })
      } else {
        const currentOwnKey =
          activeAcp(acpStore.get())?.draftKey ??
          threadsStore.get().opening?.ref.path ??
          threadsStore.get().viewing?.ref.path ??
          sessionDraftKey(openSessionDraft(threadGroupsStore.get())) ??
          composerDraftKey(sessionStore.get().meta?.cwd ?? "")
        // A queued message being edited there has the field: a save it refused comes back into the edit's own draft.
        const editing = queuedEditOf(currentOwnKey)
        const currentDraftKey = editing ? queuedEditKey(editing) : currentOwnKey
        // This callback still owns the submitted attachment bucket, even after navigation.
        // Another window may now own the first journal. Keep this message separately so the
        // existing composer can offer Restore without replacing a newer draft or resending it.
        const restored = !projectApexId(submittedDraftKey) && restoreEmptyDraft(
          submittedDraftKey,
          restorableDraft.text,
          restorableDraft.plans,
          projectStart ? projectDestination(place) : undefined,
          restorableDraft.attachments.length > 0
        )
        if (restored) {
          attachments.reattach(restorableDraft.attachments)
        } else {
          retainRejectedDraft(
            submittedDraftKey,
            restorableDraft.text,
            restorableDraft.attachments,
            restorableDraft.plans,
            projectStart ? projectDestination(place) : undefined
          )
        }
        if (currentDraftKey === submittedDraftKey && restored) {
          draftRef.current = restorableDraft.text
        } else {
          toast.error(
            "The message was not sent. Your original draft is saved in its conversation."
          )
        }
      }
      if (feedback && ok) await finishFeedback(recoveryId)
      else settleSendingDraft(recoveryId)
      return
    },
    [attachments, draft, storedDraft, draftKey, draftPlans, cwd, chat]
  )

  /**
   * The pencil on one of the queue's rows: the host holds it for the edit, and the field takes it, while the draft
   * being written waits under its own key, the caret's place kept with it.
   */
  const beginEdit = useCallback(async (request: { id: string; text: string }, _body: string, target: QueueTarget) => {
    // A textarea keeps its selection when it loses focus to the pencil.
    const node = textarea.current
    const caret = node ? toDraftOffset(viewRef.current, node.selectionEnd) : draftRef.current.length
    await beginQueuedEdit({ key: ownDraftKey, target, request, caret })
  }, [ownDraftKey])

  /** Cancel or Escape: the message goes as it was, and the draft set aside is back. */
  const cancelEdit = useCallback(async () => {
    const edit = queuedEditOf(ownDraftKey)
    if (!edit) return
    clearAttachments()
    caretAfterEdit.current = edit.caret ?? null
    await cancelQueuedEdit(ownDraftKey)
  }, [ownDraftKey, clearAttachments])

  /**
   * Enter or Save: the edited message back in its place in the queue, which then goes on. ⌘↩ (`steer`) saves it and
   * sends it into the running turn now, as the row's ↑ does. One that left the queue meanwhile goes as a new message,
   * as the line over the field says; one another device changed first takes these words over its own.
   */
  const saveEdit = useCallback(async (mode?: Exclude<SendMode, "interrupt">) => {
    const by = personNow()
    const edit = queuedEditOf(ownDraftKey)
    if (!edit) return
    const standing = editStanding(edit)
    if (standing.kind === "missing") return
    let done = false
    if (chat?.ownerSession && (mode === "steer" || standing.kind === "sent" || standing.kind === "removed")) {
      toast.error("Open the Thread directly to steer or resend this edit. Your draft is saved.")
      return
    }
    if (standing.kind === "sent" || standing.kind === "removed") {
      await submitDraft(by, mode, async (message, files) => {
        done = mode === "steer" && acp.canSteer() ? await acp.steer(by, message, files) : await sendAsNew(by, edit, message, files)
        return done
      })
    } else {
      await submitDraft(by, undefined, async (message, files) => {
        try {
          await saveQueuedEdit(edit, message, files, standing.kind === "changed" ? standing.text : undefined)
        } catch (error) {
          // Gone or changed meanwhile, the line over the field says so with its one action; anything else, here.
          if (editStanding(edit).kind === "editing") toast.error(error instanceof Error ? error.message : String(error), { id: `queued-edit:${edit.requestId}` })
          return false
        }
        done = true
        if (mode === "steer") void acp.steerQueued(by, edit.requestId)
        return true
      })
    }
    if (!done) return
    caretAfterEdit.current = edit.caret ?? null
    endQueuedEdit(ownDraftKey)
  }, [ownDraftKey, submitDraft, chat?.ownerSession])

  const planDecision = usePlanDecision()
  const submit = useCallback(async (mode?: SendMode, pick?: PickGuard) => {
    // The press, taken before anything awaits: every send and open below lands as it (`Origin`).
    const by = personNow()
    if (localRecovery || preparingSends.current.has(draftKey)) return
    preparingSends.current.add(draftKey)
    try {
      if (pick) {
        if (pick.current()) await submitDraft(by, mode, undefined, undefined, pick)
        return
      }
      if (queuedEditOf(ownDraftKey)) {
        await saveEdit(mode === "interrupt" ? undefined : mode)
        return
      }
      // Addressed to an Apex: it goes to that Apex's conversation as the person's, and the Apex opens.
      const apex = apexAddresseeStore.get().to[draftKey]
      if (apex) {
        // The Apex opens once the send is taken, which can be seconds later: as the press that sent it.
        await submitDraft(by, mode, (message, files) => sendToApex(by, apex.conversation, async () => {
          const request = crypto.randomUUID()
          const sent = await sendTo(apex.conversation, message, files, request)
          if (sent) {
            // Placed by the router: kept with why, for the line above it in the Apex's Thread and the router's recent.
            if (apex.route) keepRoutedSend({ request, conversation: apex.conversation, to: apex.thread, level: apex.route.level, why: apex.route.why, ...(apex.route.also && { also: apex.route.also }), ...(apex.route.cluster && { cluster: apex.route.cluster }), text: message, ...(cwd && { folder: cwd }) })
            unaddressApex(draftKey)
          }
          return sent
        }))
        return
      }
      const conversation = activeLiveAcp(acpStore.get())?.key
      const to = conversation ? addresseeStore.get().to[conversation] : undefined
      if (conversation && to) {
        await submitDraft(by, mode, undefined, { conversation, to })
        return
      }
      // A reply to a plan the harness is waiting on asks for changes. A
      // harness that takes words with its refusal gets them there, the way
      // its own terminal sends them; otherwise the plan is turned down first,
      // so the reply isn't queued behind its approval.
      if (planDecision?.approval && draft.trim() && attachments.items.length === 0 && planTakesFeedback(planDecision.approval)) {
        await submitDraft(by, mode, (message) => keepPlanning(planDecision, message))
        return
      }
      if (planDecision?.approval && (draft.trim() || attachments.items.length > 0)) await keepPlanning(planDecision)
      await submitDraft(by, mode)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      preparingSends.current.delete(draftKey)
    }
  }, [draftKey, ownDraftKey, saveEdit, submitDraft, planDecision, draft, attachments.items.length, cwd, localRecovery])
  // An explicit confirmation to send here uses the current draft.
  useEffect(() => {
    const send = () => void submit()
    window.addEventListener("mako:composer-send", send)
    return () => window.removeEventListener("mako:composer-send", send)
  }, [submit])
  const carries = attachments.items.length === 0
  useEffect(() => {
    const go = () => switchToNewest(ownDraftKey, carries)
    window.addEventListener("mako:stale-send-switch", go)
    return () => window.removeEventListener("mako:stale-send-switch", go)
  }, [ownDraftKey, carries])
  // The field now holds another Session's words: a line asking about the last one goes, and words carried here land.
  useEffect(() => {
    const { session } = currentOnScreen()
    forgetAsking(session)
    receiveCarried(session, ownDraftKey)
  }, [ownDraftKey])

  const pick = useCallback(
    (value: string, context?: ContextInput) => {
      if (!mention) return
      // An Apex from `@` is where the message goes, not words in it.
      const apexThread = pickedApex(value)
      const apex = apexThread ? apexesStore.get().byThread[apexThread] : undefined
      if (apex?.conversation) {
        const next = replaceMention(draft, mention, "")
        update(next.text.trim() ? next.text : "")
        setMention(null)
        addressApex(draftKey, { thread: apex.thread, name: apex.name, conversation: apex.conversation })
        focusComposerSoon(textarea, next.text.trim() ? next.caret : 0, viewRef, activeAttachmentDraft)
        return
      }
      // A Fin from `@` is who the message goes to, not words in it.
      const fin = pickedFin(value)
      if (fin) {
        const state = acpStore.get()
        const conversation = activeLiveAcp(state)
        const agent = conversation ? threadChildren(state, conversation.threadId).find((entry) => entry.child?.thread === fin) : undefined
        const addressee = agent && addresseeOf(agent)
        const next = replaceMention(draft, mention, "")
        update(next.text.trim() ? next.text : "")
        setMention(null)
        if (conversation && addressee) address(conversation.key, addressee)
        focusComposerSoon(textarea, next.text.trim() ? next.caret : 0, viewRef, activeAttachmentDraft)
        return
      }
      // A row that names a record (a pull request from `#`) becomes its chip.
      if (context) {
        const anchor = attachments.addRecord(context)
        const next = replaceMention(draft, mention, anchor)
        update(next.text)
        setMention(null)
        focusComposerSoon(textarea, next.caret, viewRef, activeAttachmentDraft)
        return
      }
      if (value === REVIEW_COMMAND) {
        const left = replaceMention(draft, mention, "").text
        update(left.trim() ? left : "")
        setMention(null)
        openReviewPicker()
        return
      }
      let replacement = value
      if (value === GIT_CONFLICT_CONTEXT) {
        const file = gitConflictAttachment()
        if (!file) { toast.info("No conflicts remain in the selected repository."); return }
        replacement = attachments.add([file])
        if (!replacement) return
      }
      if (value === PULL_REQUEST_CONTEXT) {
        const file = pullRequestAttachment()
        if (!file) { toast.info("This branch has no pull request on GitHub."); return }
        replacement = attachments.add([file])
        if (!replacement) return
      }
      if (value === APP_SETUP_CONTEXT) {
        const file = appSetupAttachment()
        if (!file) { toast.info("The app is being set up already."); return }
        replacement = attachments.add([file])
        if (!replacement) return
      }
      dismissed.current = mention
      const next = replaceMention(draft, mention, replacement)
      update(next.text)
      if (value.startsWith("@thread:")) {
        prefetchThreadReferences(value, threadsStore.get().threads)
      }
      setMention(null)
      focusComposerSoon(textarea, next.caret, viewRef, activeAttachmentDraft)
    },
    [attachments, draft, draftKey, mention, update]
  )

  const stopCurrentTurn = useCallback(() => actions.stopCurrentTurn(), [])
  const plan = useRef<PlanHandle>(null)
  const [planning, setPlanning] = useState(false)

  const browsing = mention?.sigil === "@" && browsingModels(mention.query)
  const models = useModelMenu(catalog, browsing ? mention.query : undefined, pick, () => {
    dismissed.current = mention
    setMention(null)
  })

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (models.keyDown(event)) return
    if (event.nativeEvent.isComposing) return
    const way = historyKey(event)
    if (way) {
      if (travel(way)) event.preventDefault()
      return
    }
    // A caret moved by a key ends the typing step, as native undo does.
    if (/^(Arrow|Home|End|Page)/.test(event.key)) draftHistory(draftKey).seal()
    // The mention menu owns navigation keys while it is showing rows.
    if (
      mention &&
      menuVisible &&
      ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key)
    )
      return
    const node = textarea.current
    // Like a chip at the start of the draft, the Fin it's addressed to goes with a Backspace there.
    if (event.key === "Backspace" && node && node.selectionStart === 0 && node.selectionEnd === 0) {
      const conversation = activeLiveAcp(acpStore.get())?.key
      if (conversation && addresseeStore.get().to[conversation]) {
        event.preventDefault()
        unaddress(conversation)
        return
      }
    }
    if (node && (event.key === "Backspace" || event.key === "Delete")) {
      const start = node.selectionStart
      const end = node.selectionEnd
      const units = view.spans.map((span) => ({ start: span.viewStart, end: span.viewEnd }))
      const touched = units.filter(
        (range) =>
          start !== end
            ? range.start < end && range.end > start
            : event.key === "Backspace"
              ? range.start < start && range.end >= start
              : range.start <= start && range.end > start
      )
      if (touched.length)
        node.setSelectionRange(
          Math.min(start, ...touched.map((range) => range.start)),
          Math.max(end, ...touched.map((range) => range.end))
        )
    }
    // Editing a queued message, Escape cancels the edit, never the turn; Enter saves it in its place, and ⌘↩ saves it
    // into the running turn now, whichever way round the two go for a new message (`steerOnEnter`).
    if (queuedEdit && event.key === "Escape") {
      event.preventDefault()
      void cancelEdit()
      return
    }
    if (queuedEdit && event.key === "Enter" && !event.shiftKey) {
      event.preventDefault()
      void submit(event.metaKey || event.ctrlKey ? "steer" : undefined)
      return
    }
    if (
      !queuedEdit &&
      event.key === "ArrowUp" &&
      node &&
      node.selectionStart === 0 &&
      node.selectionEnd === 0
    ) {
      if (!promptHistory.current) {
        const list = collectPromptHistory()
        if (list.length > 0)
          promptHistory.current = { list, at: list.length, stash: draft }
      }
      const history = promptHistory.current
      if (history && history.at > 0) {
        event.preventDefault()
        history.at -= 1
        const recalled = history.list[history.at]!
        update(recalled)
        requestAnimationFrame(() => node.setSelectionRange(0, 0))
        return
      }
    }
    if (event.key === "ArrowDown" && promptHistory.current) {
      const history = promptHistory.current
      event.preventDefault()
      history.at += 1
      if (history.at >= history.list.length) {
        update(history.stash)
        promptHistory.current = null
      } else {
        update(history.list[history.at]!)
      }
      return
    }
    // Tab takes the suggestion into the draft, to send or change; Escape puts it aside for this turn.
    if (suggested && event.key === "Tab" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault()
      takeSuggestion()
      return
    }
    if (suggested && event.key === "Escape") {
      event.preventDefault()
      dismissSuggestion(suggested.conversation, suggested.after)
      return
    }
    if (
      event.key === "Tab" &&
      event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      plan.current?.toggle()
    ) {
      event.preventDefault()
      return
    }
    if (event.key === "Enter" && !event.shiftKey) {
      promptHistory.current = null
      event.preventDefault()
      // The send button turns while the conversation loads; Enter adds no notice of its own.
      if (enterWaitsQuietly(held)) return
      const modified = event.metaKey || event.ctrlKey
      // ⌥↩ is the person's "interrupt and send": the turn stops and these words start the next one.
      void submit(event.altKey && turnRunning ? "interrupt" : modified !== steerOnEnter ? "steer" : undefined)
    }
    if (event.key === "Escape" && turnRunning) {
      event.preventDefault()
      void stopCurrentTurn()
    }
  }

  const busy = status.streaming || status.compacting
  const liveHarness = useAcp((state) => activeAcp(state)?.harness ?? null)
  const apexStop = useApexStop({ conversationKey: liveKey, onStopApex: () => void stopCurrentTurn() })
  // Another device's conversation read from its copy while that device is off: a message waits for it, words alone.
  const copyOn = useReadingCopy()
  const draftPlaceholder = useAcp(state => {
    const live = activeLiveAcp(state)
    if (!live || !draftOnlyCopy(live)) return null
    if (live.readRefusal) return "Draft a message until access returns"
    if (!live.copy) return "Draft a message while this Thread loads"
    return refreshingCopy(live) ? "Draft a message while this Thread refreshes" : `Draft a message until ${live.elsewhere ?? "its computer"} reconnects`
  })
  const steeringKind = useThreads((state) => {
    const steering = descriptorFor(state, liveHarness)?.capabilities.steering
    return steering?.state === "implemented" ? steering.lands : null
  })
  const supportsSteering = steeringKind !== null
  const steerOnEnter = usePrefs((state) => state.steerOnEnter)
  const chatStyle = usePrefs((state) => state.chatStyle)
  const steerTitle = steeringTitle(steeringKind)
  const liveRunning = useAcp((state) => {
    const active = activeAcp(state)
    return (
      active?.kind === "starting" ||
      Boolean(
        active &&
        (active.session.status === "running" ||
          active.requests?.some(
            (request) => request.status === "dispatching"
          ) ||
          promptDelivery(active).starting)
      )
    )
  })
  const liveStarting = useAcp((state) => {
    const active = activeAcp(state)
    return (
      active?.kind === "starting" ||
      Boolean(
        active &&
        active.session.status !== "running" &&
        (active.session.status === "starting" ||
          active.requests?.some(
            (request) => request.status === "dispatching"
          ) ||
          promptDelivery(active).starting)
      )
    )
  })
  // Running, or starting: a steer sent while the turn starts goes to its run once it does (`takesSteer`).
  const liveWorking = useAcp((state) => {
    const live = activeLiveAcp(state)
    return Boolean(live && takesSteer(live))
  })
  const canSteer = supportsSteering && liveWorking
  const stopping = useAcp((state) => stopLabel(activeLiveAcp(state)))
  const liveThreadPath = useAcp((state) => activeAcp(state)?.threadPath)
  const routedHarness = useThreads(
    (state) => state.opening?.ref.harness ?? state.viewing?.ref.harness ?? null
  )
  const routedPath = useThreads((state) => state.viewing?.ref.path)
  const liveOwnsComposer = Boolean(
    liveHarness && (!routedPath || routedPath === liveThreadPath)
  )
  // What waits for an off device is its words alone: nothing to attach, no harness, model, effort or access to choose.
  const recovery = useCloudHold(liveOwnsComposer ? liveKey : undefined)
  const wordsOnly = liveOwnsComposer && copyOn !== null
  const viewingRunning = useThreads((state) => state.run?.status === "running")
  const turnRunning = composerTurnRunning({
    builtinRunning: status.streaming,
    livePresent: Boolean(liveHarness),
    liveRunning,
    liveThreadPath,
    viewingPath: routedPath,
    viewingRunning,
  })
  const hasContent = Boolean(draft.trim()) || attachments.items.length > 0
  const enterAction = composerEnterAction({
    canSteer: liveOwnsComposer && canSteer,
    steerOnEnter,
  })
  const resume = useComposerResume(liveOwnsComposer && !turnRunning && hostConnected && !held && !recovery)
  const addressee = useAddressee((state) => (liveKey ? state.to[liveKey] : undefined))
  const primaryAction = queuedEdit
    ? editStand?.kind === "sent" || editStand?.kind === "removed" ? "send" : "save"
    : composerActionKind({
    running: turnRunning && hostConnected && !held,
    hasContent,
    steer: enterAction === "steer",
    resume: resume !== null,
    straight: Boolean(addressee && liveOwnsComposer && !held),
  })
  const viewingResumeUnavailable = useThreads(
    (state) => state.viewing?.ref.resumeUnavailable
  )
  const viewingKept = useThreads((state) =>
    state.viewing?.ref.archived ? (state.viewing.ref.copyOnly ? "copy" : "records") : null
  )
  // A session whose records a newer version of its harness wrote goes on from its transcript until the harness is updated (`RestorePlan`).
  const viewingOutdated = useRestorePlans((state) => viewingPath !== undefined && state.plans[viewingPath]?.kind === "update")
  const newHarness = useThreads((state) => state.composerHarness)
  const { thread, session: shownSession } = here
  const finsHere = useRailAcp(state => threadChildren(state, thread).some(agent => agent.child?.name))
  const apexAddressee = useApexAddressee((state) => state.to[draftKey])
  // An element pick can outlive a render, a draft or a Thread. Bind to this mount and
  // recheck the stores as well, since navigation can precede the next layout effect.
  const draftOnly = useRef(false)
  const deciding = useRef(false)
  useLayoutEffect(() => {
    deciding.current = Boolean(planDecision)
    draftOnly.current = Boolean(hasContent || draftPlans?.length || queuedEdit || apexAddressee || addressee || planDecision)
  }, [hasContent, draftPlans, queuedEdit, apexAddressee, addressee, planDecision])
  const pendingPick = useRef<PickGuard | null>(null)
  const [pickNumber, setPickNumber] = useState(0)
  useLayoutEffect(() => {
    if (!draftReady || held) return
    return bindPickComposer({
      conversation: liveKey,
      text: () => draftText(draftKey),
      draftOnly: () => draftOnly.current,
      approval: () => activeLiveAcp(acpStore.get())?.permission?.id,
      current() {
        const here = currentOnScreen()
        const live = activeAcp(acpStore.get())
        const view = threadsStore.get()
        const edit = queuedEditOf(ownDraftKey)
        return !composing.current && !openingHoldsSend(view) &&
          here.thread === thread && here.session === shownSession && live?.key === liveKey &&
          (live?.draftKey ?? view.opening?.ref.path ?? view.viewing?.ref.path ??
            sessionDraftKey(openSessionDraft(threadGroupsStore.get())) ?? composerDraftKey(sessionStore.get().meta?.cwd ?? "")) === ownDraftKey &&
          (edit ? queuedEditKey(edit) : ownDraftKey) === draftKey && view.composerHarness === newHarness &&
          apexAddresseeStore.get().to[draftKey] === apexAddressee &&
          (liveKey ? addresseeStore.get().to[liveKey] : undefined) === addressee
      },
      send(guard) {
        pendingPick.current = { ...guard, current: () => !deciding.current && guard.current() }
        setPickNumber((number) => number + 1)
      },
    })
  }, [draftReady, held, draftKey, ownDraftKey, liveKey, thread, shownSession, newHarness, apexAddressee, addressee])

  // Wait for the render containing every chip. A routed message, queue edit or
  // plan decision needs its own confirmation in the composer.
  useEffect(() => {
    const pickSend = pendingPick.current
    if (!pickSend) return
    pendingPick.current = null
    if (queuedEdit || apexAddressee || addressee || planDecision || !pickSend.current() || draft !== draftText(draftKey)) {
      pickSend.finish?.()
      return
    }
    void submit(undefined, pickSend).finally(pickSend.finish)
  }, [pickNumber, queuedEdit, apexAddressee, addressee, planDecision, draft, draftKey, submit])

  // A deliberate Apex that hasn't heard from the person yet: its first message is what it's for.
  const liveThread = useAcp((state) => (activeLiveAcp(state)?.requests?.length ? undefined : activeLiveAcp(state)?.threadId))
  const unbriefed = useApexes((state) => (liveThread ? state.byThread[liveThread]?.name : undefined))
  // The next prompt the Thread's host suggests, in the empty composer of a Session the person drives from here.
  const suggested = usePromptSuggestion(!queuedEdit && !hasContent && liveOwnsComposer && !held && !copyOn && !addressee && !apexAddressee && !planDecision && !planning && !turnRunning)
  const takeSuggestion = () => {
    if (!suggested) return
    dismissSuggestion(suggested.conversation, suggested.after)
    update(suggested.text)
    const node = textarea.current
    node?.focus()
    requestAnimationFrame(() => node?.setSelectionRange(suggested.text.length, suggested.text.length))
  }
  // Console's resting prompt names who it asks and the two keys that open a menu, as a terminal's prompt line does.
  const askAnything = (title: string) => (chatStyle === "console" ? `Ask ${title} — / commands · @ files` : "Ask anything")
  const placeholder = queuedEdit
    ? "The queued message's new words"
    : apexAddressee
    ? `Message ${apexAddressee.name}`
    : unbriefed && liveOwnsComposer && !held
    ? `What is ${unbriefed} for, and what should it start on?`
    : addressee && liveOwnsComposer && !held
    ? `Send a note to ${addressee.title}`
    : planDecision && !held
    ? `Tell ${harnessTitle(planDecision.harness ?? newHarness)} what to change in the plan`
    : planning && !held && !turnRunning
    ? `Describe what to plan — ${harnessTitle(newHarness)} proposes a plan before changing anything`
    : held
    ? held.kind !== "loading"
      ? `Draft a reply for ${harnessTitle(newHarness)} — conversation could not load`
      : newHarness === held.ref.harness
        ? `Draft a reply for ${harnessTitle(newHarness)} — loading conversation…`
        : `Draft a reply — moves this conversation to ${harnessTitle(newHarness)} once it loads`
    : liveOwnsComposer && liveHarness
      ? copyOn
        ? draftPlaceholder ?? WAITING_PLACEHOLDER
        : liveStarting
        ? `Queue for ${harnessTitle(liveHarness)}`
        : liveRunning
          ? composerRunningPlaceholder(harnessTitle(liveHarness), enterAction, canSteer)
          : newHarness !== liveHarness
            ? `Reply — moves this conversation to ${harnessTitle(newHarness)}`
            : finsHere ? `Ask anything, or @ a ${FIN_WORD}` : askAnything(harnessTitle(liveHarness))
      : routedHarness
        ? savedSessionPlaceholder({
            routed: routedHarness,
            chosen: newHarness,
            title: harnessTitle,
            resumeUnavailable: Boolean(viewingResumeUnavailable),
            kept: viewingKept,
            outdated: viewingOutdated,
            running: viewingRunning,
            fins: finsHere ? FIN_WORD : null,
          })
        : newSessionKey
          ? draftOnApex ? `Start a new conversation of this Apex with ${harnessTitle(newHarness)}` : `Start a new Thread here with ${harnessTitle(newHarness)}`
          : askAnything(harnessTitle(newHarness))

  /** The field's text as an edit of the draft: typed, deleted, pasted or composed. */
  const editFromField = (node: HTMLTextAreaElement) => {
    promptHistory.current = null
    // Typing anything puts the suggestion aside: it doesn't come back when the words go.
    if (suggested && node.value) dismissSuggestion(suggested.conversation, suggested.after)
    const replaced = replacing.current?.text === view.text ? replacing.current : undefined
    replacing.current = null
    // A chip an edit reached into went whole; its record goes with
    // it, and one whose anchor came back returns.
    const typed = editDraftView(draft, view, node.value, node.selectionEnd, replaced)
    // Typed and deleted characters run on as one undo step; a paste, a cut or a chip taken out is one.
    const step = clipboard.inserting.current
      ? "whole"
      : draftStepKind(replaced?.inputType, !replaced || replaced.start === replaced.end)
    update(
      typed.draft,
      step,
      replaced && { start: toDraftOffset(view, replaced.start, true), end: toDraftOffset(view, replaced.end) }
    )
    attachments.restoreRemoved(typed.draft)
    for (const id of clipboard.edit(typed.draft)) attachments.remove(id)
    const next = draftView(typed.draft, labels)
    const caret = toViewOffset(next, typed.caret)
    keptSelection.current = null
    if (next.text !== node.value) {
      // The draft didn't change, so nothing will render: put the
      // textarea back by hand.
      if (typed.draft === draft) {
        node.value = next.text
        node.setSelectionRange(caret, caret)
      } else pendingCaret.current = caret
    }
    if (dismissed.current && replaced && toDraftOffset(view, replaced.start, true) <= dismissed.current.start) dismissed.current = null
    offerMention(mentionIn(typed.draft, next, caret))
  }
  useEffect(() => {
    editFromFieldRef.current = editFromField
  })

  // The composer has no line over it. What waits on the person (asks, the
  // queue, notices) stands over it as raised panels of its width (`.raised-panel`),
  // and the input with its control row is one framed box in the transcript's
  // column, with where the work runs on the line under it (`composer-frame.tsx`).
  return (
    <div data-composer data-chat-style={chatStyle === "reader" ? undefined : chatStyle} inert={!draftReady} aria-busy={!draftReady} className={cn("flex min-h-(--composer-rest) shrink-0 flex-col", expanded ? "max-h-[80dvh]" : "max-h-[55dvh]")}>
      <div className={COMPOSER_COLUMN}>
        <div data-composer-row className="mx-3">
          <StillGoalBar />
        </div>
        <StillFinAsks />
        <div data-composer-row className="mx-3">
          <StillSidePanel />
          <StillReviewPickerSlot cwd={cwd} />
        </div>
        <div data-composer-row className="mx-3">
          <StillPromptQueue onEdit={beginEdit} />
        </div>

        {status.queued > 0 ? (
          <div className="mx-3 mb-1.5 flex items-center gap-2 text-label text-faint">
            <Chip>{status.queued} queued</Chip>
            <span>will be sent when this turn ends</span>
            <button
              type="button"
              onClick={() => void actions.clearQueue()}
              className="pressable ml-auto flex items-center gap-1 px-1 hover:text-foreground"
            >
              <XIcon className="size-3" />
              Clear
            </button>
          </div>
        ) : null}

        {planDecision ? (
          <div data-composer-row className="mx-3">
            <PlanDecisionBar key={planDecision.plan.id} decision={planDecision} />
          </div>
        ) : null}
        <div data-composer-row className="mx-3">
          <StillRecipeApprovalCard folder={cwd} />
        </div>
        <ComposerNotices meta={meta} draftKey={draftKey} />

        <input
          ref={filePicker}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            void attach([...(event.target.files ?? [])])
            event.target.value = ""
          }}
        />

        <div
          onDragOver={(event) => {
            event.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault()
            setDragging(false)
            void attach([...event.dataTransfer.files])
          }}
          className={cn(
            COMPOSER_BOX,
            (dragging || referencing) && "ring-1 ring-foreground/40 ring-inset"
          )}
        >
          {referencing ? (
            <div aria-live="polite" className="pointer-events-none absolute inset-x-0 top-1 z-10 flex justify-center">
              <span className="bg-raised px-2 py-1 text-label text-muted-foreground">
                Drop to reference this conversation
              </span>
            </div>
          ) : null}
          {browsing ? models.menu : mention ? (
            <MentionMenuSlot
              catalog={catalog}
              key={mention.start + mention.sigil}
              kind={mention.sigil}
              leading={!draft.slice(0, mention.start).trim()}
              query={mention.query}
              onPick={pick}
              onVisibility={setMenuVisible}
              onDismiss={() => {
                dismissed.current = mention
                setMention(null)
                textarea.current?.focus()
              }}
            />
          ) : null}

          {/*
           * The chips are painted behind a transparent textarea, glyph for
           * glyph. Keeping the real <textarea> as the input is what preserves
           * native caret, IME and spellcheck — a contenteditable would trade
           * all three for the same visual result. Undo is the draft's own
           * (`draft-history.ts`): the textarea's text is set from the draft,
           * and the browser's history goes each time it is.
           */}
          {queuedEdit && editStand ? (
            <QueuedEditBar standing={editStand} canSteer={liveOwnsComposer && canSteer} onCancel={() => void cancelEdit()} onAct={() => void submit()} />
          ) : null}
          <ChildComposerNote />
          {chat && !queuedEdit
            ? <ProjectRequest key={`project-chat:${draftKey}`} chat={chat} draft={draft} update={update} />
            : <ApexRouteNote draft={draft} draftKey={draftKey} folder={cwd} active={!projectDraft && !newSessionKey && !liveDraftKey && !viewingPath && !queuedEdit} />}
          <ApexAddresseeNote draft={draftKey} text={draft} folder={cwd} />
          <PartOfApexNote running={turnRunning} />
          <StillComposerSendsTo />
          <PlanContextChips
            plans={draftPlans ?? []}
            onRemove={(plan) => removeDraftPlan(draftKey, plan)}
          />
          <PinNotes key={draftKey} draftKey={draftKey} items={attachments.items} edit={(item, text) => {
            if (activeAttachmentDraft.current !== draftKey) return
            const inDraft = attachments.items.includes(item)
            const revised = revisePin(item, text, inDraft)
            if (inDraft) attachments.replaceRecord(revised)
            else {
              reattach([revised])
              update([draft, attachmentReference(revised)].filter(Boolean).join(" "))
            }
          }} />
          <AttachmentStrip
            items={stripItems}
            onRemove={removeAttachmentTile}
            onReplace={replaceAttachment}
          />

          <div
            ref={scroller}
            className={cn("relative min-h-0 overflow-y-auto overscroll-contain", expanded ? "max-h-[60dvh]" : "max-h-[min(320px,35dvh)]")}
          >
            <ReferenceOverlay
              text={draft}
              attachments={attachments.items}
              labels={labels}
            />
            <textarea
              ref={textarea}
              aria-label="Message"
              {...models.aria}
              value={composingText ?? view.text}
              rows={1}
              onChange={(event) => {
                if (composing.current) setComposingText(event.target.value)
                else editFromField(event.target)
              }}
              onSelect={(event) => {
                if (composing.current) return
                // A label is one unit: the caret steps over it, never into it.
                const node = event.currentTarget
                const current = viewRef.current
                let start = node.selectionStart
                let end = node.selectionEnd
                const span = start === end ? spanInside(current, start) : undefined
                if (span) {
                  const from = lastCaret.current
                  start = end =
                    from === span.viewStart ? span.viewEnd
                    : from === span.viewEnd ? span.viewStart
                    : start - span.viewStart < span.viewEnd - start ? span.viewStart : span.viewEnd
                  node.setSelectionRange(start, end)
                }
                lastCaret.current = start === end ? start : null
                keptSelection.current = {
                  draft: draftRef.current,
                  start: toDraftOffset(current, start, true),
                  end: toDraftOffset(current, end),
                }
              }}
              // Only a key that moves the caret without an edit: an edit's change set the mention already, and setting it
              // again on the key's release committed a second time for every key.
              onKeyUp={(event) => {
                if (/^(Arrow|Home|End|Page)/.test(event.key)) syncMention()
              }}
              onClick={syncMention}
              onBlur={() => {
                // Let a click inside the menu land before it unmounts. Only
                // the menu open at the blur closes: the + menu takes focus,
                // inserts a sigil and opens its menu a frame before focus
                // returns, and this timer can fire in between.
                const open = mention
                setTimeout(() => {
                  if (document.activeElement !== textarea.current)
                    setMention((current) => (current === open ? null : current))
                }, 120)
              }}
              onKeyDown={onKeyDown}
              onCopy={clipboard.onCopy}
              onCut={clipboard.onCut}
              onPaste={clipboard.onPaste}
              readOnly={!draftReady}
              placeholder={draftReady ? (suggested?.text ?? placeholder) : "Opening workspace…"}
              spellCheck={false}
              className={cn(
                // No max-height and no scrolling of its own — the wrapper owns
                // both, so the painted layer behind it stays in register.
                COMPOSER_INPUT,
                suggested && "pr-20",
                // Transparent glyphs let the overlay show through; the caret
                // and selection stay native and visible.
                "text-transparent caret-sea selection:bg-fill-selected selection:text-transparent"
              )}
            />
            {suggested ? <SuggestionKey onTake={takeSuggestion} /> : null}
          </div>

          <div className={COMPOSER_CONTROLS}>
            {wordsOnly ? null : (
              <ComposerAdditions
                meta={meta}
                disabled={!draftReady}
                attachFiles={attach}
                onAttach={() => filePicker.current?.click()}
                onReference={(sigil) => {
                  // A sigil opens its menu only at a word boundary, so one put
                  // after a word gets a space before it.
                  const node = textarea.current
                  const before = node ? node.value.slice(0, node.selectionStart) : ""
                  const gap = before && !/\s$/.test(before) ? " " : ""
                  window.dispatchEvent(new CustomEvent("mako:insert", { detail: `${gap}${sigil}` }))
                }}
              />
            )}
            {/* Reader wraps these controls in a narrow pane. Console scrolls them behind a faded edge. */}
            <div ref={routingRow} className={COMPOSER_ROUTING}>
              {wordsOnly ? null : <StillComposerRouting plan={plan} onPlanning={setPlanning} />}
            </div>

            {/* Console has one status bar: where the work runs goes on the model's line instead of a line of its own. */}
            {chatStyle === "console" ? <ComposerStatus>{wordsOnly ? null : <StillComposerPlace />}</ComposerStatus> : null}

            <div className="ml-2 flex shrink-0 items-center gap-1">
              <Slot
                name="composer.trailing"
                meta={meta}
                disabled={busy}
                attachFiles={attach}
              />
              {draft.length > 0 || expanded ? <IconAction label={expanded ? "Collapse draft" : "Expand draft"} size="xs" side="top" onClick={() => { setExpanded((value) => !value); textarea.current?.focus({ preventScroll: true }) }}>
                {expanded ? <Minimize2Icon /> : <Maximize2Icon />}
              </IconAction> : null}
              {/* Keep the context ring beside the send it prices. */}
              {liveOwnsComposer && !wordsOnly ? <ContextMeter /> : null}
              {/*
               * What Enter does is said once, by the placeholder, and shown
               * by the button's icon; Cmd+Enter does the other thing. The
               * preference itself is a row in Settings > Conversation. A
               * toggle here once sat 4px from the primary action at three
               * times its width and made the pair read as one lump.
               */}
              <span className="relative flex">
              {apexStop.popover}
              <ComposerActionButton
                action={primaryAction}
                resumeLabel={resume?.resume.label}
                onResume={() => void resume?.run()}
                ready={hasContent && !localRecovery && !held && hostConnected && !recovery && !(liveOwnsComposer && draftPlaceholder) && editStand?.kind !== "missing"}
                waiting={sendWaitingWords(held, confirmingRoute)}
                stopping={recovery ? "This Thread needs recovery" : liveOwnsComposer ? stopping : undefined}
                steerTitle={steerTitle}
                onSend={() => void submit(primaryAction === "steer" ? "steer" : undefined)}
                onStop={apexStop.press}
              />
              </span>
            </div>
          </div>
        </div>
        {chatStyle === "console" ? null : <ComposerStatus>{wordsOnly ? null : <StillComposerPlace />}</ComposerStatus>}
      </div>
    </div>
  )
}

/**
 * An edited message that left the queue before its save, sent as a new one, as the line over the field offered: to
 * the live conversation, or the native session it waited in.
 */
async function sendAsNew(by: Origin, edit: QueuedEdit, message: string, files: PromptAttachment[]): Promise<boolean> {
  if (edit.target.kind === "live") return acp.send(by, message, files)
  const viewing = threadsStore.get().viewing?.ref
  return viewing?.path === edit.target.path ? threads.reply(by, viewing, message, files) : false
}

/** A prompt the person wrote, to recall: not empty, and not Mako's words picking up a turn cut short (`savedContinuation`). */
function yourPrompt(text: string): boolean {
  return text !== "" && !savedContinuation(text)
}
