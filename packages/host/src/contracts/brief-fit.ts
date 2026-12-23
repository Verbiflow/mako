import type { z } from "zod"
import { BRIEF_ITEM_LIMIT, BRIEF_LIST_LIMIT, BRIEF_OBJECTIVE_LIMIT, BriefSchema, ChildSpecSchema, type Brief, type ChildSpec, type DecisionPacket } from "./agents.js"

/*
 * A brief's limits are the same where a start is checked and where its Fin's record is kept (`BriefSchema`), so a
 * start that was taken is never refused later. A lead hands over as much as the work needs: what goes over an item's
 * or a list's limit is carried whole into the objective, and only a brief over its total is refused, up front.
 */

/**
 * Every field of a brief together: an objective at its limit and as much again in its lists, about 100,000 tokens. A
 * brief longer than that belongs in a file the Fin reads (`files`).
 */
export const BRIEF_TOTAL_LIMIT = 400_000

/** What a brief's record keeps: an item of a list, an output and a goal each hold `item`, a packet's `sourceRef` 512. */
export interface BriefLimits { item: number; goal: number }
const LIMITS: BriefLimits = { item: BRIEF_ITEM_LIMIT, goal: BRIEF_ITEM_LIMIT }
/**
 * What a host from before long brief items keeps (`AgentsCapabilities.longBriefs` absent): a Fin placed there gets
 * what's over these carried into its objective, so its start isn't refused there once it was taken here.
 */
export const EARLIER_BRIEF_LIMITS: BriefLimits = { item: 2_000, goal: 4_000 }
const SOURCE_REF_LIMIT = 512

/** Characters a brief holds in all, every field and item together. */
export function briefLength(brief: AskedBrief): number {
  const { packet } = brief
  return [brief.objective, ...brief.doneWhen ?? [], ...brief.boundaries ?? [], brief.output ?? "", packet?.goal ?? "", ...packet?.decisions ?? [], ...packet?.rejected ?? [], ...packet?.patterns ?? [], packet?.sourceRef ?? ""]
    .reduce((sum, text) => sum + text.length, 0)
}

/** A brief as a start's caller wrote it: the tool's schema holds no lengths, so any item may be blank or long. */
export interface AskedBrief {
  objective: string
  doneWhen?: readonly string[]
  boundaries?: readonly string[]
  output?: string
  packet?: { goal?: string; decisions?: readonly string[]; rejected?: readonly string[]; patterns?: readonly string[]; sourceRef?: string }
}

/** A brief that fits its record, and what of it was carried into the objective to fit, in words for the start's answer. */
export type FittedBrief = { brief: Brief; carried?: string } | { refused: string }

const count = (n: number) => n.toLocaleString("en-US")

/**
 * A start's brief made to fit what its Fin's record keeps (`BriefSchema`), checked before anything is created. Blank
 * items go. An item over its limit, or past its list's limit, is carried whole into the objective under its list's
 * name, as an output, goal or source over theirs is: the Fin reads every word its lead wrote, and the answer says what
 * moved. Only a brief too long in all, or with no objective, is refused, naming the field and its limit.
 */
export function fitBrief(asked: AskedBrief, limits: BriefLimits = LIMITS): FittedBrief {
  const carried: string[] = []
  const sections: string[] = []
  const carry = (field: string, heading: string, items: readonly string[], why: string) => {
    sections.push(`${heading} (carried here whole: ${why}):\n${items.map((item) => `- ${item}`).join("\n")}`)
    carried.push(`${field} (${why})`)
  }
  const list = (field: string, heading: string, items: readonly string[] | undefined): string[] | undefined => {
    const given = (items ?? []).filter((item) => item.trim())
    const fits = given.filter((item) => item.length <= limits.item)
    const kept = fits.slice(0, BRIEF_LIST_LIMIT)
    const long = given.filter((item) => item.length > limits.item)
    const past = fits.slice(BRIEF_LIST_LIMIT)
    if (long.length) carry(field, heading, long, `${long.length === 1 ? "an item" : `${long.length} items`} over ${count(limits.item)} characters`)
    if (past.length) carry(field, heading, past, `${past.length} past its ${BRIEF_LIST_LIMIT} items`)
    return kept.length ? kept : undefined
  }
  const single = (field: string, heading: string, text: string | undefined, limit: number): string | undefined => {
    if (!text?.trim()) return undefined
    if (text.length <= limit) return text
    carry(field, heading, [text], `over ${count(limit)} characters`)
    return undefined
  }
  if (!asked.objective.trim()) return { refused: "brief.objective is empty: say what the Fin is to do." }
  const doneWhen = list("doneWhen", "Done when", asked.doneWhen)
  const boundaries = list("boundaries", "Boundaries", asked.boundaries)
  const output = single("output", "Your report carries", asked.output, limits.item)
  const given = asked.packet
  const goal = single("packet.goal", "Goal", given?.goal, limits.goal)
  const decisions = list("packet.decisions", "Decisions & why", given?.decisions)
  const rejected = list("packet.rejected", "Rejected alternatives (do not re-introduce)", given?.rejected)
  const patterns = list("packet.patterns", "Reference patterns / non-goals", given?.patterns)
  const sourceRef = single("packet.sourceRef", "Source context", given?.sourceRef, SOURCE_REF_LIMIT)
  const packet: DecisionPacket = { ...(goal && { goal }), ...(decisions && { decisions }), ...(rejected && { rejected }), ...(patterns && { patterns }), ...(sourceRef && { sourceRef }) }
  const objective = [asked.objective, ...sections].join("\n\n")
  const brief: Brief = {
    objective,
    ...(doneWhen && { doneWhen }),
    ...(boundaries && { boundaries }),
    ...(output && { output }),
    ...(Object.keys(packet).length > 0 && { packet }),
  }
  const total = briefLength(brief)
  if (total > BRIEF_TOTAL_LIMIT)
    return { refused: `The brief is ${count(total)} characters in all; one holds at most ${count(BRIEF_TOTAL_LIMIT)}. Put the rest in a file and name it in files.` }
  if (objective.length > BRIEF_OBJECTIVE_LIMIT)
    return { refused: `brief.objective is ${count(objective.length)} characters${sections.length ? ` with what was carried into it (${carried.join(", ")})` : ""}; it holds at most ${count(BRIEF_OBJECTIVE_LIMIT)}. Put the rest in a file and name it in files.` }
  // The record's own schema has the last word, so what passes here is what's kept.
  const kept = BriefSchema.safeParse(brief)
  if (!kept.success) return { refused: issueWords(kept.error.issues, "brief") }
  return { brief: kept.data, ...(carried.length > 0 && { carried: `Part of its brief was over a limit, so it went whole into the objective, where the Fin reads it: ${carried.join("; ")}.` }) }
}

/**
 * Why what a start asked for can't be kept as its Fin's record (`ChildSpecSchema`), or undefined when it can: checked
 * when the start is taken, so it's refused then, naming the field and its limit, never after it was accepted.
 */
export function askedRefusal(asked: Omit<ChildSpec, "harness"> & { harness?: string }): string | undefined {
  const parsed = ChildSpecSchema.safeParse(asked)
  return parsed.success ? undefined : issueWords(parsed.error.issues)
}

function issueWords(issues: readonly z.core.$ZodIssue[], under?: string): string {
  return issues.slice(0, 3).map((issue) => {
    // An item's index reads as boundaries[0], as the caller wrote the list.
    const field = [under, ...issue.path.map(String)].filter(Boolean).join(".").replace(/\.(\d+)(?=\.|$)/g, "[$1]")
    if (issue.code === "too_big") return `${field} is over its limit of ${count(Number(issue.maximum))} ${issue.origin === "array" ? "items" : "characters"}.`
    if (issue.code === "too_small") return `${field} is empty.`
    return `${field}: ${issue.message}.`
  }).join(" ")
}
