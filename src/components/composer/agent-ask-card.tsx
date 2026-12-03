import { use, useState } from "react"
import { AskBringBack } from "@/components/composer/ask-bring-back"
import { AskCard, AskChoice } from "@/components/composer/ask-stepper"
import { VariablesAskSlot } from "@/components/composer/variables-ask-slot"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { runChoice, wantLine } from "@/lib/ask-card"
import { useHarnessLabels } from "@/lib/harness-label"
import { activeLiveAcp, useAcp } from "@/state/acp"
import { agentAskCard, answerAgentAsk, type ProposalWant } from "@/state/agent-asks"
import { openAutomations, showAutomation } from "@/state/automations-view"
import type { AgentAsk, VariablesProvide } from "@mako/host/contracts/agent-asks"

/** An agent's automation proposal, opened where its change is shown and decided: its page, or the list for a new one. */
function reviewProposal({ cwd, target, change }: ProposalWant): void {
  if (change === "create" || !cwd) openAutomations({ kind: "list" })
  else showAutomation(cwd, target)
}

const NO_ASKS: readonly AgentAsk[] = []

/**
 * What the agent on screen asked below full access through Mako's tools, read from its conversation, so every window
 * and device shows the one ask: the card every ask over the composer is (`AskCard`), its answers in the ask's own words
 * (`agentAskCard`), one ask at a time when it asked several.
 */
export function AgentAsks() {
  const labels = useHarnessLabels()
  const pressBack = use(AskBringBack)
  const key = useAcp((state) => activeLiveAcp(state)?.key)
  const harness = useAcp((state) => activeLiveAcp(state)?.harness)
  const asks = useAcp((state) => activeLiveAcp(state)?.control?.asks ?? NO_ASKS)
  const [at, setAt] = useState(0)
  if (!key || !harness || !asks.length) return null
  const index = Math.min(at, asks.length - 1)
  const ask = asks[index]!
  const card = agentAskCard(key, ask, labels[harness] ?? harness, pressBack, reviewProposal)
  return (
    <AskCard
      askKey={`agent-ask:${key}:${asks.map((each) => each.id).join(",")}`}
      at={index}
      steps={asks.length}
      onStep={setAt}
      summary={asks.length === 1 ? wantLine(card) : `${asks.length} asks wait for your answer`}
      data-agent-ask={ask.want.kind}
      head={
        <>
          <span aria-hidden className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-3.5">
            <HarnessIcon harness={harness} />
          </span>
          <span className="min-w-0 truncate">{wantLine(card)}</span>
        </>
      }
    >
      {ask.want.kind === "variables" ? (
        <VariablesBody key={ask.id} card={card} provide={ask.want} answer={(allow) => answerAgentAsk(key, ask, allow)} />
      ) : (
        <AgentAskBody key={ask.id} card={card} />
      )}
    </AskCard>
  )
}

/** Values the agent asked for: why, then a secure field each, as every surface takes them (`VariablesAsk`). */
function VariablesBody({ card, provide, answer }: { card: ReturnType<typeof agentAskCard>; provide: VariablesProvide; answer: (allow: boolean) => Promise<boolean> }) {
  return (
    <div className="flex flex-col gap-1.5">
      {[card.description, card.detail].filter(Boolean).map((words) => (
        <p key={words} className="max-w-prose text-label text-muted-foreground">{words}</p>
      ))}
      <VariablesAskSlot provide={provide} allow="Provide" keep="Not now" onAnswer={answer} />
    </div>
  )
}

function AgentAskBody({ card }: { card: ReturnType<typeof agentAskCard> }) {
  const [busy, setBusy] = useState(false)
  const said = [card.description, card.detail].filter(Boolean)
  return (
    <div aria-busy={busy || undefined} className="flex flex-col gap-1.5">
      {said.map((words) => (
        <p key={words} className="max-w-prose text-label text-muted-foreground">{words}</p>
      ))}
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {card.note ? <span className="text-label text-muted-foreground">{card.note}</span> : null}
        {card.choices.map((choice, index) => (
          <AskChoice
            key={choice.answer}
            n={index + 1}
            tone={choice.primary ? "primary" : "quiet"}
            data-agent-answer={choice.answer}
            disabled={busy}
            onClick={() => void runChoice(choice, setBusy)}
          >
            {choice.label}
          </AskChoice>
        ))}
      </div>
    </div>
  )
}
