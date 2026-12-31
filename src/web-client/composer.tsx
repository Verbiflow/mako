import { useModelReferences } from "./model-references"
import type { OfferedHarness } from "./start"
import { dismissSuggestion, usePromptSuggestion } from "@/state/prompt-suggestion"
import { SuggestionKey } from "@/components/composer/suggestion-key"
import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react"
import { MicIcon, PencilIcon, PlusIcon, SquareIcon } from "lucide-react"
import type { PromptAttachment } from "@mako/host/contracts/providers-acp"
import { cn } from "@/lib/utils"
import type { LiveSteering } from "@/lib/types"
import { ComposerActionButton } from "@/components/composer/composer-action-button"
import { ImageMarkupSlot } from "@/components/composer/image-markup-slot"
import { COMPOSER_BOX, COMPOSER_COLUMN, COMPOSER_CONTROLS, ComposerStatus } from "@/components/composer/composer-frame"
import { useApexStop } from "@/components/composer/stop-apex"
import { Ticking } from "@/components/ui/ticking"
import { usePrefs } from "@/state/prefs"
import { appendHeard, elapsedWords, METER_BARS, splitUnsure, useDictation, type Dictation, type MeterLevels } from "./dictation"
import { FileTile } from "./file-tiles"
import { pausesWords } from "./file-words"
import { filesAt, filesInside, heldFile, holdBack, holdFile, onItsWay, ownerKey, placeFiles, redrawFile, releaseFiles, sendFiles, sentApart, useHeldFiles, type FilesTo, type HeldFile } from "./held-files"
import { takesBack } from "./held-messages"
import { noteSending, openingText, readDraft, settleSending, writeDraft } from "./drafts"
import { HeldSendContext } from "./held-send"
import { outboxHolds } from "./outbox"
import { sendPresentation } from "./send-action"
import type { EditStanding } from "@/state/queued-edit"
import { SendButton } from "./send-button"
import { useFieldHistory } from "./field-history"
import { afterSend } from "./keyboard"
import { pastedImages } from "./pasted-images"

/** Held this long, the mic is push-to-talk: it listens while held and stops on release. A tap toggles it. */
const HOLD_MS = 300
const MAX_HEIGHT = 180
/** A draft is written this long after its last key, and at once when the page goes or the composer closes. */
const DRAFT_WRITE_MS = 250

/** A message as it left the field, under the ID every try of it carries. */
/**
 * Sends a message under `id`; says whether it went. One that didn't comes back into an empty field, or to `onUnsent`.
 * `files`: those too large to go inside it, for a composer without `onHold` to send ahead itself.
 */
export type Sends = (text: string, attachments: PromptAttachment[], id: string, files: string[]) => Promise<boolean>

/** A press made for the person elsewhere: an answer to New's offer of an Apex sends what stands in the field, as Send does. */
export interface ComposerHandle {
  send(sends: Sends): void
}

export interface Outgoing {
  id: string
  text: string
  attachments: PromptAttachment[]
}

/** A message whose files go to its computer ahead of it: it leaves the field at once and goes when they're there. */
export interface HeldOutgoing {
  id: string
  text: string
  files: string[]
  steer: boolean
}

/** Sending into a running turn: whether its harness takes a message mid-turn, how it lands, and how it's sent. */
export interface Steering {
  canSteer: boolean
  lands: LiveSteering | null
  steer: (text: string, attachments: PromptAttachment[], id: string) => Promise<boolean>
}

/**
 * A queued message whose words are in the field to change (`queued-edit.ts`): ✓ saves them in its place in the queue.
 * Gone from the queue first, ✓ sends them as a new message; saved first from another device, ✓ puts them over that.
 */
export interface EditingQueued {
  id: string
  /** The words the field takes when the edit begins. */
  text: string
  /** Where the words being changed are kept as they're written, apart from the field's own draft. */
  draftKey: string
  standing: EditStanding
  save: (text: string, how?: "queue" | "steer") => Promise<boolean>
  cancel: () => void
}

/**
 * The web's composer, one for every place a message is written: a Thread's, a quiet Mac's, and a new Thread's, on a
 * phone, a tablet and a laptop's browser. It is the desktop's box (`composer-frame.tsx`): the field, then one control
 * row of `+` (the phone's own picker: photos, camera, files), the harness and model (`tools`), the mic and the one send
 * button, which changes with the situation (`send-action.ts`): Send, Stop while the agent works and the field is empty,
 * Queue or Steer while it works and the field has words (held, both), ✓ while a queued message is being edited. Under
 * the box, the status line says where it runs and its access in words (`status`). `onSend` says whether the message
 * went; one that didn't stays in the field.
 */
export function Composer({
  placeholder,
  offered,
  onSend,
  running = false,
  onStop,
  stopping = false,
  disabled = false,
  sendable = true,
  attach = true,
  filesGo,
  onHold,
  holdsFiles = false,
  header,
  tools,
  status,
  autoFocus = false,
  sendLabel = "Send",
  desk = false,
  draftKey,
  onWrite,
  onUnsent,
  steering,
  editing,
  waiting,
  answering = false,
  straight = false,
  hold,
  stopFor,
  foldStatus = false,
  suggests = false,
  ref,
}: {
  placeholder: string
  offered?: readonly OfferedHarness[]
  onSend: Sends
  running?: boolean
  onStop?: () => void
  stopping?: boolean
  disabled?: boolean
  /** Whether a message can go yet: the field takes words before (a new Thread's place still being read), Send waits. */
  sendable?: boolean
  attach?: boolean
  /** Where files too large to go inside a message are sent, from the moment they're picked; unknown, they wait here. */
  filesGo?: FilesTo
  /** Takes a message whose files are sent ahead of it (`held-messages.ts`). */
  onHold?: (message: HeldOutgoing) => void
  /** Every message with files is held, however small: its computer is off, and the account keeps words alone. */
  holdsFiles?: boolean
  /** Inside the box, over the field: the Session the words go to, where a Thread has more than one. */
  header?: ReactNode
  /** The control row under the field, between `+` and the mic and send: the harness and model it runs with. */
  tools?: ReactNode
  /** The status line under the box: where it runs and the access level, in words, each still the control it was. */
  status?: ReactNode
  autoFocus?: boolean
  sendLabel?: string
  /**
   * On a laptop's browser: Enter sends (Shift+Enter a new line), the desktop's own send button, no dictation, and the
   * desktop's control sizes.
   */
  desk?: boolean
  /** Where its words are kept until they're sent (`drafts.ts`): they outlive the screen, the page and a reload. */
  draftKey?: string
  /** The conversation Stop stops: an Apex's Stop asks first while any of its Fins works (`useApexStop`). */
  stopFor?: string
  /** A key pressed with words in the field: a cloud Thread's machine starts waking. */
  onWrite?: () => void
  /** A message that didn't go while the field held other words by then: kept apart, with Retry, rather than lost. */
  onUnsent?: (message: Outgoing) => void
  /** While the agent works, a message can go into its turn rather than after it. */
  steering?: Steering
  editing?: EditingQueued
  /** Something a send must go after, on its way now ("Switching access…"): the button turns and waits. */
  waiting?: string
  /** The agent's question is open above: the field's words answer it. */
  answering?: boolean
  /** The words go to one of an Apex's Fins straight (`sendDirect`): Send, never Queue or Steer, while the Apex works. */
  straight?: boolean
  /** A send that asks first: pressed, the words stay in the field and this line stands above it (`HeldSendContext`). */
  hold?: ReactNode
  /**
   * The status line folds away while the field has the on-screen keyboard up, and comes back as it lets go: a Thread's,
   * whose access can wait for the keyboard to go. New's never folds, since it says where the Thread will run.
   */
  foldStatus?: boolean
  /** The field offers the Thread's suggested next prompt while it's empty (`usePromptSuggestion`): a Thread's dock only. */
  suggests?: boolean
  ref?: Ref<ComposerHandle>
}) {
  const [text, setText] = useState(() => (draftKey ? openingText(draftKey, outboxHolds) : ""))
  // Its files are kept by place, as its words are by draft: they outlive the screen, and a reload (`held-files.ts`).
  const own = useId()
  const place = draftKey ?? own
  const allFiles = useHeldFiles((state) => state.files)
  const attached = useMemo(() => filesAt(allFiles, place), [allFiles, place])
  const [reading, setReading] = useState(0)
  // The words a press took: a second press before they leave the field sends nothing.
  const taken = useRef<string | undefined>(undefined)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const [problem, setProblem] = useState<string | undefined>(undefined)
  // Whether the field has focus, for what folds away while the keyboard is up (`foldStatus`).
  const [focused, setFocused] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const references = useModelReferences(input, text, setText, offered)
  const files = useRef<HTMLInputElement>(null)
  const steerByDefault = usePrefs((prefs) => prefs.steerOnEnter)

  useLayoutEffect(() => {
    const node = input.current
    if (!node) return
    node.style.height = "auto"
    node.style.height = `${Math.min(node.scrollHeight, MAX_HEIGHT)}px`
  }, [references.field.value])
  // More than fits inside a message starts on its way as it's picked, so Send has little left to wait for.
  const apart = attached.length > 0 && (holdsFiles || sentApart(attached.map((each) => each.id)))
  const filesKey = attached.map((each) => each.id).join(" ")
  const goKey = filesGo && ownerKey(filesGo.owner)
  const go = useRef(filesGo)
  useEffect(() => {
    go.current = filesGo
  })
  useEffect(() => {
    const ids = filesKey ? filesKey.split(" ") : []
    if (!apart) return
    if (goKey && go.current) sendFiles(ids, go.current)
    else holdBack(ids)
  }, [apart, filesKey, goKey])
  // A held message taken back: its files are in place already, its words come after what's being written.
  useEffect(() => (draftKey ? takesBack(draftKey, (words) => setText((current) => [current, words].filter((each) => each.trim()).join("\n\n"))) : undefined), [draftKey])
  // While a queued message is edited, its words are kept under the edit's own key and the field's draft stays as it was.
  const emptyDraft = useDraft(editing ? editing.draftKey : draftKey, text)
  const history = useFieldHistory(input, (editing ? editing.draftKey : draftKey) ?? "web-composer", text, setText, references.view)

  // A queued message to edit: its words take the field, and what was being written (words, files, the caret's place)
  // waits aside until it's done, then comes back as it was.
  const [edited, setEdited] = useState<{ id?: string; aside: string }>({ aside: "" })
  // Where the caret last stood in the person's own words, for after an edit.
  const caret = useRef<number | undefined>(undefined)
  const editingNow = useRef(false)
  useLayoutEffect(() => {
    editingNow.current = editing !== undefined
  })
  const noteCaret = useCallback(() => {
    if (!editingNow.current) caret.current = input.current?.selectionStart
  }, [])
  // The field's own `selectionchange` as well as React's `onSelect`: `onSelect` follows the field's focus events, and a
  // page without the window's focus gets none, so a caret placed there was never heard.
  useEffect(() => {
    const node = input.current
    node?.addEventListener("selectionchange", noteCaret)
    return () => node?.removeEventListener("selectionchange", noteCaret)
  }, [noteCaret])
  if (editing?.id !== edited.id) {
    if (editing) {
      setEdited(edited.id === undefined ? { id: editing.id, aside: text } : { ...edited, id: editing.id })
      setText(editing.text)
    } else {
      setEdited({ aside: "" })
      setText(edited.aside)
    }
  }
  const editingKey = editing?.draftKey
  const lastEditKey = useRef<string | undefined>(undefined)
  // Before the `selectionchange` for the words written back, which finds the caret at their end: placed after it, that
  // end would be kept in place of where the person left it.
  useLayoutEffect(() => {
    const was = lastEditKey.current
    lastEditKey.current = editingKey
    // The edit over, its words are let go: after `useDraft` kept them one last time as the key changed.
    if (was !== undefined && was !== editingKey) writeDraft(was, "")
    const node = input.current
    if (editingKey !== undefined) node?.focus({ preventScroll: true })
    else if (was !== undefined && node) {
      const at = Math.min(caret.current ?? node.value.length, node.value.length)
      node.focus({ preventScroll: true })
      node.setSelectionRange(at, at)
    }
  }, [editingKey])

  // Settled words are appended to whatever the field holds as they arrive; what's still being heard is only shown.
  const settled = useCallback((words: string) => setText((current) => appendHeard(current, words)), [])
  const dictation = useDictation(settled)

  // A queued message being edited keeps its own files; the draft's wait aside with its words.
  const picked: readonly HeldFile[] = editing ? NO_FILES : attached
  const hasContent = Boolean(text.trim() || dictation.hearing) || picked.length > 0
  const saves = editing !== undefined
  // What a press took has left the field: the same words again, or another picture with none, are a new message. A
  // queued message's words stay in the field while they're saved, so its press holds until that's done.
  useLayoutEffect(() => {
    if (!saves) taken.current = undefined
  }, [text, dictation.hearing, filesKey, saves])
  const suggested = usePromptSuggestion(suggests && !text && !hasContent && !running && !answering && !editing && !straight && !disabled && !dictation.listening)
  const takeSuggestion = () => {
    if (!suggested) return
    dismissSuggestion(suggested.conversation, suggested.after)
    setText(suggested.text)
    const node = input.current
    node?.focus()
    requestAnimationFrame(() => node?.setSelectionRange(suggested.text.length, suggested.text.length))
  }
  // Gone from the queue before the save, the words can only go as a new message: the button is the one a send has.
  const saving = editing !== undefined && (editing.standing.kind === "editing" || editing.standing.kind === "changed")
  const presentation = sendPresentation({ running, hasContent, editingQueued: saving, canSteer: steering?.canSteer === true, steerByDefault, sendLabel, answering, straight })
  // A file still being read isn't in `picked` yet: the message waits for it rather than going without it.
  const reads = reading === 0 ? undefined : reading === 1 ? "Reading a file" : `Reading ${reading} files`
  const ready = editing?.standing.kind !== "missing" && hasContent && !disabled && sendable && reads === undefined

  const [held, setHeld] = useState<{ how?: "queue" | "steer" } | undefined>(undefined)
  const send = async (how?: "queue" | "steer", asked = false, sends = onSend) => {
    // What's still being heard goes with it, as the person heard it said, listening or settling after a stop.
    const spoken = dictation.hearing
    const full = appendHeard(text, spoken)
    if ((!full.trim() && picked.length === 0) || disabled || !sendable || waiting !== undefined || reads !== undefined || taken.current === full) return
    dictation.cancel()
    if (editing) {
      if (!full.trim()) return
      taken.current = full
      const saved = await editing.save(full.trim(), how ?? (presentation.kind === "steer" ? "steer" : undefined))
      taken.current = undefined
      return saved
    }
    if (hold && !asked) {
      if (spoken) setText(full)
      setHeld({ how })
      return
    }
    setHeld(undefined)
    taken.current = full
    const message = full.trim()
    const files = picked.map((each) => each.id)
    const kept = { text: full }
    const id = crypto.randomUUID()
    const steer = (how ?? presentation.kind) === "steer" && steering?.canSteer === true
    setProblem(undefined)
    if (apart && onHold) {
      onHold({ id, text: message, files, steer })
      emptyDraft()
      history.sent()
      setText("")
      afterSend(input.current)
      return
    }
    // The field empties at once, free for the next message: this one is on its way, kept under its ID until it's
    // confirmed, and the transcript shows it as it goes.
    if (draftKey) {
      noteSending(draftKey, id, kept.text)
      emptyDraft()
    }
    history.sent()
    setText("")
    placeFiles(files, onItsWay(place, id))
    afterSend(input.current)
    let attachments: PromptAttachment[] = []
    const dispatch = async () => {
      if (!apart) attachments = await filesInside(files)
      return steer ? steering.steer(message, attachments, id) : sends(message, attachments, id, apart ? files : [])
    }
    const went = await dispatch()
      .catch((error: Error) => {
        setProblem(error.message)
        return false
      })
      .finally(() => {
        if (draftKey) settleSending(draftKey, id)
      })
    // Files a held message took (`holdMessage`) are its own by now, and stay until it went.
    if (went) return releaseFiles(files.filter((each) => heldFile(each)?.place === onItsWay(place, id)))
    // What didn't go comes back into the field if it's still empty, pictures and all; over other words it's kept
    // apart (`onUnsent`), or after them where nothing keeps it apart.
    taken.current = undefined
    if (!alive.current) {
      placeFiles(files, place)
      // The composer closed meanwhile (another Thread opened): its words go back into its draft, after any kept there.
      if (draftKey) writeDraft(draftKey, [readDraft(draftKey)?.text ?? "", kept.text].filter((each) => each.trim()).join("\n\n"))
      return
    }
    if (!input.current?.value.trim()) {
      setText(kept.text)
      placeFiles(files, place)
    } else if (onUnsent) {
      releaseFiles(files)
      onUnsent({ id, text: message, attachments })
    } else {
      setText((current) => `${current}\n\n${kept.text}`)
      placeFiles(files, place)
    }
  }

  useImperativeHandle(ref, () => ({ send: (sends) => void send(undefined, false, sends) }))

  const add = async (list: readonly File[]) => {
    if (!list.length) return
    setProblem(undefined)
    setReading((count) => count + list.length)
    for (const file of list) {
      try {
        await holdFile(file, place)
      } catch (error) {
        setProblem(error instanceof Error ? error.message : String(error))
      } finally {
        setReading((count) => count - 1)
      }
    }
  }

  const paste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (disabled || event.defaultPrevented || !event.clipboardData) return
    const { images, missing } = pastedImages(event.clipboardData)
    if (!images.length && !missing) return
    // Native insertion handles text mixed with pictures, including selection, undo and mentions.
    // An image alone must not replace selected words with an empty string.
    if (!event.clipboardData.getData("text/plain")) event.preventDefault()
    if (editing || !attach) {
      setProblem(editing ? "Finish editing before attaching an image." : "This answer takes text only. Attach images in a message.")
      return
    }
    void add(images)
    if (missing) setProblem("An image couldn’t be pasted. Use + to choose it.")
  }

  // A picture drawn on before it's sent takes its place.
  const [drawing, setDrawing] = useState<HeldFile>()
  const redraw = async (each: HeldFile, file: File) => {
    setDrawing(undefined)
    try {
      await redrawFile(each.id, file)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * The mic: pressed, it starts listening at once. Let go within `HOLD_MS`, it listens on until stopped (a tap); held
   * longer, it stops on release (push-to-talk). Listening puts the recording in the mic's place, so the button pressed
   * is out of the page before the finger lifts: the release is heard on the window, where a browser that hit-tests it
   * again sends it, and on the button itself, where Safari sends a touch's every event, attached or not. The press is
   * timed by its events' own times, when the finger went down and came up, not when the page got to them: a page busy
   * starting the recording heard a 60 ms tap's release late and took it for a hold (test:phone-composer-ui, CI).
   */
  const release = useRef<AbortController | null>(null)
  useEffect(() => () => release.current?.abort(), [])
  const micDown = (event: React.PointerEvent) => {
    if (dictation.listening) return
    const pressed = event.timeStamp
    const pointer = event.pointerId
    const button = event.currentTarget
    release.current?.abort()
    const watch = new AbortController()
    release.current = watch
    const lifted = (up: Event) => {
      if (up instanceof PointerEvent && up.pointerId !== pointer) return
      watch.abort()
      if (up.timeStamp - pressed >= HOLD_MS) dictation.stop()
    }
    for (const target of [window, button]) for (const type of ["pointerup", "pointercancel"]) target.addEventListener(type, lifted, { signal: watch.signal })
    for (const type of ["touchend", "touchcancel"]) button.addEventListener(type, lifted, { signal: watch.signal })
    dictation.start()
  }

  const failed = picked.flatMap((each) => (each.standing.kind === "failed" ? [each.standing.why] : []))
  const attachments =
    picked.length || reading ? (
      <>
        <ul role="list" aria-label="Attachments" className="web-scroll web-attachments flex gap-2 overflow-x-auto">
          {picked.map((each) => (
            <FileTile key={each.id} file={each} onRemove={() => releaseFiles([each.id])} onOpen={() => setDrawing(each)} />
          ))}
          {Array.from({ length: reading }, (_, index) => (
            <li key={`reading-${index}`} className="web-attachment skeleton" aria-label="Reading a file" />
          ))}
        </ul>
        {failed.length ? null : <FilesPause files={picked} />}
      </>
    ) : null
  const markup = drawing?.picture ? (
    <ImageMarkupSlot
      source={drawing.picture}
      name={drawing.name}
      focusAfter={desk ? () => input.current : undefined}
      onCancel={() => setDrawing(undefined)}
      onDone={(file) => void redraw(drawing, file)}
    />
  ) : null
  const addButton = attach && !editing ? (
    <>
      <button type="button" data-add-files aria-label="Add photos or files" className="web-icon-button web-composer-add" disabled={disabled} onClick={() => files.current?.click()}>
        <PlusIcon className="size-5" />
      </button>
      <input
        ref={files}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          // Copied first: the input's own list empties with it, and the same file can then be picked again.
          void add([...(event.target.files ?? [])])
          event.target.value = ""
        }}
      />
    </>
  ) : null
  const apexStop = useApexStop({ conversationKey: stopFor, onStopApex: () => onStop?.(), phone: !desk })
  const mic =
    !desk && dictation.offered && !dictation.listening ? (
      <button
        type="button"
        aria-label="Dictate"
        className="web-icon-button web-composer-mic"
        disabled={disabled}
        onPointerDown={micDown}
        onClick={(event) => {
          // A keyboard's Enter or Space: no pointer pressed it, so it starts.
          if (event.detail === 0) dictation.start()
        }}
      >
        <MicIcon className="size-[18px]" />
      </button>
    ) : null
  const button = desk ? (
    <ComposerActionButton action={presentation.kind === "stop" ? "stop" : "send"} ready={ready} stopping={stopping} onSend={() => void send()} onStop={apexStop.press} />
  ) : (
    <SendButton
      presentation={onStop || presentation.kind !== "stop" ? presentation : { kind: "send", label: sendLabel }}
      ready={ready}
      stopping={stopping}
      waiting={waiting ?? reads}
      lands={steering?.lands ?? null}
      onSend={(how) => void send(how)}
      onStop={apexStop.press}
    />
  )
  const action = (
    <span className="relative flex shrink-0">
      {apexStop.popover}
      {button}
    </span>
  )
  // Only a plain empty Thread can rest on one line. Keep the destination, a suggested
  // prompt, an edit, a permission question or a pending operation visible in full.
  const resting = foldStatus && !desk && !focused && !text && !hasContent && !reading && !editing && !waiting && !answering && !header && !suggested && !dictation.listening && !references.menu.menu
  const recording = dictation.listening ? <RecordingPill dictation={dictation} /> : null
  return (
    <div className="web-composer-wrap" data-asks-first={hold ? "" : undefined}>
      {hold && held ? (
        <HeldSendContext
          value={{
            go: () => void send(held.how, true),
            take: () => {
              setHeld(undefined)
              setText("")
              if (draftKey) writeDraft(draftKey, "")
              return text
            },
          }}
        >
          {hold}
        </HeldSendContext>
      ) : null}
      {failed.length || problem || dictation.failure ? (
        <p role="alert" className="mx-auto w-full max-w-content px-5 pt-1 text-label text-negative">
          {problem ?? failed[0] ?? dictation.failure}
        </p>
      ) : null}
      {/*
       * The desktop's composer, from its own geometry (`composer-frame.tsx`): one square box on the pane's surface with
       * a hairline frame, the draft, then one control row; under the box the status line of where and how it runs. On
       * every form the same; under a finger its controls are a thumb's size (`web-client.css`).
       */}
      <form
        className={cn(COMPOSER_COLUMN, "web-composer")}
        data-desk={desk || undefined}
        data-fold-status={foldStatus || undefined}
        data-typing={focused || undefined}
        data-resting={resting || undefined}
        onSubmit={(event) => {
          event.preventDefault()
          void send()
        }}
      >
        <div className={cn(COMPOSER_BOX, "web-composer-field", dictation.listening && "web-listening")} data-editing={editing ? "" : undefined}>
          {editing ? <EditingLine editing={editing} onAct={() => void send()} /> : null}
          {header}
          {attachments}
          {markup}
          {references.menu.menu}
          <div className="relative" data-draft-field>
            {references.paint}
            <textarea
              ref={input}
              {...references.field}
              onPaste={paste}
              onChange={(event) => {
                // Typing anything puts the suggestion aside: it doesn't come back when the words go.
                if (suggested && event.target.value) dismissSuggestion(suggested.conversation, suggested.after)
                if (references.composing) references.compose(event.target.value)
                else if (!references.edit(event.target) && event.target.value.trim()) onWrite?.()
              }}
              rows={1}
              enterKeyHint={desk ? undefined : "send"}
              autoFocus={autoFocus}
              disabled={disabled}
              placeholder={dictation.listening ? "Listening…" : (suggested?.text ?? placeholder)}
              aria-label="Message"
              className="web-composer-input"
              onSelect={event => { references.select(event.currentTarget); noteCaret() }}
              onFocus={() => setFocused(true)}
              onBlur={() => { setFocused(false); references.close() }}
              onKeyDown={(event) => {
                if (references.menu.keyDown(event) || history.onKeyDown(event)) return
                // A hardware keyboard sends with ⌘↩, as on a Mac; ↩ alone is a new line, as phones expect. On the desk, ↩ sends
                // and ⇧↩ is the new line, as the desktop's composer does.
                const sends = desk ? !event.shiftKey && !event.nativeEvent.isComposing : event.metaKey || event.ctrlKey
                if (event.key === "Enter" && sends) {
                  event.preventDefault()
                  void send()
                }
                // Tab takes the suggestion into the field, to send or change; Escape puts it aside for this turn.
                if (suggested && event.key === "Tab" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
                  event.preventDefault()
                  takeSuggestion()
                }
                if (suggested && event.key === "Escape") {
                  event.preventDefault()
                  dismissSuggestion(suggested.conversation, suggested.after)
                }
                if (event.key === "Escape" && editing) {
                  event.preventDefault()
                  editing.cancel()
                }
              }}
            />
          </div>
          <div
            className={cn(COMPOSER_CONTROLS, "web-composer-bar")}
            data-composer-controls
            onMouseDown={(event) => {
              // A tap on a tool must reach it before blurring the empty field folds the tools away.
              if (foldStatus && !desk && focused && !text && !hasContent && event.target instanceof Element && event.target.closest("button")) event.preventDefault()
            }}
          >
            {recording ?? (
              <>
                {addButton}
                {!disabled && references.button}
                {/* Not the desktop's scrolling row: its one chip truncates instead, and its touch reaches past it. */}
                <div className="web-composer-tools">{tools}</div>
                {suggested ? <SuggestionKey onTake={takeSuggestion} words={desk ? undefined : "Use"} className="web-suggestion-key static" /> : null}
                {mic}
              </>
            )}
            {action}
          </div>
        </div>
        {/* Under a finger the status line is a thumb's 44 px, its facts as tall (`web-client.css`). */}
        <ComposerStatus className="web-composer-status pointer-coarse:mb-0 pointer-coarse:h-11">{status}</ComposerStatus>
      </form>
    </div>
  )
}

/**
 * Over the field while it holds a queued message's words: what it's for and Cancel. Gone from the queue before the
 * save, or saved first from another device, it says so, with what ✓ does now as a button of its own.
 */
function EditingLine({ editing, onAct }: { editing: EditingQueued; onAct: () => void }) {
  const said =
    editing.standing.kind === "sent"
      ? { what: "Already sent", act: "Send this as a new message" }
      : editing.standing.kind === "removed"
        ? { what: "Removed from the queue", act: "Send this as a new message" }
        : editing.standing.kind === "changed"
          ? { what: "Queued message changed", act: "Save yours over it" }
          : undefined
  return (
    <div className="web-composer-editing" role="status" data-queued-edit={editing.standing.kind}>
      <PencilIcon aria-hidden className="size-3.5 shrink-0" />
      {said ? (
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="shrink-0 text-foreground">{said.what}</span>
          <button type="button" className="web-quiet-button web-composer-editing-action min-w-0 truncate text-label text-foreground" data-queued-edit-action onClick={onAct}>
            {said.act}
          </button>
        </span>
      ) : (
        <span className="min-w-0 flex-1 truncate">{editing.standing.kind === "missing" ? "Original no longer waiting. Copy your draft before canceling." : "Editing a queued message"}</span>
      )}
      <button type="button" className="web-quiet-button web-composer-editing-cancel text-label" onClick={editing.cancel}>
        Cancel
      </button>
    </div>
  )
}

/**
 * Dictation in the composer's bar while it listens: the stop square, how long it has listened, the microphone's level
 * in five bars, and the words still being heard, the last few dimmed while the recognizer may still change them.
 */
function RecordingPill({ dictation }: { dictation: Dictation }) {
  const since = dictation.since ?? 0
  const { sure, unsure } = splitUnsure(dictation.hearing)
  return (
    <div className="web-recording" role="group" aria-label="Dictating">
      <button type="button" aria-label="Stop dictating" className="web-recording-stop" onClick={dictation.stop}>
        <SquareIcon aria-hidden className="size-3 fill-current" />
      </button>
      <Ticking words={(now) => elapsedWords(now - since)} className="web-recording-time" />
      <MeterBars levels={dictation.levels} />
      <span className="web-recording-words" aria-live="polite">
        {sure ? <span>{sure} </span> : null}
        {unsure ? <span className="text-faint">{unsure}</span> : dictation.hearing ? null : <span className="text-faint">Listening</span>}
      </span>
    </div>
  )
}

/** The meter's five bars, 5 to 14 px tall: each sample is written to them as it comes, rendering nothing. */
function MeterBars({ levels }: { levels: MeterLevels }) {
  const bars = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const draw = (sampled: readonly number[]) => {
      const nodes = bars.current?.children
      if (!nodes) return
      sampled.forEach((level, index) => {
        const node = nodes[index]
        if (node instanceof HTMLElement) node.style.height = `${5 + Math.round(level * 9)}px`
      })
    }
    draw(levels.get())
    return levels.subscribe(draw)
  }, [levels])
  return (
    <span ref={bars} aria-hidden className="web-recording-bars">
      {Array.from({ length: METER_BARS }, (_, index) => (
        <span key={index} />
      ))}
    </span>
  )
}

/**
 * Keeps a composer's words under `key` as they're written: a quarter second after the last key, and at once when the
 * page is hidden or goes (an app switcher, a reload) or the composer closes (another Thread opened). What it returns
 * empties the draft at once, as a message leaves the field: the screen can close before the empty field is drawn, and
 * then keeps nothing.
 */
function useDraft(key: string | undefined, text: string): () => void {
  const latest = useRef(text)
  useEffect(() => {
    latest.current = text
    if (!key) return
    const timer = setTimeout(() => writeDraft(key, text), DRAFT_WRITE_MS)
    return () => clearTimeout(timer)
  }, [key, text])
  useEffect(() => {
    if (!key) return
    const flush = () => writeDraft(key, latest.current)
    const hidden = () => {
      if (document.visibilityState === "hidden") flush()
    }
    document.addEventListener("visibilitychange", hidden)
    window.addEventListener("pagehide", flush)
    return () => {
      document.removeEventListener("visibilitychange", hidden)
      window.removeEventListener("pagehide", flush)
      flush()
    }
  }, [key])
  return useCallback(() => {
    latest.current = ""
    if (key) writeDraft(key, "")
  }, [key])
}

const NO_FILES: readonly HeldFile[] = []

/** Under a large file on its way from a phone: sending stops while another app is in front. */
function FilesPause({ files }: { files: readonly HeldFile[] }) {
  const words = pausesWords(files)
  return words ? <p className="px-1 pb-1 text-label text-faint">{words}</p> : null
}
