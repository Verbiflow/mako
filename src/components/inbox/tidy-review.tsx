import { useEffect, useRef, useState, type KeyboardEvent } from "react"
import { CheckIcon, ChevronDownIcon, ListChecksIcon, ShieldIcon, XIcon } from "lucide-react"
import type { TidyProposal } from "@mako/host/contracts/tidy"
import type { DonePreview } from "@mako/host/contracts/done-preview"
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Action, IconAction } from "@/components/ui/kit"
import { whenAgo } from "@/lib/automation-words"
import { formatBytes } from "@/lib/format"
import { reviewSelection, toggleReview } from "@/lib/tidy-review"
import { cn } from "@/lib/utils"
import type { reviewTidy } from "@/state/tidy"

export interface ReviewRow extends TidyProposal {
  title: string
  device: string
  project?: string
  offline: boolean
}

type Decision = Parameters<typeof reviewTidy>[1]
type Result = Awaited<ReturnType<typeof reviewTidy>>
type Preview = Map<string, DonePreview>
interface Props {
  rows: ReviewRow[]
  decide: typeof reviewTidy
  preview?: (threads: string[]) => Promise<Preview>
  onOpenChange?: (open: boolean) => void
}

export function TidyReview({ onOpenChange, ...props }: Props) {
  return (
    <Dialog onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <button type="button" disabled={!props.rows.length} data-tidy-review className="pressable flex min-h-10 w-full min-w-0 items-center gap-2.5 text-left hover:bg-fill-hover">
          <ListChecksIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 text-ui font-medium">Tidy finished work</span>
          <span className="shrink-0 text-label text-muted-foreground">{props.rows.length ? `Review ${props.rows.length}` : "No suggestions"}</span>
        </button>
      </DialogTrigger>
      <DialogContent
        className="flex max-h-[94dvh] w-[min(620px,96vw)] flex-col overflow-y-auto p-0 motion-reduce:animate-none"
        overlayClassName="motion-reduce:animate-none"
        onOpenAutoFocus={event => {
          const box = (event.target as HTMLElement).querySelector<HTMLButtonElement>('[role="checkbox"]:enabled')
          if (!box) return
          event.preventDefault()
          box.focus()
        }}
      >
        <Review {...props} />
      </DialogContent>
    </Dialog>
  )
}

function walk(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.metaKey || event.ctrlKey) return
  const boxes = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="checkbox"]:enabled'))
  const at = boxes.findIndex(box => box === event.target)
  if (at < 0) return
  if (event.key === "x") boxes[at]?.click()
  else if (event.key === "ArrowDown" || event.key === "j") boxes[at + 1]?.focus()
  else if (event.key === "ArrowUp" || event.key === "k") boxes[at - 1]?.focus()
  else return
  event.preventDefault()
}

function Review({ rows, decide, preview }: Props) {
  const [shown, setShown] = useState(rows)
  const [picked, setPicked] = useState(() => new Set(rows.filter(row => !row.offline).map(row => row.id)))
  const anchor = useRef<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const [result, setResult] = useState<{ action: Decision; reply: Result; selected: ReviewRow[]; at: number }>()
  const [reading, setReading] = useState<{ rows: ReviewRow[]; data: Preview | null }>()
  const [revision, setRevision] = useState(0)
  const subjects = result?.selected ?? shown
  const data = reading?.rows === subjects ? reading.data : undefined
  useEffect(() => {
    if (!preview || (result && result.action !== "approve")) return
    let active = true
    void preview(subjects.map(row => row.thread)).then(
      value => { if (active) setReading({ rows: subjects, data: value }) },
      () => { if (active) setReading({ rows: subjects, data: null }) },
    )
    return () => { active = false }
  }, [subjects, preview, result, revision])

  const { checked, unchecked, stale, offline, added } = reviewSelection(shown, rows, picked)
  const disabled = busy || !checked.length || !!message
  const all = !unchecked.length

  async function submit(action: Decision, at: number) {
    if (disabled) return
    setBusy(true)
    try {
      const reply = await decide(checked, action, action === "approve" ? unchecked : [])
      setResult({ action, reply, selected: checked, at })
    } catch {
      setMessage("Couldn’t confirm the decision. Check the Threads before trying again.")
    } finally {
      setBusy(false)
    }
  }

  const refresh = <Action tone="tonal" onClick={() => setRevision(value => value + 1)}>Refresh</Action>
  return (
    <>
      <header className="flex items-center gap-2 px-5 pt-4">
        <DialogTitle className="flex-1 text-title font-semibold">Tidy finished work</DialogTitle>
        <DialogClose asChild><IconAction label="Close review"><XIcon /></IconAction></DialogClose>
      </header>
      {result ? (
        <Outcome {...result} data={data} refresh={preview ? refresh : null} />
      ) : (
        <>
          <div className="flex items-center gap-2 px-5 pb-2">
            <span aria-live="polite" className="flex-1 text-label text-muted-foreground">{checked.length} of {shown.length} selected</span>
            <Action disabled={busy || (!checked.length && all)} onClick={() => setPicked(new Set(all ? [] : shown.map(row => row.id)))}>{all ? "Clear selection" : "Select all"}</Action>
          </div>
          <div className="min-h-24 overflow-y-auto overscroll-contain px-2" onKeyDown={walk}>
            {shown.map(row => {
              const selected = !stale.has(row.id) && !offline.has(row.id) && picked.has(row.id)
              const detail = data?.get(row.thread)
              const blocked = offline.has(row.id) ? "Device offline · Pending" : stale.has(row.id) ? "Changed since review · Skipped" : undefined
              return (
                <div key={row.id} className="flex items-start hover:bg-fill-hover">
                  <button type="button" role="checkbox" aria-label={row.title} aria-checked={selected} disabled={busy || !!blocked}
                    className="flex size-10 shrink-0 items-center justify-center outline-offset-[-6px] disabled:opacity-40 pointer-coarse:size-11"
                    onClick={event => {
                      setPicked(toggleReview(shown, picked, row.id, event.shiftKey ? anchor.current : undefined))
                      anchor.current = row.id
                    }}>
                    <span className={cn("flex size-3.5 items-center justify-center", selected ? "bg-foreground text-background" : "bg-foreground/15")}>
                      {selected ? <CheckIcon aria-hidden className="size-2.5" strokeWidth={3} /> : null}
                    </span>
                  </button>
                  <details className="group min-w-0 flex-1 pb-2 pr-3">
                    <summary className="flex cursor-pointer list-none items-center gap-3 pt-2.5">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-ui font-medium group-open:whitespace-normal group-open:wrap-anywhere">{row.title}</span>
                        <span className="block truncate text-label text-muted-foreground group-open:whitespace-normal">{blocked ?? row.reason}</span>
                      </span>
                      {detail?.eligible === false ? <ShieldIcon aria-label="Protected or unverified files" className="size-3.5 shrink-0 text-muted-foreground" /> : null}
                      <ChevronDownIcon className="size-3.5 shrink-0 text-faint group-open:rotate-180" />
                    </summary>
                    <div className="space-y-1 pt-1 text-label wrap-anywhere text-muted-foreground">
                      <p>{[row.project, row.device, `Last active ${whenAgo(row.activity)}`].filter(Boolean).join(" · ")}</p>
                      {detail ? <p>{detail.reason} {detail.allocatedBytes != null ? `${formatBytes(detail.allocatedBytes)} allocated.` : null}</p> : null}
                    </div>
                  </details>
                </div>
              )
            })}
          </div>
          <footer className="space-y-2 px-5 py-4 text-label text-muted-foreground">
            {message ? <p role="alert" className="text-attention">{message}</p> : null}
            {added || stale.size ? <div role="status">Suggestions changed. <Action disabled={busy} tone="tonal" onClick={() => setShown(rows)}>Review updates</Action></div> : null}
            {preview && !data ? <p role="status">{data === null ? <>Couldn’t check local files. {refresh}</> : "Checking local files…"}</p> : null}
            <p>Done lets each device remove worktrees verified against saved commits. Local changes and private files stay. Undo reopens Threads. Mako restores removed worktrees on next use.</p>
            {unchecked.length ? <p>Marking Done dismisses {unchecked.length} unchecked suggestion{unchecked.length === 1 ? "" : "s"} until the work changes.</p> : null}
            <div className="flex flex-wrap items-center gap-1 [&_button]:pointer-coarse:min-h-11">
              <Action disabled={disabled} title="Suggest again in a day" onClick={() => void submit("later", Date.now())}>Later</Action>
              <Action disabled={disabled} title="Suggest again only if the work changes" onClick={() => void submit("dismiss", Date.now())}>Dismiss</Action>
              <Action disabled={disabled} title="Stop suggesting these Threads" onClick={() => void submit("keep", Date.now())}>Keep open</Action>
              <Action size="md" tone="solid" className="ml-auto" disabled={disabled} onClick={() => void submit("approve", Date.now())}>
                <CheckIcon />{busy ? "Saving…" : `Mark ${checked.length} Done`}
              </Action>
            </div>
          </footer>
        </>
      )}
    </>
  )
}

function Outcome({ action, reply, selected, at, data, refresh }: {
  action: Decision
  reply: Result
  selected: ReviewRow[]
  at: number
  data?: Preview | null
  refresh: React.ReactNode
}) {
  const summaryRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => summaryRef.current?.focus(), [])
  const [undo, setUndo] = useState<string>()
  const summary = { approve: "marked Done", keep: "kept open", dismiss: "dismissed", later: "deferred for a day" }[action]
  const { confirmed, unconfirmed } = reply
  const cleanup = action === "approve" && confirmed > 0
  return (
    <div className="space-y-3 px-5 py-4 text-label text-muted-foreground">
      <p ref={summaryRef} tabIndex={-1} role="status" className="text-ui text-foreground outline-none">{confirmed} Thread{confirmed === 1 ? "" : "s"} {summary}</p>
      {unconfirmed ? <p>{unconfirmed} {unconfirmed === 1 ? "decision" : "decisions"} unconfirmed. Check the Threads before taking another action.</p> : null}
      {cleanup ? selected.map(row => {
        const latest = data?.get(row.thread)?.receipt
        const receipt = latest && latest.at >= at ? latest : undefined
        return <div key={row.id}>
          <p className="truncate font-medium text-foreground">{row.title}</p>
          <p>{refresh ? "This device" : row.device} · {receipt ? receipt.reason : (refresh ? "Cleanup unconfirmed" : "Check cleanup on the owning device")}</p>
          {receipt?.freeBefore != null && receipt.freeAfter != null ? (
            <p>Free space on the volume changed from {formatBytes(receipt.freeBefore)} to {formatBytes(receipt.freeAfter)}.</p>
          ) : null}
        </div>
      }) : null}
      {cleanup && data === null ? <p>Couldn’t read cleanup results.</p> : null}
      {undo ? <p role="status">{undo}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        {reply.undo && !undo ? <Action tone="tonal" onClick={async () => {
          setUndo("Reopening…")
          try {
            const restored = await reply.undo?.()
            setUndo(`${restored} of ${confirmed} reopened. Removed worktrees return on next use.`)
          } catch {
            setUndo("Couldn’t confirm which Threads reopened. Check their status in the rail.")
          }
        }}>Undo</Action> : null}
        {cleanup ? refresh : null}
        <DialogClose asChild><Action tone="solid" className="ml-auto">Close</Action></DialogClose>
      </div>
    </div>
  )
}
