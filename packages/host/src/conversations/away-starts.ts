import { cloudUnavailableLine } from "../contracts/cloud-placement.js"
import { EARLIER_BRIEF_LIMITS, fitBrief } from "../contracts/brief-fit.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { AgentsStarted, AgentsStartInput, AgentsStartResult } from "../contracts/agent-tools.js"
import { errorMessage } from "../base/error-message.js"
import type { AccessTier } from "../contracts/access.js"
import { childAccess, ACCOUNT_PLACEMENT_VERSION, ORCHESTRATION_VERSION, type AgentsPlaced, type AgentsPlaceInput, STARTED_IT, FIN_WORD, type AgentRefused, type ThreadParent } from "../contracts/agents.js"
import { capitalized } from "../contracts/children.js"
import type { KeyedAdmission } from "../base/keyed-admission.js"
import { freesAsOneEnds } from "../contracts/fin-tuning.js"
import { cloneableMembers, unclonableLine, type FolderSource, type PlaceProject } from "../contracts/place-checkout.js"
import { AFTER_LIMIT } from "../contracts/native-agents.js"
import { SessionIdSchema, ThreadIdSchema } from "../contracts/thread-identity.js"
import { uniqueName, type ThreadStore } from "../threads/index.js"
import { type AgentPlaces, placeName, type ResolvedPlace } from "./agent-places.js"
import { carriedFiles, tooMuchToCarry } from "./sent-files.js"
import { baseBranch } from "./fin-source.js"
import type { CommittedFinSource } from "../contracts/fin-source.js"
import { cloudRootOf } from "../contracts/cloud-folder.js"
import { CloudFinStartSchema, cloudFinInputSha256, cloudFinThread, type CloudFinAnswer, type CloudFinPlaced } from "@mako/protocol/cloud-fins"
import type { Apexes } from "./apexes.js"
import type { AgentsDeps } from "./agent-deps.js"
import { type Apex, type CloudAway, parseQueued, placeOf, type QueuedStart, type StartRecord } from "./queued-starts.js"
import { cloudWords, refuse, stopReason, waitingAhead } from "./fin-words.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import type { FinRows } from "./fin-rows.js"
import { type FinCallers, placingKey } from "./fin-callers.js"
import type { FinHandoffs } from "./fin-handoff.js"
import type { FinNotes } from "./fin-notes.js"
import { NO_CLOUD_FILES, olderForFiles, type ThreadReach } from "./thread-reach.js"
import type { FinRoom } from "./fin-room.js"
import type { StartQueue } from "./start-queue.js"
import type { FinModels } from "./fin-models.js"
import type { PlacedFins } from "./placed-fins.js"

/** What a start placed elsewhere says beside its answer: the harness the cloud took in place of the one it inherited. */
interface StartNote {
  note?: string
}

/** Where a cloud machine makes a project folder's first repository, `path` in it, for one at `folder` here. */
function projectThere(folder: string, path: string, repository: string): string {
  const project = folder.replace(/(?<=.)[\\/]+$/, "")
  return `${cloudRootOf({ folder: `${project}/${path}`, project, repository })}/${path}`
}

/** What lets a Fin from a project folder start in the cloud anyway: its cwd naming one of the folder's repositories. */
function oneRepository(source: CommittedFinSource): string {
  const paths = source.project ? [source.project.path, ...source.project.others.map((other) => other.path)] : []
  return `Pass cwd naming one of its repositories (${paths.join(", ")}) to start it in that one alone.`
}

/** How the account's refusal of a cloud start reads to its Apex: full for now, not open to it, or not this start. */
function cloudRefusal(reason: string): AgentRefused["refused"] {
  return reason === "slots" || reason === "spend" ? "budget" : reason === "conflict" || reason === "cancelled" || reason === "missing" || reason === "generation" || reason === "thread" ? "conflict" : "place-unavailable"
}

/** How a kept stop of a start or a Fin on another device went: stopped, as that device said, or why it still waits for it. */
export type StopOutcome = { stopped: true } | { pending: string }

/** What `AwayStarts` asks of the parts of the engine built on it. */
interface AwayStartsEngine {
  apexes(): Pick<Apexes, "finRulesOf"> | undefined
  retire(record: StartRecord): void
  admit(apex: Apex, rawInput: AgentsStartInput, start: StartRecord): Promise<AgentsStartResult>
  cancelAway(op: string): Promise<StopOutcome>
  launch(op: string, queued: QueuedStart, start: StartRecord): Promise<AgentsStartResult>
  started(edge: ThreadParent, apex: Apex, deduped: boolean): AgentsStarted
}

/** What `AwayStarts` is built on. */
interface AwayStartsParts {
  deps: Pick<AgentsDeps, "cloudFins" | "finPolicy" | "folderSource" | "globalInstructions" | "harnessLabel" | "live" | "owner" | "projectIdentity" | "remoteOf" | "tree">
  store: () => ThreadStore | undefined
  now: () => number
  places: AgentPlaces | undefined
  starts: KeyedAdmission<StartRecord>
  index: FinIndex
  states: FinStates
  rows: FinRows
  callers: FinCallers
  handoffs: FinHandoffs
  notes: FinNotes
  reach: ThreadReach
  room: FinRoom
  queue: StartQueue
  models: FinModels
  placed: PlacedFins
  engine: AwayStartsEngine
}

/** A start sent to another device or the cloud: its checkout there, the call that places it, and the record kept until that place answers. */
export class AwayStarts {
  private readonly deps: AwayStartsParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly places: AgentPlaces | undefined
  private readonly starts: KeyedAdmission<StartRecord>
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  private readonly callers: FinCallers
  private readonly handoffs: FinHandoffs
  private readonly notes: FinNotes
  private readonly reach: ThreadReach
  private readonly room: FinRoom
  private readonly queue: StartQueue
  private readonly models: FinModels
  private readonly placed: PlacedFins
  private readonly engine: AwayStartsEngine
  /** Starts for another device whose call got no answer, so their record stays for the next ask (`launchAway`). */
  readonly lostPlacings = new Set<string>()

  constructor(parts: AwayStartsParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.places = parts.places
    this.starts = parts.starts
    this.index = parts.index
    this.states = parts.states
    this.rows = parts.rows
    this.callers = parts.callers
    this.handoffs = parts.handoffs
    this.notes = parts.notes
    this.reach = parts.reach
    this.room = parts.room
    this.queue = parts.queue
    this.models = parts.models
    this.placed = parts.placed
    this.engine = parts.engine
  }

  /** The person's instruction files a cloud Fin's start carries (`AgentsPlaceInput.home`), when they said they go. */
  private async homeToPlace(): Promise<Pick<AgentsPlaceInput, "home">> {
    const files = await this.deps.globalInstructions?.().catch(() => undefined)
    return files?.length ? { home: files.map(({ path, text }) => ({ path, text })) } : {}
  }

  /**
   * What a Fin this Apex places elsewhere reads there (`AgentsPlaceInput.rules`): the person's rules for every Fin and
   * for roles, and the Apex's own FIN-RULES.md, as this device reads them now, else as they reached this Apex when it
   * was placed here. Nothing when it has none.
   */
  private rulesToPlace(apexThread: string): Pick<AgentsPlaceInput, "rules"> {
    const policy = this.deps.finPolicy?.()
    const inherited = this.store()?.edges().of(apexThread)?.remote?.rules
    const forFins = policy?.forFins ?? inherited?.forFins
    const apexFins = this.engine.apexes()?.finRulesOf(apexThread) ?? inherited?.apexFins
    const own = policy?.rules.filter((rule) => rule.role)
    const roleRules = own?.length ? own : inherited?.roleRules
    return forFins || apexFins || roleRules?.length
      ? { rules: { ...(forFins && { forFins }), ...(apexFins && { apexFins }), ...(roleRules?.length && { roleRules }) } }
      : {}
  }

  /**
   * A start for another place (`place: device:<name>`): the name resolved among the account's devices and that device
   * asked what it offers, then admitted against that place's room and this tree's budgets as any start is, and
   * placed there (`launchAway`). What the Fin runs on is its device's to decide, from its own catalog and accounts:
   * only what its Apex asked, and the most it may have, go with it.
   */
  async admitAway(apex: Apex, input: AgentsStartInput, start: StartRecord, place: string): Promise<AgentsStartResult> {
    const noted: StartNote = {}
    const answer = await this.admitAwayNoted(apex, input, start, place, noted)
    return noted.note && !("refused" in answer) ? { ...answer, note: [answer.note, noted.note].filter(Boolean).join(" ") } : answer
  }

  private async admitAwayNoted(apex: Apex, input: AgentsStartInput, start: StartRecord, place: string, noted: StartNote): Promise<AgentsStartResult> {
    const store = this.store()!
    const op = `start:${apex.session}:${input.clientKey}`
    const kept = store.edges().byOp(op)
    if (kept) return this.engine.started(kept, apex, true)
    const held = this.queuedAway(op)
    if (held?.away?.stop)
      return refuse(op, "conflict", `It was stopped, and the stop waits for ${placeName(held.away.target)} to answer. Start it again under another clientKey if it should run.`)
    if (store.queuedSpawns().some((spawn) => spawn.op === op)) return this.queue.queuedAnswer(op, apex, true)
    const places = this.places
    if (!places || apex.away)
      return refuse(op, "place-unavailable", `This device reaches no other place of the person's now (it isn't signed in to Mako), so a ${FIN_WORD} starts here only. Use place: here.`)
    // The cloud is a place only once its starts are open (`AgentsDeps.cloudFins`); until then it's refused as it always was.
    const cloud = place === "cloud" ? this.deps.cloudFins : undefined
    if (place === "cloud" && !cloud)
      return refuse(op, "place-unavailable", `A ${FIN_WORD} can't be placed in the cloud yet: name one of the person's devices with device:<name>, or use place: here.`)
    // A cloud Fin's Thread is fixed by its op, so every repeat of the start reaches the one Thread.
    const resolved: ResolvedPlace = cloud ? { kind: "away", target: { kind: "cloud", thread: await cloudFinThread(op) }, where: "cloud" } : await places.resolve(place)
    if ("refused" in resolved) return refuse(op, resolved.refused, resolved.why)
    // Omitting place would let the scheduler send this explicit start elsewhere when this host is full.
    if (resolved.kind === "here") return this.engine.admit(apex, { ...input, place: "here" }, start)
    if (this.handoffs.handedOn(apex, input).threads.length)
      return refuse(op, "conflict", `A Thread can't be attached to a ${FIN_WORD} on another device yet, unless it's a ${FIN_WORD} of yours: its transcript is on this one. Put what it needs in the brief, or use place: here.`)
    const { target, where } = resolved
    // An API run's tree goes only where its key allows, and to a device only while it accepts API runs.
    const unreachable = await this.callers.apiRunRefusalFor(store.apiRun(placingKey(op)) ?? this.callers.bindingOf(apex), target)
    if (unreachable) return refuse(op, "place-unavailable", `${unreachable} Use place: here to start it locally.`)
    const name = placeName(target)
    const offers = cloud ? { harnesses: await cloud.harnesses() } : await places.capabilities(target, where)
    if ("refused" in offers) return refuse(op, offers.refused, offers.why)
    if (input.files?.length) {
      const files = await this.reach.filesFrom(apex, input.files)
      const why = "refused" in files ? files.refused : cloud ? NO_CLOUD_FILES : !("files" in offers && offers.files) ? olderForFiles(name) : tooMuchToCarry(files, name)
      if (why) return refuse(op, "conflict", why)
    }
    const policy = this.deps.finPolicy?.()
    const followed = input.rule === undefined ? undefined : policy?.rules[input.rule - 1]
    if (input.rule !== undefined && !followed)
      return refuse(op, "unknown-rule", policy?.rules.length ? `The person has ${policy.rules.length} rule${policy.rules.length === 1 ? "" : "s"}, so there's no rule ${input.rule}.` : "The person has no rules for Fins: leave rule out.")
    const byRole = followed || input.harness !== undefined || input.model !== undefined ? undefined : this.models.roleRuleOf(apex, input.role, policy)
    const otherwise = !followed && !byRole && input.harness === undefined && input.model === undefined ? policy?.otherwise : undefined
    const ruled = followed?.target ?? byRole?.rule.target ?? otherwise
    const wanted = input.harness ?? ruled?.harness ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.harness : undefined)
    let harness = wanted
    // The cloud takes only a harness that runs there (`HarnessDefinition.cloud`): one named for it, by the Apex or the
    // person's rule, is refused with why and the nearest that runs there; one the start only inherited goes to that one.
    const keeps = target.kind === "cloud" && wanted ? this.room.cloudKept(wanted) : undefined
    if (keeps && wanted) {
      const nearest = await this.room.nearestCloud(wanted, offers.harnesses)
      if (input.harness !== undefined || ruled?.account !== undefined || followed || byRole || !nearest) return refuse(op, "place-unavailable", this.room.cloudWords(wanted, keeps, nearest))
      harness = nearest
      noted.note = `${cloudUnavailableLine(this.deps.harnessLabel(wanted))}, so it runs on ${this.deps.harnessLabel(nearest)}, the person's next harness that does.`
      hostLog("agents", "a cloud Fin's harness doesn't run in the cloud; it starts on the next that does", { op, from: wanted, to: nearest })
    }
    if (!harness || !offers.harnesses.includes(harness))
      return refuse(op, "unknown-harness", `${name} runs no harness named ${harness ?? "(none)"}: it has ${offers.harnesses.join(", ") || "none"}.`)
    const own = this.states.tierOf(apex)
    const tier = childAccess(own, input.access)
    if (!tier) return refuse(op, "access", `A ${FIN_WORD} runs at most at its lead's access: this Thread is on ${own}, so ${input.access} is refused.`)
    const cwd = input.cwd ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.cwd : undefined)
    const remote = cwd ? await this.deps.remoteOf?.(cwd).catch(() => undefined) : undefined
    // A cloud start's checkout is its source's, read below. On a device, a project folder of several repositories has no
    // origin of its own: the device works in its own folder of the same project, or clones each repository into a new
    // one, as a new Thread started there from this folder does (`PlacedCheckouts.findSameProject`).
    const away = !remote && !cloud ? await this.awayCheckout(name, cwd, "projectCheckout" in offers && offers.projectCheckout === 1) : undefined
    if (away && "refused" in away) return refuse(op, "place-unavailable", away.refused)
    const tree = this.index.rootOf(apex.thread)
    if ((input.after?.length ?? 0) > AFTER_LIMIT)
      return refuse(op, "conflict", `A start waits on at most ${AFTER_LIMIT} ${FIN_WORD}s; it names ${input.after!.length}. Name the last of a chain instead of each one.`)
    const after = this.queue.afterOf(apex, input.after ?? [])
    if ("refused" in after) return refuse(op, after.refused, after.why)
    // A device just said its own count (`capabilities`); the cloud's machines are asked of this tree's Fins there first,
    // so work this device didn't send them counts. Those in other places are asked as this goes on.
    const placed = this.placedUnder(tree)
    const counted = (edge: ThreadParent) => cloud && placeOf(edge.asked.place) === where
    void this.placed.reconcilePlaced(placed.filter((edge) => !counted(edge)))
    await Promise.all([this.placed.reconcilePlaced(placed.filter(counted)), this.starts.recovery])
    // From here to its place or its queue row nothing is awaited, as for a start here.
    if (start.cancelled) return refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
    const counts = this.room.treeCounts(tree)
    const rate = this.room.rateRefusal(counts)
    if (rate) return refuse(op, "budget", rate)
    const full = this.room.full(where)
    const waiting = this.room.waitingForRoom(where)
    const why = !after.length && (full || waiting > 0) ? "place-full" : undefined
    // It waits for room there unless its Apex would rather be refused, or no Fin that ends makes any: the cloud's spend
    // for the day is reached, or its limits can't be read. It waits for those only when asked to.
    const frees = !cloud || freesAsOneEnds(this.room.placeLimit(where))
    if (why && (input.queue === false || (!frees && input.queue !== true)))
      return refuse(op, "budget", `${capitalized(full ?? `${name} has ${FIN_WORD}s waiting for room`)}.${waitingAhead(waiting)}${this.room.elsewhere(where)} ${frees ? `Leave queue out to have it start when ${name} has room` : "Pass queue: true to have it wait"}, or use place: here.`)
    // Its place by the device's own name, so every start there is counted under one key.
    const ruledReasoning = ruled?.settings?.options?.effort ?? ruled?.settings?.options?.reasoning
    const reasoningWord = ruledReasoning !== undefined && ruledReasoning !== true && ruledReasoning !== false ? String(ruledReasoning) : undefined
    const ruledFast = ruled?.settings?.options?.fast
    // A host from before long brief items would take this start and refuse it when it wrote the Fin's record: what's
    // over its limits goes into the objective for it, and a cloud machine, which isn't asked, is sent the same.
    const sent = "longBriefs" in offers && offers.longBriefs ? { brief: input.brief } : fitBrief(input.brief, EARLIER_BRIEF_LIMITS)
    if ("refused" in sent) return refuse(op, "conflict", `${name} runs an earlier Mako, which holds less of a brief: ${sent.refused}`)
    if (sent.carried) noted.note = [noted.note, sent.carried].filter(Boolean).join(" ")
    const account = this.models.startAccount(harness, input, ruled)
    const asked: AgentsStartInput = {
      ...input,
      ...(account !== undefined && { account }),
      brief: sent.brief,
      place: where,
      harness,
      ...(input.model === undefined && ruled?.settings?.model && harness === ruled.harness && { model: ruled.settings.model }),
      ...(input.reasoning === undefined && reasoningWord && harness === ruled?.harness && { reasoning: reasoningWord }),
      ...(input.fast === undefined && (ruledFast === true || ruledFast === "true") && harness === ruled?.harness && { fast: true }),
    }
    // A harness switched for the cloud keeps no model of the one it left.
    if (harness !== wanted) delete asked.model
    // A cloud start launches its folder's committed, pushed source, under one launch digest its every repeat sends.
    let cloudAway: CloudAway | undefined
    if (cloud && target.kind === "cloud") {
      // Its source is its folder's: an Apex with none has nothing to start from, and is told so rather than of an "undefined".
      if (!cwd) return refuse(op, "place-unavailable", `A ${FIN_WORD} in the cloud starts from its project's committed, pushed source, and this Thread has no folder to take it from. Pass cwd, or use place: here.`)
      const folder = cwd
      const made = await this.cloudAway(op, apex, asked, tier, harness, target.thread, folder).catch((error) => ({ refused: errorMessage({ error }) }))
      const { branch, base } = asked.workspace ?? {}
      if ("refused" in made)
        return refuse(op, "place-unavailable", branch
          ? `A ${FIN_WORD} in the cloud on the branch ${branch} starts from that branch's pushed tip in each repository of ${folder}, and it has none: ${made.refused}. Push ${branch} in each, with anything uncommitted or unpushed on it here, or use place: here.`
          : base
            ? `A ${FIN_WORD} in the cloud from the base ${base} starts from the pushed tip of the branch ${baseBranch(base)} in each repository of ${folder}, and it has none: ${made.refused}. Its machine clones a branch, so a tag or a commit can't be its base: name a branch pushed in each repository, push what ${baseBranch(base)} has here, or use place: here.`
            : `A ${FIN_WORD} in the cloud starts from this project's committed, pushed source, and ${folder} isn't one: ${made.refused}. Commit and push it, pass workspace with a branch pushed in each repository, or use place: here.`)
      cloudAway = made
    }
    const origin = remote ?? cloudAway?.repository.url
    const project = away?.project
    if (!origin && !project) return refuse(op, "place-unavailable", `A ${FIN_WORD} on ${name} works in its own checkout of this Thread's project, and this Thread's folder has nothing ${name} can clone.`)
    const record: QueuedStart = { lead: apex, input: asked, tier, harness, away: { target, ...(origin ? { remote: origin } : { project }), ...(cloudAway && { cloud: cloudAway }) }, ...(why && { why }), ...(after.length && { after }) }
    // Recorded before anything goes to the other device: a host that dies with the call on its way finds the start
    // here and asks again under the same op, so a Fin started there is never left without its Apex's record of it.
    this.queue.changeQueue((held) => held.queueSpawn({ op, tree, record: JSON.stringify(record), at: this.now(), away: true }))
    if (why || after.length) {
      hostLog("agents", "start queued", { op, ...(why && { why }), ...(full && { full }), waiting, place: where })
      const answer = this.queue.queuedAnswer(op, apex, false)
      this.engine.retire(start)
      void this.queue.drain()
      return answer
    }
    start.launching = { where, tree }
    const answer = await this.engine.launch(op, record, start)
    // Its Apex stopped it meanwhile: its record is the stop's now, settled once that device answers (`cancelAway`).
    if (start.cancelled || this.queuedAway(op)?.away?.stop) {
      this.lostPlacings.delete(op)
      return "refused" in answer ? answer : refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
    }
    // No answer came, so whether it started there isn't known: its record stays, and it's asked again once that device answers.
    if ("refused" in answer && this.lostPlacings.delete(op))
      return { ...this.queue.queuedAnswer(op, apex, false), why: `${name} didn't answer, so whether it started there isn't known. It's asked again under the same key once ${name} answers, and never started twice; agents_list shows it.` }
    // That device filled between its word and this start: it waits there as one that found it full does.
    if ("refused" in answer && answer.refused === "budget" && !cloud && input.queue !== false) {
      this.queue.changeQueue((held) => held.keepQueuedSpawn(op, JSON.stringify({ ...record, why: "place-full" } satisfies QueuedStart)))
      return this.queue.queuedAnswer(op, apex, false)
    }
    this.queue.changeQueue((held) => held.unqueueSpawn(op))
    return answer
  }

  /**
   * What a Fin placed on device `name` from `cwd`, a folder with no origin, works in there: a project folder's members,
   * for that device's own folder of the project or one it clones; or why it has nothing to clone, in the words a new
   * Thread's picker says it (`unclonableLine`), never as though the device were away.
   */
  private async awayCheckout(name: string, cwd: string | undefined, takesProjects: boolean): Promise<{ project: PlaceProject } | { refused: string }> {
    const leave = "or use place: here."
    if (!cwd) return { refused: `A ${FIN_WORD} on ${name} works in its own folder of this Thread's project, and this Thread has no folder. Pass cwd, ${leave}` }
    const source: FolderSource = await this.deps.folderSource?.(cwd).catch(() => undefined) ?? { kind: "none", why: "no-remote" }
    const members = cloneableMembers(source)
    if (source.kind === "project" && members) {
      if (!takesProjects) return { refused: `${name} needs Mako's update before a ${FIN_WORD} there can work in a project folder of several repositories (${cwd}). Update Mako on ${name}, pass cwd naming one repository of it, ${leave}` }
      const identity = await this.deps.projectIdentity?.(cwd).catch(() => undefined)
      return { project: { name: source.name, members, ...(identity && { identity }) } }
    }
    const line = unclonableLine(name, source) ?? `${name} doesn't have this project yet, and ${cwd} has no remote ${name} can clone.`
    const fix = source.kind === "none" && source.why === "not-git" ? `Pass cwd naming a repository or a project folder, ${leave}`
      : source.kind === "none" && source.why === "too-many" ? `Pass cwd naming one repository of it, ${leave}`
      : `Give ${source.kind === "project" ? "each" : "it"} a remote ${name} can clone, ${leave}`
    return { refused: `${line} ${fix}` }
  }

  /**
   * Places a Fin on another device: one call there, settled by its op, carrying what its Apex asked, the most it may
   * have, the remote its checkout is of, and this Apex as its parent. That device starts it as it starts its own and
   * writes its edge; this one keeps where it put it (`ThreadParent.placed`), so its notices are taken and this Apex's
   * operations on it are routed there. A call whose answer was lost isn't sent again here: the same clientKey asks
   * again, and the device answers the Fin it started.
   */
  async launchAway(op: string, queued: QueuedStart, start: StartRecord): Promise<AgentsStartResult> {
    const store = this.store()!
    const { lead: apex, input, tier, harness } = queued
    const { target, remote, project } = queued.away!
    const began = performance.now()
    // A cloud machine has no device of its own: the account relays its starts, and says where they came from itself.
    const self = this.places?.relays() ? "" : await this.places?.self()
    if (!this.places || self === undefined) return refuse(op, "place-unavailable", `This device isn't signed in to Mako now, so it can't reach ${placeName(target)}.`)
    const others = [...this.starts.values()].flatMap((other) => (other !== start && other.thread === apex.thread && other.name ? [other.name] : []))
    const name = uniqueName(input.name ?? input.title ?? input.brief.objective, new Set([...store.edges().children(apex.thread).map((edge) => edge.name), ...others]))
    start.name = name
    if (start.cancelled) return refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
    // A Fin placed on another device is its Apex's account's there (`AgentsPlaceInput.owner`): an Apex this device's
    // account doesn't hold (another account's, or one the person hasn't confirmed as theirs) would put its work on that
    // account's list from the other device, so it places none. A cloud machine's Apex is the account's own.
    const account = self ? this.deps.owner?.() : undefined
    const owner = account && store.publication(account).sessions.has(apex.session) ? account : undefined
    if (account && !owner)
      return refuse(op, "access", `This Thread isn't one this device's account holds yet (it's another account's, or the person hasn't confirmed it as theirs), so a ${FIN_WORD} it starts can't run on ${placeName(target)}. Use place: here to start it locally.`)
    // A cloud start is reserved, then made into its cloud Thread on its own machine, before it's placed there.
    const cloudAway = queued.away!.cloud
    let folder: string | undefined
    if (cloudAway) {
      // Sent from its first call to the account: from here a reservation may exist, so a stop must ask the account.
      this.keepAway(op, (away) => ({ ...away, sent: away.sent ?? this.now() }))
      // The account holds the Apex it's placed under to a Thread this device lists: a Fin's lead listed inside its own
      // lead's Thread has no row of its own there, so the Thread whose row it is stands for it.
      const made = await this.makeCloud(op, cloudAway, harness, this.index.listedThreadOf(apex.thread))
      if (!("folder" in made)) return made
      folder = made.folder
      if (start.cancelled) return refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
    }
    const files = await this.reach.filesFrom(apex, input.files)
    if ("refused" in files) return refuse(op, "conflict", files.refused)
    const carried = await carriedFiles(files)
    // Written before the call leaves: from here whether a Fin runs there is that device's to say, so a stop asks it. The
    // account it's placed for goes with it, for its edge here whichever answer brings it (`keepPlacedEdge`).
    this.keepAway(op, (away) => ({ ...away, sent: away.sent ?? this.now(), ...(owner && { owner }) }))
    this.rows.forget(apex.thread)
    const placed = await this.places.place(target, {
      version: input.account === undefined ? ORCHESTRATION_VERSION : ACCOUNT_PLACEMENT_VERSION,
      ...(input.account !== undefined && { account: input.account }),
      op,
      clientKey: input.clientKey,
      parent: { device: self, thread: apex.thread, session: apex.session, ...(apex.conversation && { conversation: apex.conversation }), access: this.states.tierOf(apex), ...(this.deps.tree?.open() && { records: true as const }) },
      ...(owner && { owner }),
      brief: input.brief,
      name,
      ...(input.title && { title: input.title }),
      ...(input.role && { role: input.role }),
      harness,
      ...(input.model && { model: input.model }),
      ...(input.reasoning && { reasoning: input.reasoning }),
      ...(input.fast !== undefined && { fast: input.fast }),
      ...(input.touches?.length && { touches: input.touches }),
      access: tier,
      // A cloud Fin works in its machine's clone, at its committed source, verified there before its brief.
      workspace: cloudAway && folder ? { folder, source: cloudAway.source } : { ...(remote ? { remote } : { project }), ...(input.workspace?.branch && { branch: input.workspace.branch }), ...(input.workspace?.base && { base: input.workspace.base }) },
      ...(input.mode && { mode: input.mode }),
      ...(input.wake && { wake: input.wake }),
      ...this.rulesToPlace(apex.thread),
      ...await this.notes.sharedToPlace(apex, input),
      ...(carried.length && { files: carried }),
      // The person's own instruction files go only to a cloud Fin's machine, and only once they said so.
      ...cloudAway && await this.homeToPlace(),
      // An API run's tree stays bound wherever its Fins run: the place keeps it for this Fin and every Fin under it.
      ...this.callers.boundToPlace(apex, op),
      // Its lead's model, which a Fin on its harness that names none runs on there as it would here.
      ...this.callers.leadToPlace(apex),
    })
    if ("lost" in placed) {
      // Asked again only once that device answers what it offers: until then nothing is known of it.
      this.places.forget(input.place ?? "")
      this.lostPlacings.add(op)
      return refuse(op, "unavailable", `${placeName(target)} didn't answer the start: ${placed.lost}`)
    }
    if ("refused" in placed) {
      // Full by its own count, whatever it last said: nothing more goes there until it says it has room.
      if (placed.refused === "budget") this.places.filled(input.place ?? "")
      return refuse(op, placed.refused, placed.why)
    }
    // Stopped while its start was on its way: no edge is written for it here, and the stop kept with its record ends
    // the Fin there (`cancelAway`).
    if (start.cancelled || this.queuedAway(op)?.away?.stop) {
      void this.engine.cancelAway(op)
      return refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
    }
    const edge = this.keepPlacedEdge(op, { ...queued, away: { ...queued.away!, ...(owner && { owner }) } }, placed)
    this.places.took(input.place ?? "")
    hostLog("agents", "start placed", { op, child: edge.child, place: input.place ?? "", harness: placed.harness, access: placed.access, ms: Math.round(performance.now() - began), ...(placed.deduped && { deduped: true }) })
    this.rows.childMoved(edge, false)
    this.notes.noteStart(apex, input, edge.child)
    return this.engine.started(store.edges().of(edge.child) ?? edge, apex, false)
  }

  /**
   * A cloud start's account steps, each settled there by the start's op, so a repeat after a lost answer is the same
   * step, never a second reservation, Thread or machine: reserved, then made into its cloud Thread on its own machine,
   * whose folder its committed source is prepared in. A lost answer keeps the start's row, asked again under its op.
   * `apex`: the Apex's Thread, which the account keeps for the Fin's machine, so a grant for the Apex serves its Fin there.
   */
  private async makeCloud(op: string, away: CloudAway, harness: string, apex: string): Promise<AgentsStartResult | { folder: string }> {
    const cloud = this.deps.cloudFins
    if (!cloud) return refuse(op, "place-unavailable", `${capitalized(FIN_WORD)}s don't start in the cloud from this device now. Use place: here to start it locally.`)
    const lost = (step: string, why: string) => {
      this.lostPlacings.add(op)
      return refuse(op, "unavailable", `The account didn't answer the cloud start's ${step}: ${why}`)
    }
    let reserved: CloudFinAnswer
    try {
      reserved = await cloud.reserve(away.start)
    } catch (error) {
      return lost("reservation", errorMessage({ error }))
    }
    if (!reserved.ok) return refuse(op, cloudRefusal(reserved.reason), cloudWords(reserved.reason))
    // A cloud from before project folders makes nothing for one: its reservation is given back, and the start refused.
    if (away.at && !reserved.limits.folders) {
      await cloud.cancel(away.start).catch((error) => hostWarn("agents", "a cloud start's reservation wasn't given back; it ends with its lease", { op, error: errorMessage({ error }) }))
      return refuse(op, "place-unavailable", `Mako's cloud doesn't start a ${FIN_WORD} from a folder of several repositories yet. ${oneRepository(away.source)}`)
    }
    let made: CloudFinPlaced
    try {
      made = await cloud.start({ ...away.start, repository: away.repository, harness, ...(reserved.limits.apexes && { apex }), ...(away.at && { folder: away.at }) })
    } catch (error) {
      return lost("start", errorMessage({ error }))
    }
    if (!made.ok) return refuse(op, cloudRefusal(made.reason), made.detail)
    if (away.at && made.folder !== away.at) return refuse(op, "unavailable", `The cloud made its machine's checkout at ${made.folder}, not at ${away.at}, so its project's repositories can't be placed beside it.`)
    const folder = made.folder
    this.keepAway(op, (kept) => (kept.cloud ? { ...kept, cloud: { ...kept.cloud, folder } } : kept))
    return { folder }
  }

  /**
   * This device's record of a Fin its Apex placed elsewhere, from that place's answer: at work from its brief until
   * its device says how it went. `closed` when its Apex stopped it before that answer came.
   */
  keepPlacedEdge(op: string, queued: QueuedStart, placed: AgentsPlaced, closed?: { at: number; why: string }): ThreadParent {
    const { lead: apex, input } = queued
    const session = SessionIdSchema.parse(apex.session)
    return this.store()!.keepEdge({
      child: ThreadIdSchema.parse(placed.child),
      parent: ThreadIdSchema.parse(apex.thread),
      parentSession: session,
      name: placed.name,
      role: input.role ?? "worker",
      origin: "started",
      asked: {
        brief: input.brief,
        harness: placed.harness,
        ...(input.model && { model: input.model }),
        ...(input.reasoning && { reasoning: input.reasoning }),
        ...(input.fast !== undefined && { fast: input.fast }),
        ...(input.rule !== undefined && { rule: input.rule }),
        access: placed.access,
        ...(input.place && { place: input.place }),
        ...(input.workspace && { workspace: input.workspace }),
        ...(input.mode && { mode: input.mode }),
        ...(input.wake && { wake: input.wake }),
        ...(input.touches?.length && { touches: input.touches }),
        ...(input.proceed && { proceed: input.proceed }),
        ...(input.placedBecause && { placedBecause: input.placedBecause }),
      },
      op,
      startedBy: { kind: "agent", session },
      createdAt: this.now(),
      ...(placed.note && { tuned: { source: "asked" as const, note: placed.note.slice(0, 2_000) } }),
      placed: {
        target: queued.away!.target,
        ...(placed.session && { session: placed.session }),
        ...(placed.conversation && { conversation: placed.conversation }),
        working: !closed && placed.state !== "ended",
        epoch: 1,
        // What it runs on there, as its place said: its roster and an API run's Fin say it as one started here does.
        ...(placed.model && { model: placed.model }),
        ...(placed.words && { runsOn: placed.words }),
        // The account its start said it's placed for: the one its Apex's row names it for, wherever that Apex goes.
        ...(queued.away?.owner && { owner: queued.away.owner }),
      },
      ...(closed && { closedAt: closed.at, closedReason: stopReason(closed.why) }),
    })
  }

  /**
   * A cloud start's own record: its folder's committed source (`CloudFins.capture`), the repository its machine clones,
   * and the start the account knows it by, its launch digest covering everything it launches.
   */
  private async cloudAway(op: string, apex: Apex, input: AgentsStartInput, tier: AccessTier, harness: string, thread: string, folder: string): Promise<CloudAway> {
    const workspace = input.workspace
    const source = await this.deps.cloudFins!.capture(folder, workspace?.branch ? { branch: workspace.branch } : workspace?.base ? { base: workspace.base } : undefined)
    // A project folder's: its machine makes the folder where a moved Thread's is (`cloudRootOf`), its own path when it's
    // in a home folder and otherwise the one its first repository's name gives, with each repository at its place in it.
    // A Windows folder, a network share's or one on another disk sends nothing of its path.
    const at = source.project ? projectThere(folder, source.project.path, source.repository.url) : undefined
    const inputSha256 = await cloudFinInputSha256({
      version: input.account === undefined ? ORCHESTRATION_VERSION : ACCOUNT_PLACEMENT_VERSION,
      ...(input.account !== undefined && { account: input.account }),
      op,
      parentThread: apex.thread,
      brief: input.brief,
      ...(input.name && { name: input.name }),
      ...(input.title && { title: input.title }),
      ...(input.role && { role: input.role }),
      harness,
      ...(input.model && { model: input.model }),
      ...(input.reasoning && { reasoning: input.reasoning }),
      ...(input.fast !== undefined && { fast: input.fast }),
      ...(input.touches?.length && { touches: input.touches }),
      access: tier,
      ...(input.mode && { mode: input.mode }),
      ...(input.wake && { wake: input.wake }),
      source: source.sha256,
      ...(at && { folder: at }),
    })
    return { start: CloudFinStartSchema.parse({ op, inputSha256, thread }), repository: source.repository, source, ...(at && { at }) }
  }

  /** Whether a start's call to its device got no answer, told once: its record stays for the next ask. */
  placingLost(op: string): boolean {
    return this.lostPlacings.delete(op)
  }

  /** A start queued for another place, by its op, as its row stands now. */
  queuedAway(op: string): QueuedStart | undefined {
    const spawn = this.store()?.queuedSpawns().find((each) => each.away && each.op === op)
    const queued = spawn && parseQueued(spawn)
    return queued?.away ? queued : undefined
  }

  /** Rewrites what a queued start for another place keeps of that place (`QueuedStart.away`), in its row as it stands now. */
  keepAway(op: string, change: (away: NonNullable<QueuedStart["away"]>) => NonNullable<QueuedStart["away"]>): void {
    const queued = this.queuedAway(op)
    if (!queued?.away) return
    const away = change(queued.away)
    this.queue.changeQueue((held) => held.keepQueuedSpawn(op, JSON.stringify({ ...queued, away } satisfies QueuedStart)))
  }

  /** The Fins of a tree that run elsewhere, as far down as this device holds the tree. */
  placedUnder(root: string): ThreadParent[] {
    const edges = this.store()?.edges()
    const found: ThreadParent[] = []
    const visit = (parent: string, depth: number) => {
      if (depth > 10_000) return
      for (const edge of edges?.children(parent) ?? []) {
        if (edge.placed) found.push(edge)
        else visit(edge.child, depth + 1)
      }
    }
    visit(root, 0)
    return found
  }
}
