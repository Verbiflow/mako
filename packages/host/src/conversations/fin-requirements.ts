import { randomUUID } from "node:crypto"
import { z } from "zod"
import { pullKey, pullRef, type AgentRefused, type Report, type ThreadParent } from "../contracts/agents.js"
import { FinRequirementSchema, FinRequirementsSchema, type FinRequirement } from "../contracts/fin-requirements.js"
import type { PullReading } from "../contracts/pull-waits.js"
import type { ThreadStore } from "../threads/index.js"
import type { PullWait } from "./pull-watch.js"

/** Only an existing child can be a prerequisite. A gate never follows a reused name or a queued placeholder. */
export const GateSchema = z.lazy(() => z.object({ child: z.string(), token: z.string(), need: FinRequirementSchema }))
export type Gate = z.infer<typeof GateSchema>
type Check = { waiting: string } | { refused: string } | undefined
type Source = Pick<ThreadStore, "hasReport" | "reportsOf" | "answerOf" | "asideOf" | "questionSuperseded">

export function sameRequirements(first?: FinRequirement[], next?: FinRequirement[]): boolean {
  if (!first || !next) return first === next
  const a = FinRequirementsSchema.safeParse(first)
  const b = FinRequirementsSchema.safeParse(next)
  return a.success && b.success && JSON.stringify(a.data) === JSON.stringify(b.data)
}

function conflict(why: string): AgentRefused {
  return { refused: "conflict", why }
}

export function bindGates(needs: FinRequirement[], resolve: (fin: string) => ThreadParent | undefined, store: Source, canRead: boolean) {
  const bound: { name: string; gate: Gate }[] = []
  const seen = new Map<string, string>()
  for (const need of needs) {
    const edge = resolve(need.fin)
    if (!edge || edge.placed || edge.remote) return conflict("Each requirement must name one of your existing local Fins. A queued start cannot supply evidence.")
    if (need.kind === "merge" && !canRead) return conflict("This host cannot verify a GitHub merge. Start where the pull request can be read.")
    if (need.kind === "decision") {
      const report = store.reportsOf(edge.child).find(item => item.id === need.report)
      if (!report?.retainsQuestion || report.implicit || !report.options?.some(item => item.label === need.option) ||
        report.options.filter(item => item.label.trim().toLowerCase() === need.option.trim().toLowerCase()).length !== 1)
        return conflict("Use the exact retained report ID and an unambiguous option label from agents_read on that Fin.")
      if (report.decides === "person" && need.by !== "person") return conflict("Only the person can answer that question.")
    }
    const subject = need.kind === "test-run" ? need.clientKey : need.kind === "decision" ? need.report : need.kind === "file" ? need.ref : need.kind === "merge" ? need.url : need.revision
    const key = JSON.stringify([edge.child, need.kind, subject])
    const identity = JSON.stringify({ ...need, fin: edge.child })
    if (seen.has(key)) {
      if (seen.get(key) !== identity) return conflict("Use one outcome per decision, file or pull request.")
      continue
    }
    seen.set(key, identity)
    bound.push({ name: edge.name, gate: { child: edge.child, token: randomUUID(), need } })
  }
  return bound
}

/** Undefined while the report is missing, null if the named receipt cannot match. */
export function testRunReceipt(child: string, need: { clientKey: string; ref: string }, store: Source) {
  const id = `report:${child}:${need.clientKey}`
  // Waiting rows refresh often. Check the indexed ID before loading a producer's history.
  if (!store.hasReport(id)) return
  const report = store.reportsOf(child).find(item => item.id === id)
  if (!report) return null
  const item = !report.implicit && (report.status === "progress" || report.status === "done")
    ? report.artifacts?.find(item => item.kind === "test-run" && item.ref === need.ref) : undefined
  return item ?? null
}

export function testRun({ child, need }: Gate, store: Source) {
  if (need.kind !== "test-run") return
  const item = testRunReceipt(child, need, store)
  return item && { fin: need.fin, kind: item.kind, ref: item.ref, label: item.label }
}

/** A choice is a durable receipt of an actual selection. Free text and undelivered claims cannot satisfy it. */
export function evidence(gate: Gate, store: Source, latest: Report | undefined, done: boolean, merges: MergeChecks): Check {
  const { child, need } = gate
  if (need.kind === "test-run") {
    // A later progress update must not erase the release, even after a restart.
    const item = testRunReceipt(child, need, store)
    if (item === undefined) return done ? { refused: "Finished without the named test run." } : { waiting: `Waiting for test run ${need.ref}` }
    if (!item) return { refused: "The named report did not supply the requested test run. Check the result." }
    return
  }
  if (need.kind === "decision") {
    if (store.questionSuperseded(child, need.report)) return { refused: "The question was superseded. Use the replacement report." }
    if (store.asideOf(need.report)) return { refused: "The decision was set aside. Use the current question." }
    const answer = store.answerOf(need.report)
    if (!answer?.delivered) return { waiting: `Needs “${need.option}” from ${need.by === "person" ? "the person" : "the Apex"}` }
    if (answer.child !== child || answer.choice !== need.option || answer.by !== (need.by === "apex" ? "lead" : "person"))
      return { refused: "A different choice or decision maker answered the question. Review the result." }
    return
  }
  const explicit = latest?.status === "done" && !latest.implicit
  if (need.kind === "file") {
    if (explicit && latest.artifacts?.some(item => item.kind === "file" && item.ref === need.ref && item.sha256 === need.sha256)) return
    const file = need.ref.split(/[\\/]/).at(-1)?.replace(/\s+/g, " ").slice(0, 100) || "file"
    return done ? { refused: `The final report lacks ${file} at SHA-256 ${need.sha256}. Request a corrected file artifact.` } : { waiting: `Needs ${file} at SHA-256 ${need.sha256} in the final report` }
  }
  if (need.kind === "commit") {
    if (explicit && latest.artifacts?.some(item => item.kind === "commit" && item.ref === need.revision)) return
    return done ? { refused: `The final report lacks commit ${need.revision}. Request a corrected report.` } : { waiting: `Needs commit ${need.revision} in the final report` }
  }
  const label = need.url.slice("https://github.com/".length).replace("/pull/", "#")
  if (!explicit || !latest.artifacts?.some(item => item.kind === "pull-request" && item.ref === need.url))
    return done ? { refused: `The final report lacks ${label}. Request the exact pull request URL.` } : { waiting: `Needs ${label} in the final report and a merge at ${need.head}` }
  return merges.check(gate, latest.id, `Waiting for ${label} to merge at ${need.head}`)
}

interface Watch {
  report: string
  result?: "merged" | { refused: string }
}

/** The pull reader supplies the URL, current head and state together. Reverify on restart.
 * A read in flight belongs only to the original queue row and report, even on cancel and retry. */
export class MergeChecks {
  private readonly watches = new Map<string, Watch>()

  check(gate: Gate, report: string, waiting: string): Check {
    const watch = this.watches.get(gate.token)
    if (watch?.report === report && watch.result) return watch.result === "merged" ? undefined : watch.result
    return { waiting }
  }

  waits(entries: { gate: Gate; latest: Report; cwd: string }[], changed: () => void): PullWait[] {
    const live = new Set(entries.map(entry => entry.gate.token))
    for (const token of this.watches.keys()) if (!live.has(token)) this.watches.delete(token)
    return entries.flatMap(({ gate, latest, cwd }): PullWait[] => {
      const { need, token } = gate
      if (need.kind !== "merge") return []
      const ref = pullRef(need.url)
      if (!ref?.repository) return []
      const key = pullKey(ref)
      const previous = this.watches.get(token)
      const watch: Watch = previous?.report === latest.id ? previous : { report: latest.id }
      this.watches.set(token, watch)
      if (watch.result) return []
      const observed = (reading: PullReading | null) => {
        if (this.watches.get(token) !== watch || watch.result) return
        if (!reading) watch.result = { refused: "GitHub could not verify this pull request. Check access and retry." }
        else if (reading.url !== need.url || reading.head !== need.head) watch.result = { refused: "The pull request URL or head changed. Verify the new revision." }
        else if (reading.state === "closed") watch.result = { refused: "The pull request closed without merging. Review the replacement." }
        else if (reading.state === "merged") watch.result = "merged"
        if (watch.result) changed()
      }
      return [{ key: token, child: gate.child, report: latest.id, since: latest.at, pull: need.url, pullKey: key,
        target: { key, repository: ref.repository, number: ref.number, cwd }, until: "merge", observed }]
    })
  }
}
