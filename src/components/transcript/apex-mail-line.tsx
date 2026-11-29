import type { MailWords } from "@mako/host/contracts/apex-mail-words"
import { EventLine } from "@/components/transcript/event-line"
import { Prose } from "@/components/transcript/markdown"

/**
 * A message from another Apex where its recipient's transcript reads it: a quiet divider naming who sent it and what
 * kind it is (and its task), then its words. A transcript event, not a box; the header the agent read stays out of it.
 */
export function ApexMailLine({ words, timestamp }: { words: MailWords; timestamp?: number }) {
  return (
    <div data-apex-mail={words.kind} className="flex flex-col gap-1">
      <EventLine variant="divider" words={{ title: `From ${words.from} · ${words.kind}`, ...(words.task && { detail: `task ${words.task}` }) }} {...(timestamp && { time: timestamp })} data-apex-mail-line />
      {words.body ? <Prose text={words.body} className="prompt-prose whitespace-normal px-1" /> : null}
    </div>
  )
}
