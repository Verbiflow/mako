import { useEffect, useRef, useState, type KeyboardEvent } from "react"
import { CheckIcon, ChevronDownIcon, ShieldIcon } from "lucide-react"
import type { TidyProposal } from "@mako/host/contracts/tidy"
import type { DonePreview, DoneReceipt } from "@mako/host/contracts/done-preview"
import { Popover } from "radix-ui"
import type { TidyStorage } from "@mako/host/contracts/storage"
import { TidyStorageList } from "@/components/tidy-storage"
import { AutomationReview } from "./automation-review"
import { Action } from "@/components/ui/kit"
import { whenAgo } from "@/lib/automation-words"
import { formatBytes } from "@/lib/format"
import { reviewSelection, toggleAvailable, toggleReview } from "@/lib/tidy-selection"
import { cn } from "@/lib/utils"
import type { reviewTidy } from "@/state/tidy"

export interface ReviewRow extends TidyProposal {
  title: string
  device: string
  ownerElsewhere?: boolean
  project?: string
  blocked?: string
}

type Decision = Parameters<typeof reviewTidy>[1]
const alternatives = [
  { action: "later", label: "Later", hint: "1 day" },
  { action: "dismiss", label: "Dismiss", hint: "Until work changes" },
  { action: "keep", label: "Keep open", hint: "Stop suggestions" },
] as const

type Result = Awaited<ReturnType<typeof reviewTidy>>
type Item = Pick<DonePreview, "eligible" | "reason" | "allocatedBytes">
type Preview = ReadonlyMap<string, DonePreview>
interface Props {
  rows: ReviewRow[]
  storage?: TidyStorage
  decide: typeof reviewTidy
  preview?: (threads: string[], after?: number) => Promise<Preview>
  onOpenChange?: (open: boolean) => void
}

export function TidyReview({ onOpenChange, ...props }: Props) {
  return (
    <AutomationReview kind="tidy" title="Tidy finished work" count={props.rows.length + Number(!!(props.storage?.choice || props.storage?.attention))} onOpenChange={onOpenChange}>
      <Review {...props} />
    </AutomationReview>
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

function Review({ rows, decide, preview, storage }: Props) {
  const [shown, setShown] = useState(rows)
  const [picked, setPicked] = useState(() => new Set(rows.filter(row => !row.blocked).map(row => row.id)))
  const anchor = useRef<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const [result, setResult] = useState<{ action: Decision; reply: Result; selected: ReviewRow[]; at: number }>()
  const [reading, setReading] = useState<{ rows: ReviewRow[]; data: Preview | null }>()
  const [revision, setRevision] = useState(0)
  const subjects = result?.selected ?? shown
  const hasLocal = subjects.some(row => !row.ownerElsewhere)
  const unresolved = rows.filter(row => result?.reply.unconfirmedIds.has(row.id))
  function reviewUnconfirmed() {
    setShown(unresolved)
    anchor.current = undefined
    setResult(undefined)
  }
  const data = reading?.rows === subjects ? reading.data : undefined
  useEffect(() => {
    if (!preview || !subjects.length || (result && result.action !== "approve")) return
    let active = true
    // Strict Mode immediately discards its first effect. Only the surviving review starts a file walk.
    queueMicrotask(() => {
      if (!active) return
      const threads = subjects.filter(row => !row.ownerElsewhere).map(row => row.thread)
      if (!threads.length) return
      void preview(threads, result?.at).then(
        value => { if (active) setReading({ rows: subjects, data: value }) },
        () => { if (active) setReading({ rows: subjects, data: null }) },
      )
    })
    return () => { active = false }
  }, [subjects, preview, result, revision])

  const { available, checked, unchecked, stale, blocked, added } = reviewSelection(shown, rows, picked)
  const disabled = busy || !checked.length || !!message
  const all = !unchecked.length

  async function submit(action: Decision, at: number) {
    if (disabled) return
    setBusy(true)
    try {
      const reply = await decide(checked, action, action === "approve" ? unchecked : [])
      const selected = checked.filter(row => !reply.unconfirmedIds.has(row.id))
      setResult({ action, reply, selected, at })
    } catch {
      setMessage("Couldn’t confirm the decision. Check the Threads before trying again.")
    } finally {
      setBusy(false)
    }
  }

  const refresh = <Action tone="tonal" disabled={data === undefined} onClick={() => {
    setReading(undefined)
    setRevision(value => value + 1)
  }}>Refresh</Action>
  // The last approval clears the live rows before its reply arrives. Keep the receipt in view.
  if (!shown.length && !result) return storage ? (
    <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pt-3">
      <TidyStorageList report={storage} />
    </div>
  ) : null
  return (
    <>
      {storage && !result ? (
        <details className="mx-5 mb-2 max-h-64 shrink-0 overflow-y-auto overscroll-contain text-label">
          <summary className="cursor-pointer pb-2 font-medium">Review local files</summary>
          <TidyStorageList report={storage} />
        </details>
      ) : null}
      {result ? (
        <Outcome {...result} failed={shown.filter(row => result.reply.unconfirmedIds.has(row.id))} review={unresolved.length ? reviewUnconfirmed : undefined} data={data} refresh={preview && hasLocal ? refresh : null} />
      ) : (
        <>
          <div className="flex items-center gap-2 px-5 pb-2">
            <div aria-live="polite" className="flex-1 text-label text-muted-foreground">
              <p>{checked.length} of {available.length} available selected</p>
              {blocked.size || stale.size ? <p>{[blocked.size && `${blocked.size} blocked`, stale.size && `${stale.size} outdated`].filter(Boolean).join(" · ")} · Left unchanged</p> : null}
            </div>
            <Action disabled={busy || !available.length} onClick={() => setPicked(toggleAvailable(available, picked, !all))}>{all ? "Clear selection" : "Select all available"}</Action>
          </div>
          <div className="relative flex min-h-24 flex-col border-y border-border">
            <div className="overflow-y-auto overscroll-contain px-2 pb-3" onKeyDown={walk}>
              {shown.map(row => {
                const selected = !stale.has(row.id) && !blocked.has(row.id) && picked.has(row.id)
                const detail = data?.get(row.thread)
                const reason = blocked.get(row.id) ?? (stale.has(row.id) ? "Changed since review · Skipped" : undefined)
                return (
                  <div key={row.id} className="flex items-start hover:bg-fill-hover">
                    <button type="button" role="checkbox" aria-label={row.title} aria-checked={selected} disabled={busy || !!reason}
                      className="flex size-10 shrink-0 items-center justify-center outline-offset-[-6px] disabled:opacity-40 pointer-coarse:size-11"
                      onClick={event => {
                        setPicked(toggleReview(available, picked, row.id, event.shiftKey ? anchor.current : undefined))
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
                          <span className="block truncate text-label text-muted-foreground group-open:whitespace-normal">{reason ?? row.reason}</span>
                        </span>
                        {row.ownerElsewhere || detail?.eligible === false || detail?.scratch?.eligible === false ? <ShieldIcon aria-label="Protected or unverified files" className="size-3.5 shrink-0 text-muted-foreground" /> : null}
                        <ChevronDownIcon className="size-3.5 shrink-0 text-faint group-open:rotate-180" />
                      </summary>
                      <div className="space-y-1 pt-1 text-label wrap-anywhere text-muted-foreground">
                        <p>{[row.project, row.device, `Last active ${whenAgo(row.activity)}`].filter(Boolean).join(" · ")}</p>
                        {detail || row.ownerElsewhere ? <p className="font-medium text-foreground">Files on this device</p> : null}
                        {row.ownerElsewhere ? <p>Worktrees and scratch files stay on this device. Only {row.device} can clean up its own files.</p> : null}
                        {detail ? <ItemPreview label="Worktree" item={detail} /> : null}
                        {detail?.scratch ? <ItemPreview label="Scratch" item={detail.scratch} /> : null}
                        {detail ? refresh : null}
                      </div>
                    </details>
                  </div>
                )
              })}
            </div>
            <span aria-hidden className="scroll-fade-bottom [--fade-from:var(--popover)]" />
          </div>
          <footer className="space-y-2 px-4 py-3 text-label text-muted-foreground">
            {message ? <p role="alert" className="text-attention">{message}</p> : null}
            {added || stale.size ? <div role="status">Suggestions changed. <Action disabled={busy} tone="tonal" onClick={() => setShown(rows)}>Review updates</Action></div> : null}
            {preview && hasLocal && !data ? <p role="status">{data === null ? <>Couldn’t check local files. {refresh}</> : "Checking local files…"}</p> : null}
            <p>Only the owner can remove verified worktrees and disposable scratch files. Other copies stay. Undo reopens Threads and can stop pending cleanup. It can’t restore files.</p>
            {unchecked.length ? <p>Marking Done dismisses {unchecked.length} unchecked suggestion{unchecked.length === 1 ? "" : "s"} until the work changes.</p> : null}
            <div className="grid grid-cols-3 gap-1 md:grid-cols-[1fr_1.3fr_1.1fr_auto] [&_button]:min-h-11">
              {alternatives.map(({ action, label, hint }) => (
                <Action key={action} tone="quiet" className="h-auto flex-col justify-start gap-0 px-1 py-1 whitespace-normal" disabled={disabled} onClick={() => void submit(action, Date.now())}>
                  {label}
                  <span className="text-label font-normal text-muted-foreground">{hint}</span>
                </Action>
              ))}
              <Action size="md" tone="solid" className="col-span-3 self-center md:col-span-1" disabled={disabled} onClick={() => void submit("approve", Date.now())}>
                <CheckIcon />{busy ? "Saving…" : `Mark ${checked.length} Done`}
              </Action>
            </div>
          </footer>
        </>
      )}
    </>
  )
}

function ItemPreview({ label, item }: { label: string; item: Item }) {
  return <p>{label} · {item.reason} {item.allocatedBytes != null ? `${formatBytes(item.allocatedBytes)} allocated.` : null}</p>
}

function CleanupResult({ detail, request }: { detail?: DonePreview; request?: string }) {
  const cleanup = detail?.cleanup
  if (!cleanup || cleanup.request !== request)
    return <p>Cleanup unconfirmed. Check the current Thread status on the owning device.</p>
  if (cleanup.state !== "claimed") {
    const label = { held: "On hold", deferred: "Deferred", uncertain: "Unconfirmed" }[cleanup.state]
    return <p>{label} · {cleanup.reason}</p>
  }
  return (
    <>
      <Receipt name="Worktree" receipt={cleanup.checkout} />
      {cleanup.scratch ? <Receipt name="Scratch" receipt={cleanup.scratch} /> : null}
    </>
  )
}

function Receipt({ name, receipt }: { name: string; receipt: DoneReceipt }) {
  const label = { kept: "Kept", retired: "Removed", uncertain: "Unconfirmed" }
  return (
    <>
      <p>{name} · {label[receipt.state]} · {receipt.reason}
        {name === "Worktree" && receipt.state === "kept" ? " Review the worktree in Maintenance. This request won’t run again." : null}
      </p>
      {receipt.allocatedBytes != null ? <p>Reviewed allocation · {formatBytes(receipt.allocatedBytes)}</p> : null}
      {receipt.freeBefore != null && receipt.freeAfter != null ? (
        <p>Volume free space · {formatBytes(receipt.freeBefore)} → {formatBytes(receipt.freeAfter)}</p>
      ) : null}
    </>
  )
}

function Outcome({ action, reply, selected, data, refresh, failed, review }: {
  failed: ReviewRow[]
  review?: () => void
  action: Decision
  reply: Result
  selected: ReviewRow[]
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
      <p ref={summaryRef} tabIndex={-1} role="status" className="text-ui text-foreground outline-none">{undo ?? `${confirmed} Thread${confirmed === 1 ? "" : "s"} ${summary}`}</p>
      {cleanup ? <p>{undo ? "Last cleanup check" : <>
        {refresh ? "Refresh checks results without repeating cleanup. " : null}
        Undo can stop pending cleanup, but it can’t restore files.
      </>}</p> : null}
      {cleanup ? selected.map(row => {
        const detail = data?.get(row.thread)
        return (
          <div key={row.id} className="wrap-anywhere">
            <p className="truncate font-medium text-foreground">{row.title} · {refresh || row.ownerElsewhere ? "This device" : row.device}</p>
            {row.ownerElsewhere ? (
              <p>Worktrees and scratch files stay here. Check cleanup on {row.device}.</p>
            ) : !refresh ? <p>Check cleanup on the owning device.</p>
              : data === undefined ? <p>Checking cleanup results…</p>
              : data ? <CleanupResult detail={detail} request={reply.requests?.get(row.thread)} /> : null}
          </div>
        )
      }) : null}
      {cleanup && data === null ? <p>Couldn’t read cleanup results. Check the owning device and refresh.</p> : null}
      {unconfirmed ? (
        <div className="space-y-1">
          <p className="text-attention">{unconfirmed} {unconfirmed === 1 ? "decision" : "decisions"} unconfirmed by the owner</p>
          {failed.map(row => <p key={row.id} className="wrap-anywhere">{row.title} · {row.device}</p>)}
          <p>Nothing will be sent again automatically.</p>
          {review ? <Action tone="tonal" onClick={review}>Review unconfirmed</Action> : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {reply.undo && !undo ? <Action tone="tonal" onClick={async () => {
          setUndo("Reopening…")
          try {
            const restored = await reply.undo?.()
            setUndo(`${restored} of ${confirmed} reopened. Undo can stop pending cleanup. It doesn’t restore removed files.`)
            summaryRef.current?.focus()
          } catch {
            setUndo("Couldn’t confirm which Threads reopened. Check their status in the rail.")
          }
        }}>Undo</Action> : null}
        {cleanup && !undo ? refresh : null}
        <Popover.Close asChild><Action tone="solid" className="ml-auto">Close</Action></Popover.Close>
      </div>
    </div>
  )
}
