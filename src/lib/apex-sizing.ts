import { FIN_WORD } from "@mako/host/contracts/agents"

/** What the description field asks on every New Apex form: the area an Apex owns, never a task. */
export const AREA_LABEL = "What area does this own?"

/** Areas an Apex might own, after the person's own projects. */
const EXAMPLE_AREAS = ["Mobile app", "Billing", "Releases"]

/**
 * How big an Apex is, as every New Apex form says it: "An Apex owns an ongoing area, like api, Billing or Releases. A
 * one-off task is just a Thread." Three examples, the person's own projects first where they have some; `first`
 * is the name field's placeholder.
 */
export function sizingLine(projects: readonly string[]) {
  const named = [...new Set(projects.map((name) => name.trim()).filter(Boolean))].slice(0, 2)
  const examples = [...named, ...EXAMPLE_AREAS.filter((area) => !named.includes(area))].slice(0, 3)
  return { line: `An Apex owns an ongoing area, like ${examples[0]}, ${examples[1]} or ${examples[2]}. A one-off task is just a Thread.`, first: examples[0]! }
}

/** Promote folder to Apex's line: "Its 3 Threads become this Apex's Fins, with their history." */
export function gatheredWords(count: number): string {
  return count === 1 ? `Its Thread becomes this Apex's ${FIN_WORD}, with its history.` : `Its ${count} Threads become this Apex's ${FIN_WORD}s, with their history.`
}
