import { useEffect, useRef, useState } from "react"
import type { LimitPlace, LimitPlaces } from "@mako/host/contracts/agents"
import { resetWords, spentUntil } from "@mako/host/contracts/account-usage"
import type { PersonAsk } from "@/state/fin-asks"
import { continueNext, limitPlaces, waitUntil } from "@/state/limit-moves"
import type { LimitWaitUntil } from "@mako/host/contracts/agents"
import { ChevronDownIcon } from "lucide-react"
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu"
import { askWaitAt, tomorrowMorning } from "@/state/wait-at"
import { limitTime } from "@/lib/account-health"
import { useAccounts } from "@/state/accounts"
import { harnessLabel } from "@/lib/harness-label"
import { cn } from "@/lib/utils"
import { useResetOffer } from "@/state/reset-offer"

/**
 * A tree's one notice while its Fins wait for a plan's reset (`docs/multiple-accounts.md`): what ran out and until
 * when, that they go on by themselves then, and the click that moves them now. "Switch all to work" takes every waiting
 * Fin; each Fin's row takes only it, or leaves it to wait. Mako moves none of them by itself.
 */
export function LimitNoticeRow({ apex, ask, compact }: { apex: string; ask: PersonAsk; compact: boolean }) {
  const [found, setFound] = useState<{ held: string; places: LimitPlaces | undefined }>()
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState<string>()
  // Fins the person left to wait here: their rows fold away, and Switch all leaves them be.
  const [waiting, setWaiting] = useState<ReadonlySet<string>>(new Set())
  // When the card came, for its reset's words: today's reset says its time alone, a later one its day too.
  const [shown] = useState(() => Date.now())
  const requests = useRef(new Map<string, string>())
  const accounts = useAccounts(state => JSON.stringify(state.accounts))
  const room = useAccounts(state => Object.entries(state.usage).map(([name, usage]) => {
    const full = spentUntil(usage, Date.now())
    return `${name}:${usage.status}:${full ? "full" : "room"}`
  }).sort().join("|"))
  const held = ask.limit?.waiting
  const notice = ask.ask.id
  // The account's own reset gives every waiting Fin its room back where it is: they go on as the host hears it.
  const account = useAccounts(state => state.accounts.find(entry => entry.harness === ask.harness && entry.active)?.name)
  const reset = useResetOffer(held ? ask.harness : undefined, account, harnessLabel(ask.harness))
  // The held work the places are for: places found for other work, or before a press, are never shown.
  const heldKey = `${notice}:${held?.version ?? ""}:${held?.count}:${held?.at}:${held?.resets}:${refresh}`
  const key = `${heldKey}:${accounts}:${room}`
  // Asked again as accounts and their room change, the places found for this work stay while the answer comes: the
  // accounts' readings land one by one as the desk opens, and the buttons went and came back with each.
  const places = found?.held === heldKey ? found.places : undefined
  const active = held !== undefined
  useEffect(() => {
    if (!active) return
    let current = true
    void limitPlaces(apex, notice).then(value => { if (current) setFound({ held: heldKey, places: value }) })
    return () => { current = false }
  }, [apex, notice, active, key, heldKey])
  if (!held) return null
  const other = places?.places.find(place => place.why === "account")
  const first = other ?? places?.places[0]
  const fins = (places?.waits ?? []).filter(wait => !waiting.has(wait.thread))
  const go = async (place: LimitPlace, waits: NonNullable<LimitPlaces["waits"]>, as: string) => {
    if (busy || !waits.length) return
    setBusy(as)
    // One request per press, kept across a retry, so a lost answer moves nothing twice.
    const request = requests.current.get(as) ?? crypto.randomUUID()
    requests.current.set(as, request)
    if (await continueNext(apex, { notice, place: place.place, waits: waits.map(({ thread, request: wait }) => ({ thread, request: wait })) }, request)) requests.current.delete(as)
    setRefresh(value => value + 1)
    setBusy(undefined)
  }
  // The person's Wait: one Fin or all, at the reset or not before their own time; a Fin left to wait folds away.
  const wait = async (until: LimitWaitUntil, waits: NonNullable<LimitPlaces["waits"]>, as: string) => {
    if (busy || !waits.length) return
    setBusy(as)
    if (await waitUntil(apex, until, { notice, waits: waits.map(({ thread, request }) => ({ thread, request })) }) && waits.length === 1)
      setWaiting(current => new Set(current).add(waits[0]!.thread))
    setRefresh(value => value + 1)
    setBusy(undefined)
  }
  // Its day too when that isn't today: a weekly limit's reset is days off.
  const time = resetWords(held.at, shown)
  // One list for the count and the rows: the host's waits it listed, as the rows draw them, else its count before
  // they're read (the two come from the same host read, `noticeWaits`, at different moments).
  const count = places?.waits ? fins.length : held.count
  const one = count === 1
  const who = places?.from ?? harnessLabel(ask.harness)
  const button = cn("pressable flex shrink-0 items-center px-2.5 text-label disabled:opacity-50", compact ? "h-9" : "h-7")
  return (
    <div data-limit-notice={ask.ask.id} aria-busy={busy !== undefined || undefined} className="mb-1.5 bg-raised">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
        <p className="min-w-0 flex-1 text-ui text-foreground/90">
          {held.resets ? `${who} is out until ${time} · ` : `${who} is out · `}
          <span data-limit-count={count}>{one ? "1 Fin waits" : `${count} Fins wait`}</span>
          <span data-limit-auto={held.at} className="block text-label text-muted-foreground">
            {held.resets ? `${one ? "It goes" : "They go"} on by ${one ? "itself" : "themselves"} at the reset.` : `Next try at ${time}, by itself.`}
          </span>
        </p>
        {reset ? (
          <button type="button" data-limit-reset={reset.option.kind} disabled={busy !== undefined || reset.busy} onClick={reset.use}
            title={`${reset.option.label}: ${reset.option.description ?? "refills this account's limits"}`}
            className={cn(button, first ? "text-muted-foreground hover:bg-fill-hover hover:text-foreground" : "bg-fill-hover text-foreground hover:bg-fill-selected")}>
            Use a reset
          </button>
        ) : null}
        {fins.length ? <WaitMenu label={fins.length > 1 ? "Wait, all" : "Wait"} reset={held.resets ? held.at : undefined} disabled={busy !== undefined} compact={compact} onWait={(until) => void wait(until, fins, "wait-all")} /> : null}
        {first ? (
          <button type="button" data-limit-use={first.harness} data-limit-switch-all={fins.length > 1 || undefined}
            disabled={busy !== undefined || !fins.length} onClick={() => void go(first, fins, "all")}
            className={cn(button, "bg-fill-hover text-foreground hover:bg-fill-selected")}>
            {fins.length > 1 ? `Switch all to ${first.label}` : `Continue on ${first.label}`}
          </button>
        ) : null}
      </div>
      {first && fins.length > 1 ? (
        <ul data-limit-fins className="pb-1">
          {fins.map(fin => (
            <li key={fin.thread} data-limit-fin={fin.thread} className="flex items-center gap-2 px-3 py-0.5">
              <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">{fin.name}</span>
              <button type="button" disabled={busy !== undefined} onClick={() => void go(first, [fin], fin.thread)}
                className={cn(button, "h-6 text-muted-foreground hover:bg-fill-hover hover:text-foreground")}>
                {`Continue on ${first.label}`}
              </button>
              <WaitMenu label="Wait" reset={held.resets ? held.at : undefined} disabled={busy !== undefined} compact={false} onWait={(until) => void wait(until, [fin], fin.thread)} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

/**
 * A tree notice's Wait ▾: at the reset (as it is), in an hour, tomorrow morning, or a time of the person's own; never
 * before the reset, which the host holds to as well (`retimed`).
 */
function WaitMenu({ label, reset, disabled, compact, onWait }: { label: string; reset?: number; disabled: boolean; compact: boolean; onWait(until: LimitWaitUntil): void }) {
  const [now] = useState(() => Date.now())
  const hour = now + 60 * 60_000
  const morning = tomorrowMorning(now)
  return (
    <Menu modal={false}>
      <MenuTrigger asChild>
        <button type="button" disabled={disabled} data-limit-wait={label}
          className={cn("pressable flex shrink-0 items-center gap-1 px-2 text-label text-faint hover:bg-fill-hover hover:text-foreground data-[state=open]:bg-fill-hover disabled:opacity-50", compact ? "h-9" : "h-6")}>
          {label}
          <ChevronDownIcon aria-hidden className="size-3 opacity-60" />
        </button>
      </MenuTrigger>
      <MenuContent align="end" className="min-w-52">
        <MenuItem data-limit-wait-choice="reset" onSelect={() => onWait({ kind: "reset" })}>
          <span className="flex-1">Until the reset</span>
          {reset !== undefined ? <span className="text-label text-faint">{limitTime(reset, now)}</span> : null}
        </MenuItem>
        {reset === undefined || hour > reset ? (
          <MenuItem data-limit-wait-choice="hour" onSelect={() => onWait({ kind: "at", at: hour })}>
            <span className="flex-1">In 1 hour</span>
            <span className="text-label text-faint">{limitTime(hour, now)}</span>
          </MenuItem>
        ) : null}
        {reset === undefined || morning > reset ? (
          <MenuItem data-limit-wait-choice="morning" onSelect={() => onWait({ kind: "at", at: morning })}>
            <span className="flex-1">Tomorrow morning</span>
            <span className="text-label text-faint">{limitTime(morning, now)}</span>
          </MenuItem>
        ) : null}
        <MenuItem data-limit-wait-choice="custom" onSelect={() => void askWaitAt({ title: "These Fins wait for the reset", ...(reset !== undefined && { earliest: reset }), initial: Math.max(reset ?? now, hour) }).then((at) => { if (at !== null) onWait({ kind: "at", at }) })}>
          <span className="flex-1">At a time…</span>
        </MenuItem>
      </MenuContent>
    </Menu>
  )
}
