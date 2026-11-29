import { useState } from "react"
import { toast } from "sonner"
import type { TaskHeader } from "@mako/host/contracts/automation-task-words"
import { ROUTED_TO_THREAD, ownerNow, type RoutingRecord } from "@mako/host/contracts/routing"
import { EventLine } from "@/components/transcript/event-line"
import { Prose } from "@/components/transcript/markdown"
import { useApexList } from "@/state/apexes"
import { moveRouted, useRoutedRecord } from "@/state/routing"

/** Where the person sent the task since, when that isn't here: "You sent it to Backend". */
function movedWords(record: RoutingRecord, here: string | undefined): string | undefined {
  const owner = ownerNow(record)
  if (!owner || owner.by !== "person" || record.conversation === here) return undefined
  return owner.to === ROUTED_TO_THREAD ? "You moved it to a Thread of its own" : `You sent it to ${owner.name ?? "another Apex"}`
}

/** One quiet action on a routed line: what the person can do with a task that isn't where it belongs. */
function MoveAction({ label, onMove, ...data }: { label: string; onMove: () => Promise<string | undefined> } & Record<`data-${string}`, string>) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      disabled={busy}
      {...data}
      onClick={() => {
        setBusy(true)
        void onMove().then((refused) => {
          setBusy(false)
          if (refused) toast(refused)
        })
      }}
      className="pressable h-6 px-1.5 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground disabled:opacity-50"
    >
      {label}
    </button>
  )
}

/**
 * A run of an automation where the Apex it went to reads it (design §33.3): one divider naming the automation and its
 * task, "why here" when the router placed it, then its words. Its actions are the person's: "Send to Backend instead"
 * when the router named a second Apex, and "Move to a Thread" for a task that's no Apex's. Once moved, the line says
 * where it went. The header the agent read stays out of it.
 */
export function AutomationTaskLine({ words, timestamp, conversation, request }: { words: TaskHeader & { body: string }; timestamp?: number; conversation?: string; request?: string }) {
  const record = useRoutedRecord(conversation, request, timestamp)
  const apexes = useApexList()
  const moved = record ? movedWords(record, conversation) : undefined
  const owner = record ? ownerNow(record) : undefined
  const here = record && owner && !moved ? record : undefined
  const also = here ? (here.also ?? []).flatMap((thread) => apexes.find((apex) => apex.thread === thread && thread !== owner?.to) ?? []) : []
  const why = words.moved ? "you sent it here" : words.via === "named" ? undefined : words.why
  return (
    <div data-automation-task={words.via} className="flex flex-col gap-1">
      <EventLine variant="divider" words={{ title: `From automation ${words.automation}`, detail: `task ${words.task}` }} {...(timestamp && { time: timestamp })} data-automation-task-line />
      {why || moved || here ? (
        <div data-why-here className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-1 text-label text-faint">
          {moved ? <span>{moved}</span> : why ? <span className="min-w-0">why here: {why}</span> : null}
          {here ? (
            <span className="ml-auto flex items-center gap-1">
              {also.map((apex) => (
                <MoveAction key={apex.thread} label={`Send to ${apex.name} instead`} data-route-send={apex.name} onMove={() => moveRouted(here, { to: apex.thread })} />
              ))}
              <MoveAction label="Move to a Thread" data-route-own="" onMove={() => moveRouted(here, { to: ROUTED_TO_THREAD })} />
            </span>
          ) : null}
        </div>
      ) : null}
      {words.body ? <Prose text={words.body} className="prompt-prose whitespace-normal px-1" /> : null}
    </div>
  )
}

/**
 * Above a message the router placed: in the Apex's Thread, "Sent to Mobile · why: TestFlight crash", with Move to a
 * Thread for the person's own message (which opens its words as a new Thread's draft); in a Thread of its own the
 * router was unsure of, "Could be Mobile's or Backend's", with Send to each. Nothing for a message no router touched.
 */
export function RoutedHereLine({ record, conversation, text, onOwnThread }: { record: RoutingRecord; conversation?: string; text?: string; onOwnThread?: (text: string) => void }) {
  const apexes = useApexList()
  const moved = movedWords(record, conversation)
  const owner = ownerNow(record)
  if (moved) return <p data-routed-here="moved" className="px-1 text-label text-faint">{moved}</p>
  if (owner?.to === ROUTED_TO_THREAD) {
    const could = (record.also ?? []).flatMap((thread) => apexes.find((apex) => apex.thread === thread) ?? [])
    if (record.level !== "unsure" || !could.length) return null
    return (
      <div data-routed-here="unsure" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-1 text-label text-faint">
        <span>Could be {could.map((apex) => `${apex.name}'s`).join(" or ")}</span>
        <span className="ml-auto flex items-center gap-1">
          {could.map((apex) => (
            <MoveAction key={apex.thread} label={`Send to ${apex.name}`} data-route-send={apex.name} onMove={() => moveRouted(record, { to: apex.thread })} />
          ))}
        </span>
      </div>
    )
  }
  const name = owner?.name ?? apexes.find((apex) => apex.thread === owner?.to)?.name
  if (!name) return null
  return (
    <div data-routed-here="sent" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-1 text-label text-faint">
      <span className="min-w-0 truncate">Sent to {name} · why: {record.why}</span>
      {record.source === "composer" && text && onOwnThread ? (
        <span className="ml-auto flex items-center gap-1">
          <MoveAction
            label="Move to a Thread"
            data-route-own=""
            onMove={async () => {
              const refused = await moveRouted(record, { to: ROUTED_TO_THREAD })
              if (!refused) onOwnThread(text)
              return refused
            }}
          />
        </span>
      ) : null}
    </div>
  )
}
