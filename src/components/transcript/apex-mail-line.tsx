import { useState } from "react"
import { toast } from "sonner"
import { sentStateWords, sentTitle, type MailWords } from "@mako/host/contracts/apex-mail-words"
import type { ApexSent } from "@mako/host/contracts/children"
import { EventLine } from "@/components/transcript/event-line"
import { Prose } from "@/components/transcript/markdown"
import { useTranscriptSource } from "@/components/transcript/source-context"
import { acp } from "@/state/acp"
import { unaddress } from "@/state/apex-fins"
import { sendBack, useApexNamed, useBetweenRow } from "@/state/apexes"
import { formatTime } from "@/lib/format"
import { useMinute } from "@/state/thread-sessions"

/** One quiet action on a line between Apexes: the person's, in the line's own faint words. */
function LineAction({ label, onPress, ...data }: { label: string; onPress: () => void | Promise<void> } & Record<`data-${string}`, string>) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      disabled={busy}
      {...data}
      onClick={() => {
        setBusy(true)
        void Promise.resolve(onPress()).finally(() => setBusy(false))
      }}
      className="pressable h-6 px-1.5 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground disabled:opacity-50"
    >
      {label}
    </button>
  )
}

/**
 * A message from another Apex where its recipient's transcript reads it (design §33.3): a quiet divider naming who sent
 * it and what kind it is (and its task), then its words. A transcript event, not a box; the header the agent read
 * stays out of it. A handoff carries the person's two actions: Reply, which writes to this Apex, and "Send it back to
 * Mobile", their decision past the handback rule; once sent back, the line says so. One the person sent back here
 * says that instead.
 */
export function ApexMailLine({ words, timestamp, request }: { words: MailWords; timestamp?: number; request?: string }) {
  const source = useTranscriptSource()
  const row = useBetweenRow(source.liveId, request)
  const [sentAt, setSentAt] = useState<number>()
  const back = sentAt ?? row?.sentBack
  const conversation = source.liveId
  // Only the task's recipient sends it back, and only while its host still holds the message.
  const actions = words.kind === "handoff" && !words.back && row?.way === "in" && conversation && request
  const title = words.back ? `From ${words.from} · sent back by you` : `From ${words.from} · ${words.kind}`
  return (
    <div data-apex-mail={words.kind} data-apex-mail-back={words.back ? "" : undefined} className="flex flex-col gap-1">
      <EventLine variant="divider" words={{ title, ...(words.task && { detail: `task ${words.task}` }) }} {...(timestamp && { time: timestamp })} data-apex-mail-line />
      {words.body ? <Prose text={words.body} className="prompt-prose whitespace-normal px-1" /> : null}
      {back !== undefined ? (
        <p data-apex-sent-back className="px-1 text-label text-faint">You sent it back to {words.from} · {formatTime(back)}</p>
      ) : actions ? (
        <div data-apex-mail-actions className="flex items-center justify-end gap-1 px-1">
          <LineAction
            label="Reply"
            data-apex-reply=""
            onPress={() => {
              // The composer below is this Apex's own: what the person writes goes to it, not to one of its Fins.
              unaddress(conversation)
              window.dispatchEvent(new CustomEvent("mako:focus-composer"))
            }}
          />
          <LineAction
            label={`Send it back to ${words.from}`}
            data-apex-send-back=""
            onPress={async () => {
              const refused = await sendBack(conversation, request)
              if (refused) toast(refused)
              else setSentAt(Date.now())
            }}
          />
        </div>
      ) : null}
    </div>
  )
}

/**
 * A message an Apex sent another Apex, where its sender's transcript reads it (design §33.3): one quiet divider, "Handed
 * off to Backend" with its task and the time, then its first words, and where it stands as the host's Between Apexes row
 * says (held while the other's device is off, delivered, answered), with Open Backend while that Apex's Thread is on
 * this device. Nothing here is parsed from the agent's prose.
 */
export function ApexSentLine({ sent, request, timestamp }: { sent: ApexSent; request?: string; timestamp?: number }) {
  const source = useTranscriptSource()
  const row = useBetweenRow(source.liveId, request)
  const now = useMinute()
  const named = useApexNamed(sent.to)
  const name = row?.peer ?? named ?? sent.to
  const first = sent.text?.split("\n", 1)[0]
  const said = first && `“${clipped(first, 120)}”`
  // When the host kept it, else when the call returned.
  const at = row?.at ?? timestamp
  const state = row ? (row.sentBack !== undefined ? `You sent it back here · ${formatTime(row.sentBack)}` : sentStateWords(row, now)) : undefined
  const open = row?.conversation
  return (
    <div data-apex-sent={sent.kind} className="flex flex-col gap-0.5">
      <EventLine variant="divider" words={{ title: sentTitle(sent.kind, name), ...(sent.task && { detail: `task ${sent.task}` }) }} {...(at && { time: at })} data-apex-sent-line />
      {said ? <p data-apex-sent-said className="min-w-0 truncate px-1 text-label text-faint">{said}</p> : null}
      {state || open ? (
        <div className="flex min-w-0 items-center gap-2 px-1 text-label text-faint">
          {state ? <span data-apex-sent-state={row?.state} className="min-w-0 truncate">{state}</span> : null}
          {open ? (
            <span className="ml-auto shrink-0">
              <LineAction label={`Open ${name}`} data-apex-open="" onPress={() => void acp.open(open)} />
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** Words cut at the last whole word within `max` characters, with an ellipsis when they were cut. */
function clipped(words: string, max: number): string {
  if (words.length <= max) return words
  const cut = words.slice(0, max)
  return `${cut.slice(0, cut.lastIndexOf(" ") > max / 2 ? cut.lastIndexOf(" ") : max).trimEnd()}…`
}
