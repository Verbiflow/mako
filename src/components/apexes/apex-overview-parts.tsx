import { AnchoredPopover, AnchoredTitle } from "@/components/ui/anchored"
import { personNow } from "@/state/screen-origin"
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { CheckIcon, ChevronRightIcon, MessageCircleQuestionIcon, PencilLineIcon, XIcon } from "lucide-react"
import { PlanQuestionAnswers } from "@/components/apexes/plan-question"
import { DescriptionCount, DescriptionField } from "@/components/apexes/description-field"
import { FIN_WORD } from "@mako/host/contracts/agents"
import { betweenStateWords, betweenTime, DIGEST_HEADINGS, descriptionRefusal, RULE_LAYER_CHARS, parsePlan, planQuestion, type ApexDigest, type ApexEntry, type Plan, type ApexRulesReading, type DigestItem, type RuleLayer, type RulePart } from "@mako/host/contracts/apexes"
import type { Memory } from "@mako/host/contracts/memory"
import { capitalized } from "@mako/host/contracts/children"
import { ROLE_READERS, type RoleRules } from "@mako/host/contracts/fin-tuning"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { FIELD, Segmented } from "@/components/ui/kit"
import { roughTokens } from "@/lib/role-rules"
import { cn } from "@/lib/utils"
import { useRailAcp, threadChildren } from "@/state/acp-state"
import { dismissProposedDescription, takeProposedDescription } from "@/state/apexes"
import { wordDiff, wordChange } from "@/lib/word-diff"
import { checkPlan, forgetMemory, loadBetween, readPlan, readRules, savePlan, saveRule, updateApex, useApexElsewhere, useApexes, useBetween, type ApexElsewhere } from "@/state/apexes"
import { acp } from "@/state/acp"
import { useAcpConversation } from "@/state/acp-state"
import { planEmptyLine, shownPlan, toggleOverviewOpened, useOverviewFolds, foldKey } from "@/state/apex-overview"

/** Escape puts back what's saved; ⌘↩ saves. */
function editKeys(save: () => void, cancel: () => void) {
  return (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      cancel()
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey || !(event.currentTarget instanceof HTMLTextAreaElement))) {
      event.preventDefault()
      save()
    }
  }
}

/** Only the device keeping the Apex can edit its description. Proposals use the same editor. */
export function ApexDetails({ apex }: { apex: ApexEntry }) {
  const elsewhere = useApexElsewhere(apex.thread)
  const anchor = useRef<HTMLButtonElement>(null)
  const [draft, setDraft] = useState<string>()
  const saved = apex.description ?? apex.purpose ?? ""
  const title = elsewhere ? "Apex details" : "Edit Apex"
  return (
    <>
      <button ref={anchor} type="button" data-edit-apex aria-haspopup="dialog" aria-expanded={draft !== undefined} onClick={() => setDraft(draft === undefined ? saved : undefined)}
        className="pressable shrink-0 px-2 py-1 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground pointer-coarse:min-h-11">
        {title}
      </button>
      <AnchoredPopover anchor={anchor} align="end" open={draft !== undefined} onOpenChange={(open) => setDraft(open ? saved : undefined)} onOpenAutoFocus={(event) => {
        const input = event.currentTarget instanceof HTMLElement ? event.currentTarget.querySelector<HTMLElement>(draft === saved ? "[data-apex-name]" : "textarea") : null
        if (input) { event.preventDefault(); input.focus() }
      }} className="max-h-[85dvh] w-[min(28rem,92vw)] overflow-y-auto p-4">
        <div className="mb-3 flex items-center justify-between">
          <AnchoredTitle>{title}</AnchoredTitle>
          <button type="button" aria-label="Close" onClick={() => setDraft(undefined)} className="pressable flex size-8 items-center justify-center hover:bg-fill-hover pointer-coarse:size-11"><XIcon className="size-4" /></button>
        </div>
        {elsewhere ? <ApexElsewhereHeader apex={apex} elsewhere={elsewhere} /> : draft !== undefined ? (
          <ApexFields apex={apex} initial={draft} close={() => setDraft(undefined)} />
        ) : null}
      </AnchoredPopover>
      {!elsewhere && apex.proposed ? <ProposedDescription apex={apex} proposed={apex.proposed} onEdit={setDraft} /> : null}
    </>
  )
}

function ApexElsewhereHeader({ apex, elsewhere }: { apex: ApexEntry; elsewhere: ApexElsewhere }) {
  return (
    <div data-apex-elsewhere={elsewhere.device} className="space-y-2 wrap-anywhere text-ui">
      <p className="font-medium">{apex.name}</p>
      <p className="whitespace-pre-wrap">{apex.description ?? apex.purpose}</p>
      <p className="text-muted-foreground">{[apex.folder?.split("/").at(-1), elsewhere.device].filter(Boolean).join(" · ")}</p>
    </div>
  )
}

function ApexFields({ apex, initial, close }: { apex: ApexEntry; initial: string; close: () => void }) {
  const [name, setName] = useState(apex.name)
  const [description, setDescription] = useState(initial)
  const [saving, setSaving] = useState(false)
  const next = description.trim()
  const refusal = descriptionRefusal(next)
  const save = async () => {
    if (!name.trim() || refusal || saving) return
    const change = {
      ...(name.trim() !== apex.name && { name: name.trim() }),
      ...(next !== (apex.description ?? apex.purpose ?? "") && { description: next || null }),
    }
    setSaving(true)
    if (!Object.keys(change).length || await updateApex(apex.thread, change)) close()
    else setSaving(false)
  }
  return (
    <form className="space-y-3 text-ui" onSubmit={(event) => { event.preventDefault(); void save() }}>
      <label className="flex flex-col gap-1">
        Name
        <input data-apex-name required value={name} onChange={(event) => setName(event.target.value)} className={cn(FIELD, "pointer-coarse:min-h-11")} />
      </label>
      <div data-apex-purpose>
        <div className="mb-1 flex items-baseline justify-between">Description<DescriptionCount value={description} /></div>
        <DescriptionField label="Description" value={description} onChange={setDescription}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault()
              event.stopPropagation()
              void save()
            }
          }} />
        {refusal ? <p role="alert" className="mt-1 text-label text-caution">{refusal}</p> : null}
      </div>
      <div className="flex items-center gap-2">
        <span className="mr-auto truncate text-label text-muted-foreground">{apex.folder?.split("/").at(-1)}</span>
        <button type="button" onClick={close} className="pressable h-8 px-3 hover:bg-fill-hover pointer-coarse:h-11">Cancel</button>
        <button type="submit" disabled={saving || !name.trim() || Boolean(refusal)} className="pressable h-8 bg-foreground px-3 font-medium text-background disabled:opacity-50 pointer-coarse:h-11">Save</button>
      </div>
    </form>
  )
}

/**
 * What the Apex proposes it handles (`ApexProfile.proposed`, design §6, §33.6): a quiet line under the description,
 * "Proposed by Mobile", what changes and why, the words it adds and takes away, then Use this, Edit (its words in the
 * field above, to change before saving) and ×. Nothing changes until the person says; a dismissal is told to the Apex.
 */
function ProposedDescription({ apex, proposed, onEdit }: { apex: ApexEntry; proposed: NonNullable<ApexEntry["proposed"]>; onEdit: (text: string) => void }) {
  const runs = useMemo(() => wordDiff(apex.description ?? apex.purpose ?? "", proposed.text), [apex.description, apex.purpose, proposed.text])
  const [busy, setBusy] = useState(false)
  return (
    <div data-apex-proposed className="order-last mt-2 flex basis-full flex-col gap-1.5 bg-fill-hover px-2.5 py-2">
      <div className="flex min-w-0 items-baseline gap-2 text-label">
        <span className="shrink-0 font-medium text-foreground">Proposed by {apex.name}</span>
        <span className="min-w-0 truncate text-faint">{wordChange(runs)}</span>
      </div>
      <p data-apex-proposed-diff className="text-ui leading-snug whitespace-pre-wrap text-muted-foreground">
        {runs.map((run, index) =>
          run.mark === "add" ? <ins key={index} className="font-medium text-foreground no-underline">{run.text}</ins>
            : run.mark === "remove" ? <del key={index} className="text-faint">{run.text}</del>
            : <span key={index}>{run.text}</span>)}
      </p>
      {proposed.why ? <p data-apex-proposed-why className="text-label text-faint">{proposed.why}</p> : null}
      <div className="flex items-center gap-1 pt-0.5">
        <button type="button" data-apex-proposed-use disabled={busy} onClick={() => { setBusy(true); void takeProposedDescription(apex.thread).finally(() => setBusy(false)) }} className="pressable flex h-7 pointer-coarse:h-11 items-center bg-foreground px-2.5 text-label font-medium text-background disabled:opacity-50">
          Use this
        </button>
        <button type="button" data-apex-proposed-edit onClick={() => onEdit(proposed.text)} className="pressable flex h-7 pointer-coarse:h-11 items-center px-2 text-label text-muted-foreground hover:bg-fill-selected hover:text-foreground">
          Edit
        </button>
        <button type="button" data-apex-proposed-dismiss aria-label="Dismiss: it keeps its description" title="Dismiss: it keeps its description" onClick={() => void dismissProposedDescription(apex.thread)} className="pressable ml-auto flex size-7 items-center justify-center text-faint hover:bg-fill-selected hover:text-foreground">
          <XIcon className="size-3.5" />
        </button>
      </div>
    </div>
  )
}

/** Who keeps a plan and rules: a deliberate Apex, or a Thread that leads Fins, by its Thread and the name it's shown by. */
type NotesKeeper = Pick<ApexEntry, "thread" | "name">

/** The plan as the Overview last read it, read once it's shown and kept by the host's `apex-plan`. */
function usePlan(apex: NotesKeeper): string | undefined {
  const plan = useApexes((state) => state.plans[apex.thread])
  useEffect(() => {
    if (plan === undefined) void readPlan(apex.thread).catch(() => undefined)
  }, [apex.thread, plan])
  return plan
}

const isWaiting = (name: string) => /^waiting on\b/i.test(name)

/** A plan line that waits on the person, under Needs you: checked off here, it leaves the digest at once. */
export function PlanNeeds({ apex }: { apex: NotesKeeper }) {
  const plan = usePlan(apex)
  // Its device quiet, nothing here reaches it: the lines stand as it last said them, to read.
  const quiet = useApexElsewhere(apex.thread)?.quietSince !== undefined
  const lines = useMemo(() => {
    if (!plan) return []
    return parsePlan(plan).sections.filter((section) => isWaiting(section.name)).flatMap((section) => section.items.map((item, index) => ({ section: section.name, index, item }))).filter((each) => !each.item.done)
  }, [plan])
  return (
    <>
      {lines.map(({ section, index, item }) => {
        const asked = planQuestion(item.text)
        // A question is answered, never ticked; anything else there is the person's to-do, ticked once done.
        return asked ? (
          <div key={`${section}:${index}`} data-plan-question className="flex flex-col gap-1.5 px-2 py-1.5">
            <span className="flex items-start gap-2">
              <span className="flex h-5 w-[1.125rem] shrink-0 items-center justify-center text-attention"><MessageCircleQuestionIcon className="size-3.5" /></span>
              <span className="min-w-0 flex-1 text-ui leading-snug font-medium text-foreground">{finWords(asked.question)}</span>
            </span>
            {quiet ? null : <PlanQuestionAnswers thread={apex.thread} apexName={apex.name} section={section} index={index} options={asked.options} className="pl-[1.625rem]" />}
          </div>
        ) : (
          <PlanRow key={`${section}:${index}`} text={item.text} done={false} {...(!quiet && { onCheck: (done: boolean) => void checkPlan(apex.thread, section, index, done) })} needs />
        )
      })}
    </>
  )
}

function PlanRow({ text, done, onCheck, needs = false }: { text: string; done: boolean; onCheck?: (done: boolean) => void; needs?: boolean }) {
  return (
    <div data-plan-item={onCheck ? (done ? "done" : "open") : "note"} data-plan-needs={needs || undefined} className="group/plan flex items-start gap-2 px-2 py-1">
      <span className="flex h-5 w-[1.125rem] shrink-0 items-center justify-center">
        {onCheck ? (
          <button
            type="button"
            role="checkbox"
            aria-checked={done}
            aria-label={done ? `Mark not done: ${text}` : `Mark done: ${text}`}
            title={done ? "Mark not done" : "Mark done"}
            onClick={() => onCheck(!done)}
            className={cn("pressable flex size-3.5 items-center justify-center transition-colors duration-100", done ? "bg-fill-selected text-muted-foreground" : "bg-raised text-transparent hover:text-faint")}
          >
            <CheckIcon className="size-2.5" strokeWidth={3} />
          </button>
        ) : (
          <span className="size-1 rounded-full bg-faint" />
        )}
      </span>
      <span className={cn("min-w-0 flex-1 text-ui leading-snug", done ? "text-faint" : needs ? "font-medium text-foreground" : "text-foreground/90")}>
        {finWords(text)}
      </span>
    </div>
  )
}

/** "fin:login fix the crash" reads "login · fix the crash": the Fin's name quieter, before what it does. */
function finWords(text: string) {
  const found = /^fin:([\w.-]+)\s+(.*)$/.exec(text)
  if (!found) return text
  return (
    <>
      <span className="text-muted-foreground">{found[1]}</span>
      <span className="text-faint"> · </span>
      {found[2]}
    </>
  )
}

/**
 * What finished since the person last read the Overview, newest first. Read is when they leave it: what they saw here
 * isn't new the next time.
 */
/** `digest`: the Overview's, read once for New and for the sections a Fin in New is left out of (`useApexNews`). */
export function NewSection({ apex, digest, onOpen }: { apex: ApexEntry; digest: ApexDigest; onOpen?: (agent: NativeAgent) => void }) {
  const fins = useRailAcp((state) => threadChildren(state, apex.thread))
  const key = foldKey(apex.thread, "new")
  const all = useOverviewFolds((state) => Boolean(state.opened[key]))
  if (!digest.new.length) return null
  return (
    <div data-overview-section="new">
      <h3 data-child-group="new" className="mt-4 mb-1 px-2 text-ui font-semibold">{DIGEST_HEADINGS.new}</h3>
      {(all ? digest.new : digest.new.slice(0, 3)).map((item) => <NewRow key={item.key} item={item} agent={fins.find((fin) => fin.child?.thread === item.fin?.thread)} onOpen={onOpen} />)}
      {digest.new.length > 3 ? <button type="button" className="pressable px-2 py-1 text-label text-muted-foreground pointer-coarse:min-h-11" aria-expanded={all} onClick={() => toggleOverviewOpened(key)}>{all ? "Show fewer" : `Show ${digest.new.length - 3} more`}</button> : null}
    </div>
  )
}

function NewRow({ item, agent, onOpen }: { item: DigestItem; agent?: NativeAgent; onOpen?: (agent: NativeAgent) => void }) {
  return (
    <button
      type="button"
      data-digest-new={item.kind}
      onClick={() => agent && onOpen?.(agent)}
      className="pressable flex w-full items-start gap-2 px-2 py-1.5 text-left hover:bg-fill-hover"
    >
      <span className={cn("mt-[7px] size-1.5 shrink-0 rounded-full", item.kind === "failed" ? "bg-negative" : "bg-positive")} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-ui text-foreground">{item.fin?.title}</span>
        </span>
        <span className="line-clamp-2 text-label text-muted-foreground">{item.kind === "failed" ? `Failed: ${item.line}` : item.line}</span>
      </span>
    </button>
  )
}

/** A single row for reference material. A plan edit stays mounted when switching to another view. */
export function OverviewNotes({ apex, deliberate }: { apex: NotesKeeper; deliberate?: ApexEntry }) {
  const elsewhere = useApexElsewhere(apex.thread)
  const [show, setShow] = useState<string>()
  const choice = (id: string, label: string) => (
    <button type="button" data-notes={id} aria-expanded={show === id} onClick={() => setShow(show === id ? undefined : id)}
      className="pressable min-h-8 px-2 text-ui text-muted-foreground hover:bg-fill-hover aria-expanded:bg-fill-selected aria-expanded:text-foreground pointer-coarse:min-h-11">
      {label}
    </button>
  )
  return (
    <div className="mt-4">
      <div role="group" aria-label="Thread details" className="flex flex-wrap items-center gap-1">
        {choice("plan", "Plan")}
        {!elsewhere ? choice("rules", "Rules") : null}
        {deliberate && !elsewhere ? choice("between", "Apex messages") : null}
      </div>
      <PlanSection apex={apex} folded={show !== "plan"} />
      {!elsewhere ? <RulesSection apex={apex} folded={show !== "rules"} /> : null}
      {deliberate && !elsewhere && show === "between" ? <BetweenSection apex={deliberate} /> : null}
    </div>
  )
}

/**
 * The Apex's plan, its six sections as it keeps them: items checked in place, the whole edited as text. It's the
 * Apex's to keep true; what the person changes here it reads at its next turn.
 */
function PlanSection({ apex, folded }: { apex: NotesKeeper; folded: boolean }) {
  const plan = usePlan(apex)
  // Another device's plan is its to write: a browser checks its lines while that device answers, and edits none.
  const elsewhere = useApexElsewhere(apex.thread)
  const [editing, setEditing] = useState<string | null>(null)
  const parsed = useMemo(() => (plan ? parsePlan(plan) : undefined), [plan])
  const { sections, empty } = shownPlan(parsed)
  const save = async () => {
    if (editing === null) return
    if (await savePlan(apex.thread, editing)) setEditing(null)
  }
  return (
    <div data-overview-section="plan" hidden={folded}>
      {editing === null && !elsewhere ? (
        <button type="button" data-plan-edit onClick={() => setEditing(plan ?? "")} className="pressable flex min-h-8 items-center gap-1.5 px-2 text-label text-muted-foreground hover:bg-fill-hover pointer-coarse:min-h-11">
          <PencilLineIcon className="size-3" />Edit plan
        </button>
      ) : null}
      {editing !== null ? (
        <div className="flex flex-col gap-1.5 px-2 pb-2">
          <textarea
            data-plan-text
            autoFocus
            value={editing}
            onChange={(event) => setEditing(event.target.value)}
            onKeyDown={editKeys(() => void save(), () => setEditing(null))}
            className={cn(FIELD, "h-auto min-h-48 resize-none py-2 font-mono text-label leading-relaxed [field-sizing:content]")}
          />
          <div className="flex items-center gap-2 text-label text-faint">
            <span>⌘↩ saves · Esc puts it back</span>
            <button type="button" onClick={() => void save()} className="pressable ml-auto px-2 py-0.5 text-foreground hover:bg-fill-hover">Save</button>
          </div>
        </div>
      ) : empty ? (
        <p data-plan-empty className="px-2 pb-2 text-label text-faint">{planEmptyLine(apex.name)}</p>
      ) : (
        sections.map((section) => <PlanSectionRows key={section.name} thread={apex.thread} section={section} checks={!elsewhere?.quietSince} />)
      )}
      {elsewhere?.planCut && !folded ? <p data-plan-cut className="px-2 pb-2 text-label text-faint">The rest of the plan is on {elsewhere.device}.</p> : null}
    </div>
  )
}

/**
 * One section of the plan, every section alike: what's open, prominent, then what's done folded into a quiet "N done"
 * that opens in place, as the Fins' list folds its finished ones. Notes (a file, a decision) are bullets.
 */
function PlanSectionRows({ thread, section, checks = true }: { thread: string; section: Plan["sections"][number]; checks?: boolean }) {
  const key = foldKey(thread, `plan:${section.name}`)
  const opened = useOverviewFolds((state) => Boolean(state.opened[key]))
  // What's decided is a record, never a to-do: every line of it stands, as a note, ticked or not.
  const decided = /^decided$/i.test(section.name)
  const rows = section.items.map((item, index) => ({ item: decided ? { ...item, done: false, note: true as const } : item, index }))
  const open = rows.filter(({ item }) => !item.done)
  const done = rows.filter(({ item }) => item.done)
  const row = ({ item, index }: { item: Plan["sections"][number]["items"][number]; index: number }) => (
    <PlanRow
      key={`${index}:${item.text}`}
      text={item.text}
      done={item.done}
      {...(!item.note && checks && { onCheck: (next: boolean) => void checkPlan(thread, section.name, index, next) })}
    />
  )
  return (
    <div data-plan-section={section.name} className="pb-1">
      <span className="block px-2 pt-1.5 pb-0.5 text-label text-faint">{section.name}</span>
      {open.map(row)}
      {done.length ? (
        <button
          type="button"
          data-plan-done={done.length}
          aria-expanded={opened}
          onClick={() => toggleOverviewOpened(key)}
          className="pressable flex h-7 w-full items-center gap-1 px-2 pl-[2.125rem] text-left text-label text-faint hover:bg-fill-hover hover:text-muted-foreground"
        >
          <ChevronRightIcon className={cn("size-3 transition-transform duration-150", opened && "rotate-90")} />
          {done.length} done
        </button>
      ) : null}
      {opened ? done.map(row) : null}
      {section.text ? <p className="px-2 text-label whitespace-pre-wrap text-muted-foreground">{section.text}</p> : null}
    </div>
  )
}

const FIT_WORDS = { cut: "Cut to fit", "left-out": "Left out to fit" } as const

/**
 * The rules an Apex and its Fins read, layer by layer, most general first: each with who reads it, its size and what
 * was cut to fit, and its words edited in place. Preview as the Apex, or as one of its Fins, which reads its Fins'
 * rules and never its own.
 */
function RulesSection({ apex, folded }: { apex: NotesKeeper; folded: boolean }) {
  const [as, setAs] = useState<"apex" | "fin">("apex")
  const [reading, setReading] = useState<ApexRulesReading | null>()
  const [attempt, setAttempt] = useState(0)
  const changed = useApexes((state) => state.rulesAt)
  useEffect(() => {
    if (folded) return
    let live = true
    void readRules(apex.thread, as).then((read) => live && setReading(read ?? null))
    return () => {
      live = false
    }
  }, [apex.thread, as, changed, folded, attempt])
  const sent = reading?.parts.reduce((sum, part) => sum + part.sent, 0) ?? 0
  const whole = reading ? [...(reading.roles ?? []).map((each) => each.text), ...reading.parts.map((part) => part.text)].filter(Boolean).join("\n\n") : ""
  return (
    <div data-overview-section="rules" hidden={folded}>
      {!reading ? reading === null ? (
        <button type="button" className="pressable min-h-11 px-2 text-ui hover:bg-fill-hover" onClick={() => setAttempt((n) => n + 1)}>Retry loading rules</button>
      ) : <p className="px-2 py-3 text-ui text-muted-foreground">Reading rules…</p> : (
        <div className="flex flex-col pb-2">
          <div className="flex items-center gap-2 px-2 pt-0.5 pb-1.5">
            <span className="text-label text-faint">Preview as</span>
            <Segmented label="Preview as" value={as} onChange={setAs} options={[{ value: "apex", label: apex.name }, { value: "fin", label: `One of its ${FIN_WORD}s` }]} />
          </div>
          {reading.roles?.map((each) => <RoleLine key={each.role} role={each.role} text={each.text} />)}
          {reading.parts.map((part) => (
            <LayerRow key={part.layer} part={part} words={reading.texts[part.layer] ?? ""} memories={reading.memories.filter((memory) => memoryLayer(memory) === part.layer)} at={{ thread: apex.thread, ...(reading.folder && { folder: reading.folder }) }} />
          ))}
          <p data-rules-total className="px-2 pt-1.5 text-label text-faint tabular">
            {sent.toLocaleString("en")} of {reading.budget.toLocaleString("en")} characters · {roughTokens(whole)}
          </p>
        </div>
      )}
    </div>
  )
}

function memoryLayer(memory: Memory): RuleLayer {
  return memory.scope
}

/** Settings › Models' rules for one role this reader is: their own line, shown here read-only. */
function RoleLine({ role, text }: { role: RoleRules; text: string }) {
  return (
    <div className="flex flex-col px-2 py-1.5">
      <span className="text-ui text-foreground">{capitalized(ROLE_READERS[role])}</span>
      <span className="text-label text-faint">From Settings › Models</span>
      <span className="mt-1 line-clamp-3 text-label whitespace-pre-wrap text-muted-foreground">{text}</span>
    </div>
  )
}

function LayerRow({ part, words, memories, at }: { part: RulePart; words: string; memories: Memory[]; at: { thread?: string; folder?: string } }) {
  const [editing, setEditing] = useState<string | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const save = async () => {
    if (editing === null) return
    if (editing.trim() === words.trim() || (await saveRule(part.layer, editing, at))) setEditing(null)
  }
  const size = part.chars ? [`${part.chars.toLocaleString("en")} characters`, part.memories ? (part.memories === 1 ? "1 lesson" : `${part.memories} lessons`) : undefined].filter(Boolean).join(" · ") : "None yet"
  return (
    <div data-rule-layer={part.layer} data-rule-fit={part.fit} className="group/layer flex flex-col">
      <button type="button" aria-expanded={editing !== null} onClick={() => setEditing((now) => (now === null ? words : now))} className="pressable flex w-full items-start gap-2 px-2 py-1.5 text-left hover:bg-fill-hover">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-baseline gap-2">
            <span className="truncate text-ui text-foreground">{part.label}</span>
            {part.fit ? <span className="shrink-0 text-label font-medium text-caution">{FIT_WORDS[part.fit]}</span> : null}
          </span>
          <span className="truncate text-label text-faint">{part.audience}</span>
          {editing === null && part.text ? <span className="mt-1 line-clamp-2 text-label whitespace-pre-wrap text-muted-foreground">{part.text}</span> : null}
        </span>
        <span className={cn("shrink-0 pt-0.5 text-label tabular", part.chars ? "text-faint" : "text-faint/70")}>{size}</span>
      </button>
      {editing !== null ? (
        <div className="flex flex-col gap-1.5 px-2 pb-2">
          <textarea
            ref={field}
            autoFocus
            data-rule-text={part.layer}
            value={editing}
            maxLength={RULE_LAYER_CHARS}
            placeholder={PLACEHOLDERS[part.layer]}
            onChange={(event) => setEditing(event.target.value)}
            onKeyDown={editKeys(() => void save(), () => setEditing(null))}
            className={cn(FIELD, "h-auto min-h-20 resize-none py-2 leading-snug [field-sizing:content]")}
          />
          <div className="flex items-center gap-2 text-label text-faint">
            <span>⌘↩ saves · Esc puts it back</span>
            <button type="button" onClick={() => void save()} className="pressable ml-auto px-2 py-0.5 text-foreground hover:bg-fill-hover">Save</button>
          </div>
          {memories.length ? (
            <div className="flex flex-col pt-1">
              <span className="text-label text-faint">Remembered</span>
              {memories.map((memory) => (
                <div key={memory.id} data-memory={memory.id} className="group/memory flex items-start gap-2 py-1">
                  <span className="min-w-0 flex-1 text-label text-muted-foreground"><span className="text-foreground/80">{memory.topic}:</span> {memory.lesson}</span>
                  <button type="button" title="Forget" aria-label={`Forget ${memory.topic}`} onClick={() => void forgetMemory(memory.id)} className="pressable flex size-5 shrink-0 items-center justify-center text-faint opacity-0 group-hover/memory:opacity-100 hover:text-foreground focus-visible:opacity-100">
                    <XIcon className="size-3" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

const PLACEHOLDERS = {
  you: "How you like work done, everywhere: tone, reviews, what never to do",
  "you-folder": "How you like work done in this folder",
  folder: "What every Thread here follows: commands, checks, conventions",
  apex: "What it follows: what to report, what never to do",
  "apex-fins": "What every Fin it starts follows each turn",
} as const satisfies Record<RuleLayer, string>

/**
 * Between Apexes: this Apex's messages with the others in the last week, newest first, below its Fins. Each row says
 * when, which way and with whom, the kind, its first words or task, and where it stands; it opens the Thread it's in.
 * No Retry: the account sends again by itself.
 */
function BetweenSection({ apex }: { apex: ApexEntry }) {
  const rows = useBetween((state) => state.rows[apex.thread])
  // Read again whenever its conversation takes a message: mail in and out goes through it.
  const heard = useAcpConversation(apex.conversation, (conversation) => conversation?.requests?.length ?? 0)
  // The time its rows read against, taken as they're read: "Yest." is said of the day they were read on.
  const [now, setNow] = useState(() => Date.now())
  const [attempt, setAttempt] = useState(0)
  const [finished, setFinished] = useState(-1)
  useEffect(() => {
    let live = true
    void loadBetween(apex.thread).then(() => {
      if (!live) return
      setNow(Date.now())
      setFinished(attempt)
    })
    return () => { live = false }
  }, [apex.thread, heard, attempt])
  if (!rows && finished === attempt) return (
    <button type="button" className="pressable min-h-11 px-2 text-ui hover:bg-fill-hover" onClick={() => setAttempt((n) => n + 1)}>Retry loading messages</button>
  )
  if (!rows?.length) return <p className="px-2 py-3 text-ui text-muted-foreground">{rows ? "No messages this week." : "Reading messages…"}</p>
  return (
    <div data-overview-section="between">
        <ul role="list" className="flex flex-col pb-1">
          {rows.map((row) => {
            const state = betweenStateWords(row, now).replace(" · their device is off", "")
            return (
              <li key={row.key}>
                <button
                  type="button"
                  data-between-row={row.kind}
                  data-between-state={row.state}
                  disabled={!row.conversation}
                  onClick={() => row.conversation && acp.open(personNow(), row.conversation)}
                  className="pressable grid w-full grid-cols-[3.25rem_minmax(0,auto)_minmax(0,1fr)_auto] items-baseline gap-x-2 px-2 py-1 text-left text-label hover:bg-fill-hover disabled:hover:bg-transparent"
                >
                  <span className="tabular text-faint">{betweenTime(row.at, now)}</span>
                  <span className="truncate text-muted-foreground">
                    <span aria-label={row.way === "in" ? "from" : "to"} className="text-faint">{row.way === "in" ? "← " : "→ "}</span>
                    {row.peer} <span className="text-faint">{row.kind}</span>
                  </span>
                  <span className="min-w-0 truncate text-faint">
                    {row.task ?? (row.text ? `“${row.text}”` : "")}
                  </span>
                  <span className={cn("shrink-0 text-faint", row.state === "owed" && row.way === "in" && "text-attention")}>{state}</span>
                </button>
              </li>
            )
          })}
        </ul>
    </div>
  )
}
