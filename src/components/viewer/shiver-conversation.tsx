import { useEffect, useMemo, useRef, useState, type RefObject } from "react"
import { CheckIcon, CornerDownLeftIcon, XIcon } from "lucide-react"
import { AnchoredPopover, AnchoredTitle } from "@/components/ui/anchored"
import { cn } from "@/lib/utils"
import { useAcp } from "@/state/acp-state"
import { useThreadChildren } from "@/state/apex-fins"
import {
  audience, decisionKey, exchanges, issue, keepAnswers, keepNote, readAnswers, readNote, recoverAnswers, replyText,
  sameDecision, sendAnswers, sendNote, storageProblem,
  type Compose, type Decision, type Draft, type Exchange, type Recipient, type ShiverScope,
} from "@/state/shiver-conversation"

const button = "pressable min-h-8 px-2 text-label font-medium text-foreground hover:bg-fill-hover disabled:opacity-50 max-md:min-h-10"
const primary = cn(button, "bg-foreground text-background hover:bg-foreground/85")
const field = "min-w-0 bg-fill-selected px-2.5 py-2 text-ui text-foreground placeholder:text-faint focus-visible:outline-1 focus-visible:outline-foreground"
const row = "border-b border-hairline px-4 py-3 last:border-0"
const help = "text-label text-muted-foreground"
const pageSize = 20

type Page = "Conversation" | "Decisions" | "Review"

function recipientName(person: Recipient) {
  return `${person.title} · @${person.name}`
}

function DecisionRow({ item, draft, reviewing, problem, change }: {
  item: Decision
  draft?: Draft
  reviewing: boolean
  problem?: string
  change: (next?: Draft) => void
}) {
  const [words, setWords] = useState(draft?.option === undefined ? draft?.words ?? "" : "")
  const label = recipientName(item)
  const pick = (option: number) => {
    setWords("")
    change({ ...item, option, words: item.options[option]!.label })
  }
  return (
    <fieldset className={cn(row, "min-w-0 space-y-1.5 break-words")} aria-label={`${label} · ${item.question}`}>
      <div className="flex items-center gap-2 text-label">
        <span className="min-w-0 flex-1 font-medium text-muted-foreground">{reviewing ? "You → " : ""}{label}</span>
        {draft ? <button type="button" className={button} onClick={() => change()}>Remove</button> : null}
      </div>
      <p className="font-medium">{item.question}</p>
      {item.action ? <p className={help}>{item.action}</p> : null}
      {problem ? <p className={problem === "Ready" ? help : "text-label text-attention"}>{problem}</p> : null}
      {reviewing && draft ? (
        <div className="border-l-2 border-attention bg-fill-selected px-3 py-2">
          {item.options.length ? <p className={help}>{draft.option !== undefined ? "Selected option" : "Custom answer · Only a selected option can start a waiting Fin."}</p> : null}
          <p className="whitespace-pre-wrap">{draft.words}</p>
          {draft.option !== undefined && item.options[draft.option]?.detail ? <p className={help}>{item.options[draft.option]?.detail}</p> : null}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-1">
            {item.options.map((option, i) => (
              <button key={i} type="button" aria-pressed={draft?.option === i} disabled={draft?.uncertain} onClick={() => pick(i)}
                className={cn(button, "max-w-full bg-fill-selected text-left aria-pressed:bg-foreground aria-pressed:text-background")}>
                {draft?.option === i ? <CheckIcon className="mr-1 inline size-3" aria-hidden /> : null}
                {option.label}
                {option.detail ? <span className="block font-normal opacity-80">{option.detail}</span> : null}
              </button>
            ))}
          </div>
          <form className="flex items-center gap-1" onSubmit={event => {
            event.preventDefault()
            if (words.trim()) change({ ...item, words: words.trim() })
          }}>
            <input className={cn(field, "flex-1")} aria-label={`Custom answer for ${label} · ${item.question}`} placeholder="Your own answer"
              disabled={draft?.uncertain} value={words} onChange={event => setWords(event.target.value)} />
            <button type="submit" disabled={!words.trim() || draft?.uncertain} className={button}>Stage</button>
          </form>
          {draft?.option === undefined && draft ? <p className={help}>Staged · {draft.words}</p> : null}
        </>
      )}
    </fieldset>
  )
}

function Conversation({ scope, title, people, compose }: {
  scope: ShiverScope
  title: string
  people: Map<string, Recipient>
  compose: (note: Compose) => void
}) {
  const blocks = useAcp(state => {
    const parent = state.conversations[scope.conversation]
    return parent?.threadId === scope.thread ? parent.blocks : undefined
  })
  const lines = useMemo(() => exchanges(blocks ?? []).reverse(), [blocks])
  const [limit, setLimit] = useState(pageSize)
  const byId = useMemo(() => new Map(lines.map(line => [line.id, line])), [lines])
  const [focus, setFocus] = useState<{ id: string }>()
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (focus) list.current?.querySelector<HTMLElement>("[data-current-message]")?.focus()
  }, [focus])
  const jump = (message: Exchange) => {
    setLimit(Math.max(limit, lines.indexOf(message) + 1))
    setFocus({ id: message.id })
  }
  return (
    <>
      <div className="flex items-center gap-3 px-4 py-2">
        <p className={cn(help, "flex-1")}>Reports and notes in this Thread, newest first. Each Fin gets only its own note.</p>
        <button type="button" className={primary} disabled={!people.size} onClick={() => compose({ recipients: [], text: "" })}>New note</button>
      </div>
      <div ref={list} className="min-h-0 overflow-y-auto overscroll-contain border-t border-hairline">
        {!lines.length ? <p className={cn(row, help)}>No reports or notes here yet.</p> : null}
        {lines.slice(0, limit).map(line => {
          const source = line.replyTo ? byId.get(line.replyTo) : undefined
          const prefix = source && replyText(source, "")
          const message = prefix && line.text.startsWith(prefix) ? line.text.slice(prefix.length) : line.text
          const heading = `${line.from} → ${line.to.length ? line.to.map(name => `@${name}`).join(", ") : title}`
          return (
            <article key={line.id} className={cn(row, "space-y-1 break-words")} aria-label={heading} tabIndex={-1} data-current-message={focus?.id === line.id || undefined}>
              <div className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 text-label font-medium">{heading}</span>
                <span className={help}>{line.status}</span>
              </div>
              {source ? <button type="button" onClick={() => jump(source)} className={cn(help, "block max-w-full truncate border-l-2 border-hairline pl-2 text-left hover:text-foreground")}>
                In reply to {source.from === "You" ? "your note" : source.from} · {source.text.slice(0, 400)}
              </button> : null}
              <p className="whitespace-pre-wrap">{message}</p>
              <div className="flex flex-wrap gap-1">
                {line.recipients.map(id => {
                  const person = people.get(id)
                  return person ? <button key={id} type="button" className={cn(button, "text-muted-foreground")} onClick={() => compose({ source: line, recipients: [person], text: "" })}>
                    <CornerDownLeftIcon className="mr-1 inline size-3" aria-hidden />Reply to @{person.name}
                  </button> : null
                })}
              </div>
            </article>
          )
        })}
        {lines.length > limit ? <button type="button" className={cn(button, "w-full")} onClick={() => setLimit(limit + pageSize)}>Older messages</button> : null}
      </div>
    </>
  )
}

function NoteEditor({ note, people, change, send, cancel }: {
  note: Compose
  people: Map<string, Recipient>
  change: (note: Compose) => void
  send: () => void
  cancel: () => void
}) {
  const [query, setQuery] = useState("")
  const [limit, setLimit] = useState(pageSize)
  const { recipients, source, preview, text } = note
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [preview])
  const selected = new Set(recipients.map(person => person.fin))
  const matches = [...people.values()].filter(person => recipientName(person).toLowerCase().includes(query.trim().toLowerCase()))
  const toggle = (person: Recipient) => change({ ...note, recipients: selected.has(person.fin) ? recipients.filter(item => item.fin !== person.fin) : [...recipients, person] })
  return (
    <>
      <div className="min-h-0 space-y-3 overflow-auto overscroll-contain px-4 py-3">
        <h3 ref={heading} tabIndex={-1} className="text-label font-medium">{preview ? "Review note" : source ? "Direct reply" : "Choose recipients"}</h3>
        <div className="flex flex-wrap gap-1">
          {recipients.map(person => preview || source
            ? <span key={person.fin} className="break-words bg-fill-selected px-2 py-1">You → {recipientName(person)}</span>
            : <button key={person.fin} className={cn(button, "max-w-full break-words bg-fill-selected")} onClick={() => toggle(person)}>Remove @{person.name} ×</button>)}
        </div>
        {!preview && !source ? (
          <>
            <input type="search" className={cn(field, "w-full")} aria-label="Find Fins" placeholder="Find a Fin by name" value={query}
              onChange={event => { setQuery(event.target.value); setLimit(pageSize) }} />
            <div className="max-h-40 overflow-y-auto overscroll-contain" role="group" aria-label="Recipients">
              {matches.slice(0, limit).map(person => (
                <label key={person.fin} className="flex min-h-9 cursor-pointer items-center gap-2 px-1 hover:bg-fill-hover max-md:min-h-11">
                  <input type="checkbox" disabled={note.unconfirmed?.has(person.fin) && !selected.has(person.fin)} checked={selected.has(person.fin)} onChange={() => toggle(person)} />
                  <span className="min-w-0 break-words">{recipientName(person)}</span>
                </label>
              ))}
              {!matches.length ? <p className={help}>No matching Fins</p> : null}
              {matches.length > limit ? <button className={button} onClick={() => setLimit(limit + pageSize)}>Show more Fins</button> : null}
            </div>
          </>
        ) : null}
        {preview ? <p className="whitespace-pre-wrap break-words border-l-2 border-attention bg-fill-selected p-3">{replyText(source, text)}</p> : (
          <>
            {source ? <blockquote className={cn(help, "whitespace-pre-wrap break-words border-l-2 border-hairline pl-2")}>{replyText(source, "")}</blockquote> : null}
            <textarea className={cn(field, "w-full resize-y")} rows={3} aria-label="Note" placeholder="Write a note" value={text}
              onChange={event => change({ ...note, text: event.target.value })} />
          </>
        )}
        {note.unconfirmed?.size ? <p role="alert" className="text-label text-attention">
          Delivery unconfirmed for {recipients.filter(person => note.unconfirmed?.has(person.fin)).map(person => "@" + person.name).join(", ") || "a removed recipient"}.
          Check the Fin before writing again.
        </p> : null}
        <p className={help}>{source ? "This reply includes the excerpt above. " : ""}Each recipient gets a separate copy. Notes leave decisions open.</p>
      </div>
      <footer className="flex items-center justify-between border-t border-hairline px-4 py-2">
        <button className={button} onClick={() => preview ? change({ ...note, preview: false }) : cancel()}>{preview ? "Edit" : text.trim() ? "Discard note" : "Cancel"}</button>
        <button className={primary} disabled={!text.trim() || !recipients.length || recipients.some(person => note.unconfirmed?.has(person.fin))} onClick={() => preview ? send() : change({ ...note, preview: true })}>
          {preview ? `Send to ${recipients.length} ${recipients.length === 1 ? "Fin" : "Fins"}` : "Preview note"}
        </button>
      </footer>
    </>
  )
}
export default function ShiverConversation({ scope, title, anchor, close }: {
  scope: ShiverScope
  title: string
  anchor: RefObject<HTMLButtonElement | null>
  close: () => void
}) {
  const current = audience(useThreadChildren(scope.thread))
  const { people, decisions } = current
  const [page, setPage] = useState<Page>("Conversation")
  const [drafts, setDrafts] = useState(() => readAnswers(scope))
  const [note, setNote] = useState(() => readNote(scope))
  const editNote = (next?: Compose) => {
    keepNote(scope, next)
    setNote(next)
  }
  const problem = storageProblem(scope)
  const recover = (loadSaved = false) => {
    setDrafts([...recoverAnswers(scope, loadSaved)])
    setReview([])
    setStatus(storageProblem(scope) ? "" : "Drafts checked. Review answers again before sending.")
  }
  const [status, setStatus] = useState("")
  const [busy, setBusy] = useState(false)
  const sending = useRef<AbortController | null>(null)
  const [limit, setLimit] = useState(pageSize)
  const [query, setQuery] = useState("")
  const [review, setReview] = useState<readonly Draft[]>([])
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => () => sending.current?.abort(), [])

  const staged = new Map(drafts.map(item => [decisionKey(item), item]))
  const eligible = problem ? [] : review.filter(item => !issue(item, current))
  const ready = new Set(eligible)
  const reviewing = page === "Review"
  const rows = reviewing ? drafts : [...decisions.values()].filter(item =>
    `${recipientName(item)} ${item.question}`.toLowerCase().includes(query.trim().toLowerCase()))
  const changePage = (next: Page) => {
    if (sending.current) return
    setPage(next)
    setQuery("")
    setLimit(pageSize)
    setStatus("")
    if (next === "Review") setReview(drafts.filter(item => !issue(item, current)))
    if (body.current) body.current.scrollTop = 0
  }
  const stage = (item: Decision, next?: Draft) => {
    const copy = new Map(staged)
    if (next) copy.set(decisionKey(item), next)
    else copy.delete(decisionKey(item))
    const updated = [...copy.values()]
    keepAnswers(scope, updated, drafts)
    setDrafts(updated)
    setReview(previous => previous.filter(kept => decisionKey(kept) !== decisionKey(item)))
    setStatus("")
  }
  const send = async () => {
    if (sending.current) return
    const controller = new AbortController()
    sending.current = controller
    setBusy(true)
    setStatus("")
    try {
      if (note) {
        const { accepted, problems, remaining } = await sendNote(scope, note, controller.signal)
        const left = remaining?.recipients ?? []
        setNote(remaining)
        const summary = note.recipients.length === 1 ? accepted.size ? "Note accepted." : "Check this note." : `${accepted.size} of ${note.recipients.length} notes accepted.`
        setStatus([summary, ...left.map(person =>
          `@${person.name} · ${problems.get(person)?.problem ?? "Canceled"}`)].join(" "))
      } else {
        const { left, accepted, changed } = await sendAnswers(scope, drafts, eligible, controller.signal)
        setDrafts(left)
        setReview([])
        setStatus(changed ? "No answers sent." : storageProblem(scope)
          ? `${accepted} accepted. Check the Fin before removing any unsaved results.`
          : `${accepted} accepted · ${left.length} kept for review`)
      }
    } finally {
      sending.current = null
      setBusy(false)
    }
  }

  return (
    <AnchoredPopover open anchor={anchor} side="top" align="end" className="w-[min(36rem,calc(100vw-24px))]"
      onOpenChange={open => { if (!open && !sending.current) close() }}>
      <header className="flex shrink-0 items-center gap-2 px-4 pt-2">
        <AnchoredTitle className="min-w-0 flex-1 truncate">{title} · Shiver</AnchoredTitle>
        <button type="button" aria-label="Close" disabled={busy} className={button} onClick={close}><XIcon className="size-4" aria-hidden /></button>
      </header>
      {!note ? <nav className="flex shrink-0 gap-1 border-b border-hairline px-2 pt-1" aria-label="Shiver">
        {(["Conversation", "Decisions", "Review"] as const).map(name => (
          <button key={name} type="button" disabled={busy} className={cn(button, "border-b-2 border-transparent text-muted-foreground aria-pressed:border-foreground aria-pressed:text-foreground")}
            onClick={() => changePage(name)} aria-pressed={page === name}>
            {name}{name === "Decisions" ? ` ${decisions.size}` : name === "Review" ? ` ${drafts.length}` : ""}
          </button>
        ))}
      </nav> : null}
      {problem && !note ? <div className="shrink-0 space-y-1 border-b border-hairline px-4 py-2">
        <p role="alert" className={cn(help, "text-attention")}>
          {problem === "changed" ? "Saved drafts differ. Copy your edits before loading the saved version."
            : "Can't verify saved drafts. Edits stay in this window. Check storage before sending or quitting."}
        </p>
        <button type="button" className={button} onClick={() => recover()}>Check storage</button>
        {problem === "changed" ? <button type="button" className={button} onClick={() => recover(true)}>Discard local edits and load saved</button> : null}
      </div> : null}
      <div role="status" className={cn(help, "max-h-20 shrink-0 overflow-auto break-words px-4 empty:hidden", status && "py-2")}>{status}</div>
      {busy ? (
        <div className="flex items-center justify-between p-4">
          <span role="status">Sending {note ? "notes" : "answers"}…</span>
          <button type="button" className={button} onClick={() => { sending.current?.abort(); setStatus("Stopping after current deliveries.") }}>Cancel remaining</button>
        </div>
      ) : note ? (
        <NoteEditor note={note} people={people} change={editNote} send={() => void send()} cancel={() => { editNote(undefined); setStatus("") }} />
      ) : page === "Conversation" ? (
        <Conversation scope={scope} title={title} people={people} compose={next => { setNote(next); setStatus("") }} />
      ) : (
        <>
          <div className="shrink-0 space-y-2 px-4 py-2">
            <p className={help}>{reviewing ? "Only the answers marked ready go to their named Fins. Other drafts stay here." : "Stage an answer for each question you want to send. Approvals stay in the Inbox."}</p>
            {!reviewing && decisions.size > 6 ? <input type="search" aria-label="Find questions" value={query} className={cn(field, "w-full")} placeholder="Find a Fin or question"
              onChange={event => { setQuery(event.target.value); setLimit(pageSize) }} /> : null}
          </div>
          <div key={page} ref={body} className="min-h-0 overflow-y-auto overscroll-contain border-t border-hairline">
            {(reviewing ? rows : rows.slice(0, limit)).map(item => {
              const draft = staged.get(decisionKey(item))
              const visible = draft && (reviewing || sameDecision(draft, item)) ? draft : undefined
              return <DecisionRow key={decisionKey(item)} item={item} draft={visible} reviewing={reviewing}
                problem={visible ? issue(visible, current) ?? (reviewing ? ready.has(visible) ? "Ready" : "Review again before sending" : undefined) : undefined}
                change={next => stage(item, next)} />
            })}
            {!rows.length ? <p className={cn(row, help)}>{reviewing ? "No staged answers." : "No matching questions."}</p> : null}
            {!reviewing && rows.length > limit ? <button type="button" className={cn(button, "w-full")} onClick={() => setLimit(limit + pageSize)}>Show more · {rows.length - limit} left</button> : null}
          </div>
          <footer className="flex shrink-0 items-center justify-between border-t border-hairline px-4 py-2">
            {reviewing ? <>
              <button type="button" className={button} onClick={() => changePage("Decisions")}>Edit answers</button>
              {eligible.length ? <button type="button" className={primary} onClick={() => void send()}>Send {eligible.length} {eligible.length === 1 ? "answer" : "answers"}</button>
                : <span className={help}>No answers ready</span>}
            </> : <>
              <span role="status" className={help}>{drafts.length} staged {problem ? "in this window" : "on this device"}</span>
              <button type="button" className={primary} disabled={!drafts.length} onClick={() => changePage("Review")}>Review answers</button>
            </>}
          </footer>
        </>
      )}
    </AnchoredPopover>
  )
}
