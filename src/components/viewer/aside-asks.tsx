import { memo, useState } from "react"
import { ChevronRightIcon } from "lucide-react"
import type { NativeAgent, SetAsideAsk } from "@mako/host/contracts/native-agents"
import { FinAnswerButtons } from "@/components/viewer/fin-answer-buttons"
import { cn } from "@/lib/utils"
import { answerFin, type FinAnswer } from "@/state/fin-asks"

/**
 * A Fin's questions it went on from without an answer (`SetAsideAsk`), under its row: one quiet line each, "Asked: … ·
 * went on without an answer", out of Needs you and every count. Pressed, it opens onto the question's answers; one
 * given here still reaches the Fin, as a message, and the line goes once the roster says it was answered.
 */
export const AsideAsks = memo(function AsideAsks({ agent, apex, apexTitle }: { agent: NativeAgent; apex?: string; apexTitle: string }) {
  const asides = agent.child?.asides
  if (!asides?.length) return null
  return (
    <div data-aside-asks={asides.length} className="flex flex-col pl-7">
      {asides.map((aside) => (
        <AsideLine key={aside.ask.id} agent={agent} aside={aside} apex={apex} apexTitle={apexTitle} />
      ))}
    </div>
  )
})

function AsideLine({ agent, aside, apex, apexTitle }: { agent: NativeAgent; aside: SetAsideAsk; apex?: string; apexTitle: string }) {
  const [open, setOpen] = useState(false)
  const [sent, setSent] = useState<FinAnswer | undefined>(undefined)
  const send = (answer: FinAnswer) => {
    if (sent || !apex || !agent.child) return
    setSent(answer)
    void answerFin(apex, { fin: agent.child.thread, title: agent.title, harness: agent.provider, question: aside.question, ask: aside.ask }, answer).then((answered) => {
      if (!answered) setSent(undefined)
    })
  }
  return (
    <div data-aside-ask={aside.ask.id} className="flex flex-col">
      <button
        type="button"
        disabled={!apex}
        aria-expanded={open && !!apex}
        onClick={() => setOpen((value) => !value)}
        title={aside.question}
        className="pressable flex h-6 min-w-0 items-center gap-1.5 px-1.5 text-left text-label text-faint hover:bg-fill-hover hover:text-muted-foreground"
      >
        <ChevronRightIcon aria-hidden className={cn("size-3 shrink-0 transition-transform duration-150 ease-[var(--ease-out)]", open && "rotate-90")} />
        <span className="shrink-0">Asked:</span>
        <span className="min-w-0 truncate">{aside.question}</span>
        <span aria-hidden className="shrink-0">·</span>
        <span className="shrink-0">{aside.words}</span>
      </button>
      {open && apex ? (
        <div data-aside-answer className="flex flex-col gap-1.5 px-1.5 pt-1 pb-2">
          <p className="text-label text-muted-foreground">An answer here reaches {agent.title} as a message.</p>
          <FinAnswerButtons agent={agent} ask={aside.ask} apexTitle={apexTitle} sent={sent} send={send} />
        </div>
      ) : null}
    </div>
  )
}
