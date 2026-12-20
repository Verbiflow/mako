import { useEffect, useState, type ReactNode } from "react"
import { CheckIcon, XIcon } from "lucide-react"
import type { ConfigProposalView, ProposalKind } from "@mako/host/contracts/config-proposals"
import { Field, MARKED, Was } from "@/components/automations/automation-form-view"
import { foldRuns, marked, type FormItem } from "@/lib/automation-form"
import { projectName } from "@/lib/automation-words"
import { proposalForm } from "@/lib/proposal-form"
import { homeRelative } from "@/lib/skill-matrix"
import { cn } from "@/lib/utils"
import { decideConfigProposal, readConfigProposal } from "@/state/config-proposals"
import { upperFirst } from "@/lib/format"

const BUTTON = "pressable flex h-7 items-center gap-1.5 px-2.5 text-label transition-colors disabled:opacity-50 [&_svg]:size-3"

/** Where a proposal applies, as its card's first words say it. */
function whereWords(view: ConfigProposalView): string {
  switch (view.of) {
    case "skill":
      return view.scope === "you" ? "Your skills, on every device" : "This project's skills"
    case "mcp":
      return view.scope === "you" ? `MCP server ${view.target}, for every Thread` : `MCP server ${view.target}, for this project's Threads`
    case "rule":
      return upperFirst(view.target)
    case "hook":
      return `Hook ${view.target}, ${view.scope === "you" ? "in your settings" : "in this project's files"}`
    case "memory":
      return `Lessons on ${view.target}, ${view.scope === "you" ? "remembered for you" : "remembered in this folder"}`
  }
}

/** What a stale one says when its kind gave no note. */
const STALE = { skill: "the skill", mcp: "the server", rule: "these rules", hook: "the file", memory: "these lessons" } as const satisfies Record<Exclude<ProposalKind, "automation">, string>

/** Inline code as the transcript's prose draws it (`.mako-prose code`): a touch smaller than the words around it. */
const INLINE_CODE = "bg-raised px-[0.34em] py-[0.08em] font-mono text-[0.88em] [box-decoration-break:clone]"

/** Inline code (`pnpm test`) as code, and bold's stars dropped: the rest of a rule or a paragraph reads as written. */
function Inline({ text }: { text: string }) {
  const parts = text.split(/(`[^`\n]+`)/g)
  return (
    <>
      {parts.map((part, index) =>
        part.length > 2 && part.startsWith("`") && part.endsWith("`") ? (
          <code key={index} className={INLINE_CODE}>
            {part.slice(1, -1)}
          </code>
        ) : (
          part.replace(/\*\*(.+?)\*\*/g, "$1")
        ),
      )}
    </>
  )
}

/** A paragraph of a skill's instructions: a heading's marks and a list's dashes read as a title and bullets. */
function Paragraph({ text }: { text: string }) {
  return (
    <>
      {text.split("\n").map((line, index) => {
        const heading = /^#{1,6}\s+(.*)$/.exec(line)
        if (heading) return <span key={index} className="block font-medium"><Inline text={heading[1] ?? ""} /></span>
        const item = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line)
        if (item)
          return (
            <span key={index} className="flex gap-2">
              <span aria-hidden className="text-faint">•</span>
              <span className="min-w-0 flex-1"><Inline text={item[1] ?? ""} /></span>
            </span>
          )
        return <span key={index} className="block"><Inline text={line} /></span>
      })}
    </>
  )
}

/** A rule or a paragraph, marked in place as the automation form marks one: what it was struck under it, a removed one struck. */
function ProseItem({ item, unit, lead }: { item: FormItem; unit: "rule" | "paragraph"; lead?: string }) {
  const removed = item.mark === "removed"
  const Text = unit === "rule" ? Inline : Paragraph
  return (
    <div data-form-item={item.mark} className={cn("relative -mx-2 px-2 py-1 leading-relaxed", marked(item.mark) && MARKED)}>
      <div>
        {lead ? <span data-proposal-lead className="text-muted-foreground">{lead} </span> : null}
        <span className={cn(removed ? "text-faint line-through decoration-faint/70" : "text-foreground")}>
          <Text text={item.text} />
        </span>
      </div>
      {item.mark === "changed" && item.was !== undefined ? <Was mark="changed" was={<Inline text={item.was} />} /> : null}
    </div>
  )
}

/** A skill's paragraphs: unchanged runs of more than two fold to a line that opens them, as the automation form folds them. */
function Paragraphs({ items, compared }: { items: FormItem[]; compared: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <section aria-label="What it says" data-form-section="prose" className="flex flex-col gap-1.5">
      <h3 className="px-2 text-ui font-medium text-foreground">What it says</h3>
      <div className="flex flex-col gap-1.5 px-2 text-ui">
        {foldRuns(items, compared, open).map((entry) =>
          "fold" in entry ? (
            <button key={`fold:${entry.at}`} type="button" data-form-fold={entry.fold} onClick={() => setOpen(true)} className="pressable -mx-2 w-fit px-2 text-left text-label text-faint hover:text-foreground">
              {entry.fold} unchanged paragraphs
            </button>
          ) : (
            <ProseItem key={`${entry.item.mark}:${entry.index}`} item={entry.item} unit="paragraph" />
          ),
        )}
      </div>
    </section>
  )
}

/** The rules a change leaves as they are, folded under it: a press shows them, quiet. */
function KeptRules({ rules }: { rules: string[] }) {
  const [open, setOpen] = useState(false)
  if (!rules.length) return null
  const words = `${rules.length} other ${rules.length === 1 ? "rule stays" : "rules stay"} as ${rules.length === 1 ? "it is" : "they are"}`
  if (!open)
    return (
      <button type="button" data-proposal-kept={rules.length} onClick={() => setOpen(true)} className="pressable w-fit px-2 text-left text-label text-faint hover:text-foreground">
        {words}
      </button>
    )
  return (
    <ul data-proposal-kept={rules.length} className="flex flex-col gap-1 px-2 text-ui text-muted-foreground">
      {rules.map((rule, index) => (
        <li key={index} className="flex gap-2 leading-relaxed">
          <span aria-hidden className="text-faint">•</span>
          <span className="min-w-0 flex-1"><Inline text={rule} /></span>
        </li>
      ))}
    </ul>
  )
}

/** What the proposal does, as a form: a rule as prose, a skill's fields and paragraphs, a server's or a hook's settings. */
function ProposalBody({ view }: { view: ConfigProposalView }) {
  const read = proposalForm(view)
  const rules = read.prose?.unit === "rule" ? read.prose.items : undefined
  if (rules) {
    const single = rules.length === 1
    return (
      <div data-proposal-form="rule" className="flex flex-col gap-1.5">
        {!single ? <p data-proposal-lead className="px-2 text-label text-muted-foreground">{read.lead}</p> : null}
        <div className="flex flex-col gap-0.5 px-2 text-ui">
          {rules.map((item, index) => (
            <ProseItem key={`${item.mark}:${index}`} item={item} unit="rule" {...(single && { lead: read.lead })} />
          ))}
        </div>
        <KeptRules rules={read.kept} />
      </div>
    )
  }
  return (
    <div data-proposal-form={view.of} className="flex flex-col gap-3">
      <p data-proposal-lead className="px-2 text-label text-muted-foreground">{read.lead}</p>
      {read.nothing ? null : (
        <div className={cn("flex flex-col gap-4", read.removes && "opacity-70")}>
          {read.fields.length ? (
            <dl className="flex flex-col gap-px">
              {read.fields.map((field) => (
                <Field key={field.label} field={field} />
              ))}
            </dl>
          ) : null}
          {read.prose?.items.length ? <Paragraphs items={read.prose.items} compared={read.compared} /> : null}
        </div>
      )}
    </div>
  )
}

/**
 * An agent's proposal to change a skill, a server on Mako's MCP list, a rule layer or a harness's hook, beyond its own
 * Thread: where it applies (the project by name, its folder in the tooltip), why in its words, the change as a form
 * marked in place (`proposalForm`), and Approve or Decline, which decide the proposal itself (and so settle its ask). A
 * server's values are never on it: the names it needs, which the person gives on their own card once it's in place.
 * `fallback` is the ask's own answers until the proposal is read, or once the host keeps none.
 */
export function ConfigProposalCard({ of, proposal: id, fallback, actions }: { of: Exclude<ProposalKind, "automation">; proposal: string; fallback: ReactNode; actions?: ReactNode }) {
  const [view, setView] = useState<ConfigProposalView | null | undefined>(undefined)
  const [sending, setSending] = useState<"approve" | "decline" | null>(null)
  useEffect(() => {
    let live = true
    void readConfigProposal(of, id).then((read) => { if (live) setView(read) }, () => { if (live) setView(null) })
    return () => { live = false }
  }, [of, id])
  if (!view) return fallback
  const decide = async (approve: boolean) => {
    setSending(approve ? "approve" : "decline")
    const decided = await decideConfigProposal(of, id, approve)
    if (decided) setView(decided)
    else setSending(null)
  }
  const pending = view.status === "pending"
  const where = view.path ? homeRelative(view.path) : undefined
  return (
    <div data-config-proposal={view.id} data-proposal-of={view.of} data-proposal-status={view.status} className="flex flex-col gap-2">
      <p className="text-label text-faint">
        <span className={cn("font-medium", pending ? "text-attention" : "text-muted-foreground")} title={view.project ? undefined : where}>{whereWords(view)}</span>
        {view.project ? (
          <>
            <span aria-hidden> · </span>
            <span data-proposal-project title={where ?? homeRelative(view.project)} className="text-muted-foreground">{projectName(view.project)}</span>
          </>
        ) : null}
      </p>
      {view.why ? <p data-proposal-why className="text-ui text-muted-foreground">{view.why}</p> : null}
      <ProposalBody view={view} />
      {view.secrets?.length ? <p data-proposal-secrets className="text-label text-faint">It needs {view.secrets.join(", ")}: you give {view.secrets.length === 1 ? "it" : "them"} on {view.secrets.length === 1 ? "its" : "their"} own card once it's on the list, never here.</p> : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {pending ? (
          <>
            <button type="button" data-proposal-decide="approve" disabled={sending !== null} className={cn(BUTTON, "bg-foreground text-background hover:opacity-90")} onClick={() => void decide(true)}>
              <CheckIcon />
              {view.change === "delete" ? "Remove" : "Approve"}
            </button>
            <button type="button" data-proposal-decide="decline" disabled={sending !== null} className={cn(BUTTON, "bg-fill-hover text-foreground hover:bg-fill-selected")} onClick={() => void decide(false)}>
              <XIcon />
              Decline
            </button>
          </>
        ) : (
          <span className="text-label text-faint">{view.status === "approved" ? "Approved" : view.status === "declined" ? "Declined" : view.status === "stale" ? (view.note ?? `Not applied: ${STALE[view.of]} changed since`) : "Expired"}</span>
        )}
        {actions}
      </div>
    </div>
  )
}
