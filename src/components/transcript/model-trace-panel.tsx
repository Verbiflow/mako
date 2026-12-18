import { Suspense, use, useMemo, useState, type KeyboardEvent } from "react"
import { XIcon } from "lucide-react"
import type { ModelTrace, ModelTraceAnswer, TraceAuthor, TraceLayer } from "@mako/host/contracts/model-trace"
import { formatBytes, formatTime } from "@/lib/format"
import { homeRelative } from "@/lib/skill-matrix"
import type { ChatMessage } from "@/lib/types"
import { cn } from "@/lib/utils"
import { readModelTrace, type TraceSource } from "@/state/model-trace"

/** Past this many characters a text shows its head and offers the rest, so a long system prompt opens at once. */
const SHOWN_CHARS = 6_000

const ORDER = ["layers", "delivered", "compactions", "truncations", "responses", "unknowable"] as const
type Section = (typeof ORDER)[number]
const SECTIONS = {
  layers: "Instructions",
  delivered: "Delivered",
  compactions: "Compactions",
  truncations: "Cut",
  responses: "Responses",
  unknowable: "Not shown",
} as const satisfies Record<Section, string>

const AUTHOR_WORDS = { harness: "Harness", mako: "Mako", person: "Person", tools: "Tools" } as const satisfies Record<TraceAuthor, string>
const SLOT_WORDS = { system: "system prompt", developer: "developer context", message: "a message", tools: "tool list" } as const satisfies Record<TraceLayer["slot"], string>
const DELIVERED_WORDS = { prompt: "Prompt", steer: "Steer", queued: "Queued" } as const

/**
 * What the model saw in one turn, read once when it opens, in the page under the turn that asked: a list of its parts
 * on the left, moved through with the arrow keys, and the chosen part on the right. Escape or ✕ closes it and gives
 * focus back to its button. A harness that can't show it says why and what it can't show.
 */
export function ModelTracePanel({ id, source, prompt, onClose }: { id: string; source: TraceSource; prompt: ChatMessage; onClose: () => void }) {
  const reading = useMemo(() => readModelTrace(source, prompt), [source, prompt])
  return (
    <section
      id={id}
      aria-label="What the model saw"
      data-model-trace-panel=""
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
      className="mt-2 flex flex-col overflow-hidden bg-shell/40 text-foreground"
    >
      <Suspense fallback={<Header onClose={onClose} />}>
        <TraceBody reading={reading} onClose={onClose} />
      </Suspense>
    </section>
  )
}

function Header({ file, onClose }: { file?: string; onClose: () => void }) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-3 pr-1.5 pl-3">
      <h3 className="shrink-0 text-ui font-medium">What the model saw</h3>
      {file ? <span className="min-w-0 truncate font-mono text-label text-faint" title={file}>{homeRelative(file)}</span> : null}
      <button
        type="button"
        aria-label="Close what the model saw"
        title="Close (Escape)"
        onClick={onClose}
        className="pressable ml-auto flex size-6 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
      >
        <XIcon className="size-3.5" />
      </button>
    </div>
  )
}

function TraceBody({ reading, onClose }: { reading: Promise<ModelTraceAnswer>; onClose: () => void }) {
  const answer = use(reading)
  if (answer.kind === "unavailable") {
    return (
      <>
        <Header onClose={onClose} />
        <div data-model-trace-unavailable="" className="max-h-[min(62vh,560px)] overflow-y-auto px-4 pt-1 pb-4">
          <p className="text-ui text-foreground">{answer.reason}</p>
          <Unknowable sentences={answer.unknowable} />
        </div>
      </>
    )
  }
  return <TraceView trace={answer.trace} onClose={onClose} />
}

function TraceView({ trace, onClose }: { trace: ModelTrace; onClose: () => void }) {
  const counts = {
    layers: trace.layers.length,
    delivered: trace.delivered.length,
    compactions: trace.compactions.length,
    truncations: trace.truncations.length,
    responses: trace.responses.length,
    unknowable: trace.unknowable.length,
  } satisfies Record<Section, number>
  const [selected, setSelected] = useState<Section>("layers")
  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = ORDER.indexOf(selected)
    const to = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? ORDER.length - 1 : undefined
    if (to === undefined) return
    event.preventDefault()
    const index = Math.max(0, Math.min(ORDER.length - 1, to))
    setSelected(ORDER[index] ?? selected)
    event.currentTarget.querySelectorAll<HTMLElement>("[role=option]")[index]?.focus()
  }
  const requestsOnly = trace.responses.length > 0 && trace.responses.every((each) => each.requestOnly)
  const file = trace.source.includes(", ") ? trace.source.slice(trace.source.indexOf(", ") + 2) : trace.source
  return (
    <>
      <Header file={file} onClose={onClose} />
      {/* A fixed height, so moving between parts never moves the transcript under it. */}
      <div className="grid h-[min(56vh,520px)] grid-cols-[176px_minmax(0,1fr)]">
        <div
          // Arrow keys move through the parts from the first moment.
          ref={(element) => element?.querySelector<HTMLElement>("[aria-selected=true]")?.focus({ preventScroll: true })}
          role="listbox"
          aria-label="Parts of the context"
          onKeyDown={step}
          className="min-h-0 overflow-y-auto p-1.5"
        >
          {ORDER.map((section) => {
            const chosen = section === selected
            return (
              <button
                key={section}
                type="button"
                role="option"
                aria-selected={chosen}
                tabIndex={chosen ? 0 : -1}
                data-model-trace-section={section}
                onClick={() => setSelected(section)}
                className={cn(
                  // Focus roves with the selection, so the selected fill is the focus mark.
                  "pressable flex h-7 w-full min-w-0 items-center gap-2 px-2 text-left text-ui outline-none transition-colors duration-100",
                  chosen ? "bg-fill-selected text-foreground" : "text-muted-foreground hover:bg-fill-hover hover:text-foreground"
                )}
              >
                <span className="truncate">{section === "responses" && requestsOnly ? "Requests" : SECTIONS[section]}</span>
                <span className="ml-auto shrink-0 pl-1 text-label text-faint tabular">{counts[section]}</span>
              </button>
            )
          })}
        </div>
        <div data-model-trace-pane={selected} className="min-h-0 overflow-y-auto px-4 pt-3 pb-4">
          {trace.trimmed ? (
            <p data-model-trace-trimmed="" className="pb-3 text-label text-muted-foreground">
              Trimmed to fit: {trace.trimmed.characters.toLocaleString()} characters left out, each cut marked where it falls.
            </p>
          ) : null}
          <SectionView section={selected} trace={trace} />
        </div>
      </div>
    </>
  )
}

function SectionView({ section, trace }: { section: Section; trace: ModelTrace }) {
  switch (section) {
    case "layers":
      return trace.layers.length ? (
        <div className="flex flex-col gap-4">
          {trace.layers.map((layer, index) => (
            <Part key={index} head={layer.label} tags={[AUTHOR_WORDS[layer.by], SLOT_WORDS[layer.slot], `${layer.text.length.toLocaleString()} characters`]} mako={layer.by === "mako"} text={layer.text} />
          ))}
        </div>
      ) : <Empty words="The record holds no instructions for this turn." />
    case "delivered":
      return trace.delivered.length ? (
        <div className="flex flex-col gap-4">
          {trace.delivered.map((each, index) => (
            <div key={index} className="flex flex-col gap-2">
              {each.note ? <Part head="Mako's note" tags={[DELIVERED_WORDS[each.kind], each.at ? formatTime(each.at) : undefined]} mako text={each.note} /> : null}
              <Part head={DELIVERED_WORDS[each.kind]} tags={[each.note ? "after the note" : undefined, each.at ? formatTime(each.at) : undefined]} text={each.words} />
            </div>
          ))}
        </div>
      ) : <Empty words="Nothing reached the model in this turn's record." />
    case "compactions":
      return trace.compactions.length ? (
        <div className="flex flex-col gap-4">
          {trace.compactions.map((each, index) => (
            <div key={index} className="flex flex-col gap-2">
              <Facts facts={[
                ["started", each.trigger],
                ["tokens before", each.tokensBefore?.toLocaleString()],
                ["tokens after", each.tokensAfter?.toLocaleString()],
                ["kept word for word", each.tailKept === undefined ? undefined : `${each.tailKept} message${each.tailKept === 1 ? "" : "s"}`],
                ["at", each.at ? formatTime(each.at) : undefined],
              ]} />
              {each.summary !== undefined ? <Part head="Summary" text={each.summary} /> : <p className="text-label text-faint">{each.summaryUnknown}</p>}
            </div>
          ))}
        </div>
      ) : <Empty words="No compaction in this turn." />
    case "truncations":
      return trace.truncations.length ? (
        <ul className="flex flex-col gap-2">
          {trace.truncations.map((each, index) => (
            <li key={index} className="text-ui"><span className="text-foreground">{each.what}</span><span className="text-muted-foreground">: {each.detail}</span></li>
          ))}
        </ul>
      ) : <Empty words="Nothing in this turn's record says the model read anything cut short." />
    case "responses":
      return trace.responses.length ? (
        <div className="flex flex-col gap-3">
          {trace.responses.map((each, index) => (
            <Facts key={index} facts={[
              ["model", each.model],
              ["id", each.id],
              ["stopped", each.stop],
              ["input tokens", each.usage?.input?.toLocaleString()],
              ["cache read", each.usage?.cacheRead?.toLocaleString()],
              ["cache written", each.usage?.cacheWrite?.toLocaleString()],
              ["output tokens", each.usage?.output?.toLocaleString()],
              ["reasoning tokens", each.usage?.reasoning?.toLocaleString()],
              ...each.details,
              ["at", each.at ? formatTime(each.at) : undefined],
            ]} />
          ))}
        </div>
      ) : <Empty words="The record holds no response for this turn." />
    case "unknowable":
      return <Unknowable sentences={trace.unknowable} />
  }
}

function Unknowable({ sentences }: { sentences: readonly string[] }) {
  if (!sentences.length) return <Empty words="The record shows every part of this turn's context Mako knows to ask for." />
  return (
    <div className="pt-3">
      <p className="pb-1.5 text-label font-medium text-muted-foreground">What this harness doesn't let Mako see</p>
      <ul data-model-trace-unknowable="" className="flex list-disc flex-col gap-1 pl-4 text-ui text-muted-foreground">
        {sentences.map((sentence) => <li key={sentence}>{sentence}</li>)}
      </ul>
    </div>
  )
}

function Empty({ words }: { words: string }) {
  return <p className="text-label text-faint">{words}</p>
}

function Facts({ facts }: { facts: ReadonlyArray<readonly [string, string | undefined]> }) {
  const shown = facts.filter((fact): fact is readonly [string, string] => fact[1] !== undefined && fact[1] !== "")
  return (
    <dl className="grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-4 gap-y-0.5 bg-raised px-3 py-2 font-mono text-label">
      {shown.map(([name, value], index) => (
        <div key={`${name}-${index}`} className="contents">
          <dt className="truncate text-faint">{name}</dt>
          <dd className="min-w-0 break-all text-foreground select-text">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** One text of the context: its name and tags, then its words, long ones a press from whole. */
function Part({ head, tags = [], text, mako = false }: { head: string; tags?: ReadonlyArray<string | undefined>; text: string; mako?: boolean }) {
  const [whole, setWhole] = useState(false)
  const shown = whole || text.length <= SHOWN_CHARS ? text : text.slice(0, SHOWN_CHARS)
  return (
    <section data-model-trace-part={mako ? "mako" : ""} className="min-w-0">
      <p className="flex min-w-0 items-baseline gap-2 pb-1">
        <span className={cn("shrink-0 text-ui text-foreground", mako && "font-medium")}>{head}</span>
        <span className="min-w-0 truncate text-label text-faint">{tags.filter(Boolean).join(" · ")}</span>
      </p>
      <pre className="bg-raised px-3 py-2 font-mono text-label leading-[1.6] whitespace-pre-wrap text-foreground select-text [overflow-wrap:anywhere]">{shown}</pre>
      {shown.length < text.length ? (
        <button type="button" className="pressable w-full py-1.5 text-label text-muted-foreground hover:text-foreground" onClick={() => setWhole(true)}>
          Show all {formatBytes(text.length)}
        </button>
      ) : null}
    </section>
  )
}
