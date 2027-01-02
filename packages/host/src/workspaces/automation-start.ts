import { cloudUnavailableLine, runsInCloud, type CloudStanding } from "../contracts/cloud-placement.js"
import type { AccessTier } from "../contracts/access.js"
import { childMode } from "../contracts/agents.js"
import type { AutomationRun, AutomationStart } from "../contracts/automations.js"
import type { FinChoicesReading, FinTarget } from "../contracts/fin-tuning.js"
import { resolveFinTuning } from "../contracts/fin-tuning.js"
import type { LiveRequest, LiveStartOptions } from "../contracts/live-conversations.js"
import { GOAL_OBJECTIVE_LIMIT } from "../contracts/live-goals.js"
import type { HarnessProfile, LiveSessionMode } from "../contracts/providers-acp.js"
import { AutomationNotStartedError, automationUuid, standingKey } from "./automations.js"
import type { AutomationStore, StandingBinding } from "./automation-store.js"

/**
 * How a run's Thread starts on a host: its harness, model, reasoning and rule settled as `agents_start` settles a
 * Fin's, and its mode the harness's own at the automation's access or the strictest below it (`childMode`), never
 * above. One mapping for a run started on the person's Mac and one a cloud Thread's host starts for the account
 * (`mako:automations-cloud-start`): a rule is read from the person's policy where they are, and given as their Mac
 * resolved it where they aren't. What it can't apply refuses the start, saying why (`AutomationNotStartedError`): it
 * never starts a looser mode, another harness than the one named, or without the rule it follows.
 */

/** What the plan reads of its host. */
export interface AutomationStartPorts {
  /** The harnesses this host runs live, in the person's order. */
  harnesses(): string[]
  /** A harness's live modes, by access; undefined for one that declares none (Mako's own ids then). */
  modes(harness: string): readonly LiveSessionMode[] | undefined
  profile(harness: string, cwd: string): Promise<HarnessProfile>
  /** The person's Fin choices here: their rules, defaults and last-used settings. */
  reading(): FinChoicesReading
  label(harness: string): string
  /**
   * Set for a run on a cloud machine: whether a cloud machine runs a harness (`HarnessDefinition.cloud`). Only one that
   * does is chosen, and one named that doesn't is refused with why.
   */
  cloud?(harness: string): CloudStanding
}

export interface AutomationStartInput {
  cwd: string
  start: Pick<AutomationStart, "harness" | "model" | "reasoning" | "rule" | "access">
  /** The rule's target, as the person's Mac resolved it; absent, read from this host's policy. */
  ruled?: FinTarget
  title: string
  conversationId: string
  requestId: string
  text: string
  tokenBudget?: number
  /** Threads its first message gives it to read (`LiveRequest.grants`). */
  grants?: string[]
}

export async function planAutomationStart(ports: AutomationStartPorts, input: AutomationStartInput): Promise<{ harness: string; options: LiveStartOptions; access: AccessTier }> {
  const { start, cwd } = input
  const reading = ports.reading()
  const target = start.rule === undefined ? undefined : (input.ruled ?? reading.policy?.rules[start.rule - 1]?.target)
  if (start.rule !== undefined && !target) throw new AutomationNotStartedError(`The person has no rule ${start.rule} for Fins now.`)
  const runs = ports.harnesses().filter((each) => !ports.cloud || runsInCloud(ports.cloud(each)))
  let harness = start.harness ?? target?.harness
  const standing = harness ? ports.cloud?.(harness) : undefined
  if (harness && standing?.kind === "unavailable") throw new AutomationNotStartedError(`${cloudUnavailableLine(ports.label(harness))}: ${standing.reason} Name a harness that does for this automation, or run it on a device.`)
  if (!harness) {
    for (const candidate of runs) {
      if ((await ports.profile(candidate, cwd).catch(() => undefined))?.available) {
        harness = candidate
        break
      }
    }
  }
  if (!harness || !runs.includes(harness)) throw new AutomationNotStartedError(`No harness named ${harness ?? "(none)"} runs here.`)
  const label = ports.label(harness)
  const profile = await ports.profile(harness, cwd)
  if (!profile.available) throw new AutomationNotStartedError(`${label} isn't ready here: sign in to it in Settings › Accounts.`)
  const tuned = resolveFinTuning({
    label,
    models: profile.models,
    asked: { ...(start.model && { model: start.model }), ...(start.reasoning && { reasoning: start.reasoning }) },
    ...(target?.settings && target.harness === harness && { rule: { who: `Rule ${start.rule}`, settings: target.settings } }),
    ...(reading.chosen[harness] && { chosen: reading.chosen[harness] }),
    ...(reading.used[harness] && { used: reading.used[harness] }),
    ...(profile.settings && { recommended: profile.settings }),
  })
  if ("refused" in tuned) throw new AutomationNotStartedError(tuned.refused)
  // A budgeted run starts as a goal, whose objective has a limit: one past it is refused here, before anything starts.
  if (input.tokenBudget && input.text.length > GOAL_OBJECTIVE_LIMIT) throw new AutomationNotStartedError(`Its message is ${input.text.length} characters; a run with a token budget holds at most ${GOAL_OBJECTIVE_LIMIT}. Shorten its brief.`)
  const mode = childMode(ports.modes(harness), start.access)
  if (!mode) throw new AutomationNotStartedError(`${label} has no access level at or below ${start.access}.`)
  return {
    harness,
    // The tier its mode grants: the asked one, or the harness's widest below it, which its asker says on the run.
    access: mode.tier,
    options: {
      conversationId: input.conversationId,
      title: input.title.slice(0, 120),
      modeId: mode.id,
      ...(tuned.settings && { tuning: tuned.settings }),
      ...(input.tokenBudget
        ? { goalRequestId: input.requestId, goal: { objective: input.text, tokenBudget: input.tokenBudget }, ...(input.grants && { goalGrants: input.grants }) }
        : { initialRequest: { id: input.requestId, text: input.text, attachments: [], ...(input.grants && { grants: input.grants }) } }),
    },
  }
}

/** Where a standing Thread's run goes: its conversation, and whether its session takes it as its next message. */
interface StandingTarget {
  conversationId: string
  submit: boolean
}

/** How a standing Thread's session runs now, as far as a run's plan compares it. */
export interface StandingSession {
  harness: string
  mode: string | null
  model?: string
}

type StandingPlan = { harness: string; options: LiveStartOptions }

function standingSignature(plan: StandingPlan): string {
  return `${plan.harness}\0${plan.options.modeId ?? ""}\0${plan.options.tuning?.model ?? ""}`
}

function matchesPlan(plan: StandingPlan, session: StandingSession): boolean {
  const model = plan.options.tuning?.model
  return session.harness === plan.harness && session.mode === (plan.options.modeId ?? null) && (model === undefined || session.model === model)
}

/**
 * Where a standing Thread's next run goes. Its session takes the run as its next message only while it runs as the
 * approved start plans now: the same harness, mode and model. One that doesn't (its access tightened since, or its
 * harness or model changed) is left as it is, and the run starts a fresh session under a conversation named by the
 * plan, which later runs of the same plan reach. One that drifted from its own plan (its mode changed by hand) refuses
 * the run, saying why, rather than run it at another access than the one approved.
 */
export function standingTarget(fixed: string, plan: StandingPlan, sessionOf: (conversation: string) => StandingSession | undefined, derive: (signature: string) => string): StandingTarget {
  const kept = sessionOf(fixed)
  if (!kept) return { conversationId: fixed, submit: false }
  if (matchesPlan(plan, kept)) return { conversationId: fixed, submit: true }
  const conversationId = derive(standingSignature(plan))
  const fresh = sessionOf(conversationId)
  if (!fresh) return { conversationId, submit: false }
  if (matchesPlan(plan, fresh)) return { conversationId, submit: true }
  throw new AutomationNotStartedError("Its standing Thread no longer runs at the access, harness or model its approved start says; it wasn't sent this run. Start it again from Automations.")
}

/** A known journal away from here or without a provable owner is unavailable, never an empty slot. */
type StandingJournal = StandingSession & {
  thread: string
  session: string
  generation: number
  received(request: string, occurrence: string): boolean
}

function unavailable(): never {
  throw new AutomationNotStartedError("The standing Thread's local ownership couldn't be confirmed. Check where it runs before starting it again.")
}

/** Before the first durable binding, require a receipt from this host's original journal. After that
 * the same Thread and Session may return through an explicit move, even at a later generation. */
function localJournal(binding: StandingBinding, journal: StandingJournal | "unavailable" | undefined): StandingJournal | undefined {
  const known = binding.witness
  if (!known && !journal) return
  if (!known || !journal || journal === "unavailable" || (known.thread && journal.thread !== known.thread)) unavailable()
  if (known.session ? known.session !== journal.session : journal.generation !== 1 || !journal.received(known.request, known.occurrence)) unavailable()
  known.thread = journal.thread
  known.session = journal.session
  return journal
}

/** Pin the plan's actual conversation and its first request in the same write before crossing into live start. */
export async function reserveStanding(
  store: AutomationStore,
  run: AutomationRun,
  plan: StandingPlan,
  inspect: (conversation: string) => StandingJournal | "unavailable" | undefined,
) {
  const { project, automation, thread } = run
  const key = standingKey(project, automation)
  const root = store.standing(project, automation, key)
  if (!thread || root.conversation !== thread.conversation) unavailable()
  // The first plan may already have aged out of legacy history while this plan is still in use.
  const alternate = (signature: string) => automationUuid(`${key}\0${signature}`)
  let selected = root.witness ? root : store.knownStanding(project, automation, alternate(standingSignature(plan))) ?? root
  const target = standingTarget(selected.conversation, plan, id => localJournal(selected, inspect(id)), signature => {
    selected = store.standing(project, automation, alternate(signature))
    return selected.conversation
  })
  const id = target.conversationId
  if (!target.submit) selected.witness = { request: thread.request, occurrence: run.occurrence }
  if (id !== thread.conversation) store.putRun({ ...run, thread: { ...thread, conversation: id } })
  await store.save(true)
  return {
    ...target,
    // A move or a change to the mode could have landed while the write was in flight.
    check() {
      const current = inspect(id)
      if (!target.submit) {
        if (current) unavailable()
        return
      }
      const journal = localJournal(selected, current)
      if (!journal || !matchesPlan(plan, journal)) unavailable()
    },
    started() {
      const journal = inspect(id)
      // A goal's first request may arrive after start returns. The next run can verify it then.
      const witness = selected.witness
      if (journal && journal !== "unavailable" && journal.generation === 1 && witness && journal.received(witness.request, witness.occurrence)) {
        witness.thread = journal.thread
        witness.session = journal.session
      }
    },
  }
}

/** A standing Thread can take a person's message or a different run while the scheduler is reading.
 * Follow only this request's uninterrupted chain. Null targets a goal between turns, never an arbitrary turn. */
export function automationStopTarget(
  requests: readonly Pick<LiveRequest, "id" | "status" | "goal" | "actor" | "continues" | "joined">[],
  request: string,
  activeGoal: boolean,
): string | null | undefined {
  const index = requests.findIndex(row => row.id === request)
  if (index < 0) return
  const goal = requests[index]!.goal?.step === "set"
  let last = requests[index]!
  if (last.joined?.length) return
  for (const next of requests.slice(index + 1)) {
    if (next.joined?.length) return
    const continuation = goal && next.goal?.step === "continue" && next.actor?.kind === "service" && next.actor.name === "goal"
    if (!continuation && !(next.continues?.auto && next.continues.requestId === last.id)) return
    last = next
  }
  if (last.status === "dispatching" || last.status === "queued" || last.status === "held") return last.id
  if (activeGoal && goal && last.status === "completed") return null
}
