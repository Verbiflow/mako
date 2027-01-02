import { memo, useMemo, useState, type ReactNode } from "react"
import { ChevronRightIcon, CircleHelpIcon } from "lucide-react"
import type { JsonValue } from "@mako/host/contracts/json"
import { TRIGGER_ICONS } from "@/components/automations/trigger-icons"
import { harnessLabel } from "@/components/rail/harness-meta"
import { Collapse } from "@/components/ui/collapse"
import { automationForm, createApprovalWords, foldRuns, FORM_SECTIONS, marked, sectionSummary, type FormField, type FormMark, type FormTrigger, type PromptBlock } from "@/lib/automation-form"
import { cn } from "@/lib/utils"

/**
 * An automation's definition as a filled-in form, read-only: the prompt as prose with its lists, each trigger as a
 * sentence in the person's own time, and its settings as labelled values under quiet section titles, the gate's command
 * under Details. Given `before`, the same form marks what changed in place: a quiet bar and tint on the field, what it
 * was struck under it, and each section that didn't change folded to a line that opens it. Proposals (Automations and
 * the Inbox), the approve-on-change review and an automation's page all draw this.
 */
export const AutomationFormView = memo(function AutomationFormView({
  after,
  before,
  fold = before !== undefined ? "unchanged" : "none",
  showName = false,
  nameOf,
  cloudRegistered,
  afterTriggers,
  settingsNote,
  className,
}: {
  /** The definition shown: what it says now, or what a delete removes. */
  after: JsonValue | undefined
  /** What it said before, to mark what changed against. */
  before?: JsonValue
  /** Which sections fold to a line: those that didn't change, the settings under the prompt and triggers, or none. */
  fold?: "unchanged" | "settings" | "none"
  /** Its name as a field of its own (where nothing else names it, or it changed). */
  showName?: boolean
  nameOf?: (handle: string) => string | undefined
  cloudRegistered?: boolean
  /** More at the end of When it runs (where its runs go, on the automation's page). */
  afterTriggers?: ReactNode
  /** On the detail page, keep storage and ownership with the other run settings. */
  settingsNote?: ReactNode
  className?: string
}) {
  const form = useMemo(() => automationForm(after, before, { harnessLabel, ...(nameOf && { nameOf }), ...(cloudRegistered !== undefined && { cloudRegistered }) }), [after, before, nameOf, cloudRegistered])
  const compared = before !== undefined
  const folds = (changed: boolean, settings: boolean) => (fold === "unchanged" ? !changed : fold === "settings" ? settings : false)
  const settings = (
    <>
      {form.sections.map((section) => (
        <Section key={section.key} part={section.key} title={section.title} changed={section.changed} folded={folds(section.changed, true)} summary={sectionSummary(section.fields)}>
          <dl className="flex flex-col gap-px">
            {section.fields.map((field) => (
              <Field key={field.label} field={field} />
            ))}
          </dl>
        </Section>
      ))}
      {form.gate ? <Details gate={form.gate} open={form.gate.changed} inline={Boolean(settingsNote)} /> : null}
    </>
  )
  return (
    <div data-automation-form data-form-compared={compared || undefined} className={cn("flex flex-col gap-5", settingsNote && "@3xl/detail:grid @3xl/detail:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] @3xl/detail:gap-x-10 [&_h3]:font-semibold", className)}>
      {showName || form.name.mark !== "same" ? (
        <dl className="flex flex-col gap-px">
          <Field field={form.name} />
        </dl>
      ) : null}
      {form.prompt.blocks.length ? (
        <Section part="prompt" title={FORM_SECTIONS.prompt} changed={form.prompt.changed} folded={folds(form.prompt.changed, false)} summary={form.prompt.blocks[0]?.items[0]?.text ?? ""}>
          <div className="flex flex-col gap-4">
            {form.prompt.blocks.map((block) => (
              <Block key={block.key} block={block} compared={compared} />
            ))}
          </div>
        </Section>
      ) : null}
      {form.triggers.items.length ? (
        <Section part="triggers" title={FORM_SECTIONS.triggers} changed={form.triggers.changed} folded={folds(form.triggers.changed, false)} summary={form.triggers.items.map((item) => item.text).join("; ")}>
          <ul className="flex flex-col gap-0.5">
            {form.triggers.items.map((item, index) => (
              <Trigger key={`${item.mark}:${index}`} item={item} />
            ))}
          </ul>
          {afterTriggers}
        </Section>
      ) : null}
      {settingsNote ? (
        <details className="col-span-full px-2">
          <summary className="w-fit cursor-pointer py-1 text-ui font-medium text-muted-foreground hover:text-foreground">Run settings</summary>
          <div className="-mx-2 mt-3 flex max-w-[816px] flex-col gap-5">
            <div className="flex flex-col gap-4 px-2">{settingsNote}</div>
            {settings}
          </div>
        </details>
      ) : settings}
    </div>
  )
})

/** The bar and tint a changed part wears, on any row; the rest keep the same padding so nothing moves. */
export const ROW = "relative px-2"
export const MARKED = "bg-fill-hover before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-foreground/45"

/** "Was …", struck, quiet, under what it is now; or what was removed, alone. */
export function Was({ mark, was }: { mark: FormMark; was?: ReactNode }) {
  if (mark === "added") return <span data-form-new className="block text-label text-faint">New</span>
  if (was === undefined) return null
  return (
    <span data-form-was className="block text-label text-faint">
      {mark === "removed" ? "Removed: " : "Was "}
      <s className="decoration-faint/70">{was}</s>
    </span>
  )
}

function Section({ part, title, changed, folded, summary, children }: { part: string; title: string; changed: boolean; folded: boolean; summary: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  if (folded && !open)
    return (
      <section aria-label={title} data-form-section={part} data-form-folded className="-my-1.5">
        <button type="button" aria-expanded={false} onClick={() => setOpen(true)} title={`Show ${title.toLowerCase()}`} className="pressable group/fold flex w-full min-w-0 items-baseline gap-3 px-2 py-1 text-left hover:bg-fill-hover">
          <span className="shrink-0 text-ui font-medium text-muted-foreground group-hover/fold:text-foreground">{title}</span>
          <span className="min-w-0 flex-1 truncate text-label text-faint">{summary}</span>
          <ChevronRightIcon aria-hidden className="size-3 shrink-0 self-center text-faint" />
        </button>
      </section>
    )
  return (
    <section aria-label={title} data-form-section={part} data-form-changed={changed || undefined} className="flex flex-col gap-1.5">
      <h3 className="px-2 text-ui font-medium text-foreground">{title}</h3>
      {children}
    </section>
  )
}

/** A command or an address in a field, in its own letters. */
const CODE = "bg-raised px-[0.34em] py-[0.08em] font-mono text-[0.88em] break-all [box-decoration-break:clone]"

/** One labelled value, marked in place when it changed. Proposals' Inbox cards draw these too (`config-proposal.tsx`). */
export function Field({ field }: { field: FormField }) {
  const was = field.code && field.was !== undefined ? <code className={CODE}>{field.was}</code> : field.was
  return (
    <div data-form-field={field.label} data-form-mark={field.mark} className={cn(ROW, "grid grid-cols-[minmax(7rem,10rem)_minmax(0,1fr)] gap-x-4 py-1.5", marked(field.mark) && MARKED)}>
      <dt className="text-ui text-muted-foreground">{field.label}</dt>
      <dd className="min-w-0 break-words text-ui">
        {field.value !== undefined ? field.code ? <code className={cn(CODE, "text-foreground")}>{field.value}</code> : <span className="text-foreground">{field.value}</span> : null}
        {field.detail ? <span className="block text-label text-faint">{field.detail}</span> : null}
        <Was mark={field.mark} was={was} />
      </dd>
    </div>
  )
}

function Block({ block, compared }: { block: PromptBlock; compared: boolean }) {
  const [open, setOpen] = useState(false)
  const quiet = compared && block.changed
  const noun = block.list ? "items" : "paragraphs"
  if (compared && !block.changed && !open && block.title) {
    return (
      <div data-form-block={block.key} data-form-folded>
        <button type="button" onClick={() => setOpen(true)} className="pressable flex w-full min-w-0 items-baseline gap-2 px-2 py-0.5 text-left hover:bg-fill-hover">
          <span className="shrink-0 text-label font-medium text-muted-foreground">{block.title}</span>
          <span className="min-w-0 flex-1 truncate text-label text-faint">
            {block.items.length} {block.items.length === 1 ? noun.slice(0, -1) : noun}, unchanged
          </span>
        </button>
      </div>
    )
  }
  const shown = foldRuns(block.items, compared, open)
  const body = shown.map((entry) => {
    if ("fold" in entry)
      return (
        <li key={`fold:${entry.at}`}>
          <button type="button" data-form-fold={entry.fold} onClick={() => setOpen(true)} className="pressable -mx-2 px-2 text-label text-faint hover:text-foreground">
            {entry.fold} unchanged {noun}
          </button>
        </li>
      )
    const { item } = entry
    const Tag = block.list ? "li" : "p"
    return (
      <Tag
        key={`${item.mark}:${entry.index}`}
        data-form-item={item.mark}
        className={cn("relative -mx-2 px-2 leading-relaxed", block.list && "flex gap-2", marked(item.mark) && MARKED)}
      >
        {block.list ? <span aria-hidden className="text-faint">•</span> : null}
        <span className="min-w-0 flex-1">
          <span className={cn("whitespace-pre-line", item.mark === "removed" ? "text-faint line-through decoration-faint/70" : quiet && item.mark === "same" ? "text-muted-foreground" : "text-foreground")}>{item.text}</span>
          {item.mark === "changed" ? <Was mark="changed" was={item.was} /> : item.mark === "added" ? <Was mark="added" /> : null}
        </span>
      </Tag>
    )
  })
  return (
    <div data-form-block={block.key} data-form-changed={block.changed || undefined} className="flex flex-col gap-1 px-2 text-ui">
      {block.title ? <h4 className="text-label font-medium text-muted-foreground">{block.title}</h4> : null}
      {block.list ? <ul className="flex flex-col gap-1">{body}</ul> : <div className="flex flex-col gap-2.5">{body}</div>}
    </div>
  )
}

function Trigger({ item }: { item: FormTrigger }) {
  const Icon = item.kind === "unread" ? CircleHelpIcon : TRIGGER_ICONS[item.kind]
  return (
    <li data-form-trigger={item.kind} data-form-item={item.mark} className={cn(ROW, "flex min-w-0 items-start gap-2.5 py-1.5", marked(item.mark) && MARKED)}>
      <Icon aria-hidden className={cn("mt-[3px] size-3.5 shrink-0", item.mark === "removed" ? "text-faint" : "text-muted-foreground")} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn("text-ui", item.mark === "removed" ? "text-faint line-through decoration-faint/70" : "text-foreground")}>{item.text}</span>
        {item.note && item.mark !== "removed" ? <span className="text-label text-faint">{item.note}</span> : null}
        {item.waits && item.mark !== "removed" ? <span className="text-label text-faint">{item.waits}</span> : null}
        {item.mark === "changed" || item.mark === "added" ? <Was mark={item.mark} was={item.was} /> : null}
      </div>
    </li>
  )
}

/** The gate, out of the way: a quiet disclosure, open by itself when the gate is what changed. */
function Details({ gate, open: initial, inline }: { inline: boolean; gate: NonNullable<ReturnType<typeof automationForm>["gate"]>; open: boolean }) {
  const [open, setOpen] = useState(initial)
  const command = gate.command
  return (
    <section aria-label={FORM_SECTIONS.details} data-form-section="details" data-form-changed={gate.changed || undefined} className="flex flex-col">
      {!inline && <button type="button" aria-expanded={open} data-form-details onClick={() => setOpen((value) => !value)} className="pressable flex w-fit items-center gap-1 px-2 py-1 text-label text-faint hover:text-foreground">
        <ChevronRightIcon aria-hidden className={cn("size-3 transition-transform duration-150 ease-[var(--ease-out)]", open && "rotate-90")} />
        {FORM_SECTIONS.details}
        {gate.changed && !open ? <span className="text-muted-foreground">· the gate changed</span> : null}
      </button>}
      <Collapse open={inline || open}>
        <dl className="flex flex-col pt-1">
          {command ? (
            <div data-form-field="Gate command" data-form-mark={command.mark} className={cn(ROW, "grid grid-cols-[minmax(7rem,10rem)_minmax(0,1fr)] gap-x-4 py-1.5", marked(command.mark) && MARKED)}>
              <dt className="text-ui text-muted-foreground">Gate command</dt>
              <dd className="flex min-w-0 flex-col gap-1">
                <code data-form-gate className={cn("block bg-raised px-2 py-1.5 font-mono text-code break-all whitespace-pre-wrap", command.mark === "removed" ? "text-faint line-through" : "text-foreground")}>{command.text}</code>
                {command.mark === "changed" && command.was !== undefined ? (
                  <span data-form-was className="text-label text-faint">
                    Was <code className="font-mono text-code line-through decoration-faint/70">{command.was}</code>
                  </span>
                ) : command.mark === "added" ? (
                  <Was mark="added" />
                ) : null}
                <span className="text-label text-faint">Runs first in the project folder: exit 0 runs, exit 1 skips quietly.</span>
              </dd>
            </div>
          ) : null}
          {gate.fields.map((field) => (
            <Field key={field.label} field={field} />
          ))}
        </dl>
      </Collapse>
    </section>
  )
}

/**
 * What a proposal, or a definition changed since it was approved, asks the person to approve, as the form: a create
 * whole, led by whether approving it turns it on (and when it then runs) or leaves it off, a change with what changed
 * marked in place, a delete as what goes. Turning on one never approved approves all it says, and says so.
 */
export function DefinitionChange({
  change,
  before,
  after,
  settled = false,
  startOff = false,
  nameOf,
  className,
}: {
  change: "create" | "update" | "delete" | "enable"
  before?: JsonValue
  after?: JsonValue
  /** Decided already: its settings fold under the prompt and triggers, a press away. */
  settled?: boolean
  /** A create its agent asked to leave off once approved: its lead says it stays off, not that it turns on. */
  startOff?: boolean
  nameOf?: (handle: string) => string | undefined
  className?: string
}) {
  const nothing = useMemo(() => before !== undefined && after !== undefined && !automationForm(after, before, { harnessLabel }).changed, [before, after])
  if (change === "enable" && (after === undefined || nothing))
    return <p data-form-lead className={cn("text-label text-muted-foreground", className)}>Nothing changed since you approved it; it starts running on its own, as its triggers say.</p>
  if (nothing) return <p data-form-lead className={cn("text-label text-muted-foreground", className)}>Nothing changes.</p>
  const lead =
    change === "delete"
      ? "Deleting it removes all of this:"
      : change === "enable"
        ? before === undefined
          ? "Never approved: turning it on approves all it says."
          : "Turning it on approves what changed since you approved it:"
        : change === "update" && before === undefined
          ? "Never approved: approving approves all it says."
          : change === "create" && !settled
            ? createApprovalWords(after, startOff)
            : undefined
  const shown = change === "delete" ? before : after
  const compare = change === "update" || change === "enable" ? before : undefined
  return (
    <div className={cn("flex flex-col gap-3", className)}>
      {lead ? <p data-form-lead data-form-starts={change === "create" ? (startOff ? "off" : "on") : undefined} className="px-2 text-label text-muted-foreground">{lead}</p> : null}
      <AutomationFormView
        after={shown}
        {...(compare !== undefined && { before: compare })}
        fold={compare !== undefined ? "unchanged" : settled ? "settings" : "none"}
        showName={change === "create" || change === "delete"}
        {...(nameOf && { nameOf })}
        className={change === "delete" ? "opacity-70" : undefined}
      />
    </div>
  )
}
