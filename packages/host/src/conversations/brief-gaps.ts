import { homedir } from "node:os"
import type { AgentsStartInput } from "../contracts/agent-tools.js"
import { FIN_WORD } from "../contracts/agents.js"

/** Roles that read and judge, and leave the files as they are. */
const READERS: ReadonlySet<string> = new Set(["reviewer", "verifier", "researcher"])

/**
 * What a brief that was taken still lacks, as one line of its start's answer: the lead can send it on, and nothing was
 * refused. Only what a host can see and what reworked past Fins (docs/access-and-steering.md, "What a Fin starts with").
 * `beside`: the lead's Fins at work that may edit the same checkout. `away`: where it runs, when that isn't here.
 */
export function briefGaps(input: AgentsStartInput, beside: readonly string[], away?: string): string | undefined {
  const writes = !READERS.has(input.role ?? "") && Boolean(input.workspace || input.touches?.length)
  const brief = input.brief
  const text = [brief.objective, ...(brief.doneWhen ?? []), ...(brief.boundaries ?? []), brief.output ?? ""].join("\n")
  const local = away ? localPaths(text) : []
  const gaps = [
    writes && !brief.doneWhen?.length ? "it has no doneWhen, so it decides itself when it's done" : undefined,
    writes && !input.touches?.length && beside.length ? `it has no touches, so Mako can't tell whether it edits what ${beside.slice(0, 3).map((name) => `fin:${name}`).join(", ")} edits` : undefined,
    local.length ? `it runs on ${away}, where ${local.slice(0, 2).join(" and ")} ${local.length === 1 ? "isn't" : "aren't"} there to read` : undefined,
  ].filter((gap) => gap !== undefined)
  return gaps.length ? `The brief went as it is, but ${gaps.join("; ")}. If the ${FIN_WORD} needs that, agents_send it once.` : undefined
}

/** The paths of this computer's home that `text` names: nothing elsewhere has them. */
function localPaths(text: string): string[] {
  const home = homedir().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return [...new Set(text.match(new RegExp(`${home}/[^\\s"'\`),;]+`, "g")) ?? [])]
}
