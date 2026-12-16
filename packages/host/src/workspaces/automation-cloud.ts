import { type ExternalClaim, type ExternalDecision, CloudAutomationSchema, whenAwayWord, type AccountPull, type CloudAutomation, type CloudClaim, type CloudHook, type CloudRun, type CloudTrigger, type PullClaim, type PullClaimAnswer, type ReportedPull } from "@mako/protocol/automations-cloud"
import { hostLog, hostWarn } from "../base/host-log.js"
import { z } from "zod"
import {
  AutomationProposalSchema,
  automationBriefText,
  automationGrace,
  awayOrderOf,
  isApproved,
  automationFingerprint,
  triggerFiresInCloud,
  type AutomationDefinition,
  type AutomationLocal,
  type AutomationRun,
  type AutomationRunStatus,
  type AutomationTrigger,
  USER_AUTOMATIONS,
} from "../contracts/automations.js"
import type { FinTarget } from "../contracts/fin-tuning.js"
import type { ForwardedOutcome } from "../contracts/config-proposals.js"
import type { JsonValue } from "../contracts/json.js"
import type { AutomationClaims, Automations } from "./automations.js"
import type { AutomationStore } from "./automation-store.js"
import { localWords } from "@mako/protocol/computer-words"

/**
 * This Mac's automations, linked to its Mako account (`@mako/protocol/automations-cloud`):
 *
 *   * Registration. Each automation that's on, approved, and has a trigger the account holds (GitHub, Slack, Linear,
 *     Sentry, a webhook, or a schedule whose order reaches past this device, `wantsCloud`) is registered under its
 *     project's stable key, the GitHub repository and the folder in it, never this Mac's path, with this device's
 *     name. Every device that approved the same fingerprint registers it, and the account keeps each: the places its
 *     order reaches. Registered, `AutomationLocal.cloudRegistered` turns its cloud triggers live; refused
 *     (409), `cloudIssue` says why. Off, deleted, or changed: taken back, or registered again.
 *   * The runs feed. The account's runs, read on from the last this Mac took (`GET /runs?after=`), each kept as this
 *     Mac's record of it (`Automations.recordCloud`); one offered to this Mac is held to its own cap, overlap and gate,
 *     then claimed and run here, or declined (`Automations.offered`). Read every half minute while anything is
 *     registered, when the account's link opens, and when the account says runs changed.
 *   * Claims. A schedule's slot or an event of a registered automation is claimed before this Mac runs it
 *     (`AutomationClaims`), so of the Mac and the cloud only one ever does.
 *   * What the account stopped firing. A GitHub trigger whose repository its person can no longer read is found out in
 *     the cloud, as its event arrives: the account says so (`issues`), read with the feed when a run was skipped and
 *     every few minutes besides. Its `cloudIssue` then says why, and it's registered again, which the account takes
 *     only once its access holds.
 */

/** How often, besides when one of the account's runs was skipped, what it stopped firing is read. */
export const ISSUES_EVERY_MS = 5 * 60_000

/** The account's automations calls, through this Mac's device sign-in (`CloudAccount`). */
export interface AutomationCloudApi {
  deviceId(): Promise<string | undefined>
  accountId?(): string | undefined
  decide?(input: ExternalDecision): Promise<CloudRun | undefined>
  register(automation: CloudAutomation): Promise<{ ok: true } | { conflict: string }>
  unregister(project: string, id: string): Promise<void>
  /** The registrations the account no longer fires, and why: a GitHub trigger whose access it found gone. */
  issues(): Promise<Array<{ project: string; id: string; issue: string }>>
  runs(after: number): Promise<{ runs: CloudRun[]; next: number }>
  claim(input: { project: string; id: string; occurrence: string; cause: CloudRun["cause"]; external?: ExternalClaim }): Promise<CloudClaim>
  decline(input: { project: string; id: string; occurrence: string; why: string }): Promise<void>
  hook(input: { name: string; provider: "webhook" | "linear" | "sentry"; rotate?: boolean; secret?: string }): Promise<CloudHook>
  /** Fix failing checks' pull requests (`PULLS_PATH`): the account's set, this device's report, and a failed head's claim. */
  pulls?(): Promise<AccountPull[]>
  reportPulls?(pulls: ReportedPull[]): Promise<void>
  claimPull?(claim: PullClaim): Promise<PullClaimAnswer>
}

/** The device that registers an automation, as the account keeps each one that does. */
export interface RegisteringDevice {
  id?: string
  name: string
}

/** A project's GitHub repository, as the account names it: its stable key, and what a cloud run clones. */
export interface ProjectRepository {
  key: string
  /** Absent for one the account holds under the person's own key (`heldUnderPerson`), whose runs bring their own. */
  repository?: { url: string; branch?: string }
}

export interface AutomationCloudDeps {
  /** The account's calls, while this Mac is signed in to one with the cloud; undefined otherwise. */
  api(): AutomationCloudApi | undefined
  automations: Automations
  store: AutomationStore
  /** The project's GitHub origin and the folder in it; undefined outside one. */
  repository(project: string): Promise<ProjectRepository | undefined>
  /** On while any automation here is registered: what the runs feed's job needs. */
  demand?: { set(on: boolean): void }
  /** This device, as it registers: its id and the name the person gave it. */
  device?(): Promise<RegisteringDevice | undefined>
  /** What the person's rule for Fins number `rule` names now; undefined when they have no such rule. */
  ruleTarget?(rule: number): FinTarget | undefined
  /** A failed head the account offered this device (Fix failing checks), handled by its watch (`PullChecks.offered`). */
  pullOffered?(run: CloudRun): Promise<void>
  /** A sync that couldn't reach the account is tried again after this long. */
  retryMs?: number
  /**
   * One host call to a cloud Thread's host, as this device, through the gateway. `passive`: a look that never wakes a
   * machine asleep (it answers at once that it sleeps, thrown here).
   */
  threadCall?(thread: string, channel: string, args: readonly JsonValue[], passive: boolean): Promise<JsonValue | undefined>
  now?(): number
}

/** How long after a cloud run ends its Thread's host is still asked for its agent's proposals. */
export const PROPOSALS_AFTER_RUN_MS = 60 * 60_000
const ForwardedSchema = z.lazy(() => z.array(AutomationProposalSchema).max(200))

/**
 * Whether the account holds one of its triggers: a cloud kind, or a schedule that may run anywhere but here: one whose
 * preferred place is another (a device by name, the cloud), or whose away order is anything but waiting for this device
 * (another device, the cloud, or skipping while it's away). A schedule that only ever waits for this device stays this
 * device's own, as before the order.
 */
export function wantsCloud(definition: AutomationDefinition): boolean {
  const { place } = definition.start
  const order = awayOrderOf(definition.start)
  const onlyHere = place === "here" && order.length === 1 && order[0] === "wait"
  return definition.triggers.some((trigger) => triggerFiresInCloud(trigger) || trigger.kind === "pull-checks" || (trigger.kind === "schedule" && !onlyHere))
}

/**
 * Whether the account holds it under the person's own key (`USER_AUTOMATIONS`), with no repository of its own: Fix
 * failing checks, whose every run is a pull request's, in that pull request's repository.
 */
export function heldUnderPerson(project: string, definition: AutomationDefinition): boolean {
  return project === USER_AUTOMATIONS && definition.triggers.every((trigger) => trigger.kind === "pull-checks")
}

/** The triggers the account holds of a definition, as it reads them: a schedule and the cloud kinds, nothing of this Mac's own. */
function cloudTriggers(triggers: readonly AutomationTrigger[]): CloudTrigger[] {
  return triggers.flatMap((trigger): CloudTrigger[] => {
    switch (trigger.kind) {
      case "schedule":
      case "github":
      case "slack":
      case "linear":
      case "sentry":
      case "webhook":
      case "pull-checks":
        return [trigger]
      default:
        return []
    }
  })
}

/**
 * What this Mac registers of an automation that's on: with its start as a run here starts (harness, model, reasoning,
 * access, and its rule with what the rule names now, `ruled`), so its cloud Thread's host maps them the same way.
 */
export function registrationOf(definition: AutomationDefinition, local: AutomationLocal, project: ProjectRepository, now: number, ruled?: FinTarget, device?: RegisteringDevice): CloudAutomation {
  const { start, limits } = definition
  const order = awayOrderOf(start)
  return CloudAutomationSchema.parse({
    project: project.key,
    address: definition.address,
    id: definition.id,
    name: definition.name,
    fingerprint: automationFingerprint(definition),
    brief: automationBriefText(definition.prompt),
    ...(project.repository && { repository: project.repository }),
    start: {
      ...(start.harness && { harness: start.harness }),
      ...(start.model && { model: start.model }),
      ...(start.reasoning && { reasoning: start.reasoning }),
      ...(start.rule !== undefined && { rule: start.rule }),
      ...(ruled && { ruled }),
      access: start.access,
      place: start.place,
      // An account from before the order reads its nearest word; a later one, the order.
      whenAway: whenAwayWord(order),
      away: order,
    },
    triggers: cloudTriggers(definition.triggers),
    limits: { overlap: limits.overlap, ...(limits.maxRunsPerDay !== undefined && { maxRunsPerDay: limits.maxRunsPerDay }), timeoutMin: limits.timeoutMin },
    enabledAt: local.enabledAt ?? now,
    ...(device && { device: { ...(device.id && { id: device.id }), name: device.name.slice(0, 120) } }),
    waitGraceMs: automationGrace(definition, now),
  })
}

const STATUS = {
  offered: "queued",
  queued: "queued",
  device: "fired",
  starting: "fired",
  fired: "fired",
  completed: "completed",
  failed: "failed",
  skipped: "skipped",
  "failed-to-start": "failed-to-start",
  missed: "missed",
} as const satisfies Record<CloudRun["status"], AutomationRunStatus>

/** Where the account placed a run and why, as this Mac keeps it: the place that took it by name. */
function placedOf(run: CloudRun, elsewhere: boolean): AutomationRun["placed"] {
  const because = run.placedBecause
  const where = run.place === "cloud" ? "cloud" : run.placeName
  if (!because) return elsewhere && where ? { step: "devices", preferred: "", where } : undefined
  return { ...because, ...(where && run.status !== "queued" && run.status !== "offered" && { where }) }
}

/** The account's record of an occurrence as this Mac keeps it, under the Mac's project. */
export function cloudRunRecord(project: string, run: CloudRun, self?: string): AutomationRun {
  const elsewhere = run.status === "device" && run.place !== self
  const placed = placedOf(run, elsewhere)
  const why = elsewhere
    ? (run.placeName ? `It ran on ${run.placeName}.` : "It runs on another of the account's devices.")
    : run.status === "queued" ? (run.why ?? (placed?.preferred ? `Waiting for ${placed.preferred} to come back.` : localWords("Waiting for its Mac to come back."))) : run.why
  return {
    ...(run.external && { external: { seq: run.seq, request: run.external } }),
    occurrence: run.occurrence,
    automation: run.automation,
    project,
    clientKey: run.clientKey,
    cause: run.cause,
    status: elsewhere ? "elsewhere" : STATUS[run.status],
    at: run.at,
    ...(run.thread && { startedAt: run.at }),
    ...(run.endedAt !== undefined && { endedAt: run.endedAt }),
    ...(why && { why: why.slice(0, 2000) }),
    ...(run.runWhen && { runWhen: run.runWhen }),
    ...(run.thread && { thread: { conversation: run.conversation ?? run.clientKey, thread: run.thread, request: run.clientKey, place: "cloud" } }),
    ...(run.result && { result: run.result }),
    cloud: { seq: run.seq, ...(run.thread && { thread: run.thread }) },
    ...(placed && { placed }),
  }
}

export class AutomationCloud {
  readonly #deps: AutomationCloudDeps
  #syncing: Promise<void> = Promise.resolve()
  #feeding: Promise<void> | undefined
  #issuesAt = Number.NEGATIVE_INFINITY
  #retry: NodeJS.Timeout | undefined

  constructor(deps: AutomationCloudDeps) {
    this.#deps = deps
  }

  /** What `Automations` asks before running an occurrence the account also holds. */
  readonly claims: AutomationClaims = {
    claim: async (project, run) => {
      const api = this.#deps.api()
      const registered = this.#registration(project, run.automation)
      if (!api || !registered) return { unreachable: !api ? localWords("this Mac isn't signed in to its cloud account") : "it isn't registered with the cloud account" }
      if (run.cause.kind !== "schedule" && run.cause.kind !== "event") return { claimed: true }
      const request = run.external?.request
      if (request && (!api.decide || request.account !== api.accountId?.())) return { unreachable: "The account for this request is unavailable." }
      const answer = await api.claim({ project: registered.key, id: run.automation, occurrence: run.occurrence, cause: run.cause,
        ...(run.external && { external: { request: run.external.request.id, seq: run.external.seq, fingerprint: run.approved ?? "" } }) })
      if (request && (!answer.ok || answer.run.status !== "device" || answer.run.place !== this.#self || answer.run.clientKey !== run.clientKey ||
          answer.run.project !== registered.key || answer.run.automation !== run.automation || answer.run.occurrence !== run.occurrence ||
          answer.run.external?.id !== request.id || answer.run.external.account !== api.accountId?.() ||
          answer.run.external.executor !== request.owner || answer.run.external.work !== "claimed" || answer.run.fingerprint !== run.approved))
        return { unreachable: "The external request changed before it could be claimed." }
      return answer.ok ? { claimed: true } : { held: answer.run }
    },
    decline: async (project, run, why) => {
      const api = this.#deps.api()
      const registered = this.#registration(project, run.automation)
      if (!api || !registered) return
      if (run.external) {
        if (run.external.request.account === api.accountId?.()) await api.decide?.({ project: registered.key, id: run.automation, occurrence: run.occurrence, request: run.external.request.id, seq: run.external.seq, action: { kind: "stop" } })
        return
      }
      await api.decline({ project: registered.key, id: run.automation, occurrence: run.occurrence, why: why.slice(0, 2000) })
    },
    record: (project, run) => cloudRunRecord(project, run, this.#self),
  }

  #self: string | undefined

  #registration(project: string, id: string) {
    return this.#deps.store.cloudRegistrations().find((each) => each.project === project && each.id === id)
  }

  /**
   * Registers what should be, and takes back what shouldn't, for `project` or every project served and registered. One
   * sync at a time; one that couldn't reach the account is tried again shortly.
   */
  sync(project?: string): Promise<void> {
    this.#syncing = this.#syncing.then(() => this.#sync(project)).catch((error: Error) => {
      hostWarn("automations", "the cloud account's automations couldn't be brought up to date; tried again shortly", { error: error.message })
      clearTimeout(this.#retry)
      this.#retry = setTimeout(() => void this.sync(), this.#deps.retryMs ?? 60_000)
      this.#retry.unref?.()
    })
    return this.#syncing
  }

  async #sync(only?: string): Promise<void> {
    const api = this.#deps.api()
    if (!api) return
    const { automations, store } = this.#deps
    const registrations = store.cloudRegistrations()
    const projects = only !== undefined ? [only] : [...new Set([...automations.projects(), ...registrations.map((each) => each.project)])]
    for (const project of projects) {
      const reading = await automations.reading(project)
      const wanted = new Set<string>()
      for (const view of reading.automations) {
        const { definition, local } = view
        // Only what the person approved is registered: one never approved, or changed since, runs nowhere.
        const on = local.enabled && !local.paused && isApproved(local, view.fingerprint) && view.standing !== "paused" && view.standing !== "off"
        if (!on || !wantsCloud(definition)) continue
        wanted.add(definition.id)
        const repository = heldUnderPerson(project, definition) ? { key: USER_AUTOMATIONS } : await this.#deps.repository(project)
        if (!repository) {
          await automations.setCloudRegistered(project, definition.id, { issue: "Its project has no GitHub origin, so the cloud account can't hold its triggers." })
          wanted.delete(definition.id)
          continue
        }
        const rule = definition.start.rule
        const ruled = rule === undefined ? undefined : this.#deps.ruleTarget?.(rule)
        if (rule !== undefined && !ruled) {
          // Never registered without what its rule names: its cloud run would start on something the rule doesn't say.
          await this.#unregister(api, project, definition.id)
          await automations.setCloudRegistered(project, definition.id, { issue: `It follows rule ${rule} for Fins, which you don't have now.` })
          wanted.delete(definition.id)
          continue
        }
        // What's registered changes with the definition, with what its rule names, and with this device's name.
        const device = await this.#deps.device?.().catch(() => undefined)
        const sent = [view.fingerprint, ruled && JSON.stringify(ruled), device && `device:${device.name}`].filter(Boolean).join(":")
        const held = this.#registration(project, definition.id)
        if (held && held.key === repository.key && held.fingerprint === sent && local.cloudRegistered) continue
        if (held && held.key !== repository.key) await api.unregister(held.key, definition.id)
        // One held under the person's key that an account from before it refuses (it doesn't know its trigger) waits on
        // its row and is asked again on the next sync; the rest of the person's automations are still registered.
        const answer = heldUnderPerson(project, definition)
          ? await api.register(registrationOf(definition, local, repository, Date.now(), ruled, device)).catch((error: Error) => ({ conflict: `The cloud account can't hold it yet: ${error.message}` }))
          : await api.register(registrationOf(definition, local, repository, Date.now(), ruled, device))
        if ("ok" in answer) {
          store.setCloudRegistration(project, definition.id, { key: repository.key, fingerprint: sent })
          await automations.setCloudRegistered(project, definition.id, { ok: true })
          hostLog("automations", "registered with the cloud account", { automation: definition.id })
        } else {
          store.setCloudRegistration(project, definition.id, undefined)
          await automations.setCloudRegistered(project, definition.id, { issue: answer.conflict })
          hostWarn("automations", "the cloud account wouldn't register an automation", { automation: definition.id, why: answer.conflict })
        }
      }
      for (const held of registrations.filter((each) => each.project === project && !wanted.has(each.id))) {
        await api.unregister(held.key, held.id)
        store.setCloudRegistration(project, held.id, undefined)
        await automations.setCloudRegistered(project, held.id, { off: true })
        hostLog("automations", "taken back from the cloud account", { automation: held.id })
      }
    }
    await store.save()
    this.#deps.demand?.set(store.cloudRegistrations().length > 0)
  }

  async #unregister(api: AutomationCloudApi, project: string, id: string): Promise<void> {
    const held = this.#registration(project, id)
    if (!held) return
    await api.unregister(held.key, id)
    this.#deps.store.setCloudRegistration(project, id, undefined)
  }

  /** Reads the account's runs on from the last this Mac took; one read at a time, a second joining it. */
  feed(): Promise<void> {
    this.#feeding ??= this.#feed().finally(() => {
      this.#feeding = undefined
    })
    return this.#feeding
  }

  async #feed(): Promise<void> {
    const api = this.#deps.api()
    if (!api) return
    const { store, automations } = this.#deps
    this.#self = await api.deviceId()
    let skipped = false
    for (let page = 0; page < 20; page++) {
      const after = store.cloudCursor()
      const { runs, next } = await api.runs(after)
      for (const run of runs) {
        if (run.status === "skipped") skipped = true
        const project = store.cloudRegistrations().find((each) => each.key === run.project && each.id === run.automation)?.project
        if (!project) continue
        try {
          if (run.external) {
            if (run.external.account !== api.accountId?.() || !this.#self || run.place !== this.#self) continue
            if (run.status === "offered") await automations.offered(project, run)
            else {
              const local = store.run(project, run.automation, run.occurrence)
              if (local && !local.cloud) await automations.externalUpdate(project, run)
              else await automations.recordCloud(cloudRunRecord(project, run, this.#self))
            }
            continue
          }
          // A failed head the account offered this device: Fix failing checks takes it, in the pull request's checkout.
          if (run.status === "offered" && run.place !== undefined && run.place === this.#self && this.#deps.pullOffered && run.occurrence.startsWith("checks-")) await this.#deps.pullOffered(run)
          else if (run.status === "offered" && run.place !== undefined && run.place === this.#self) await automations.offered(project, run)
          else if (!(run.status === "device" && run.place === this.#self)) await automations.recordCloud(cloudRunRecord(project, run, this.#self))
        } catch (error) {
          hostWarn("automations", "a cloud run couldn't be taken here", { automation: run.automation, occurrence: run.occurrence, error: error instanceof Error ? error.message : String(error) })
        }
      }
      store.setCloudCursor(next)
      await store.save()
      if (!runs.length || next <= after) break
    }
    try {
      await this.#issues(api, skipped)
    } catch (error) {
      hostWarn("automations", "what the cloud account stopped firing couldn't be read", { error: error instanceof Error ? error.message : String(error) })
    }
    await this.#receipts(api)
    await this.#proposals()
  }

  /** The local run is its own durable outbox. A matching later feed row acknowledges a receipt. */
  async #receipts(api: AutomationCloudApi): Promise<void> {
    if (!api.decide) return
    const { store, automations } = this.#deps
    for (const { project, id, key } of store.cloudRegistrations()) {
      for (const run of store.runs(project, id)) {
        if (!run.external || run.cloud || !run.thread) continue
        const { request, seq } = run.external
        if (request.account !== api.accountId?.() || !["claimed", "running", "stopping", "uncertain"].includes(request.work)) continue
        const work = run.status === "completed" ? "finished" : run.status === "skipped" ? "cancelled"
          : run.status === "failed" || run.status === "failed-to-start" ? "failed" : "running"
        if (work === "running" && (request.turn || !run.to?.fin)) continue
        const { conversation, request: turn } = run.thread
        const row = await api.decide({ project: key, id, occurrence: run.occurrence, request: request.id, seq, action: { kind: "receipt", work, turn: { conversation, request: turn } } })
        if (row) await automations.externalUpdate(project, row)
      }
    }
  }

  /**
   * What the account stopped firing, said on this Mac: each registration it names is this Mac's no longer, its
   * `cloudIssue` saying why, and it's registered again (refused while its access is still gone, so the issue stays).
   */
  async #issues(api: AutomationCloudApi, skipped: boolean): Promise<void> {
    const now = this.#deps.now?.() ?? Date.now()
    if (!skipped && now - this.#issuesAt < ISSUES_EVERY_MS) return
    this.#issuesAt = now
    const issues = await api.issues()
    if (!issues.length) return
    const { store, automations } = this.#deps
    const again = new Set<string>()
    for (const held of store.cloudRegistrations()) {
      const issue = issues.find((each) => each.project === held.key && each.id === held.id)?.issue
      if (!issue) continue
      store.setCloudRegistration(held.project, held.id, undefined)
      await automations.setCloudRegistered(held.project, held.id, { issue })
      hostWarn("automations", "the cloud account stopped firing an automation", { automation: held.id, why: issue })
      again.add(held.project)
    }
    await store.save()
    for (const project of again) void this.sync(project)
  }

  /**
   * What a cloud run's agent proposed, read from its Thread's host while it works or soon after (a look that never wakes
   * its machine) and taken here, where the project's file is (`Automations.importForwarded`).
   */
  async #proposals(): Promise<void> {
    const call = this.#deps.threadCall
    if (!call) return
    const now = this.#deps.now?.() ?? Date.now()
    const asked = new Set<string>()
    for (const run of this.#deps.store.cloudThreads(now - PROPOSALS_AFTER_RUN_MS)) {
      const thread = run.cloud!.thread!
      if (asked.has(thread)) continue
      asked.add(thread)
      const answer = await call(thread, "mako:automations-forwarded", [], true).catch(() => undefined)
      const proposals = ForwardedSchema.safeParse(answer).data
      if (proposals?.length) await this.#deps.automations.importForwarded(run.project, thread, proposals)
    }
  }

  /** Tells a cloud Thread's host how a proposal forwarded from it went on this Mac (`Automations.#tell`). */
  readonly forward = {
    settle: async (thread: string, proposal: string, outcome: ForwardedOutcome): Promise<void> => {
      const call = this.#deps.threadCall
      if (!call) throw new Error(localWords("this Mac can't reach cloud Threads"))
      await call(thread, "mako:automations-forward-settle", [proposal, outcome], false)
    },
  }

  /** A webhook the account takes deliveries at, made or its secret rotated; the secret is shown this once. */
  async hook(name: string, provider: "webhook" | "linear" | "sentry" = "webhook", rotate?: boolean, secret?: string): Promise<{ name: string; provider: "webhook" | "linear" | "sentry"; url: string; secret?: string }> {
    const api = this.#deps.api()
    if (!api) throw new Error(localWords("This Mac isn't signed in to a Mako account with the cloud."))
    const made = await api.hook({ name, provider, ...(rotate && { rotate }), ...(secret && { secret }) })
    return { name: made.hook.name, provider: made.hook.provider, url: made.url, ...(made.secret && { secret: made.secret }) }
  }

  stop(): void {
    clearTimeout(this.#retry)
  }
}
