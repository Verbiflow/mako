import { errorMessage } from "../base/error-message.js"
import { hostWarn } from "../base/host-log.js"
import type { AccessTier } from "../contracts/access.js"
import type { HarnessLimit } from "../contracts/account-usage.js"
import { edgeStopped, pullKey, pullRef, type Report } from "../contracts/agents.js"
import type { PullReading } from "../contracts/pull-waits.js"
import type { PullTarget } from "../git/index.js"
import type { ThreadStore } from "../threads/index.js"
import type { AgentsDeps } from "./agent-deps.js"
import { namedUuid } from "./cloud-moves.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import { PULL_UPKEEP_EVERY_MS, PullUpkeep, type FinStanding } from "./pull-upkeep.js"
import type { PullWait } from "./pull-watch.js"

/** What access can't push a branch: the Fin would hear of a conflict it may not settle. */
const CANNOT_PUSH: ReadonlySet<AccessTier> = new Set(["plan", "chat", "deny"])

/** What a host's Fins' pull requests are kept current with. */
interface FinPullsParts {
  observed(child: string, reading: PullReading): void
  deps: Pick<AgentsDeps, "live" | "archived" | "jobs" | "pullBases">
  store: () => ThreadStore | undefined
  now: () => number
  /** Both are built after this. */
  index: () => FinIndex
  states: () => FinStates
  read?: (target: PullTarget) => Promise<PullReading | null>
  waits: () => readonly PullWait[]
  limitOf: (harness: string) => Promise<HarnessLimit | undefined>
  /** Mako's note to a conversation, once by its request (`Agents.noteFromMako`). */
  note: (conversation: string, request: string, text: string) => Promise<void>
}

interface FinPulls {
  upkeep: PullUpkeep
  /** Ends the job that looks at them. */
  stop: () => void
}

/** The pull requests of the Fins this host runs, kept current with their bases (`PullUpkeep`): which Fin, how it stands, and the job. */
export function finPulls({ deps, observed, store, now, index, states, read, waits, limitOf, note }: FinPullsParts): FinPulls {
  const edgeOf = (child: string) => {
    const edge = store()?.edges().of(child)
    // One placed elsewhere has its checkout there, and that host keeps its pull requests.
    return edge?.placed ? undefined : edge
  }
  const standing = async (child: string): Promise<FinStanding | undefined> => {
    const edge = edgeOf(child)
    if (!edge) return undefined
    const { name } = edge
    const cannot = (why: string): FinStanding => ({ name, kind: "cannot", why })
    const conversation = index().conversationOf(child)
    if (edgeStopped(edge)) return cannot("it was stopped")
    if (!conversation || deps.archived?.(conversation)) return cannot("it was archived")
    if (edge.closedAt !== undefined) return cannot("it finished and was closed")
    if (!deps.live.session(conversation)) return cannot("its conversation isn't open on this device")
    if (CANNOT_PUSH.has(states().tierOfConversation(conversation) ?? "ask")) return cannot("its access doesn't let it push")
    if ((edge.run && !edge.run.ended) || deps.live.atWork(conversation) || deps.live.held(conversation)?.requests.some((each) => each.status === "queued")) return { name, kind: "working" }
    if (await limitOf(index().harnessOf(edge))) return cannot("its harness has no room left")
    return { name, kind: "idle" }
  }
  const any = deps.jobs.demand("Fins' open pull requests")
  const upkeep = new PullUpkeep({
    observed,
    store,
    now,
    ...(deps.pullBases && read && { git: deps.pullBases, read }),
    waits,
    finOf: (conversation) => {
      const child = index().childOfConversation(conversation)
      return child && edgeOf(child) ? child : undefined
    },
    leadOf: (child) => edgeOf(child)?.parent,
    namedBy: (pull) => {
      index().sync()
      return [...index().latest.values()].filter((report) => names(report, pull)).map((report) => report.child)
    },
    fin: standing,
    conversationOf: (child) => index().conversationOf(child),
    folder: (child) => {
      const conversation = index().conversationOf(child)
      return conversation && deps.live.session(conversation)?.cwd
    },
    tellFin: async (child, request, text) => {
      const conversation = index().conversationOf(child)
      if (!conversation) throw new Error("Its conversation isn't on this device.")
      await note(conversation, namedUuid(request), text)
    },
    tellLead: async (child, request, text) => {
      const edge = edgeOf(child)
      const lead = edge && index().leadConversation(child, edge.parent)
      // One that was stopped or archived takes no notes.
      if (!lead || index().apexStopped(edge.parent) || deps.archived?.(lead)) return false
      if (!deps.live.held(lead) && !(await deps.live.readIn([lead], "read in an Apex Mako tells of its Fin's conflict"))) throw new Error("its Apex's conversation couldn't be read in")
      await note(lead, namedUuid(request), text)
      return true
    },
    watching: (on) => any.set(on),
  })
  return { upkeep, stop: deps.jobs.every("keep Fins' pull requests current with their bases", PULL_UPKEEP_EVERY_MS, () => upkeep.tick(), { needs: [any] }) }
}

/** The one read every watch and landing goes through, with what it says of a Fin's pull request kept. */
export function readingFor(read: (target: PullTarget) => Promise<PullReading | null>, upkeep: () => PullUpkeep, now: () => number) {
  return async (target: PullTarget): Promise<PullReading | null> => {
    const observedAt = now()
    const result = await read(target)
    const reading = result && { ...result, observedAt: result.observedAt ?? observedAt }
    if (reading) await upkeep().saw(reading).catch((error: Error) => hostWarn("agents", "a reading couldn't be kept for a Fin's pull request", { error: errorMessage({ error }) }))
    return reading
  }
}

function names(report: Report, pull: string): boolean {
  const refs = [
    ...(report.artifacts ?? []).flatMap((each) => each.kind === "pull-request" ? [each.ref] : []),
    ...(report.waitingOn ?? []).flatMap((each) => each.kind === "pull-request" ? [each.ref] : []),
    ...(report.followUp ? [report.followUp.ref] : []),
  ]
  return refs.some((ref) => {
    const named = pullRef(ref)
    return named?.repository !== undefined && pullKey(named) === pull
  })
}
