import type { LiveRequest } from "@/lib/types"
import { canFoldDelivery, finNote } from "@/lib/peer-messages"
import { CompactPresentationContext } from "./compact-presentation"
import { PhoneFinFold } from "./phone-fin-fold"
import { memo, use } from "react"
import { isBrief, YOUR_LEAD, YOUR_FINS, type AgentWords } from "@mako/host/contracts/children"
import { FIN_WORD, STARTED_IT } from "@mako/host/contracts/agents"
import { AgentAvatar } from "@/components/transcript/message-avatar"
import { FinReports } from "@/components/transcript/fin-report"
import { Prose } from "@/components/transcript/markdown"
import { useTranscriptSource } from "@/components/transcript/source-context"
import { formatTime } from "@/lib/format"
import { useApexHarness, useApexTitle, useThreadChildren } from "@/state/apex-fins"
import { useAcpConversation } from "@/state/acp-state"

/**
 * Words another Thread wrote into this one, where a prompt would stand: a
 * Fin's brief from the Thread that started it, or that Thread's later word,
 * the person's own message it passed on, and the reports a Thread hears from
 * its Fins, which draw as their Fins' own messages (`FinReports`) when the
 * wake carries them as data. Read from their header, so live and saved draw
 * the same card.
 */
export const AgentWordsCard = memo(function AgentWordsCard({ id, words, raw, timestamp, request, within }: { id?: string; request?: LiveRequest; within?: boolean; words: AgentWords; raw: string; timestamp?: number }) {
  const phone = use(CompactPresentationContext)?.navigator === false
  const source = useTranscriptSource()
  const apexTitle = useApexTitle(source.liveId, source.threadPath)
  const apexHarness = useApexHarness(source.liveId, source.threadPath)
  const { from, body, passedOn } = words
  const fin = useFinHarness(source.liveId, from === YOUR_LEAD || from === YOUR_FINS ? undefined : from)
  const harness = from === YOUR_LEAD ? apexHarness : fin
  const name = from === YOUR_LEAD ? (apexTitle ?? STARTED_IT) : from === YOUR_FINS ? `its ${FIN_WORD}s` : from
  const kind = passedOn ? "Passed on" : from === YOUR_FINS ? "Reports" : isBrief(raw) ? "Brief" : "Message"
  // A wake's reports are the Fins' own messages; the words around them are their lead's to read, not the person's.
  const fold = phone && !within && canFoldDelivery(request)
  if (words.reports?.length) return <FinReports id={id} reports={words.reports} timestamp={timestamp} within={phone && !fold} />
  const card = (
    <div data-agent-words={kind} className="bg-shell/55 px-4 py-3">
      <div className="flex items-center gap-2 text-label text-faint">
        <AgentAvatar harness={harness} kind={from === YOUR_LEAD ? "thread" : "fin"} label={name} className="bg-surface" />
        <span className="font-medium text-muted-foreground">{passedOn ? `Your message, passed on by ${name}` : `From ${name}`}</span>
        {passedOn ? null : <span>· {kind}</span>}
        {timestamp ? (
          <time dateTime={new Date(timestamp).toISOString()} className="tabular ml-auto">
            {formatTime(timestamp)}
          </time>
        ) : null}
      </div>
      <Prose text={body} className="mt-1.5 prompt-prose whitespace-normal" />
      {passedOn?.added ? (
        <div data-passed-on-added className="mt-3">
          <p className="text-label text-faint">{name} added</p>
          <Prose text={passedOn.added} className="mt-1 prompt-prose whitespace-normal text-muted-foreground" />
        </div>
      ) : null}
    </div>
  )
  if (!id || !fold || !finNote(words, raw)) return card
  const sender = name.split(",")[0]!.replace(/^fin:/, "")
  return <PhoneFinFold id={id} title={from === YOUR_FINS ? "Fin updates" : "Message from " + sender}>{card}</PhoneFinFold>
})

/** The harness of the Fin of this Thread named `name`, for its avatar on what it wrote. */
function useFinHarness(liveId: string | undefined, name: string | undefined): string | undefined {
  const thread = useAcpConversation(liveId, (conversation) => conversation?.threadId)
  const children = useThreadChildren(name ? thread : undefined)
  return name ? children.find((agent) => agent.title === name || agent.child?.name === name)?.provider : undefined
}
