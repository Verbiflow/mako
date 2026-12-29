import { personNow } from "@/state/screen-origin"
import { useCloudHold } from "@/state/cloud-recovery"
import { use, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { useAccountList } from "./account-list"
import { PartOfApexLine } from "@/components/apexes/part-of-apex"
import { useShownOffer } from "@/state/apex-belonging"
import { FinOfApexNote } from "./apex-fins"
import { FinAskCard } from "./fin-ask"
import { LimitContinueCard } from "./limit-wait"
import { FolderWaitCard } from "./folder-wait"
import { FinsNeedYou } from "@/components/composer/fin-asks"
import { sendDirect, unaddress, useAddressee, useThreadAsks } from "@/state/apex-fins"
import { useLeadsFins } from "@/state/fin-pips"
import type { AgentAsk } from "@mako/host/contracts/agent-asks"
import { FIN_WORD } from "@mako/host/contracts/agents"
import { useShiverCardVisible } from "@/state/shiver-card-view"
import { ArrowDownIcon, CheckCheckIcon, CheckIcon, CornerDownLeftIcon, RotateCwIcon, ShieldQuestionIcon, XIcon } from "lucide-react"
import { latestPendingQuestion, activeInputQuestions, type LiveInputQuestion } from "@mako/host/contracts/live-questions"
import type { LivePermissionRequest, PromptAttachment } from "@mako/host/contracts/providers-acp"
import { bareCommand, identifyTool } from "@mako/sessions/tool-identity"
import { PromptQueue } from "@/components/composer/prompt-queue"
import { useCopyLine, WAITING_PLACEHOLDER } from "@/components/composer/copy-notice"
import { QuietDeviceLine } from "./quiet-line"
import { takesSteer, type QueueTarget } from "@/state/acp-queue"
import { beginQueuedEdit, cancelQueuedEdit, editStanding, endQueuedEdit, heldMessage, markQueuedEditLoaded, queuedBody, queuedEditKey, saveQueuedEdit, useEditStanding, useQueuedEdit } from "@/state/queued-edit"
import { readDraft } from "./drafts"
import { descriptorFor } from "@/state/descriptors"
import { usePrefs } from "@/state/prefs"
import { useThreads } from "@/state/thread-store"
import type { PendingPrompt } from "@/state/prompt-delivery"
import { ToolGlyph } from "@/components/transcript/tool-views"
import { Ticking } from "@/components/ui/ticking"
import { GonePermission } from "@/components/viewer/acp-panel"
import { Exit, ExitScene } from "@/components/ui/exit"
import { toast } from "sonner"
import { cn } from "@/lib/utils"
import { acp, activeLiveAcp, useAcp } from "@/state/acp"
import { acpStore } from "@/state/acp-state"
import { agentAskCard, answerAgentAsk } from "@/state/agent-ask-cards"
import { VARIABLES_ON_MAC } from "./variables-words"
import { WebVariablesFields } from "./variables-fields"
import { canProvideHere } from "@/state/project-variables"
import { serverSecretsDetail, variablesDetail } from "@mako/host/contracts/variables-ask-words"
import { runChoice, wantLine, type AskChoice } from "@/lib/ask-card"
import { optionWords } from "@/lib/question-options"
import { answeredQuestion, answersComplete, asksWords, pickAnswer } from "@/lib/question-steps"
import { askBringBack } from "./moves"
import { shallowEqual } from "@/state/store"
import { record, type AnsweredRecord } from "./answered"
import { Composer, type EditingQueued, type HeldOutgoing, type Outgoing, type Steering } from "./composer"
import { HeldMessages } from "./file-tiles"
import { filesTo, useSendsFiles } from "./files-client"
import { holdMessage } from "./held-messages"
import { HeldSendContext } from "./held-send"
import { WebHarnessIcon } from "./harness-icon"
import { ThreadChips } from "./thread-chips"
import { continueOnHarness, useSwitchTo } from "./harness-switch"
import { webHarnessLabel } from "./labels"
import { useSwitching } from "@/state/live-mode"
import { answeredWords, awaitsLink, dockStatus, linkAction, linkWords, statusWords, workingWords, type DockStatus } from "./dock-status"
import { useLinkStage } from "./link-loss"
import { noteAnswered } from "./install"
import { dropUnsent, keepUnsent, retryUnconfirmed, retryUnsent, sendMessage, useOutbox, type SendTarget } from "./outbox"
import { useWaking, wakeThread } from "./wake"
import { askPreview, useAppStanding } from "./previews"
import { sendWithReviewNotes } from "./review-notes"
import { ReviewTray } from "./review-tray"

/**
 * The phone's dock: everything between the transcript and the keyboard, one column pinned to the bottom of the screen.
 *
 * - A 28 px fade where the transcript runs under it, so words leave rather than being cut.
 * - One small capsule floating above it that says the one thing that matters now (`dock-status.ts`), with the way back
 *   to the newest turn sliding out of it while the reader is up the transcript.
 * - What the agent asks the person, pinned here instead of scrolling away with the transcript: an approval, or its
 *   questions. Up to 60% of the screen, scrolling inside; its answers whole-width rows a thumb's size, the one that lets
 *   it go on alone filled. A question can be answered by typing in the composer under it. Answered, it dims while the
 *   answer is on its way, then leaves a one-line record at the end of its turn (`answeredStore`).
 * - Messages the host refused while the field held other words, each with Retry.
 * - The queue, and the composer.
 *
 * The dock takes its own room in the column, so the transcript above it ends where it starts and never runs under a
 * card; only the capsule floats, and the transcript keeps room at its end for it.
 */

/** What the agent asks, as the dock draws it. */
type Ask =
  | { kind: "approval"; permission: LivePermissionRequest }
  | { kind: "gone"; permission: LivePermissionRequest }
  | { kind: "agent"; ask: AgentAsk }
  | { kind: "question"; id: string; questions: LiveInputQuestion[]; answer: (answers: Record<string, string[]> | null) => Promise<void> | void; dismiss: string }

function lastExchange(): string | undefined {
  const live = activeLiveAcp(acpStore.get())
  return live?.projection?.exchanges.at(-1)?.id
}

interface DockProps {
  conversation: string
  harness: string
  target: SendTarget
  draftKey: string
  /** The reader is up the transcript, away from its newest turn; `jump` takes them back. */
  away: boolean
  jump: () => void
  /** The link's way back after a drop: asks the gateway to reconnect now. */
  reconnect: () => void
  /** A send here asks first, offering the Session the person worked in since. */
  elsewhere?: SendElsewhere
  /** Where the words go, in a Thread of more than one Session (`sendsToWords`): "To Cursor · Ship the session picker". */
  sendsTo?: string
}

/** Before a send to a Session asleep while a newer one of its Thread exists: what's said, and the way to the newer. */
export interface SendElsewhere {
  /** "Send to Cursor fork, idle 20 days?" */
  title: string
  /** "Newest: Claude Code, last message 4 minutes ago" */
  newest: string
  /** Opens the newer Session with these words in its field. */
  switchTo: (text: string) => void
}

export function WebDock({ conversation, harness, target, draftKey, away, jump, reconnect, elsewhere, sendsTo }: DockProps) {
  const held = useCloudHold(conversation)
  const ask = useAsk()
  // Its own ask goes first. While the Shiver card is drawn, a Fin's ask lives there; the dock keeps only this Thread's own asks, plus one line when the card has scrolled away.
  const threadId = useAcp((state) => state.conversations[conversation]?.threadId)
  const card = useShiverCardVisible(threadId)
  const finAsks = useThreadAsks(threadId).filter(ask => !ask.limit?.waiting)
  const fin = ask || card !== null ? undefined : finAsks[0]
  const running = useAcp((state) => {
    const live = activeLiveAcp(state)
    return live?.session.status === "running" || live?.session.status === "starting"
  })
  const canceling = useAcp((state) => activeLiveAcp(state)?.canceling === true)
  const typed = useRef<((text: string) => boolean) | null>(null)
  const answerTyped = useCallback((answer: ((text: string) => boolean) | null) => {
    typed.current = answer
  }, [])
  const unsent = useOutbox((state) => state.unsent.filter((each) => each.conversation === conversation), shallowArray)
  // Said once: after "Send here", the next message goes too, before the list hears of the first.
  const [sure, setSure] = useState(false)
  const asksFirst = elsewhere && !sure ? elsewhere : undefined
  const addressee = useAddressee((state) => state.to[conversation])
  const answering = !addressee && ask?.kind === "question"
  const leads = useLeadsFins(threadId)
  // "Part of <Apex>": the Thread's Mac's word on where it belongs, one tap to file it there.
  // A terminal's session this page hasn't read yet names its Thread only on its row.
  const listedThread = useAccountList((state) => state.rows.find((row) => row.conversation === conversation)?.thread)
  // Never while a turn runs, nor once the person sent here: the line would stand where their next tap lands.
  const partOf = useShownOffer(leads ? undefined : (threadId ?? listedThread), running)
  const switchTo = useSwitchTo(conversation)
  const send = async (text: string, attachments: PromptAttachment[], id: string): Promise<boolean> => {
    const by = personNow()
    // Written to one of an Apex's Fins: it goes there straight, under the message's ID, so a retry delivers it once.
    if (addressee) return Boolean(await sendDirect(conversation, addressee, id, text, attachments))
    if (answering && attachments.length === 0 && typed.current?.(text)) return true
    // Comments on a turn's lines waiting in this Session's draft go with it, as its context, marked with its ID
    // while it goes, so a reload never sends them twice (`review-notes.ts`).
    // Another harness chosen for it (its chip, or a move's Use <harness>): the Thread goes on there with these words.
    if (switchTo) return sendWithReviewNotes(conversation, id, text, (message) => continueOnHarness(by, target, switchTo, message, attachments))
    return sendWithReviewNotes(conversation, id, text, (message) => sendMessage(target, id, message, attachments))
  }
  // Files too large to go inside a message are sent to the Thread's computer as they're picked, and the message goes
  // once they're there (`held-messages.ts`): while that computer is off they wait on this phone, any size of them.
  useSendsFiles()
  const runsOn = useAccountList((state) => state.rows.find((row) => row.conversation === conversation)?.runsOn)
  const deviceName = useAccountList((state) => (runsOn?.kind === "device" ? state.devices.get(runsOn.deviceId)?.name : undefined))
  const cloudThread = target.cloudThread
  const device = runsOn?.kind === "device" ? runsOn.deviceId : undefined
  const filesGo = useMemo(() => {
    const to = filesTo(cloudThread ? { kind: "cloud", threadId: cloudThread } : device ? { kind: "mac", deviceId: device } : undefined)
    return to && deviceName ? { ...to, name: deviceName } : to
  }, [cloudThread, device, deviceName])
  const hold = ({ id, text, files, steer }: HeldOutgoing) => {
    if (!filesGo) return
    const how = addressee ? { kind: "direct" as const, fin: addressee.fin, name: addressee.name } : switchTo ? { kind: "harness" as const, harness: switchTo } : { kind: steer ? ("steer" as const) : ("message" as const) }
    holdMessage({ id, conversation, owner: filesGo.owner, name: filesGo.name, text, files, how })
    if (addressee) unaddress(conversation)
  }
  const steered = useSteering()
  // A steer carries the waiting comments too: they go with whatever is sent next, never by themselves.
  const steering = useMemo<Steering>(
    () => ({
      ...steered,
      steer: (text, attachments, id) => sendWithReviewNotes(conversation, id, text, (message) => steered.steer(message, attachments, id)),
    }),
    [steered, conversation]
  )
  const steerByDefault = usePrefs((prefs) => prefs.steerOnEnter)
  const harnessId = useAcp((state) => activeLiveAcp(state)?.harness)
  const switching = useSwitching((state) => state.pending.has(conversation))
  const editing = useEditingQueued(draftKey, send, steering)
  // Read from its Mac's copy while that Mac is off: a message's words wait in the account for it, one with files on
  // this phone, and there are no choices to make here, as on the desk.
  // Its Mac off, what it is and what brings it back, over the words, as the desk's notice says it.
  const copyLine = useCopyLine()
  const waits = Boolean(copyLine)
  const quiet = copyLine?.line
  // Where the line over the field names the Session, the placeholder doesn't say its harness again.
  const whom = sendsTo ? "" : ` ${harness}`
  const placeholder = answering ? "Tap an answer above, or type your own" : addressee ? `Send a note to ${addressee.title}` : copyLine?.draftOnly ? `Draft a message until ${copyLine.device} reconnects` : waits ? WAITING_PLACEHOLDER : switchTo ? `Reply — moves this conversation to ${webHarnessLabel(switchTo)}` : running ? (steering.canSteer && steerByDefault ? `Steer${whom}` : `Queue${sendsTo ? "" : ` for ${harness}`}`) : leads ? `Ask anything, or @ a ${FIN_WORD}` : "Ask anything"
  return (
    <div className="web-dock shrink-0" data-asking={ask ? ask.kind : fin ? "fin" : undefined}>
      <div aria-hidden className="web-dock-fade" />
      {!held && <StatusCapsule conversation={conversation} cloudThread={target.cloudThread} asking={Boolean(ask ?? fin)} away={away} jump={jump} reconnect={reconnect} />}
      {/* Answered, an ask leaves into the composer and the transcript comes down into its room (`exit.tsx`). */}
      <ExitScene scene={conversation}>
        {ask ? (
          <Exit key={askKey(ask)} id={`ask:${askKey(ask)}`} transcript>
            <AskCard ask={ask} conversation={conversation} harness={harness} answerTyped={answerTyped} />
          </Exit>
        ) : null}
        {card !== null ? <FinsNeedYou thread={threadId} compact /> : null}
        {fin ? (
          <Exit key={`${fin.fin}:${fin.ask.id}`} id={`fin-ask:${fin.fin}:${fin.ask.id}`} transcript>
            <FinAskCard apex={conversation} ask={fin} more={finAsks.length - 1} />
          </Exit>
        ) : null}
      </ExitScene>
      {!ask && !fin ? <LimitContinueCard /> : null}
      {!ask && !fin ? <FolderWaitCard /> : null}
      {unsent.length ? (
        <ul role="list" aria-label="Messages not sent" className="mx-auto flex w-full max-w-content flex-col gap-1.5 px-3 pb-1">
          {unsent.map((message) => (
            <li key={message.id} className="web-unsent">
              <p className="min-w-0 flex-1 truncate text-ui">{message.text}</p>
              <span className="shrink-0 text-label text-negative">Not sent</span>
              <button type="button" className="web-quiet-button web-unsent-action" disabled={!!held} onClick={() => void retryUnsent(target, message.id)}>
                Retry
              </button>
              <button type="button" aria-label="Discard this message" className="web-icon-button size-9" onClick={() => dropUnsent(message.id)}>
                <XIcon className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <HeldMessages conversation={conversation} draftKey={draftKey} />
      <div data-dock-queue className="mx-auto w-full max-w-content px-3">
        <PromptQueue onEdit={editing.begin} />
      </div>
      <ReviewTray conversation={conversation} />
      <FinOfApexNote conversation={conversation} />
      {/* Read from a Mac's copy, nothing is chosen here: no model, no access. */}
      <ThreadChips conversation={conversation} harness={waits ? undefined : harnessId}>
        {(said) => (
          <Composer
            key={draftKey}
            draftKey={draftKey}
            placeholder={placeholder}
            sendable={!held && !copyLine?.draftOnly}
            running={running && !held}
            stopping={canceling}
            onStop={() => void acp.cancel()}
            stopFor={conversation}
            onSend={send}
            onWrite={target.cloudThread ? () => void wakeThread(target.cloudThread!, conversation) : undefined}
            onUnsent={(message: Outgoing) => keepUnsent({ ...message, conversation })}
            // A question is answered in words: nothing to attach, and the hint gets the room.
            attach={!answering}
            filesGo={filesGo}
            onHold={filesGo && hold}
            holdsFiles={waits}
            // The Thread's own question can take typed words. Fin cards have a separate field for each answer.
            // A message onto another harness is the switch itself: nothing steers the turn it leaves.
            steering={answering || addressee || switchTo ? undefined : steering}
            answering={answering}
            straight={Boolean(addressee)}
            editing={editing.current}
            waiting={switching ? "Switching access…" : undefined}
            tools={said.chip}
            status={said.access}
            foldStatus
            // A suggested next prompt, once a turn the person sent here completes; never while something above asks.
            suggests={!ask && !fin && !addressee && !waits}
            header={quiet ? <QuietDeviceLine line={quiet} device={copyLine && { name: copyLine.device, quiet: true }} /> : partOf && (threadId ?? listedThread) ? <PartOfApexLine key={(threadId ?? listedThread)!} thread={(threadId ?? listedThread)!} offer={partOf} className="web-part-of" /> : sendsTo && harnessId ? <SendsTo harness={harnessId} words={sendsTo} /> : undefined}
            hold={asksFirst && ask?.kind !== "question" && !running ? <StaleSend words={asksFirst} onSure={() => setSure(true)} /> : undefined}
          />
        )}
      </ThreadChips>
    </div>
  )
}

/** Over the field, quietly, the Session the words go to: its harness's mark and "To Cursor · Ship the session picker". */
function SendsTo({ harness, words }: { harness: string; words: string }) {
  return (
    <p className="web-sends-to" data-sends-to>
      <WebHarnessIcon harness={harness} className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{words}</span>
    </p>
  )
}

/** The line above the composer when a send here asks first: one tap sends, one takes the words to the newer Session. */
function StaleSend({ words, onSure }: { words: SendElsewhere; onSure: () => void }) {
  const held = use(HeldSendContext)
  return (
    <div role="alert" className="web-stale-send" data-stale-send>
      <p className="min-w-0 flex-1 basis-56 text-label">
        <span className="font-medium text-foreground">{words.title}</span>
        <span className="block truncate text-faint">{words.newest}</span>
      </p>
      <span className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          className="web-quiet-button"
          onClick={() => {
            onSure()
            held?.go()
          }}
        >
          Send here
        </button>
        <button type="button" className="web-button" onClick={() => held && words.switchTo(held.take())}>
          Switch to the newest
        </button>
      </span>
    </div>
  )
}

/** Whether the open conversation's harness takes a message into its running turn, and how it lands; and the steer. */
function useSteering(): Steering {
  const harness = useAcp((state) => activeLiveAcp(state)?.harness)
  const lands = useThreads((state) => {
    const steering = descriptorFor(state, harness)?.capabilities.steering
    return steering?.state === "implemented" ? steering.lands : null
  })
  // Running, or starting: a steer sent while the turn starts goes to its run once it does (`takesSteer`).
  const working = useAcp((state) => {
    const live = activeLiveAcp(state)
    return Boolean(live && takesSteer(live))
  })
  return useMemo(() => ({ canSteer: lands !== null && working, lands, steer: (text, attachments, id) => acp.steer(personNow(), text, attachments, id) }), [lands, working])
}

interface QueuedEditor {
  /** The queued message whose words are in the field now. */
  current: EditingQueued | undefined
  begin: (request: PendingPrompt, body: string, target: QueueTarget) => Promise<void>
}

/**
 * A queued message edited in the composer rather than in its row, as on the desk (`queued-edit.ts`): the host holds it,
 * and what's queued behind it, while its words are in the field, and the words being written wait aside. ✓ puts the
 * new words in its place, and the queue goes on; Cancel lets it go as it was. Gone from the queue before the save, ✓
 * sends the words as a new message; saved first from another device, ✓ puts these over that. The edit is kept with the
 * drafts, so a reload or another Thread opened meanwhile comes back to it. Its files stay as they were.
 */
function useEditingQueued(draftKey: string, send: (text: string, attachments: PromptAttachment[], id: string) => Promise<boolean>, steering: Steering): QueuedEditor {
  const edit = useQueuedEdit(draftKey)
  const standing = useEditStanding(edit)
  const begin = useCallback((request: PendingPrompt, _body: string, target: QueueTarget) => beginQueuedEdit({ key: draftKey, target, request }), [draftKey])
  const sendRef = useRef(send)
  const steeringRef = useRef(steering)
  useEffect(() => {
    sendRef.current = send
    steeringRef.current = steering
  })
  // Its words are in the edit's own draft from here on: a reload takes them from there.
  useEffect(() => {
    if (edit && !edit.loaded) markQueuedEditLoaded(edit.key)
  }, [edit])
  const current = useMemo((): EditingQueued | undefined => {
    if (!edit || !standing) return undefined
    const body = queuedBody(edit.expectedText)
    const kept = `${draftKey}:${queuedEditKey(edit)}`
    return {
      id: edit.requestId,
      text: edit.loaded ? (readDraft(kept)?.text ?? body) : body,
      draftKey: kept,
      standing,
      save: async (text, how) => {
        const by = personNow()
        // The words the person changed, before what Mako appended to them, which goes as it was.
        const words = text + edit.expectedText.slice(body.length)
        const now = editStanding(edit)
        if (now.kind === "missing") return false
        if (now.kind === "sent" || now.kind === "removed") {
          const files = heldMessage(edit)?.attachments ?? []
          const id = crypto.randomUUID()
          const went = how === "steer" && steeringRef.current.canSteer ? await steeringRef.current.steer(words, files, id) : await sendRef.current(words, files, id)
          if (went) endQueuedEdit(draftKey)
          return went
        }
        try {
          await saveQueuedEdit(edit, words, undefined, now.kind === "changed" ? now.text : undefined)
        } catch (error) {
          // Gone or changed meanwhile, the line over the field says so, with what ✓ does now; anything else, here.
          if (editStanding(edit).kind === "editing") toast.error(error instanceof Error ? error.message : String(error))
          return false
        }
        if (how === "steer") void acp.steerQueued(by, edit.requestId)
        endQueuedEdit(draftKey)
        return true
      },
      cancel: () => void cancelQueuedEdit(draftKey),
    }
  }, [edit, standing, draftKey])
  return { current, begin }
}

function shallowArray<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((each, index) => each === right[index])
}

/** What the open conversation asks the person now, if anything: its approval first, else its newest open question. */
function useAsk(): Ask | undefined {
  const permission = useAcp((state) => activeLiveAcp(state)?.permission ?? null)
  const gone = useAcp((state) => Boolean(activeLiveAcp(state)?.permission?.gone) || activeLiveAcp(state)?.session.connection === "disconnected")
  const control = useAcp((state) => activeLiveAcp(state)?.control)
  const requests = useAcp((state) => activeLiveAcp(state)?.requests)
  const question = useMemo(() => (control && !permission ? latestPendingQuestion(control, requests ?? []) : undefined), [control, requests, permission])
  const agentAsk = control?.asks?.[0]
  return useMemo((): Ask | undefined => {
    if (permission) {
      if (gone) return { kind: "gone", permission }
      if (permission.questions?.length)
        return { kind: "question", id: permission.id, questions: permission.questions, answer: (answers) => acp.answerPermission(null, answers ?? undefined), dismiss: "Decline" }
      return { kind: "approval", permission }
    }
    if (question)
      return {
        kind: "question",
        id: question.id,
        questions: question.native.questions.filter((item) => !question.answered?.includes(item.id)),
        answer: (answers) => acp.answerQuestion(question.id, answers),
        dismiss: "Decline",
      }
    if (agentAsk) return { kind: "agent", ask: agentAsk }
    return undefined
  }, [permission, gone, question, agentAsk])
}

function askKey(ask: Ask): string {
  return ask.kind === "question" ? ask.id : ask.kind === "agent" ? ask.ask.id : ask.permission.id
}

/** How a question card takes the words typed in the composer: it hands the dock its answerer while it's shown. */
type AnswerTyped = (answer: ((text: string) => boolean) | null) => void

/** The card above the composer: an approval's answers, a question's, or an agent that went before it was answered. */
function AskCard({ ask, conversation, harness, answerTyped }: { ask: Ask; conversation: string; harness: string; answerTyped: AnswerTyped }) {
  return (
    <div className="web-ask" data-ask={ask.kind} data-permission-card={askKey(ask)}>
      {ask.kind === "agent" ? (
        <AgentAskCard ask={ask.ask} conversation={conversation} harness={harness} />
      ) : ask.kind === "gone" ? (
        <GonePermission permission={ask.permission} />
      ) : ask.kind === "approval" ? (
        <ApprovalCard permission={ask.permission} conversation={conversation} harness={harness} />
      ) : (
        <QuestionCard ask={ask} conversation={conversation} harness={harness} answerTyped={answerTyped} />
      )}
    </div>
  )
}

/** The answer that lets the agent go on and asks nothing more: the one filled row. */
function primaryOption(options: LivePermissionRequest["options"]): string | undefined {
  return (options.find((option) => option.kind === "allow_once") ?? options.find((option) => option.kind === "allow") ?? options.find((option) => option.kind?.startsWith("allow")))?.optionId
}

/** What the agent asked through Mako's tools, in the desk's words; the answer goes to the conversation's owner. */
function AgentAskCard({ ask, conversation, harness }: { ask: AgentAsk; conversation: string; harness: string }) {
  // Its machine can't reach the Mac: allowing it to come back is the person's Bring it back, on the sheet that picks the Mac.
  const asked = agentAskCard(conversation, ask, harness, askBringBack)
  // The project's values are typed here and written to the account; an MCP server's are kept on the Mac that runs it,
  // so here they say where to, with Not now.
  const fields = ask.want.kind === "variables" && canProvideHere(ask.want) ? ask.want : undefined
  const card = ask.want.kind === "variables" ? { ...asked, detail: ask.want.server ? serverSecretsDetail(ask.want.server, ask.want.names) : variablesDetail(ask.want.names), ...(!fields && { note: VARIABLES_ON_MAC, choices: asked.choices.filter((choice) => choice.answer === "keep") }) } : asked
  const [chosen, setChosen] = useState<string | undefined>(undefined)
  const choose = (choice: AskChoice) => {
    if (chosen !== undefined) return
    noteAnswered()
    setChosen(choice.answer)
    void runChoice(choice, (held) => {
      if (!held) setChosen(undefined)
    })
  }
  const busy = chosen !== undefined
  return (
    <div className="web-ask-body" aria-busy={busy || undefined} data-busy={busy || undefined}>
      <p className="web-ask-asker">{`${card.who} asks`}</p>
      <p className="web-ask-title">
        <ShieldQuestionIcon className="size-4 shrink-0 text-attention" />
        <span className="min-w-0 break-words">{wantLine(card)}</span>
      </p>
      <div className="web-ask-scroll">
        {fields && card.description ? <p className="web-ask-hint">{card.description}</p> : null}
        <p className="web-ask-hint">{card.detail}</p>
        {card.note ? <p className="web-ask-hint">{card.note}</p> : null}
      </div>
      {fields ? (
        <WebVariablesFields
          key={JSON.stringify([conversation, ask.id])}
          provide={fields}
          allow="Provide"
          keep="Not now"
          onAnswer={async (allow) => {
            noteAnswered()
            return answerAgentAsk(conversation, ask, allow)
          }}
        />
      ) : (
      <div className="web-ask-options" role="group" aria-label="Answers">
        {card.choices.map((choice) => (
          <button
            key={choice.answer}
            type="button"
            data-agent-answer={choice.answer}
            data-primary={choice.primary || undefined}
            disabled={busy}
            data-chosen={chosen === choice.answer || undefined}
            onClick={() => choose(choice)}
            className="web-ask-option"
          >
            {choice.primary ? <CheckIcon className="size-4 shrink-0" /> : <XIcon className="size-4 shrink-0" />}
            {choice.label}
          </button>
        ))}
      </div>
      )}
    </div>
  )
}
function ApprovalCard({ permission, conversation, harness }: { permission: LivePermissionRequest; conversation: string; harness: string }) {
  const [chosen, setChosen] = useState<string | undefined>(undefined)
  const inFlight = useAcp((state) => Boolean(activeLiveAcp(state)?.control?.approvalResponses?.some((receipt) => receipt.id === permission.id)))
  const behind = useAcp((state) => activeLiveAcp(state)?.approvalsBehind)
  const tool = identifyTool({ acpKind: permission.kind, title: permission.title })
  const makoTool = tool.server === "mako" && tool.kind === "mcp" ? tool.label : undefined
  const title = makoTool ?? bareCommand(permission.title)
  const primary = primaryOption(permission.options)
  const answer = (option: LivePermissionRequest["options"][number]) => {
    if (chosen) return
    setChosen(option.optionId)
    noteAnswered()
    const allowed = option.kind?.startsWith("allow") === true
    const exchange = lastExchange()
    if (exchange) record(conversation, { id: permission.id, exchange, kind: allowed ? "allowed" : "refused", words: answeredWords(option.name), detail: title })
    // The answer that consents to a page opens it on this device, where the person chose it.
    if (permission.link && option.optionId === permission.link.opens) window.open(permission.link.url, "_blank", "noopener,noreferrer")
    acp.answerPermission(option.optionId)
  }
  const busy = chosen !== undefined || inFlight
  return (
    <div className="web-ask-body" aria-busy={busy || undefined} data-busy={busy || undefined}>
      <p className="web-ask-asker">
        {permission.kind === "authentication" ? `${harness} asks you to sign in` : `${harness} asks to run`}
        {behind ? <span data-approvals-behind={behind}>{` · ${behind} more waiting`}</span> : null}
      </p>
      <p className="web-ask-title">
        {permission.kind ? <ToolGlyph kind={tool.kind} className="size-4 shrink-0 text-attention" /> : <ShieldQuestionIcon className="size-4 shrink-0 text-attention" />}
        <span className={cn("min-w-0 break-words", !makoTool && !permission.detail && "font-mono")}>{title}</span>
      </p>
      <div className="web-ask-scroll">
        {permission.link ? <a className="web-ask-hint break-all underline" href={permission.link.url} target="_blank" rel="noreferrer noopener">{permission.link.url}</a> : null}
        {permission.detail ? <p className="web-ask-hint">{permission.detail}</p> : permission.kind === "authentication" ? <p className="web-ask-hint">Continue with the provider's sign-in. Your message waits until it succeeds.</p> : null}
      </div>
      <div className="web-ask-options" role="group" aria-label="Answers">
        {permission.options.map((option) => {
          const allow = option.kind?.startsWith("allow") === true
          const Icon = option.kind === "allow_always" ? CheckCheckIcon : allow ? CheckIcon : XIcon
          return (
            <button
              key={option.optionId}
              type="button"
              data-permission-option={option.kind ?? "other"}
              data-primary={option.optionId === primary || undefined}
              data-refuse={!allow || undefined}
              data-chosen={chosen === option.optionId || undefined}
              disabled={busy}
              onClick={() => answer(option)}
              className="web-ask-option"
            >
              <Icon className="size-4 shrink-0" />
              {option.name}
            </button>
          )
        })}
        {permission.kind === "authentication" ? (
          <button type="button" disabled={busy} onClick={() => acp.answerPermission(null)} className="web-ask-option" data-refuse>
            Cancel sign-in
          </button>
        ) : null}
      </div>
    </div>
  )
}

/**
 * A question's card: each question with its answers as rows. One question with one answer to pick goes with the tap;
 * more, or several to pick, are picked and sent together. Typed words in the composer answer the first question still
 * open (`typed`), and send them all once every question has its answer.
 */
function QuestionCard({ ask, conversation, harness, answerTyped }: { ask: Extract<Ask, { kind: "question" }>; conversation: string; harness: string; answerTyped: AnswerTyped }) {
  const [answers, setAnswers] = useState<Record<string, string[]>>(() =>
    Object.fromEntries(ask.questions.filter((question) => question.defaultValues?.length && question.options.length === 0).map((question) => [question.id, question.defaultValues ?? []]))
  )
  const [sent, setSent] = useState(false)
  const shown = activeInputQuestions(ask.questions, answers)
  const complete = (given: Record<string, string[]>) => answersComplete(ask.questions, given)
  const quick = shown.length === 1 && shown[0]!.options.length > 0 && shown[0]!.valueType !== "string-array"
  const answered = (question: LiveInputQuestion) => answeredQuestion(question, answers)
  const answeredCount = shown.filter(answered).length
  const submit = (given: Record<string, string[]> | null) => {
    if (sent) return
    setSent(true)
    noteAnswered()
    const exchange = lastExchange()
    if (exchange && given) {
      const words = activeInputQuestions(ask.questions, given).map((question) => (given[question.id] ?? []).join(", ")).filter(Boolean).join(" · ")
      record(conversation, { id: ask.id, exchange, kind: "answered", words, detail: shown[0]?.header || shown[0]?.question })
    }
    const kept = given && Object.fromEntries(Object.entries(given).map(([id, values]) => [id, values.map((value) => value.trim()).filter(Boolean)] as const).filter(([, values]) => values.length > 0))
    void Promise.resolve(ask.answer(kept)).catch(() => setSent(false))
  }
  const pick = (question: LiveInputQuestion, value: string) => {
    if (sent) return
    if (quick) return submit({ ...answers, [question.id]: [value] })
    setAnswers((current) => pickAnswer(current, question, value))
  }
  useEffect(() => {
    answerTyped((text) => {
      if (sent) return false
      const open = shown.find((question) => !answers[question.id]?.some((value) => value.trim()) && !question.isSecret) ?? shown.find((question) => !question.isSecret)
      if (!open) return false
      const given = { ...answers, [open.id]: [text] }
      if (complete(given)) submit(given)
      else setAnswers(given)
      return true
    })
    return () => answerTyped(null)
  })
  return (
    <div className="web-ask-body" aria-busy={sent || undefined} data-busy={sent || undefined}>
      <p className="web-ask-asker">
        {asksWords(harness, shown.length)}
        {shown.length > 1 && answeredCount ? <span data-answered-count> · {answeredCount} answered</span> : null}
      </p>
      <div className="web-ask-scroll">
        {shown.map((question) => (
          <fieldset key={question.id} className="web-ask-question" disabled={sent} data-answered={answered(question) || undefined}>
            <legend className="web-ask-legend">
              {question.header || question.question}
              {answered(question) ? <CheckIcon aria-label="Answered" className="size-3.5 shrink-0 text-muted-foreground" /> : null}
            </legend>
            {question.header && question.question !== question.header ? <p className="web-ask-hint">{question.question}</p> : null}
            {question.options.length ? (
              <div className="web-ask-options" role={question.valueType === "string-array" ? "group" : "radiogroup"}>
                {question.options.map((option) => {
                  const value = option.value ?? option.label
                  const selected = answers[question.id]?.includes(value) === true
                  const { words, recommended } = optionWords(option.label)
                  return (
                    <button
                      key={value}
                      type="button"
                      role={question.valueType === "string-array" ? "checkbox" : "radio"}
                      aria-checked={selected}
                      data-selected={selected || undefined}
                      onClick={() => pick(question, value)}
                      className="web-ask-option web-ask-choice"
                    >
                      <span className="min-w-0 flex-1 text-left">
                        <span className="block">
                          {words}
                          {recommended ? <span className="web-ask-recommended">Recommended</span> : null}
                        </span>
                        {option.description && option.description !== option.label ? <span className="block text-label text-muted-foreground">{option.description}</span> : null}
                      </span>
                      {selected ? <CheckIcon className="size-4 shrink-0" /> : null}
                    </button>
                  )
                })}
              </div>
            ) : null}
            {question.isSecret ? (
              <input
                type="password"
                value={answers[question.id]?.[0] ?? ""}
                placeholder="Type it here"
                onChange={(event) => setAnswers((current) => ({ ...current, [question.id]: [event.target.value] }))}
                className="web-ask-input"
              />
            ) : (!question.options.length || question.allowOther) && answers[question.id]?.length && !question.options.some((option) => answers[question.id]!.includes(option.value ?? option.label)) ? (
              <p className="web-ask-typed">
                <CornerDownLeftIcon className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 break-words">{answers[question.id]!.join(", ")}</span>
              </p>
            ) : null}
          </fieldset>
        ))}
      </div>
      <div className="web-ask-actions">
        <button type="button" disabled={sent} onClick={() => submit(null)} className="web-ask-dismiss">
          {ask.dismiss}
        </button>
        {quick ? null : (
          <button type="button" disabled={sent || !complete(answers)} onClick={() => submit(answers)} className="web-ask-send" data-primary>
            {sent ? "Sending…" : "Send answers"}
          </button>
        )}
      </div>
    </div>
  )
}

/** A record of an answer given from the dock, at the end of its turn: one muted line. */
export function AnsweredLine({ entry }: { entry: AnsweredRecord }) {
  const Icon = entry.kind === "refused" ? XIcon : entry.kind === "allowed" ? CheckIcon : CornerDownLeftIcon
  return (
    <p data-answered={entry.id} className="web-answered">
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="shrink-0">{entry.words}</span>
      {entry.detail ? (
        <>
          <span aria-hidden>·</span>
          <span className={cn("min-w-0 truncate", (entry.kind === "allowed" || entry.kind === "refused") && "font-mono")}>{entry.detail}</span>
        </>
      ) : null}
    </p>
  )
}

function useOnline(): boolean {
  return useSyncExternalStore(
    (changed) => {
      window.addEventListener("online", changed)
      window.addEventListener("offline", changed)
      return () => {
        window.removeEventListener("online", changed)
        window.removeEventListener("offline", changed)
      }
    },
    () => navigator.onLine,
    () => true
  )
}

/**
 * The capsule above the composer: one status (`dockStatus`), and the way back to the newest turn sliding out beside it.
 * What's queued behind the turn is the queue's own to say, in the dock just under it. It arrives in 180 ms and leaves in 120; its words come in 80 ms after it. What it
 * last said stays while it leaves, so it never empties before it goes. A lost link follows the desk's stages
 * (`linkAction`): "Reconnecting…" alone, then Try now, then Reload, so the phone and the desk never offer different things.
 */
function StatusCapsule({ conversation, cloudThread, asking, away, jump, reconnect }: { conversation: string; cloudThread: string | undefined; asking: boolean; away: boolean; jump: () => void; reconnect: () => void }) {
  const online = useOnline()
  const live = useAcp((state) => {
    const current = activeLiveAcp(state)
    if (!current) return undefined
    const pending = current.pendingPrompts ?? []
    return {
      unconfirmed: awaitsLink(pending),
      canceling: current.canceling,
      running: current.session.status === "running",
      since: current.projection?.exchanges.at(-1)?.prompt?.timestamp,
      pendingIds: pending.map((prompt) => prompt.id).join(" "),
    }
  }, shallowEqual)
  const waking = useWaking((state) => (cloudThread ? state.waking.has(cloudThread) : false))
  const pendingIds = live?.pendingIds
  const wakingMessage = useOutbox((state) => Boolean(pendingIds) && pendingIds!.split(" ").some((id) => state.sending.get(id) === "waking"))
  const status = dockStatus({ online, unconfirmed: live?.unconfirmed ?? false, canceling: live?.canceling ?? false, waking, wakingMessage, running: live?.running ?? false, since: live?.since, asking })
  // Its app, while it runs or starts: a segment of its own that opens it (`preview.tsx`).
  const app = useAppStanding(conversation)
  const shown = status !== undefined || app !== undefined
  // What it last said, kept while it leaves.
  const key = `${status?.kind}:${status?.kind === "working" ? status.since : status?.kind === "waking" ? status.message : ""}:${app}`
  const [kept, keep] = useState<{ key: string; status: DockStatus | undefined; app?: "running" | "starting" }>({ key, status, app })
  if (shown && kept.key !== key) keep({ key, status, app })
  // The page's one loss and its stage, kept from its first moment, whichever Thread is open (`link-loss.ts`).
  const stage = useLinkStage() ?? "quiet"
  // Try now waits on the asks it made: pressing again meanwhile would do nothing, so it says so.
  const [trying, setTrying] = useState(false)
  const link = kept.status?.kind === "offline" || kept.status?.kind === "reconnecting" ? kept.status : undefined
  const action = link ? linkAction(link, stage) : undefined
  const press = () => {
    if (action === "reload") return location.reload()
    setTrying(true)
    reconnect()
    void retryUnconfirmed(conversation).finally(() => setTrying(false))
  }
  let words: ReactNode = null
  if (kept.status?.kind === "working") {
    const since = kept.status.since
    words = <Ticking words={(now) => workingWords(now - since)} />
  } else if (link) words = linkWords(link, stage, trying)
  else if (kept.status) words = statusWords(kept.status)
  const tappable = action !== undefined
  return (
    <div className="web-float" data-away={away || undefined}>
      <div className="web-capsule" data-shown={shown || undefined} data-status={kept.status?.kind} data-stage={link ? stage : undefined} role="status" aria-live="polite">
        {kept.status ? (
          tappable ? (
            <button type="button" className="web-capsule-segment" data-link-action={action} onClick={press} disabled={trying}>
              <RotateCwIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="web-capsule-words">{words}</span>
            </button>
          ) : (
            <span className="web-capsule-segment">
              {kept.status.kind === "working" || kept.status.kind === "waking" ? <span aria-hidden className="web-capsule-dot" /> : null}
              <span className="web-capsule-words">{words}</span>
            </span>
          )
        ) : null}
        {kept.app ? (
          <button type="button" className="web-capsule-segment web-capsule-app" data-app={kept.app} onClick={() => askPreview(conversation)}>
            <span aria-hidden className="web-capsule-app-dot" />
            <span className="web-capsule-app-words">{kept.app === "running" ? "App running · Open" : "App starting…"}</span>
          </button>
        ) : null}
      </div>
      <button type="button" aria-label="Jump to newest" tabIndex={away ? 0 : -1} aria-hidden={!away} className="web-jump" data-shown={away || undefined} onClick={jump}>
        <ArrowDownIcon className="size-4" />
      </button>
    </div>
  )
}
