import type { ConfigProposalView } from "@mako/host/contracts/config-proposals"
import { compareItems, type FormField, type FormItem } from "@/lib/automation-form"

/**
 * A rule, skill, server, hook or lessons proposal as its Inbox card reads it: a lead that says what it does in words ("Adds a
 * rule:"), its settings as labelled fields and its prose as rules or paragraphs, each marked in place against what it
 * said before (the automation form's marks, `automation-form.ts`). Never a file's lines.
 */
export interface ProposalFormRead {
  lead: string
  fields: FormField[]
  /** Rules or paragraphs; for rules, only those that change, with the rest as `kept`. */
  prose?: { unit: "rule" | "paragraph"; items: FormItem[] }
  /** The rules it leaves as they are, which the card folds under what changes. */
  kept: string[]
  /** Whether fields and prose are marked against before (a change), or shown whole (an add, a removal). */
  compared: boolean
  /** It removes what it shows. */
  removes: boolean
  /** It changes nothing it shows. */
  nothing: boolean
}

const NOUN = { skill: "skill", mcp: "server", hook: "hook" } as const

function count(n: number, noun: string): string {
  return n === 1 ? `a ${noun}` : `${n} ${noun}s`
}

/** "Adds a rule:", "Changes a rule:", "Removes 2 rules:", or "Changes these rules:" for a mix. */
function ruleLead(changed: readonly FormItem[]): string {
  const marks = new Set(changed.map((item) => item.mark))
  if (marks.size !== 1) return "Changes these rules:"
  const verb = marks.has("added") ? "Adds" : marks.has("removed") ? "Removes" : "Changes"
  return `${verb} ${count(changed.length, "rule")}:`
}

/** A merge of lessons: the older ones it folds in stay, marked replaced, so the card says so. */
function lessonLead(changed: readonly FormItem[]): string {
  const older = changed.filter((item) => item.mark === "removed").length
  if (!older) return "Keeps this lesson:"
  return `Keeps one lesson for ${older === 1 ? "an older one" : `${older} older ones`}, which stay, marked replaced:`
}

function lead(view: ConfigProposalView): string {
  if (view.of === "rule" || view.of === "memory") return ""
  const noun = NOUN[view.of]
  switch (view.change) {
    case "create":
      return view.of === "mcp" ? "Adds this server to Mako's list:" : `Adds this ${noun}:`
    case "update":
      return `Changes this ${noun}, marked where it differs:`
    case "delete":
      return view.of === "mcp" ? "Takes this server off Mako's list:" : `Removes this ${noun}:`
    case "enable":
      return `Turns this ${noun} on:`
  }
}

export function proposalForm(view: ConfigProposalView): ProposalFormRead {
  const { form } = view
  const removes = view.change === "delete"
  if (form.prose?.unit === "rule") {
    const items = compareItems(form.prose.before, form.prose.after)
    const changed = items.filter((item) => item.mark !== "same")
    const kept = items.filter((item) => item.mark === "same").map((item) => item.text)
    return { lead: changed.length ? (view.of === "memory" ? lessonLead(changed) : ruleLead(changed)) : "It already says this.", fields: [], prose: { unit: "rule", items: changed }, kept, compared: true, removes: false, nothing: changed.length === 0 }
  }
  const compared = view.change === "update" || view.change === "enable"
  const fields: FormField[] = form.fields.flatMap((field): FormField[] => {
    const value = removes ? (field.before ?? field.after) : (field.after ?? (compared ? undefined : field.before))
    const code = field.code ? { code: true } : {}
    if (!compared) return value === undefined ? [] : [{ label: field.label, value, mark: "same", ...code }]
    if (field.before === undefined) return [{ label: field.label, value: field.after ?? "", mark: "added", ...code }]
    if (field.after === undefined) return [{ label: field.label, was: field.before, mark: "removed", ...code }]
    return [{ label: field.label, value: field.after, mark: field.before === field.after ? "same" : "changed", ...(field.before !== field.after && { was: field.before }), ...code }]
  })
  const prose = form.prose
    ? { unit: "paragraph" as const, items: compared ? compareItems(form.prose.before, form.prose.after) : (removes ? form.prose.before : form.prose.after).map((text): FormItem => ({ text, mark: "same" })) }
    : undefined
  const nothing = compared && fields.every((field) => field.mark === "same") && (prose?.items.every((item) => item.mark === "same") ?? true)
  return { lead: nothing ? "Nothing changes." : lead(view), fields, ...(prose && { prose }), kept: [], compared, removes, nothing }
}
