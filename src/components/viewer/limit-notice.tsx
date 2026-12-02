import { useEffect, useRef, useState } from "react"
import { continueNext, nextPlace, type PersonAsk } from "@/state/fin-asks"
import { resetWords, spentUntil } from "@mako/host/contracts/account-usage"
import { useAccounts } from "@/state/accounts"
import { harnessLabel } from "@/lib/harness-label"
import { cn } from "@/lib/utils"

/**
 * A tree's one notice while work waits for its plan's reset: when that is, that it goes on by itself then, and the
 * next place a press takes it to now. The press is the person's whole answer; nothing else is asked, and nothing here
 * needs acknowledging. What moved is the transcript's line, never this.
 */
export function LimitNoticeRow({ apex, ask, compact }: { apex: string; ask: PersonAsk; compact: boolean }) {
  const [found, setFound] = useState<{ held: string; next: Awaited<ReturnType<typeof nextPlace>> }>()
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  // When the card came, for its reset's words: today's reset says its time alone, a later one its day too.
  const [shown] = useState(() => Date.now())
  const request = useRef<string | undefined>(undefined)
  const accounts = useAccounts(state => JSON.stringify(state.accounts))
  const room = useAccounts(state => Object.entries(state.usage).map(([name, usage]) => {
    const full = spentUntil(usage, Date.now())
    return `${name}:${usage.status}:${full ? "full" : "room"}`
  }).sort().join("|"))
  const waiting = ask.limit?.waiting
  const active = waiting !== undefined
  const notice = ask.ask.id
  // The held work the place is for, and a press of it: a place found for other work, or before a press, is never shown.
  const held = `${notice}:${waiting?.version ?? ""}:${waiting?.count}:${waiting?.at}:${waiting?.resets}:${refresh}`
  const key = `${held}:${accounts}:${room}`
  // Asked again as accounts and their room change, the place found for this work stays while the answer comes: the
  // accounts' readings land one by one as the desk opens, and the button went and came back with each.
  const next = found?.held === held ? found.next : undefined
  useEffect(() => {
    if (!active) return
    let current = true
    void nextPlace(apex, notice).then(value => { if (current) setFound({ held, next: value }) })
    return () => { current = false }
  }, [apex, notice, active, key, held])
  if (!waiting) return null
  const go = async () => {
    if (busy || !next?.choice) return
    setBusy(true)
    request.current ??= crypto.randomUUID()
    if (await continueNext(apex, next.choice, request.current)) request.current = undefined
    setRefresh(value => value + 1)
    setBusy(false)
  }
  // Its day too when that isn't today: a weekly limit's reset is days off.
  const time = resetWords(waiting.at, shown)
  const one = waiting.count === 1
  return (
    <div data-limit-notice={ask.ask.id} aria-busy={busy || undefined}
      className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 bg-raised px-3 py-2">
      <p className="min-w-0 flex-1 text-ui text-foreground/90">
        {`${one ? "1 Fin waits" : `${waiting.count} Fins wait`} for ${harnessLabel(ask.harness)}. `}
        <span data-limit-auto={waiting.at} className="block text-label text-muted-foreground">
          {waiting.resets ? `${one ? "It goes" : "They go"} on by ${one ? "itself" : "themselves"} at ${time}.` : `Next try at ${time}, by itself.`}
        </span>
      </p>
      {next?.choice ? <button type="button" data-limit-use={next.harness}
        disabled={busy} onClick={() => { void go() }}
        className={cn("pressable flex shrink-0 items-center px-2.5 text-label text-foreground bg-fill-hover hover:bg-fill-selected disabled:opacity-50", compact ? "h-9" : "h-7")}>
        {`Continue on ${next.label}`}
      </button> : null}
    </div>
  )
}
