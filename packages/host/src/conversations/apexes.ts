import { WritersSchema, writerKey } from "../base/memory-writers.js"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import type { ListedApex } from "@mako/protocol/thread-listing"
import { basename, isAbsolute, join } from "node:path"
import { createHash, randomUUID } from "node:crypto"
import { z } from "zod"
import type { AccountMemory, ProjectRules } from "@mako/protocol/account-rules"
import { hostLog } from "../base/host-log.js"
import { ApiRunBoundSchema, type ApiRunBound } from "@mako/protocol/device-runs"
import { boundTreeOf } from "./api-runs.js"
import { publishFileSync, publisherFile } from "../base/published-files.js"
import { MemoryFiles, memoryProjection, MemoryFilesSchema, memoryIndexPath, memoryPath, recoverMemoryWrite } from "../base/memory-files.js"
import { realPath, sameFolder } from "../base/real-folders.js"
import { sessionAccessTier, type AccessTier } from "../contracts/access.js"
import { ACCESS_LADDER, APEX_WORD, FIN_WORD, parentChange, type AgentCaller, type ThreadParent } from "../contracts/agents.js"
import type { RoleRules } from "../contracts/fin-tuning.js"
import {
  APEX_LINE_CHARS,
  descriptionText,
  AFTER_APEX,
  APEX_NOTE_PREFIX,
  APEX_NAME_CHARS,
  PLAN_CHARS,
  PLAN_FILE,
  RULE_LAYER_CHARS,
  RULES_BUDGET_CHARS,
  ApexProfileSchema,
  ApexStartSchema,
  learnedLast,
  seedPlan,
  apexDescription,
  apexDigest,
  answeredLine,
  describedAs,
  finDefaultsAsRules,
  descriptionParts,
  descriptionRefusal,
  checkPlanItem,
  listedApex,
  parsePlan,
  planQuestion,
  planText,
  digestNote,
  gatherWords,
  joinedNote,
  releasedNote,
  needsChanged,
  planGaps,
  planIsEmpty,
  planNote,
  ruleLayerLines,
  ruleParts,
  BETWEEN_APEXES_MS,
  type BetweenRow,
  type ApexActInput,
  type ApexActResult,
  type ApexChange,
  type ApexCreateInput,
  type ApexCreateResult,
  type ApexDigest,
  type ApexEntry,
  type ApexSuggestions,
  type LeadSuggestion,
  type SplitSuggestion,
  SPLIT_MIN_FINS,
  SUGGEST_LEAD_DAYS,
  SUGGEST_WINDOW_MS,
  suggestionKey,
  type ApexHealth,
  type ApexOwnRules,
  type PersonLayers,
  type ApexGatherResult,
  type ApexReleaseResult,
  type ApexPlanInput,
  type ApexPlanReading,
  type ApexPlanResult,
  type ApexProfile,
  type ApexProfileResult,
  type ApexRefused,
  type ApexRulesInput,
  type ApexRulesReading,
  type ApexRulesResult,
  type ApexStandingLines,
  type ApexStart,
  type GatherRefused,
  type KeptLayer,
  type KeptNotes,
  type MemorySaveInput,
  type MemorySaveResult,
  type MemoryRecallInput,
  type MemoryRecallResult,
  type LessonSaveResult,
  type RuleLayer,
  type RuleReading,
  type Remembered,
} from "../contracts/apexes.js"
import { MEMORY_QUOTE_CHARS, MemorySchema, liveMemory, memoryProvenance, type Memory, type MemoryKind, type MemoryScope } from "../contracts/memory.js"
import type { ProseReads } from "../contracts/prose-guard.js"
import { ApexMailHeldSchema, ApexMailSchema } from "@mako/protocol/apex-mail"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { LiveStartOptions, LiveSummary } from "../contracts/live-conversations.js"
import type { LiveSessionState, PromptAttachment } from "../contracts/providers-acp.js"
import type { SessionSettings } from "@mako/sessions/settings"
import type { NativeAgent } from "../contracts/native-agents.js"
import { threadHandle } from "../contracts/thread-handles.js"
import { placeWords, sentBackMail, type AccountApex } from "./apex-mail.js"
import { SHARED_NOTES_FILE } from "../contracts/shared-notes.js"
import { SessionIdSchema, ThreadIdSchema, type Actor } from "../contracts/thread-identity.js"
import { projectFolder, projectFolderOf, worktreeIn } from "../contracts/worktree-paths.js"
import { APEX_DECIDE, PROOF_OF_DONE } from "../contracts/children.js"
import type { PlaceDevice } from "./agent-places.js"
import type { RuleProposals } from "./rule-proposals.js"
import { currentLesson } from "./memory-topic.js"
import type { MemoryMerges } from "./memory-merges.js"
import type { ThreadStore } from "../threads/index.js"
import type { CarriedNotes } from "../workspaces/index.js"
import { namedUuid } from "./cloud-moves.js"

/** Mako's own words to an Apex, never the person's: a Thread moved in, handed over, or let go. */
const APEX_ACTOR: Actor = { kind: "service", name: "apex" }

/** What the Apexes read of the agents engine: rosters, and how to tell windows a Shiver changed. */
interface ApexAgents {
  sendProject?: import("./agents.js").Agents["sendProject"]
  roster(conversation: string): readonly NativeAgent[]
  leadsFins(conversation: string): boolean
  conversationFor(thread: string): string | undefined
  /** Why work an API run hands to another Thread on this device doesn't go there (`Agents.apiRunHandRefusal`). */
  apiRunHandRefusal?(bound: ApiRunBound, name: string): Promise<string | undefined>
  /** A Thread came under an Apex or left one: each named Apex's roster reads it again. */
  membersChanged(...parents: string[]): void
  /** Mako tells an Apex something once, in its next turn, waking nobody (an fyi of Mako's own). */
  tellApex?(thread: string, text: string): void
}

/** What the Apexes read and send of the live conversations. */
export interface ApexLive {
  session(id: string): LiveSessionState | undefined
  listed(): readonly LiveSummary[]
  pauseAllState?(): { at: number } | null
  held(id: string): { elsewhere?: string; permissions?: readonly unknown[]; requests: readonly { id: string; status?: string }[] } | undefined
  submit(id: string, requestId: string, text: string, attachments: PromptAttachment[], tuning?: SessionSettings, targetBindingId?: string, displayText?: string, actor?: Actor): void
}

export interface ApexesDeps {
  projectApexes?: import("./project-apex.js").ProjectApexes
  store(): ThreadStore | undefined
  live: ApexLive
  agents(): ApexAgents | undefined
  /** Starts a conversation as `mako:live-start` does. */
  startLive(harness: string, cwd: string, options: LiveStartOptions): Promise<void>
  /** The harness an Apex starts on when nobody named one: the first signed in for `cwd` in the person's order (`defaultHarness`). */
  defaultHarness?(cwd: string): Promise<string | undefined>
  archived?(conversation: string): boolean
  /** The person's data: each Apex's files are in `apexes/<thread>`, the layered rules in `rule-layers.json`. */
  userRoot: string
  /** Resolved at each read or save because a host can change accounts. */
  rulesRoot?(): string
  /** A signed-in device can recognize its own memory edits without naming the device to a Thread. */
  memoryDevice?(): string | undefined
  memoryDevices?(): Promise<readonly { id: string; name: string }[] | undefined>
  /** The person or an agent changed the rules file here: the account hears it soon (`RulesAccount`). */
  rulesEdited?(): void
  /** The folders whose rules and lessons stay on this device: neither a repository nor a project folder of them. */
  rulesStaying?(): readonly string[]
  emit(event: HostEvent): void
  /** The title a conversation's harness gave its session, as its row shows it; none where the catalog has none. */
  sessionTitle?(conversation: string): string | undefined
  /**
   * On a cloud machine: the person's rules and lessons for a folder's project as their account keeps them
   * (`MachineRules`), which stand over this host's own file, where the machine keeps none of the person's.
   */
  accountRules?(folder: string): ProjectRules | undefined
  /** The person's rules for every Apex or every Fin (Settings › Models), which the preview shows as their own line. */
  roleRules?(role: RoleRules): string | undefined
  /** The account's devices but this one, where an Apex can start Fins; none when it isn't signed in. */
  devices?(): Promise<readonly PlaceDevice[]>
  /** Whether `cwd` is a Git checkout (or a project folder of several) a Thread's own worktree can be made of. */
  worktrees?(conversation: string, cwd: string, name: string): Promise<boolean>
  /** The person's Apexes the account lists on other devices and in the cloud, which an Apex's briefing names too. */
  accountApexes?(): readonly AccountApex[]
  /** The automations an Apex owns (`to: apex:<its handle>`) that are paused, and why: its turn's note says so. */
  pausedAutomations?(apex: Pick<ApexEntry, "thread" | "handle" | "name">): readonly { name: string; why: string }[]
  /** An agent's change to a rule layer (`memory_save` with `layer`): applied or proposed as the person's switch says. */
  rules?(): RuleProposals | undefined
  /** An agent's merge of lessons (`memory_save` with `merges`): always proposed for the person. */
  merges?(): MemoryMerges | undefined
  now?(): number
}

/** A message waiting to post, as the outbox keeps it (`apex-mail.ts`): its message, read here for the Overview. */
const MailOutSchema = z.lazy(() => z.object({
  mail: z.lazy(() => ApexMailSchema),
  /** The account took it, and how its recipient stood then (`ThreadStore.settleMailOut`). */
  admitted: z.object({ at: z.number(), owner: z.lazy(() => ApexMailHeldSchema).optional() }).optional(),
}))

/** The mail this host's Apexes sent through the account, as each Apex's Between Apexes list reads it (`accountMail`). */
interface AccountMail {
  out: readonly { id: string; at: number; record: z.infer<typeof MailOutSchema> | undefined }[]
  sent: readonly { id: string; at: number; record: z.infer<typeof MailOutSchema> | undefined }[]
}

/** The account's other devices as the briefing last read them, and whether it's reading them again. */
interface KnownDevices {
  at: number
  list: readonly PlaceDevice[]
  reading?: true
}

/** How long the account's devices, as last read, stand for the briefing. */
const DEVICES_FRESH_MS = 5 * 60_000

/** What a conversation reads of every layer, and the project folder it works in. */
interface ConversationReading {
  reading: RuleReading
  folder?: string
}

/** `rule-layers.json`: the person's own layers, by folder, and the lessons agents saved. Unknown fields stay. */
const RuleLayersFileSchema = z.lazy(() => z.looseObject({
  version: z.literal(1),
  memoryFiles: MemoryFilesSchema.optional(),
  writers: WritersSchema.optional(),
  removedMemories: z.array(z.string()).optional(),
  you: z.string().max(RULE_LAYER_CHARS).optional(),
  /** When each layer was last saved (absent from a build before Settings › Rules & skills): what that page says of it. */
  youAt: z.number().optional().catch(undefined),
  folders: z.record(z.string(), z.looseObject({
    you: z.string().max(RULE_LAYER_CHARS).optional(),
    shared: z.string().max(RULE_LAYER_CHARS).optional(),
    youAt: z.number().optional().catch(undefined),
    sharedAt: z.number().optional().catch(undefined),
  })).catch({}),
  memories: z.array(z.unknown()).optional(),
  detached: z.array(z.object({ folder: z.string(), project: z.string().nullable(), layers: z.unknown().optional(), memories: z.array(z.unknown()) })).optional(),
  trusted: z.array(z.string()).optional(),
}).transform((file, context) => memoryProjection(file, context)))
type RuleLayersFile = z.infer<typeof RuleLayersFileSchema>
/** `rule-layers.json` as the account follow reads and changes it (`tools/rules-account.ts`). */
export type PersonRulesFile = RuleLayersFile

const RULES_FILE = "RULES.md"
const FIN_RULES_FILE = "FIN-RULES.md"
/** What a carried NOTES.md may hold: its sections at their most lines. */
const SHARED_NOTES_CHARS = 60_000
/** A notes-file call from a Thread that keeps none. */
const NO_NOTES = `This Thread keeps no plan or rules: an ${APEX_WORD} keeps them. apex promote makes this one an ${APEX_WORD}, when the person asks.`

/**
 * Deliberate Apexes (`contracts/apexes.ts`): making one, a Thread made one and back, Threads gathered under one or
 * handed to another, its plan and rules, the person's layered rules and the lessons agents save, and what an Apex
 * and its Fins read of them at a turn's start. Its profile is the Thread store's (`apexes`); its plan and rules are
 * files in its folder of the person's data, which every device reads through this host.
 */
export class Apexes {
  private readonly created = new Map<string, ApexCreateResult>()
  /** Each Apex's plan as its row last listed it, by the file's time and size: read again only once the file moved. */
  private readonly listedPlans = new Map<string, { mtimeMs: number; size: number; text: string | undefined }>()
  private readonly deps: ApexesDeps
  /** When each Apex's last turn started, here: its plan's gaps count Fins that ended since. */
  private readonly turnsAt = new Map<string, number>()
  /** Each Apex's plan as its transcript last read or wrote it (`planLines`); a host restart forgets it, and the plan goes whole once. */
  private readonly planSeen = new Map<string, string>()
  /** The Threads that wrote a plan or rules of their own, read once from the person's data and added to as one is written (`keeperOf`). */
  private noted?: Set<string>
  /** The account's other devices as last read, for the briefing; read again at most every few minutes. */
  private devices: KnownDevices = { at: 0, list: [] }
  /** The health every Apex was last listed with, so a turn's end lists them again only when a count moved. */
  private healthSaid = ""

  constructor(deps: ApexesDeps) {
    this.deps = deps
  }

  /** The account's other devices as last read, asking again in the background once that's a few minutes old. */
  private devicesKnown(): readonly PlaceDevice[] {
    const read = this.deps.devices
    if (read && !this.devices.reading && this.now() - this.devices.at > DEVICES_FRESH_MS) {
      this.devices = { ...this.devices, reading: true }
      void read().then(
        (list) => { this.devices = { at: this.now(), list } },
        () => { this.devices = { at: this.now(), list: this.devices.list } },
      )
    }
    return this.devices.list
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private store(): ThreadStore | undefined {
    return this.deps.store()
  }

  // ── Who's who ──

  /** Every deliberate Apex whose Thread is here, newest made last. */
  list(): ApexEntry[] {
    const store = this.store()
    if (!store) return []
    // The account's mail is one table for every Apex: read once a list, not once an Apex.
    const mail = this.accountMail(store)
    return store.apexes().flatMap((profile) => {
      const entry = this.entryOf(profile, mail)
      return entry ? [entry] : []
    })
  }

  /**
   * Every deliberate Apex here as `list` says it, without the health its rail row counts: for the router, belonging,
   * an Apex's briefing and lookups by name, which never read it. Health is most of a list's cost: at 30 Apexes with a
   * week of messages, 20 ms of the 22 a list took.
   */
  entries(): ApexEntry[] {
    const store = this.store()
    if (!store) return []
    return store.apexes().flatMap((profile) => {
      const entry = this.entryOf(profile)
      return entry ? [entry] : []
    })
  }

  profileOf(thread: string): ApexProfile | undefined {
    return this.store()?.apex(thread)
  }

  /**
   * Who keeps notes files (PLAN.md, RULES.md, FIN-RULES.md) for a Thread: an Apex, which they belong to; and a Thread
   * that leads Fins and already has some (`led`), since builds before Apexes were only the made ones kept them for any
   * Thread from its first Fin. What it wrote stays its own, read and kept up, and Make this an Apex adopts them where
   * they are. A Thread that starts leading now keeps none. Undefined for any other Thread.
   */
  keeperOf(thread: string): { name: string; led: boolean; profile?: ApexProfile } | undefined {
    this.adoptArriving()
    const store = this.store()
    const id = ThreadIdSchema.safeParse(thread).data
    if (!store || !id) return undefined
    const profile = store.apex(id)
    if (profile) return { name: profile.name, led: false, profile }
    if (!this.notedThreads().has(id) || !store.edges().children(id).length) return undefined
    const conversation = this.deps.agents()?.conversationFor(id)
    const title = store.thread(id)?.title?.trim() || (conversation ? this.deps.live.session(conversation)?.title?.trim() : undefined)
    const edge = store.edges().of(id)
    return { name: title || (edge ? `fin:${edge.name}` : "this Thread"), led: true }
  }

  /** `mail`: the account's mail as `accountMail` read it, for its health; none reads no health. */
  private entryOf(profile: ApexProfile, mail?: AccountMail): ApexEntry | undefined {
    const store = this.store()
    if (!store || !store.thread(ThreadIdSchema.parse(profile.thread))) return undefined
    const conversation = this.deps.agents()?.conversationFor(profile.thread)
    const session = conversation ? this.deps.live.session(conversation) : undefined
    const folder = this.folderOf(conversation)
    const health = conversation && mail ? this.healthOf(profile.thread, conversation, mail) : undefined
    return {
      ...profile,
      ...describedAs(apexDescription(profile)),
      handle: threadHandle(profile.thread, folder, store.handleLength(profile.thread)),
      ...(conversation && { conversation }),
      ...(folder && { folder }),
      ...(session?.harness && { harness: session.harness }),
      ...(health && { health }),
    }
  }

  /**
   * What an Apex holds and owes, and its queue (`ApexHealth`): messages from other Apexes still queued for its next
   * turn, asks and handoffs it took and hasn't answered, and its Fins waiting for room. Undefined while all are 0.
   */
  private healthOf(thread: string, conversation: string, mail: AccountMail): ApexHealth | undefined {
    const queuedHere = new Set((this.deps.live.held(conversation)?.requests ?? []).flatMap((asked) => ("status" in asked && (asked.status === "queued" || asked.status === "held") ? [asked.id] : [])))
    let waiting = 0
    let owes = 0
    for (const row of this.between(thread, mail)) {
      if (row.way !== "in" || row.state === "answered" || (row.kind !== "ask" && row.kind !== "handoff")) continue
      if (queuedHere.has(row.key)) waiting += 1
      else if (row.state === "owed") owes += 1
    }
    const queued = (this.deps.agents()?.roster(conversation) ?? []).filter((agent) => agent.child?.state?.kind === "queued").length
    return waiting || owes || queued ? { waiting, owes, queued } : undefined
  }

  /** The person's Apexes again, to every window, when what one holds, owes or queues changed: its rail row counts it. */
  healthMoved(): void {
    const apexes = this.list()
    const said = JSON.stringify(apexes.map((apex) => [apex.thread, apex.health]))
    if (said === this.healthSaid) return
    this.healthSaid = said
    // The list just read is the one every window hears: read again, it was a second pass over every Apex's messages.
    this.deps.emit({ type: "apexes", apexes })
  }

  /**
   * A deliberate Apex as its row lists it for every other device (`listedApex`), on the row of its own conversation
   * only (the one `conversationFor` names), so a Thread's other Sessions don't carry its plan again. Undefined for any
   * other row. It reads the plan file only when the file's time or size moved since the last row.
   */
  listed(thread: string, conversation: string): ListedApex | undefined {
    const profile = this.store()?.apex(thread)
    if (!profile || this.deps.agents()?.conversationFor(thread) !== conversation) return undefined
    const path = join(this.folder(thread), PLAN_FILE)
    let stat: { mtimeMs: number; size: number } | undefined
    try {
      stat = statSync(path)
    } catch {
      stat = undefined
    }
    if (!stat) {
      this.listedPlans.delete(thread)
      return listedApex(profile, undefined, undefined)
    }
    let held = this.listedPlans.get(thread)
    if (!held || held.mtimeMs !== stat.mtimeMs || held.size !== stat.size) {
      held = { mtimeMs: stat.mtimeMs, size: stat.size, text: this.read(thread, PLAN_FILE) }
      this.listedPlans.set(thread, held)
    }
    return listedApex(profile, held.text, stat.mtimeMs)
  }

  /** The project folder a conversation works in: its main checkout for a worktree. */
  folderOf(conversation: string | undefined): string | undefined {
    const cwd = conversation ? this.deps.live.session(conversation)?.cwd : undefined
    return projectFolder(this.store()?.worktrees(), cwd) ?? cwd
  }

  private threadOf(conversation: string): string | undefined {
    return this.store()?.journalPlacement(conversation)?.thread
  }

  /** The caller's own Thread and conversation, for an agent's tool call; the person names the conversation. */
  private callerThread(caller: AgentCaller, conversation?: string): { thread: string; conversation: string } | ApexRefused {
    const store = this.store()
    if (!store) return { refused: "unavailable", why: "Apexes need the Thread store, which didn't open on this host." }
    if (caller.kind === "agent") {
      const session = SessionIdSchema.safeParse(caller.session)
      const placed = session.success ? store.sessionPlacement(session.data) : undefined
      const found = placed && store.conversationsOf(placed.session).at(-1)
      if (!placed || !found) return { refused: "no-thread", why: "No Thread has that Session." }
      return { thread: placed.thread, conversation: found }
    }
    if (caller.kind === "person" && conversation) {
      const thread = this.threadOf(conversation)
      return thread ? { thread, conversation } : { refused: "no-thread", why: "That conversation has no Thread yet." }
    }
    return { refused: "not-yours", why: `Name the conversation of the ${APEX_WORD}.` }
  }

  private changed(): void {
    this.deps.emit({ type: "apexes", apexes: this.list() })
  }

  /** These Threads came under an Apex or left one: windows, the account's list and the index hear it at once. */
  placed(threads: readonly string[]): void {
    const store = this.store()
    if (!store || !threads.length) return
    const changes = [...new Set(threads)].flatMap((thread) => {
      const id = ThreadIdSchema.safeParse(thread).data
      return id ? [parentChange(id, store.edges().of(id))] : []
    })
    if (changes.length) this.deps.emit({ type: "thread-parents", changes })
  }

  /**
   * Profiles from earlier builds, migrated in place once: one from before descriptions takes its line as its
   * description (the line stays beside it, as `purpose`, for older builds); one with Fins' defaults has them written
   * into its own rules as lines (`finDefaultsAsRules`), which it reads from its next turn, and the defaults dropped;
   * one with no owner is the person's.
   * A repeat finds nothing to do, and a line already in its rules isn't written twice.
   */
  migrate(): void {
    const store = this.store()
    if (!store) return
    this.tidyNotes()
    let described = 0
    let ruled = 0
    for (const profile of store.apexes()) {
      const retiredFins = store.retiredFins(profile.thread)
      const retired = retiredFins !== undefined
      const lines = retiredFins ? finDefaultsAsRules(retiredFins) : []
      if (profile.description !== undefined && !retired && profile.owner) continue
      try {
        if (lines.length) {
          const rules = this.read(profile.thread, RULES_FILE)?.trim() ?? ""
          const missing = lines.filter((line) => !rules.includes(line))
          if (missing.length) this.write(profile.thread, RULES_FILE, `${[rules, missing.join("\n")].filter(Boolean).join("\n\n")}\n`)
          ruled += 1
        }
        store.keepApex({ ...profile, ...(profile.description === undefined && profile.purpose && describedAs(profile.purpose)), owner: profile.owner ?? { kind: "person", id: store.localPrincipal } })
        if (profile.description === undefined && profile.purpose) described += 1
      } catch (error) {
        hostLog("apexes", "not migrated", { thread: profile.thread, error: error instanceof Error ? error.message : String(error) })
      }
    }
    if (described || ruled) hostLog("apexes", "migrated", { described, ruled })
  }

  /**
   * What earlier builds left in the notes folders, gone once: the empty placement lock beside each file, an emptied
   * layer's empty file, and a plan still exactly the headings a new Apex was given, which says nothing; and rules whose
   * Learned section holds rules, put back above it (`learnedLast`). A plan or rules with anything written in them stay.
   */
  private tidyNotes(): void {
    const root = join(this.deps.userRoot, "apexes")
    let removed = 0
    let threads: string[]
    try {
      threads = readdirSync(root)
    } catch {
      return
    }
    for (const thread of threads) {
      const id = ThreadIdSchema.safeParse(thread).data
      if (!id) continue
      const folder = join(root, id)
      let names: string[]
      try {
        names = readdirSync(folder)
      } catch {
        continue
      }
      const profile = this.store()?.apex(id)
      const skeleton = profile && seedPlan(profile.name, descriptionParts(apexDescription(profile))?.line)
      for (const name of names) {
        const notes = name === PLAN_FILE || name === RULES_FILE || name === FIN_RULES_FILE
        const text = notes ? this.read(id, name) : undefined
        // Rules whose Learned section took rules that aren't lessons: put back above it.
        if (name === RULES_FILE && text?.trim() && learnedLast(text.trim()) !== text.trim()) {
          this.write(id, name, `${learnedLast(text.trim())}\n`)
          removed += 1
          continue
        }
        if (publisherFile(name) || (notes && (!text?.trim() || (name === PLAN_FILE && text === skeleton)))) {
          try {
            rmSync(join(folder, name), { force: true })
            removed += 1
          } catch (error) {
            hostLog("apexes", "a notes folder's leftover stayed", { thread: id, name, error: error instanceof Error ? error.message : String(error) })
          }
        }
      }
    }
    if (removed) hostLog("apexes", "notes folders tidied", { changed: removed })
  }

  /**
   * The messages between this Apex and the others in the last week, newest first (`BetweenRow`): what it was sent and
   * sent, here or through the account, and the mail the account hasn't taken yet, which waits as held.
   */
  between(thread: string, mail?: AccountMail): BetweenRow[] {
    const store = this.store()
    if (!store) return []
    const now = this.now()
    const { out: outbox, sent: admittedMail } = mail ?? this.accountMail(store)
    // A week of messages names a few peers: each peer's profile, title and conversation read once, not once a message.
    const conversations = new Map<string, string | undefined>()
    const conversationOf = (other: string) => {
      if (!conversations.has(other)) conversations.set(other, this.deps.agents()?.conversationFor(other))
      return conversations.get(other)
    }
    const names = new Map<string, string>()
    const nameOf = (other: string) => {
      let name = names.get(other)
      if (name !== undefined) return name
      const conversation = conversationOf(other)
      name = store.apex(other)?.name ?? store.thread(ThreadIdSchema.parse(other))?.title ?? (conversation && this.deps.live.session(conversation)?.title) ?? "another Thread"
      names.set(other, name)
      return name
    }
    const messages = store.apexMessagesOf(thread, now - BETWEEN_APEXES_MS)
    // Mail this Apex sent through the account is answered by a message back that names it (`re`).
    // One the person sent back here names it the same way, and isn't its answer.
    const named = (back: boolean) => new Map(messages.flatMap((message) => (message.thread === thread && message.mail?.remote && message.mail.re && (message.mail.back === "person") === back ? [[message.mail.re, message.at] as const] : [])))
    const replies = named(false)
    const backs = named(true)
    const rows: BetweenRow[] = messages.map((message) => {
      const way = message.thread === thread ? "in" : "out"
      const kind = message.mail?.kind ?? "ask"
      const peer = way === "in" ? message.mail?.from.name ?? nameOf(message.sender.thread) : nameOf(message.thread)
      // One the person sent back is owed nothing.
      const state: BetweenRow["state"] = message.reply ? "answered" : (kind === "ask" || kind === "handoff") && !message.notification && !message.sentBack ? "owed" : "delivered"
      const text = message.mail?.text?.split("\n", 1)[0]?.slice(0, 200)
      return {
        key: message.request, at: message.at, way, peer, kind, state,
        ...(text && { text }),
        ...(message.mail?.task && { task: message.mail.task }),
        ...(message.reply && { answeredAt: message.reply.at }),
        ...(message.mail?.back && { back: true as const }),
        ...(message.sentBack && { sentBack: message.sentBack.at }),
        conversation: way === "in" ? message.conversation : conversationOf(message.thread) ?? message.conversation,
      }
    })
    const first = (text: string) => text.split("\n", 1)[0].slice(0, 200)
    for (const out of outbox) {
      const mail = out.record?.mail
      if (!mail || mail.from.thread !== thread) continue
      rows.push({ key: out.id, at: out.at, way: "out", peer: mail.to.name ?? "another Apex", kind: mail.kind, state: "held", held: { by: "here" }, text: first(mail.text), ...(mail.task && { task: mail.task }), ...(sentBackMail(mail) && { back: true as const }) })
    }
    // Mail the account took: held there while the other's device was off as it took it, until a reply names it.
    for (const sent of admittedMail) {
      const record = sent.record
      if (!record?.admitted || record.mail.from.thread !== thread) continue
      const { mail, admitted } = record
      const answeredAt = replies.get(mail.id)
      const sentBack = backs.get(mail.id)
      const off = admitted.owner && !admitted.owner.online ? admitted.owner : undefined
      const state: BetweenRow["state"] = answeredAt !== undefined ? "answered" : off ? "held" : mail.kind === "ask" || (mail.kind === "handoff" && !sentBackMail(mail)) ? "owed" : "delivered"
      rows.push({
        key: sent.id, at: sent.at, way: "out", peer: mail.to.name ?? "another Apex", kind: mail.kind, state, text: first(mail.text),
        ...(mail.task && { task: mail.task }),
        ...(answeredAt !== undefined && { answeredAt }),
        ...(state === "held" && off && { held: { by: "account" as const, ...(off.place === "cloud" && { cloud: true as const }), ...(off.since !== undefined && { since: off.since }) } }),
        ...(sentBackMail(mail) && { back: true as const }),
        ...(sentBack !== undefined && { sentBack }),
      })
    }
    return rows.sort((a, b) => b.at - a.at).slice(0, 40)
  }

  /**
   * The mail this host's Apexes sent through the account, parsed: waiting to post, and admitted in the last week.
   * Every Apex's Between Apexes list reads the same rows.
   */
  private accountMail(store: ThreadStore): AccountMail {
    const parsed = (record: string) => MailOutSchema.safeParse(JSON.parse(record)).data
    return {
      out: store.mailOut().map((out) => ({ id: out.id, at: out.at, record: parsed(out.record) })),
      sent: store.mailSent(this.now() - BETWEEN_APEXES_MS).map((sent) => ({ id: sent.id, at: sent.at, record: parsed(sent.record) })),
    }
  }

  /** What a Thread has been doing, for a description drafted as it's made an Apex: its title and its Fins' titles. */
  workOf(conversation: string): { title: string; recent: string[]; folder?: string } | undefined {
    const store = this.store()
    const thread = this.threadOf(conversation)
    if (!store || !thread) return undefined
    const title = store.thread(ThreadIdSchema.parse(thread))?.title ?? this.deps.live.session(conversation)?.title ?? ""
    const recent = [...store.edges().children(thread)].sort((a, b) => b.createdAt - a.createdAt).slice(0, 8)
      .flatMap((edge) => store.thread(edge.child)?.title ?? edge.asked.brief?.objective?.split(/[.\n]/, 1)[0] ?? [])
    const folder = this.folderOf(conversation)
    return { title, recent, ...(folder && { folder }) }
  }

  /**
   * What the Inbox suggests about Apexes (`ApexSuggestions`), read from the store's edges here: top-level Threads that
   * keep starting Fins, offered as Apexes; Apexes whose Fins work in several projects, offered a split. `quiet` holds
   * the keys the person waved off for good.
   */
  suggestions(quiet: (key: string) => boolean): ApexSuggestions {
    const store = this.store()
    const agents = this.deps.agents()
    if (!store || !agents) return { leads: [], splits: [] }
    const since = this.now() - SUGGEST_WINDOW_MS
    const byParent = new Map<string, ThreadParent[]>()
    for (const edge of store.edges().all) {
      if (edge.createdAt < since) continue
      const edges = byParent.get(edge.parent)
      if (edges) edges.push(edge)
      else byParent.set(edge.parent, [edge])
    }
    const titleOf = (thread: string) => store.thread(ThreadIdSchema.parse(thread))?.title?.trim()
    const leads: LeadSuggestion[] = []
    const splits: SplitSuggestion[] = []
    for (const [parent, edges] of byParent) {
      const conversation = agents.conversationFor(parent)
      if (!conversation || this.deps.archived?.(conversation) || store.edges().of(parent)) continue
      const profile = store.apex(parent)
      if (profile) {
        const split = this.splitOf(parent, profile.name, edges.map((edge) => edge.child))
        if (split && !quiet(split.key)) splits.push(split)
        continue
      }
      const days = new Set(edges.map((edge) => new Date(edge.createdAt).toDateString())).size
      const key = suggestionKey({ thread: parent })
      if (days < SUGGEST_LEAD_DAYS || quiet(key)) continue
      const title = titleOf(parent) || this.deps.live.session(conversation)?.title?.trim() || "This Thread"
      const fins = [...edges].sort((a, b) => b.createdAt - a.createdAt).slice(0, 3).map((edge) => titleOf(edge.child) || edge.name)
      leads.push({ key, thread: parent, conversation, title, days, fins })
    }
    return { leads: leads.sort((a, b) => b.days - a.days), splits }
  }

  /** The projects an Apex's recent Fins worked in, when two or more each took `SPLIT_MIN_FINS`: a split it may want. */
  private splitOf(apex: string, name: string, fins: readonly string[]): SplitSuggestion | undefined {
    const agents = this.deps.agents()
    const counts = new Map<string, number>()
    for (const fin of fins) {
      const folder = this.folderOf(agents?.conversationFor(fin))
      if (folder) counts.set(folder, (counts.get(folder) ?? 0) + 1)
    }
    const areas = [...counts].filter(([, count]) => count >= SPLIT_MIN_FINS).sort((a, b) => b[1] - a[1])
      .map(([folder, count]) => ({ folder, name: basename(folder), fins: count }))
    if (areas.length < 2) return undefined
    // Keyed by the second area: the one a new Apex would take, and what × waves off.
    return { key: suggestionKey({ apex, folder: areas[1].folder }), apex, name, areas }
  }

  // ── Making one ──

  /**
   * A new Apex: its Thread, started in `cwd` on its harness, with its profile written before its harness starts, so
   * its first turn already reads as an Apex. Making one runs no turn: its first is the first task it gets, from the
   * person, routing or a peer.
   */
  async create(input: ApexCreateInput, by: "person" | "agent", bound?: ApiRunBound): Promise<ApexCreateResult> {
    const op = `apex-create:${input.clientKey}`
    const kept = this.created.get(op)
    if (kept) return "refused" in kept ? kept : { ...kept, deduped: true }
    const name = input.name.trim().slice(0, APEX_NAME_CHARS)
    if (!name) return { refused: "invalid", why: `An ${APEX_WORD} needs a name.` }
    const description = input.description ?? input.purpose
    const refusal = descriptionRefusal(description)
    if (refusal) return { refused: "invalid", why: refusal }
    if (!existsSync(input.cwd)) return { refused: "invalid", why: `${input.cwd} isn't a folder on this device.` }
    const conversationId = namedUuid(op)
    if (this.deps.live.session(conversationId)) {
      const thread = this.threadOf(conversationId)
      if (thread) return { thread, conversation: conversationId, name, deduped: true }
    }
    const apex: ApexStart = ApexStartSchema.parse({
      name,
      ...describedAs(description),
      from: "new",
      by,
    })
    // Its own integration worktree, from a spare when one is ready: its Fins branch from it and merge into it, it lands
    // by pull request, and the person's checkout stays theirs. A folder that isn't a checkout runs in place.
    const worktree = await this.deps.worktrees?.(conversationId, input.cwd, `apex ${name}`).catch(() => false)
    try {
      await this.deps.startLive(input.harness, input.cwd, {
        conversationId,
        title: name,
        ...(worktree && { worktree: true }),
        apex,
        // Made by a public API run's tree: bound to its key before its harness runs, here on the run's own place.
        ...(bound && { apiRun: bound }),
        ...((input.model || input.options) && { tuning: { ...(input.model && { model: input.model }), ...(input.options && { options: input.options }) } }),
        ...(input.modeId && { modeId: input.modeId }),
      })
    } catch (error) {
      return { refused: "failed", why: error instanceof Error ? error.message : String(error) }
    }
    const thread = this.threadOf(conversationId)
    if (!thread) return { refused: "failed", why: `Its Thread didn't start.` }
    const result = { thread, conversation: conversationId, name }
    this.created.set(op, result)
    hostLog("apexes", "created", { thread, by })
    return result
  }

  /** A start that makes an Apex wrote its Thread (`LiveStartOptions.apex`): its profile, before it runs. Its files are its own to write, from its first task. */
  made(thread: string, start: ApexStart): void {
    const store = this.store()
    if (!store) return
    const profile = store.keepApex({ ...ApexStartSchema.parse(start), thread, createdAt: this.now(), owner: { kind: "person", id: store.localPrincipal } })
    const title = store.keepThreadTitle(ThreadIdSchema.parse(thread), profile.name)
    if (title) this.deps.emit({ type: "thread-titles", titles: [title] })
    this.changed()
  }

  /** Make an existing top-level Thread an Apex: it keeps its history, branch, machine and any Fins it started. */
  promote(conversation: string, change: ApexChange, by: "person" | "agent"): ApexProfileResult {
    const store = this.store()
    const thread = this.threadOf(conversation)
    if (!store || !thread) return { refused: "no-thread", why: "That conversation has no Thread yet." }
    if (store.edges().of(thread)) return { refused: "not-top-level", why: `This Thread is a ${FIN_WORD}: the Thread that started it speaks for it. Make that one the ${APEX_WORD}, or move this one out first.` }
    const before = store.apex(thread)
    const record = store.thread(ThreadIdSchema.parse(thread))
    const name = (change.name?.trim() || before?.name || record?.title || this.deps.live.session(conversation)?.title || APEX_WORD).slice(0, APEX_NAME_CHARS)
    const description = changedDescription(before, change)
    const refusal = descriptionRefusal(description)
    if (refusal) return { refused: "invalid", why: refusal }
    const next: ApexProfile = { from: before?.from ?? "thread", by: before?.by ?? by, createdAt: before?.createdAt ?? this.now(), thread, name, changedAt: this.now(), owner: before?.owner ?? { kind: "person", id: store.localPrincipal } }
    if (before?.seenAt !== undefined) next.seenAt = before.seenAt
    if (before?.needsSaid) next.needsSaid = before.needsSaid
    // A proposal stands while the description it was made against does; a change to it makes the proposal stale.
    if (before?.proposed && (before.proposed.base ?? "") === (apexDescription(before) ?? "") && (description ?? "") === (apexDescription(before) ?? "")) next.proposed = before.proposed
    Object.assign(next, describedAs(description))
    const profile = store.keepApex(next)
    if (change.name?.trim() && record?.title !== name) {
      const entry = store.titleEntry(store.renameThread({ operationId: namedUuid(`apex-name:${thread}:${name}`), thread: ThreadIdSchema.parse(thread), title: name, actor: store.person() }).id)
      if (entry) this.deps.emit({ type: "thread-titles", titles: [entry] })
    } else if (!record?.title) {
      const entry = store.keepThreadTitle(ThreadIdSchema.parse(thread), name)
      if (entry) this.deps.emit({ type: "thread-titles", titles: [entry] })
    }
    this.changed()
    hostLog("apexes", before ? "updated" : "promoted", { thread, by })
    return { apex: this.entryOf(profile)! }
  }

  /**
   * An Apex's proposal for what it handles (`apex describe`): kept on its profile for the person, against the
   * description it has now, and never applied by itself. One proposal at a time: a new one replaces the last.
   */
  propose(thread: string, text: string | undefined, why: string | undefined): Extract<ApexActResult, { outcome: "proposed" }> | ApexRefused {
    const store = this.store()
    const profile = store?.apex(thread)
    if (!store || !profile) return { refused: "not-apex", why: `Only an ${APEX_WORD} proposes its description.` }
    const parts = descriptionParts(text)
    if (!parts) return { refused: "invalid", why: `describe needs description: the whole new text, a first line of at most ${APEX_LINE_CHARS} characters, then Covers: and Not: lines.` }
    const proposed = descriptionText(parts)
    const refusal = descriptionRefusal(proposed)
    if (refusal) return { refused: "invalid", why: refusal }
    if (!why?.trim()) return { refused: "invalid", why: "describe needs why: one sentence on what changed in the work you get, which the person reads beside it." }
    const base = apexDescription(profile)
    if (proposed === base) return { refused: "invalid", why: "That's the description you have already." }
    store.keepApex({ ...profile, proposed: { text: proposed, why: why.trim().slice(0, 400), at: this.now(), ...(base && { base }) } })
    this.changed()
    hostLog("apexes", "description proposed", { thread, chars: proposed.length })
    return { outcome: "proposed", description: proposed, next: AFTER_APEX.proposed }
  }

  /** The person took the Apex's proposal: it's its description now, and the Apex hears it as its role line changes. */
  useProposal(thread: string): ApexProfileResult {
    const proposed = this.store()?.apex(thread)?.proposed
    if (!proposed) return { refused: "invalid", why: "Nothing is proposed for this Apex." }
    return this.update(thread, { description: proposed.text })
  }

  /** The person dismissed the Apex's proposal: it goes, and the Apex is told once, in its next turn. */
  dismissProposal(thread: string): ApexProfileResult {
    const store = this.store()
    const profile = store?.apex(thread)
    if (!store || !profile) return { refused: "not-apex", why: `This Thread isn't an ${APEX_WORD}.` }
    if (!profile.proposed) return { apex: this.entryOf(profile)! }
    const kept: ApexProfile = { ...profile }
    delete kept.proposed
    const next = store.keepApex(kept)
    this.deps.agents()?.tellApex?.(thread, "The person dismissed the description you proposed. Keep working to the one you have, and don't propose it again unless your work changes.")
    this.changed()
    hostLog("apexes", "proposal dismissed", { thread })
    return { apex: this.entryOf(next)! }
  }

  /** Back to a Thread: its profile goes; its history, files and the Fins it started stay. Threads moved in go back to being their own. */
  demote(thread: string): { released: string[] } | ApexRefused {
    const store = this.store()
    if (!store) return { refused: "unavailable", why: "Apexes need the Thread store, which didn't open on this host." }
    if (!store.apex(thread)) return { refused: "not-apex", why: `This Thread isn't an ${APEX_WORD}.` }
    const released = store.edges().children(thread).filter((edge) => edge.origin === "attached").flatMap((edge) => (store.releaseEdge(edge.child) ? [edge.child] : []))
    store.dropApex(thread)
    this.deps.agents()?.membersChanged(thread)
    this.placed(released)
    this.changed()
    hostLog("apexes", "demoted", { thread, released: released.length })
    return { released }
  }

  update(thread: string, change: ApexChange): ApexProfileResult {
    const conversation = this.deps.agents()?.conversationFor(thread)
    if (!conversation || !this.store()?.apex(thread)) return { refused: "not-apex", why: `This Thread isn't an ${APEX_WORD}.` }
    return this.promote(conversation, change, "person")
  }

  /** The person read the Apex's digest: what finished before now is no longer new. */
  seen(thread: string): void {
    const store = this.store()
    const profile = store?.apex(thread)
    if (!store || !profile) return
    store.keepApex({ ...profile, seenAt: this.now() })
    this.changed()
  }

  // ── Gathering Threads ──

  /**
   * Existing top-level Threads become this Apex's Fins, keeping their history, folder and branch: one Apex per Thread.
   * The Apex is a deliberate one or a top-level Thread that leads Fins (named by its Thread's title, or `led`'s name).
   * A Thread of another project moves in once the person confirms, since the Apex and its Fins then read it; one on
   * wider access than the Apex is lowered to it, which a person's move confirms by itself and an agent's names. The
   * Apex hears who joined, once per move, as Mako's note after its turn.
   */
  async gather(apexThread: string, refs: readonly string[], confirm: boolean, actor: "person" | "agent", led?: { name: string }): Promise<ApexGatherResult> {
    const store = this.store()
    const agents = this.deps.agents()
    if (!store || !agents) return { refused: "unavailable", why: "Apexes need the Thread store, which didn't open on this host." }
    const apexConversation = agents.conversationFor(apexThread)
    const profile = store.apex(apexThread)
    const apex = profile ?? (apexConversation && agents.leadsFins(apexConversation) && !store.edges().of(apexThread) ? (led ?? { name: this.ledName(apexThread, apexConversation) }) : undefined)
    const apexPlacement = apexConversation ? store.journalPlacement(apexConversation) : undefined
    if (!apex || !apexConversation || !apexPlacement) return { refused: "not-apex", why: `That Thread isn't an ${APEX_WORD} on this device.` }
    const apexFolder = this.folderOf(apexConversation)
    const apexTier = sessionAccessTier(this.deps.live.session(apexConversation))
    const moved: { thread: string; title: string; name: string; at: number; folder?: string }[] = []
    const stayed: GatherRefused[] = []
    for (const ref of refs) {
      const found = this.findThread(ref)
      const title = found?.title ?? ref
      const facts = { title, apex: apex.name, apexFolder: apexFolder && basename(apexFolder) }
      const refuse = (reason: GatherRefused["refused"], more: Partial<Parameters<typeof gatherWords>[1]> = {}, confirmable = false) =>
        stayed.push({ thread: found?.thread ?? ref, title, refused: reason, why: gatherWords(reason, { ...facts, ...more }), ...(confirmable && { confirmable: true as const }) })
      if (!found) { refuse("not-found"); continue }
      if (found.thread === apexThread) { refuse("self"); continue }
      const edge = store.edges().of(found.thread)
      if (edge) {
        const above = store.edges().of(edge.parent)
        if (above) refuse("not-top-level")
        else if (edge.parent === apexThread) moved.push({ thread: found.thread, title, name: edge.name, at: edge.createdAt })
        else refuse("in-another-apex", { other: store.apex(edge.parent)?.name ?? store.thread(ThreadIdSchema.parse(edge.parent))?.title ?? `another ${APEX_WORD}` })
        continue
      }
      if (!found.conversation) { refuse(found.elsewhere ? "other-device" : "not-open", { ...(found.elsewhere && { device: found.elsewhere }) }); continue }
      if (found.elsewhere) { refuse("other-device", { device: found.elsewhere }); continue }
      if (this.deps.archived?.(found.conversation)) { refuse("archived"); continue }
      // A Thread that leads Fins of its own comes in as a lead Fin, its Fins still its own (`docs/one-conversation.md`).
      if (store.apex(found.thread)) { refuse("is-apex"); continue }
      const leads = store.edges().children(found.thread).some((child) => child.closedAt === undefined)
      const folder = this.folderOf(found.conversation)
      const otherFolder = Boolean(apexFolder && folder && !sameFolder(folder, apexFolder))
      const tier = sessionAccessTier(this.deps.live.session(found.conversation))
      const wider = Boolean(tier && apexTier && ACCESS_LADDER.indexOf(tier) > ACCESS_LADDER.indexOf(apexTier))
      if (!confirm && (otherFolder || wider)) {
        // Both say themselves: the one the person is asked about first, so a single confirmation names it.
        if (otherFolder) refuse("other-folder", { folder: folder && basename(folder) }, true)
        else refuse("access-wider", { access: tier && accessWords(tier), apexAccess: apexTier && accessWords(apexTier) }, true)
        continue
      }
      const name = this.uniqueName(store, apexThread, title)
      const lowered = wider ? apexTier : undefined
      const attached: ThreadParent = {
        child: ThreadIdSchema.parse(found.thread),
        parent: ThreadIdSchema.parse(apexThread),
        parentSession: apexPlacement.session,
        name,
        role: leads ? "lead" : "worker",
        origin: "attached",
        asked: { brief: { objective: `${title}: a Thread the person moved into ${apex.name}. Its own conversation is its brief.` }, ...(lowered && { access: lowered }) },
        op: `gather:${apexThread}:${found.thread}`,
        startedBy: actor === "person" ? store.person() : APEX_ACTOR,
        createdAt: this.now(),
      }
      const kept = store.keepEdge(attached)
      if (kept.parent !== apexThread) { refuse("in-another-apex", { other: store.apex(kept.parent)?.name }); continue }
      moved.push({ thread: found.thread, title, name: kept.name, at: kept.createdAt, ...(otherFolder && folder && { folder: basename(folder) }) })
    }
    if (moved.length) {
      agents.membersChanged(apexThread)
      this.placed(moved.map((each) => each.thread))
      // Keyed by each edge's time: a Thread taken out and moved in again is news again, never a repeat of the first note.
      this.tellApex(apexConversation, `gather:${moved.map((each) => `${each.thread}@${each.at}`).join(",")}`, joinedNote(moved))
      this.changed()
    }
    hostLog("apexes", "gathered", { apex: apexThread, moved: moved.length, stayed: stayed.length })
    return { moved: moved.map(({ thread, title, name }) => ({ thread, title, name })), stayed }
  }

  /** What a Thread that leads Fins without a profile is called where an Apex's name is said: its Thread's title. */
  private ledName(thread: string, conversation: string): string {
    const id = ThreadIdSchema.safeParse(thread).data
    return (id && this.store()?.thread(id)?.title?.trim()) || this.deps.live.session(conversation)?.title?.trim() || `this ${APEX_WORD}`
  }

  /**
   * Remove from Apex: one of an Apex's Fins becomes a Thread of its own again, back in the list on every device, with
   * its history, branch and reports kept. Its Apex hears it left, once, as Mako's note. A harness's own subagent runs
   * in its Apex's process and can't leave it; a Fin placed on another device, or one whose Apex is on another device,
   * is that device's record and is taken out there.
   */
  release(ref: string): ApexReleaseResult {
    const store = this.store()
    const agents = this.deps.agents()
    if (!store || !agents) return { refused: "unavailable", why: "Apexes need the Thread store, which didn't open on this host." }
    const found = this.findThread(ref)
    const edge = found ? store.edges().of(found.thread) : undefined
    const title = found?.title ?? ref
    if (!found || !edge) return { refused: "not-fin", why: `“${title}” isn't a ${FIN_WORD} here.` }
    if (edge.origin === "discovered") return { refused: "in-process", why: `“${title}” runs inside the session of the Thread that started it and ends with it; it can't become a Thread of its own.` }
    if (edge.remote || edge.placed) return { refused: "elsewhere", why: `“${title}” ${edge.remote ? "works for a Thread on another device" : "runs on another device"}: take it out there.` }
    const released = store.releaseEdge(edge.child, ["started", "linked"])
    if (!released) return { refused: "failed", why: `Mako couldn't take “${title}” out. Try again in a moment.` }
    agents.membersChanged(released.parent)
    this.placed([released.child])
    const apexConversation = agents.conversationFor(released.parent)
    if (apexConversation) this.tellApex(apexConversation, `release:${released.child}@${released.createdAt}`, releasedNote({ name: released.name, title }))
    this.changed()
    hostLog("apexes", "released", { apex: released.parent, thread: released.child, origin: released.origin })
    return { released: { thread: released.child, title, apex: released.parent, name: released.name } }
  }

  /** One of an Apex's Fins goes to another Apex in the same folder: a move, with the same refusals. */
  async hand(fromThread: string, ref: string, to: string, confirm: boolean): Promise<{ thread: string; to: string } | ApexRefused | { refused: GatherRefused["refused"]; why: string; confirmable?: true }> {
    const store = this.store()
    const agents = this.deps.agents()
    if (!store || !agents) return { refused: "unavailable", why: "Apexes need the Thread store, which didn't open on this host." }
    const target = this.findApex(to)
    if (!target) return { refused: "unknown-apex", why: `No ${APEX_WORD} called ${to}: apex list names them.` }
    const found = this.findThread(ref)
    const edge = found ? store.edges().of(found.thread) : undefined
    if (!found || !edge || edge.parent !== fromThread) return { refused: "invalid", why: `${ref} isn't one of your ${FIN_WORD}s.` }
    if (target.thread === fromThread) return { refused: "invalid", why: `${ref} is yours already.` }
    if (edge.origin !== "attached" && edge.origin !== "started") return { refused: "invalid", why: `${ref} runs in your shell's process; it can't change ${APEX_WORD}s.` }
    // A Fin on another device is that device's record, and its edge here keeps the account that placed it: as for a
    // release, it's handed on there, never released here and written back as a new placement.
    if (edge.placed || edge.remote) return { refused: "invalid", why: `${ref} ${edge.remote ? "works for a Thread on another device" : "runs on another device"}: hand it on there.` }
    // Its edge goes, and the other Apex gathers it, every refusal as for a Thread moved in by the person.
    const released = store.releaseEdge(edge.child, ["started"])
    if (!released) return { refused: "failed", why: `Mako couldn't let ${ref} go.` }
    const result = await this.gather(target.thread, [found.thread], confirm, "agent")
    if ("refused" in result || !result.moved.length) {
      // It stays where it was: its edge goes back as it was.
      store.keepEdge(released)
      agents.membersChanged(fromThread)
      this.placed([released.child])
      const why = "refused" in result ? result : result.stayed[0]
      return why ? { refused: why.refused, why: why.why, ...("confirmable" in why && why.confirmable && { confirmable: true as const }) } : { refused: "failed", why: "It didn't move." }
    }
    agents.membersChanged(fromThread, target.thread)
    return { thread: found.thread, to: target.thread }
  }

  /** A Fin's name from its Thread's title: its first few words, whole, as short as names its Apex's Fins go. */
  private uniqueName(store: ThreadStore, apex: string, title: string): string {
    const words = title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter((word) => word && !NAME_STOP.has(word))
    let base = ""
    for (const word of words) {
      if (base && `${base}-${word}`.length > 24) break
      base = base ? `${base}-${word}` : word.slice(0, 24)
    }
    base ||= "thread"
    const taken = new Set(store.edges().children(apex).map((edge) => edge.name))
    if (!taken.has(base)) return base
    for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`
  }

  /** A Thread by its ID, handle or title, as the person or an agent names it: its conversation here, if any. */
  private findThread(ref: string): { thread: string; title: string; conversation?: string; elsewhere?: string } | undefined {
    const store = this.store()
    if (!store) return undefined
    const typed = ref.trim().replace(/^apex:|^fin:/, "")
    const byId = ThreadIdSchema.safeParse(typed)
    const handled = byId.success ? undefined : store.threadByHandle(typed)
    let thread = byId.success ? byId.data : handled?.kind === "found" ? handled.thread : undefined
    const summaries = this.deps.live.listed()
    if (!thread) {
      const words = typed.toLowerCase()
      const titled = summaries.filter((summary) => {
        const placed = store.journalPlacement(summary.session.id)
        const title = placed ? store.thread(placed.thread)?.title ?? summary.session.title : summary.session.title
        return title?.trim().toLowerCase() === words
      })
      const threads = new Set(titled.flatMap((summary) => store.journalPlacement(summary.session.id)?.thread ?? []))
      if (threads.size === 1) thread = [...threads][0]
    }
    if (!thread) return undefined
    const record = store.thread(ThreadIdSchema.parse(thread))
    if (!record) return undefined
    const conversation = this.deps.agents()?.conversationFor(thread)
    const summary = conversation ? summaries.find((each) => each.session.id === conversation) : undefined
    // The name its row shows: the person's, else the one its session was given (Mako's or its harness's), else its first words.
    const entry = store.titleEntry(ThreadIdSchema.parse(thread))
    const chosen = entry?.title && entry.source !== "auto" ? entry.title : undefined
    const session = (conversation && (this.deps.sessionTitle?.(conversation) || this.deps.live.session(conversation)?.title)) || summary?.session.title || undefined
    return {
      thread,
      title: chosen ?? session ?? entry?.title ?? record.title ?? "Untitled Thread",
      ...(conversation && { conversation }),
      ...(summary?.elsewhere && { elsewhere: summary.elsewhere }),
    }
  }

  /** An Apex here by its handle, name or Thread ID, as `apex:<ref>` names one (an automation's `to`, `hand`'s target). */
  named(ref: string): ApexEntry | undefined {
    return this.findApex(ref)
  }

  /**
   * A task from Mako for an Apex here (an automation's run): its next message, under Mako's actor, once by `request`.
   * Its conversation, or why it can't take one now.
   */
  deliver(thread: string, request: string, text: string): { conversation: string } | { refused: string } {
    const apex = this.entries().find((each) => each.thread === thread)
    const conversation = apex?.conversation
    if (!apex || !conversation) return { refused: "it isn't an Apex on this device" }
    if (this.deps.archived?.(conversation)) return { refused: `${apex.name} is archived` }
    if (this.deps.live.held(conversation)?.requests.some((asked) => asked.id === request)) return { conversation }
    try {
      this.deps.live.submit(conversation, request, text, [], undefined, undefined, undefined, APEX_ACTOR)
    } catch (error) {
      return { refused: error instanceof Error ? error.message : String(error) }
    }
    return { conversation }
  }

  /** `apexes`: the list to look in, `list()` for a caller that hands on what it found with its health. */
  private findApex(ref: string, apexes: readonly ApexEntry[] = this.entries()): ApexEntry | undefined {
    const words = ref.trim().replace(/^apex:/, "").toLowerCase()
    return apexes.find((apex) => apex.thread === words || apex.handle.toLowerCase() === words || apex.handle.toLowerCase().endsWith(`-${words}`))
      ?? apexes.find((apex) => apex.name.toLowerCase() === words)
      ?? (apexes.filter((apex) => apex.name.toLowerCase().startsWith(words)).length === 1 ? apexes.find((apex) => apex.name.toLowerCase().startsWith(words)) : undefined)
  }

  /** Mako's note to an Apex's conversation, after its turn: once by its key, never the person's words. */
  tell(conversation: string, key: string, text: string): void {
    this.tellApex(conversation, key, text)
  }

  /** Mako's note to an Apex, after its turn: once by its key, never the person's words. */
  private tellApex(conversation: string, key: string, text: string): void {
    const request = namedUuid(`apex-note:${conversation}:${key}`)
    if (this.deps.live.held(conversation)?.requests.some((asked) => asked.id === request)) return
    try {
      this.deps.live.submit(conversation, request, `${APEX_NOTE_PREFIX}${text}`, [], undefined, undefined, undefined, APEX_ACTOR)
    } catch (error) {
      hostLog("apexes", "note not sent", { conversation, error: error instanceof Error ? error.message : String(error) })
    }
  }

  // ── Files ──

  private notedThreads(): Set<string> {
    if (this.noted) return this.noted
    try {
      const root = join(this.deps.userRoot, "apexes")
      // Every lead's folder may hold the notes Mako keeps (`LeadNotes`): only one with files the Thread wrote itself makes it their keeper.
      this.noted = new Set(readdirSync(root).filter((thread) => [PLAN_FILE, RULES_FILE, FIN_RULES_FILE].some((file) => existsSync(join(root, thread, file)))))
    } catch {
      this.noted = new Set()
    }
    return this.noted
  }

  private folder(thread: string): string {
    return join(this.deps.userRoot, "apexes", ThreadIdSchema.parse(thread))
  }

  private read(thread: string, file: string): string | undefined {
    try {
      return readFileSync(join(this.folder(thread), file), "utf8")
    } catch {
      return undefined
    }
  }

  /**
   * A notes file, whole, or none when there's nothing in it: an emptied layer leaves no empty file behind. The folder
   * is the person's to open and holds only the notes: this host, which alone writes them and does so synchronously,
   * leaves no placement lock beside each (`foreignFolder`).
   */
  private write(thread: string, file: string, text: string): void {
    const path = join(this.folder(thread), file)
    if (!text.trim()) {
      rmSync(path, { force: true })
      return
    }
    mkdirSync(this.folder(thread), { recursive: true })
    if (file !== SHARED_NOTES_FILE) this.noted?.add(thread)
    publishFileSync(path, text, { foreignFolder: true })
  }

  /**
   * The Thread's notes for a move to carry, there or back (`CarriedNotes`): each notes file it has, and the profile of
   * the deliberate Apex it is. None when it has neither.
   */
  carriedNotes(thread: string): CarriedNotes | undefined {
    const id = ThreadIdSchema.safeParse(thread).data
    if (!id) return undefined
    const files: Record<string, string> = {}
    for (const name of [PLAN_FILE, RULES_FILE, FIN_RULES_FILE, SHARED_NOTES_FILE]) {
      const text = this.read(id, name)
      if (text?.trim()) files[name] = text
    }
    const store = this.store()
    const apex = store?.apex(id)
    // A Thread of a public API run's tree takes its binding along, whoever moves it: its key's limits hold where it lands.
    const apiRun = store ? boundTreeOf(store, id) : undefined
    return Object.keys(files).length || apex || apiRun ? { files, ...(apex && { apex }), ...(apiRun && { apiRun }) } : undefined
  }

  /**
   * A move's carry brought the Thread's notes (`carriedNotes` on the other side): they are its notes here now, whole,
   * and its next turn hears its plan whole. A deliberate Apex's profile is kept once its Thread is in this store, which it
   * may not be yet as the carry lands; a profile this store has already stands.
   */
  adoptNotes(thread: string, notes: CarriedNotes): void {
    const id = ThreadIdSchema.safeParse(thread).data
    if (!id) return
    for (const name of [PLAN_FILE, RULES_FILE, FIN_RULES_FILE, SHARED_NOTES_FILE]) {
      const text = notes.files[name]
      const fits = text !== undefined && text.length <= (name === PLAN_FILE ? PLAN_CHARS : name === SHARED_NOTES_FILE ? SHARED_NOTES_CHARS : RULE_LAYER_CHARS + 1)
      this.write(id, name, fits ? text : "")
    }
    this.planSeen.delete(id)
    const profile = ApexProfileSchema.safeParse(notes.apex).data
    if (profile && profile.thread === id) this.arriving.set(id, profile)
    // A Thread of a public API run's tree, its binding kept on it here before its next turn: one that can't be read
    // binds it to no place, never to every place.
    if (notes.apiRun !== undefined) this.store()?.keepApiRun(id, ApiRunBoundSchema.safeParse(notes.apiRun).data ?? { key: "unread", name: "an API key", places: [] })
    this.adoptArriving()
    hostLog("apexes", "a Thread's notes came with it", { thread: id, files: Object.keys(notes.files).length, apex: profile !== undefined })
    this.planChanged(id)
    this.deps.emit({ type: "apex-rules", thread: id })
  }

  /** Profiles a carry brought, kept as their Threads come into this store. */
  private readonly arriving = new Map<string, ApexProfile>()

  private adoptArriving(): void {
    const store = this.store()
    if (!store || !this.arriving.size) return
    for (const [thread, profile] of this.arriving) {
      if (!store.thread(ThreadIdSchema.parse(thread))) continue
      this.arriving.delete(thread)
      if (!store.apex(thread)) {
        store.keepApex(profile)
        this.changed()
      }
    }
  }

  plan(thread: string): ApexPlanReading {
    const text = this.read(thread, PLAN_FILE) ?? ""
    return { text, chars: text.length, path: join(this.folder(thread), PLAN_FILE) }
  }

  savePlan(thread: string, text: string): ApexPlanReading | ApexRefused {
    if (!this.keeperOf(thread)) return { refused: "not-apex", why: NO_NOTES }
    if (text.length > PLAN_CHARS) return { refused: "invalid", why: `A plan is at most ${PLAN_CHARS} characters; this one is ${text.length}. Move what's done out of it.` }
    this.write(thread, PLAN_FILE, text.endsWith("\n") ? text : `${text}\n`)
    this.planChanged(thread)
    return this.plan(thread)
  }

  checkPlan(thread: string, section: string, index: number, done: boolean): ApexPlanReading | ApexRefused {
    const next = checkPlanItem(this.plan(thread).text, section, index, done)
    if (next === undefined) return { refused: "invalid", why: `${section} has no item ${index}.` }
    return this.savePlan(thread, next)
  }

  /**
   * The person answers a question the Apex's plan asked them: the line is checked with their answer, and the answer
   * goes to the Apex as their own words, as a message they typed would, so it acts on it at once.
   */
  answerPlan(thread: string, section: string, index: number, answer: string): ApexPlanReading | ApexRefused {
    const words = answer.trim()
    if (!words) return { refused: "invalid", why: "An answer needs words." }
    const plan = parsePlan(this.plan(thread).text)
    const item = plan.sections.find((each) => each.name === section)?.items[index]
    const asked = item && !item.done ? planQuestion(item.text) : undefined
    if (!item || !asked) return { refused: "invalid", why: "That question was answered or changed meanwhile." }
    const conversation = this.deps.agents()?.conversationFor(thread)
    if (!conversation) return { refused: "unavailable", why: `This ${APEX_WORD}'s conversation isn't on this device.` }
    item.done = true
    item.text = answeredLine(asked.question, words)
    delete item.note
    const saved = this.savePlan(thread, planText(plan))
    if ("refused" in saved) return saved
    const request = namedUuid(`apex-answer:${thread}:${asked.question}:${words}`)
    if (!this.deps.live.held(conversation)?.requests.some((each) => each.id === request))
      this.deps.live.submit(conversation, request, `About “${asked.question}”: ${words}`, [])
    return saved
  }

  /** A plan changed: every window reads it again, and a line it checked may leave Needs you. */
  private planChanged(thread: string): void {
    this.deps.emit({ type: "apex-plan", thread, plan: this.plan(thread).text })
  }

  private apexRules(thread: string): ApexOwnRules {
    const rules = this.read(thread, RULES_FILE)?.trim()
    const finRules = this.read(thread, FIN_RULES_FILE)?.trim()
    return { ...(rules && { rules }), ...(finRules && { finRules }) }
  }

  /** The FIN-RULES.md this Thread keeps for its Fins, as a Fin it places on another device reads them there. */
  finRulesOf(thread: string): string | undefined {
    return this.keeperOf(thread) ? this.apexRules(thread).finRules : undefined
  }

  // ── Layers ──

  private readonly memoryFiles = new WeakMap<RuleLayersFile, MemoryFiles>()

  /**
   * The file as it stands; none yet is empty. One that can't be read (a newer build's, or broken) reads as empty and
   * is never written over (`unreadable`), so nothing the person wrote is lost to this build.
   */
  private layers(includeMemories = true): RuleLayersFile & { unreadable?: true } {
    const root = this.deps.rulesRoot?.() ?? this.deps.userRoot
    try {
      if (includeMemories) recoverMemoryWrite(root)
      const path = memoryIndexPath(root)
      const raw = path ? readFileSync(path, "utf8") : undefined
      const file: RuleLayersFile = raw === undefined ? { version: 1, folders: {}, memories: [] } : RuleLayersFileSchema.parse(JSON.parse(raw))
      if (includeMemories) {
        const documents = new MemoryFiles(root, raw)
        const current = documents.read(file)
        // Only a section removed from an indexed document proves a Markdown deletion.
        // An older build may already have evicted a lesson from the index itself.
        if (documents.needsProjection) {
          const present = new Set(current.map((item) => item.id))
          for (const raw of file.memories) {
            const { id } = MemorySchema.parse(raw)
            if (!present.has(id)) (file.removedMemories ??= []).push(id)
          }
        }
        file.memories = current
        this.memoryFiles.set(file, documents)
      }
      return file
    } catch {
      hostLog("apexes", "rules or memories unreadable", {})
      return { version: 1, folders: {}, memories: [], unreadable: true }
    }
  }

  private recordWriter(file: RuleLayersFile, next: Memory, before: Memory | undefined): void {
    const key = writerKey(next)
    const device = this.deps.memoryDevice?.()
    // Confirmation advances the timestamp. Carry forward only a verified edit of this same lesson.
    if (before?.lesson === next.lesson && before.topic === next.topic) {
      const marks = file.writers?.[key]
      if (!device || writerKey(before) !== key || marks?.revision !== writerKey(before, undefined, true)) return
      if (marks.accountEditor) {
        marks.revision = writerKey(next, undefined, true)
        return
      }
      if (marks.editor !== writerKey(before, device, true)) return
    }
    if (!device && !file.writers?.[key]) return
    file.writers ??= {}
    file.writers[key] = {
      original: !before && device ? writerKey(next, device) : file.writers[key]?.original,
      editor: device ? writerKey(next, device, true) : undefined,
      revision: writerKey(next, undefined, true),
    }
  }

  /** The account hears a local write only after the files are in place. */
  private saveLayers(file: RuleLayersFile & { unreadable?: true }, edited = true): void {
    const documents = this.memoryFiles.get(file)
    if (!documents || file.unreadable) throw new Error("Mako can't read your saved rules or MEMORY.md. Check each ## topic has a lesson before editing.")
    if (file.writers) {
      const present = new Set<string>()
      for (const item of file.memories) {
        const memory = MemorySchema.parse(item)
        const key = writerKey(memory)
        const marks = file.writers[key]
        // A remote or manual edit invalidates the observation even if someone later restores the words.
        if (marks && marks.revision !== writerKey(memory, undefined, true)) {
          delete marks.accountEditor
          delete marks.editor
          delete marks.revision
        }
        present.add(key)
      }
      for (const key of Object.keys(file.writers)) if (!present.has(key)) delete file.writers[key]
    }
    if (file.removedMemories) {
      const removed = new Set(file.removedMemories)
      for (const item of file.memories) removed.delete(MemorySchema.parse(item).id)
      file.removedMemories = removed.size ? [...removed] : undefined
    }
    documents.write(file)
    if (edited) this.deps.rulesEdited?.()
  }

  private memories(file: RuleLayersFile, folder: string | undefined): Memory[] {
    return file.memories.flatMap((raw) => {
      const memory = MemorySchema.safeParse(raw).data
      if (!memory) return []
      return memory.scope === "you" || sameFolder(memory.folder, folder) ? [memory] : []
    })
  }

  /** What one reader takes of every layer, for a conversation: an Apex its own, a Fin its Apex's Fin rules. */
  private reading(conversation: string, includeMemories = true): ConversationReading {
    const store = this.store()
    const thread = this.threadOf(conversation)
    const folder = this.folderOf(conversation)
    const file = this.layers(includeMemories)
    const own = folder ? file.folders[folderKey(file.folders, folder)] : undefined
    // On a cloud machine, the account's copy of each layer stands over this host's, and its lessons join this host's.
    const account = folder ? this.deps.accountRules?.(folder) : undefined
    const you = account?.you?.trim() ? account.you : file.you
    const youFolder = account?.youInProject?.trim() ? account.youInProject : own?.you
    const shared = account?.shared?.trim() ? account.shared : own?.shared
    const base = {
      ...(you?.trim() && { you }),
      ...(youFolder?.trim() && { youFolder }),
      ...(shared?.trim() && { folder: shared }),
      ...(folder && { folderName: basename(folder) }),
      memories: includeMemories ? withAccountMemories(this.memories(file, folder), account, folder) : [],
    }
    const apex = thread ? this.keeperOf(thread) : undefined
    const edge = thread ? store?.edges().of(thread) : undefined
    // A Fin placed here for an Apex on another device reads the FIN-RULES.md its start carried (`RemoteParent.rules`),
    // whether or not this device keeps notes for that Apex.
    const carried = edge?.remote?.rules?.apexFins?.trim()
    const above = edge ? this.keeperOf(edge.parent) ?? (carried ? { name: `your ${APEX_WORD}` } : undefined) : undefined
    // A Fin that leads Fins of its own reads its own rules, and still follows the Fin rules of the one above it.
    const aboveOwn: ApexOwnRules = above && edge ? this.apexRules(edge.parent) : {}
    const fromAbove: ApexOwnRules = aboveOwn.finRules || !carried ? aboveOwn : { ...aboveOwn, finRules: carried }
    const aboveRules = fromAbove.finRules
    const follows = above ? { above: { name: above.name, ...(aboveRules && { finRules: aboveRules }) } } : {}
    if (apex && thread) return { reading: { ...base, ...follows, as: "apex", apex: { name: apex.name, ...this.apexRules(thread) } }, ...(folder && { folder }) }
    if (edge && above) return { reading: { ...base, as: "fin", apex: { name: above.name, ...fromAbove } }, ...(folder && { folder }) }
    return { reading: { ...base, as: edge ? "fin" : "thread" }, ...(folder && { folder }) }
  }

  /**
   * The standing lines this conversation reads (`standingLines`): each layer, said whole once and again when it
   * changes; and for a deliberate Apex and its Fins, what each is to the other.
   */
  standing(conversation: string, read: ReadonlySet<string>): ApexStandingLines {
    const { reading } = this.reading(conversation, false)
    const lines: ApexStandingLines = ruleLayerLines(ruleParts(reading), read)
    const keeper = reading.as === "apex" ? this.keeperOf(this.threadOf(conversation)!) : undefined
    if (keeper?.led) {
      lines["apex-role"] = ledRole(keeper.name)
      if (read.has("apex-system")) lines["apex-system"] = `What you were told of the other ${APEX_WORD}es no longer applies.`
      // A Fin of a deliberate Apex that leads Fins of its own is still that Apex's Fin.
      const parent = this.store()?.edges().of(this.threadOf(conversation) ?? "")?.parent
      if (parent && reading.above && this.profileOf(parent)) lines["apex-fin-role"] = finRole(reading.above.name)
    }
    else if (reading.as === "apex" && reading.apex) {
      const thread = this.threadOf(conversation)!
      const profile = this.profileOf(thread)
      lines["apex-role"] = apexRole(reading.apex.name, profile && apexDescription(profile))
      const here = this.entries().filter((apex) => apex.thread !== thread)
      const local = new Set(here.map((apex) => apex.thread))
      const away = (this.deps.accountApexes?.() ?? []).filter((apex) => apex.thread !== thread && !local.has(apex.thread) && !this.store()?.conversationsOf(apex.session).length)
      const peers = [
        ...here.map((apex) => ({ name: apex.name, handle: apex.handle, ...(apex.purpose && { line: apex.purpose }) })),
        ...away.map((apex) => ({ name: apex.name, handle: threadHandle(apex.thread, apex.folder), place: placeWords(apex), ...(descriptionParts(apex.description)?.line && { line: descriptionParts(apex.description)!.line }) })),
      ]
      lines["apex-system"] = apexSystem(peers, this.devicesKnown())
    }
    else if (reading.as === "fin" && reading.apex) {
      // A Fin of a Thread that leads Fins reads its FIN-RULES.md as a layer; the Shiver words are a deliberate Apex's.
      const parent = this.store()?.edges().of(this.threadOf(conversation) ?? "")?.parent
      if (parent && this.profileOf(parent)) lines["apex-fin-role"] = finRole(reading.apex.name)
    }
    else if (read.has("apex-role")) {
      lines["apex-role"] = `This Thread is no longer an ${APEX_WORD}: what you were told of being one no longer applies.`
      if (read.has("apex-system")) lines["apex-system"] = `What you were told of the other ${APEX_WORD}es no longer applies.`
    }
    return lines
  }

  /**
   * What a deliberate Apex reads at the start of every turn: its plan (capped) and what needs the person, with
   * whether that changed since its last turn, which is when it speaks to them. Kept so the next turn can tell.
   */
  turnLines(conversation: string, forgot = false): string[] {
    const store = this.store()
    const thread = this.threadOf(conversation)
    const keeper = thread ? this.keeperOf(thread) : undefined
    if (!store || !thread || !keeper) return []
    // A transcript that never heard the plan, or lost it (a new process, a compaction, a rewind), hears it whole.
    if (forgot) this.planSeen.delete(thread)
    if (keeper.led) return this.ledTurnLines(conversation, thread, keeper.name)
    const profile = keeper.profile!
    const plan = this.plan(thread).text
    const digest = this.digest(conversation, profile, plan)
    const changed = needsChanged(profile.needsSaid, digest)
    if (changed) store.keepApex({ ...profile, needsSaid: digest.needs.map((item) => item.key).slice(0, 64) })
    const fresh = planIsEmpty(plan) && !this.apexRules(thread).rules
    const described = apexDescription(profile) !== undefined
    const gaps = fresh ? undefined : planGaps(this.deps.agents()?.roster(conversation) ?? [], plan, this.turnsAt.get(thread))
    this.turnsAt.set(thread, this.now())
    return [
      ...(fresh ? [described
        ? `You're new: your plan and rules are empty. Your description says what you handle. Before the task, write the lasting parts of it into your rules (apex rules_write, layer apex), the rules your ${FIN_WORD}s should follow (layer fins) and your plan's Now (apex plan_write). Then do the task.`
        : `You're new: your plan and rules are empty, and you have no description yet. Take what this task and the person say you're for into your rules (apex rules_write, layer apex), your ${FIN_WORD}s' rules (layer fins) and your plan's Now (apex plan_write), then do the task. If what you handle is clear from it, propose a description to the person in one line.`] : []),
      ...this.planLines(thread, profile.name, plan),
      ...(gaps ? [gaps] : []),
      ...this.pausedLines(thread),
      digestNote(digest, changed),
    ]
  }

  /**
   * What a Thread that leads Fins and kept notes reads at a turn's start (`keeperOf`): its plan (capped), and its plan's
   * gaps. No digest of the person's needs: that's an Apex's.
   */
  private ledTurnLines(conversation: string, thread: string, name: string): string[] {
    const plan = this.plan(thread).text
    const gaps = planIsEmpty(plan) ? undefined : planGaps(this.deps.agents()?.roster(conversation) ?? [], plan, this.turnsAt.get(thread))
    this.turnsAt.set(thread, this.now())
    return [...this.planLines(thread, name, plan), ...(gaps ? [gaps] : [])]
  }

  /**
   * The plan as this turn reads it: whole when its transcript hasn't read it as it is now (its first turn, after it was
   * lost, or after the person or a Fin changed it), else one line saying it's as the Apex last read or wrote it, so an
   * unchanged plan of up to 6,000 characters isn't sent again every turn.
   */
  private planLines(thread: string, name: string, plan: string): string[] {
    const whole = planNote(name, plan)
    if (!whole) return []
    if (this.planSeen.get(thread) === plan) return [`Your plan, ${name}'s ${PLAN_FILE}, is as you last read or wrote it (${plan.length} characters): apex plan reads it again.`]
    this.planSeen.set(thread, plan)
    return [whole]
  }

  /** One line per automation this Apex owns that's paused: a fact for its plan's Blocked, which only the person clears. */
  private pausedLines(thread: string): string[] {
    const apex = this.deps.pausedAutomations && this.entries().find((each) => each.thread === thread)
    if (!apex) return []
    return (this.deps.pausedAutomations?.(apex) ?? []).slice(0, 4).map((paused) =>
      `Your automation "${paused.name}" is paused: ${paused.why.replace(/\s+/g, " ").slice(0, 300)} Keep it under Blocked in your plan until it runs again; turning it back on is the person's, in Automations, so say what would fix it if you know.`)
  }

  digest(conversation: string, profile: ApexProfile, plan?: string): ApexDigest {
    return apexDigest(this.deps.agents()?.roster(conversation) ?? [], plan ?? this.plan(profile.thread).text, profile.seenAt)
  }

  /** What the Overview's context preview shows: every layer as this Apex reads it, or as one of its Fins does. */
  rules(thread: string, as: "apex" | "fin"): ApexRulesReading | ApexRefused {
    const store = this.store()
    const profile = this.keeperOf(thread)
    const takes: RoleRules[] = as === "fin" ? ["forFins"] : profile?.profile ? ["forLeads", "forApexes"] : ["forLeads"]
    const roles = takes.flatMap((role) => {
      const text = this.deps.roleRules?.(role)
      return text ? [{ role, text }] : []
    })
    const conversation = this.deps.agents()?.conversationFor(thread)
    if (!store || !profile || !conversation) return { refused: "not-apex", why: `This Thread keeps no plan or rules on this device.` }
    const { reading: whole, folder } = this.reading(conversation)
    const reading: RuleReading = { ...whole }
    delete reading.above
    const own = this.apexRules(thread)
    // Only its own layers and the person's: each part here is edited in place, into the file it names.
    const read: RuleReading = { ...reading, as, apex: { name: profile.name, ...own } }
    const file = this.layers()
    const texts = {
      you: file.you ?? "",
      ...(folder && { "you-folder": file.folders[folderKey(file.folders, folder)]?.you ?? "", folder: file.folders[folderKey(file.folders, folder)]?.shared ?? "" }),
      apex: own.rules ?? "",
      "apex-fins": own.finRules ?? "",
    } satisfies ApexRulesReading["texts"]
    return { as, parts: ruleParts(read), budget: RULES_BUDGET_CHARS, texts, ...(folder && { folder, folderName: basename(folder) }), memories: [...reading.memories], ...(roles.length && { roles }) }
  }

  /** One layer's words, from the Overview or Settings: the person's own layers by folder, an Apex's two by its Thread. */
  saveRule(layer: RuleLayer, text: string, at: { thread?: string; folder?: string }): { chars: number } | ApexRefused {
    const words = text.trim()
    if (words.length > RULE_LAYER_CHARS) return { refused: "invalid", why: `A layer is at most ${RULE_LAYER_CHARS} characters; this one is ${words.length}.` }
    if (layer === "apex" || layer === "apex-fins") {
      if (!at.thread || !this.keeperOf(at.thread)) return { refused: "not-apex", why: NO_NOTES }
      const kept = layer === "apex" ? learnedLast(words) : words
      this.write(at.thread, layer === "apex" ? RULES_FILE : FIN_RULES_FILE, `${kept}\n`)
      this.deps.emit({ type: "apex-rules", thread: at.thread })
      return { chars: kept.length }
    }
    const file = this.layers()
    const now = this.now()
    if (layer === "you") Object.assign(file, { you: words || undefined, youAt: words ? now : undefined })
    else {
      if (!at.folder) return { refused: "invalid", why: "Name the folder these rules are for." }
      const key = folderKey(file.folders, at.folder)
      const folder = { ...file.folders[key] }
      if (layer === "you-folder") Object.assign(folder, { you: words || undefined, youAt: words ? now : undefined })
      else Object.assign(folder, { shared: words || undefined, sharedAt: words ? now : undefined })
      file.folders[key] = folder
    }
    this.saveLayers(file)
    this.deps.emit({ type: "apex-rules" })
    return { chars: words.length }
  }

  /** A lesson an agent keeps for the person; the same topic in the same scope replaces the last and is confirmed today. */
  saveMemory(input: { scope: MemoryScope; topic: string; lesson: string; folder?: string; by?: string; kind?: MemoryKind; quote?: string; replaces?: string; merges?: readonly string[] }): { id: string; file: string; replaced: boolean; superseded?: string } | ApexRefused {
    const topic = input.topic.trim()
    const lesson = input.lesson.trim()
    const quote = input.quote?.trim() || undefined
    const said: Pick<Memory, "kind" | "quote" | "saidBy"> = { ...(input.kind === "decision" && { kind: "decision" }), ...(quote ? { quote, saidBy: "person" } : { saidBy: "agent" }) }
    const parsed = MemorySchema.safeParse({ id: "x", scope: input.scope, topic, lesson, savedAt: 0, confirmedAt: 0, ...(input.folder && { folder: input.folder }), ...said })
    if (!parsed.success) return { refused: "invalid", why: `A lesson needs a topic of at most 80 characters, a lesson of at most 600 and a quote of at most ${MEMORY_QUOTE_CHARS}.` }
    if (input.scope !== "you" && !input.folder) return { refused: "invalid", why: "This Thread has no folder to keep it in: save it to scope you." }
    const file = this.layers()
    const now = this.now()
    const memories = file.memories.flatMap((raw) => MemorySchema.safeParse(raw).data ?? [])
    const before = currentLesson(memories, input)
    // A merge can reuse an older topic. Keep that lesson under its own id so Forget can restore it.
    const folder = input.scope === "you" ? undefined : before?.folder ?? memories.find(memory => memory.scope === input.scope && sameFolder(memory.folder, input.folder))?.folder ?? input.folder
    const original = namedUuid(`memory:${input.scope}:${folder ?? ""}:${topic.toLowerCase()}`)
    const reusable = input.merges ? undefined : before
    // The same topic at a reused path must never overwrite the other project's account lesson.
    const reusedPath = folder && file.detached?.some((entry) => entry.folder === folder)
    const id = reusable?.id ?? (reusedPath || memories.some((memory) => memory.id === original) ? randomUUID() : original)
    // The older one it replaces, in the same scope and folder, by its topic.
    const replaces = input.replaces?.trim().toLowerCase()
    const older = replaces ? currentLesson(memories, { scope: input.scope, folder, topic: replaces }) : undefined
    if (replaces && (!older || older.id === id)) return { refused: "invalid", why: `No lesson on "${input.replaces!.trim()}" in scope ${input.scope} to replace: memory_save it without replaces, or name a topic Settings › Rules & memory lists.` }
    // Saved again in the same words with nothing new said of it: where it came from stays.
    const provenance = before && before.lesson === lesson && !quote && input.kind === undefined ? memoryProvenance(before) : said
    const next: Memory = { id, scope: input.scope, ...(folder && { folder }), topic, lesson, savedAt: reusable?.savedAt ?? now, confirmedAt: now, ...(input.by && { by: input.by }), ...provenance }
    // An approved merge (`merges`) marks the lessons it folds in, in the same write.
    const merged = new Set(input.merges)
    this.recordWriter(file, next, reusable)
    file.memories = [...memories.filter((memory) => memory !== reusable).map((memory) => (memory === older || merged.has(memory.id) ? { ...memory, supersededBy: id } : memory)), next]
    this.saveLayers(file)
    this.deps.emit({ type: "apex-rules" })
    return { id, file: memoryPath(this.deps.rulesRoot?.() ?? this.deps.userRoot, next), replaced: before !== undefined, ...(older && { superseded: older.topic }) }
  }

  /**
   * What a conversation reads that the prose guard weighs (`ProseGuard`): the person's own rules, which are theirs to
   * set, and the live lessons kept for it, which anyone's agent may have written.
   */
  proseOf(conversation: string): ProseReads {
    const { reading } = this.reading(conversation)
    return {
      rules: [reading.you, reading.youFolder].filter((rules): rules is string => Boolean(rules?.trim())),
      memories: reading.memories.filter(liveMemory).map((memory) => `${memory.topic}: ${memory.lesson}${memory.quote ? `\n${memory.quote}` : ""}`),
    }
  }

  /** Every lesson kept on this device, replaced ones too: what a merge proposal checks its lessons against. */
  keptMemories(): Memory[] {
    return this.layers().memories.flatMap((raw) => MemorySchema.safeParse(raw).data ?? [])
  }

  /** Forget one level of a merge. Another save may have claimed an original topic in the meantime. */
  forgetMemory(id: string): boolean {
    const file = this.layers()
    const entries = file.memories.map((raw) => ({ raw, memory: MemorySchema.safeParse(raw).data }))
    const forgotten = entries.find(({ memory }) => memory?.id === id)?.memory
    if (!forgotten) return false
    const remaining = entries.filter(({ memory }) => memory?.id !== id)
    const memories = remaining.flatMap(({ memory }) => memory ?? [])
    for (const older of memories.filter((memory) => memory.supersededBy === id).reverse()) {
      // Removing an intermediate merge leaves its originals under the outer merge.
      if (forgotten.supersededBy) {
        older.supersededBy = forgotten.supersededBy
        continue
      }
      // Two merges can release versions of one topic in either order. Keep the last confirmed one live.
      const current = currentLesson(memories, older)
      if (current && current.confirmedAt >= older.confirmedAt) older.supersededBy = current.id
      else {
        older.supersededBy = undefined
        if (current) current.supersededBy = older.id
      }
    }
    file.removedMemories ??= []
    file.removedMemories.push(id)
    file.memories = remaining.map(({ raw, memory }) => memory ?? raw)
    this.saveLayers(file)
    this.deps.emit({ type: "apex-rules" })
    return true
  }

  /**
   * A lesson the person edited in Settings › Rules & skills, or one put back after Forget: kept by its id, in the scope and
   * folder it names; another lesson of that scope with the same topic gives way to it, as a save would replace it.
   */
  putMemory(memory: Memory): boolean {
    const parsed = MemorySchema.safeParse(memory)
    if (!parsed.success || (parsed.data.scope !== "you" && !parsed.data.folder)) return false
    const { folder, ...rest } = parsed.data
    const next: Memory = rest.scope === "you" ? rest : { ...rest, folder }
    const file = this.layers()
    const memories = file.memories.flatMap((raw) => MemorySchema.safeParse(raw).data ?? [])
    const displaced = liveMemory(next) && currentLesson(memories, next)
    if (displaced && displaced.id !== next.id) displaced.supersededBy = next.id
    const at = memories.findIndex((kept) => kept.id === next.id)
    if (at === -1) memories.push(next)
    else {
      this.recordWriter(file, next, memories[at])
      memories[at] = next
    }
    file.memories = memories
    this.saveLayers(file)
    this.deps.emit({ type: "apex-rules" })
    return true
  }

  /**
   * Everything agents are told to remember on this device, for Settings › Rules & skills: the person's layers in every folder,
   * every lesson, and the rule files of each Thread that keeps notes. Read off the same files the notes are made of.
   */
  remembered(): Remembered {
    const file = this.layers()
    const layers: KeptLayer[] = []
    if (file.you?.trim()) layers.push({ layer: "you", text: file.you, ...(file.youAt !== undefined && { at: file.youAt }) })
    for (const [folder, kept] of Object.entries(file.folders)) {
      if (kept.you?.trim()) layers.push({ layer: "you-folder", folder, text: kept.you, ...(kept.youAt !== undefined && { at: kept.youAt }) })
      if (kept.shared?.trim()) layers.push({ layer: "folder", folder, text: kept.shared, ...(kept.sharedAt !== undefined && { at: kept.sharedAt }) })
    }
    const memories = file.memories.flatMap((raw) => MemorySchema.safeParse(raw).data ?? [])
    const notes: KeptNotes[] = []
    let threads: string[]
    try {
      threads = readdirSync(join(this.deps.userRoot, "apexes"))
    } catch {
      threads = []
    }
    for (const thread of threads) {
      if (!ThreadIdSchema.safeParse(thread).success) continue
      const keeper = this.keeperOf(thread)
      if (!keeper) continue
      const rules = this.read(thread, RULES_FILE)?.trim()
      const finRules = this.read(thread, FIN_RULES_FILE)?.trim()
      if (!rules && !finRules) continue
      const folder = this.folderOf(this.deps.agents()?.conversationFor(thread))
      const changed = (name: string) => {
        try {
          return statSync(join(this.folder(thread), name)).mtimeMs
        } catch {
          return undefined
        }
      }
      const rulesAt = rules ? changed(RULES_FILE) : undefined
      const finRulesAt = finRules ? changed(FIN_RULES_FILE) : undefined
      notes.push({
        thread,
        name: keeper.name,
        deliberate: !keeper.led,
        ...(folder && { folder }),
        ...(rules && { rules }),
        ...(rulesAt !== undefined && { rulesAt }),
        ...(finRules && { finRules }),
        ...(finRulesAt !== undefined && { finRulesAt }),
      })
    }
    const titles: Record<string, string> = {}
    for (const memory of memories) {
      if (!memory.by || memory.by in titles) continue
      const title = this.titleOf(memory.by)
      if (title) titles[memory.by] = title
    }
    const staying = this.deps.rulesStaying?.() ?? []
    return { layers, memories, notes, titles, ...(staying.length && { staying: [...staying] }) }
  }

  /** A Thread's name as its row says it: its own title, else its session's. */
  private titleOf(thread: string): string | undefined {
    const id = ThreadIdSchema.safeParse(thread).data
    if (!id) return undefined
    const own = this.store()?.thread(id)?.title?.trim()
    if (own) return own
    const conversation = this.deps.agents()?.conversationFor(id)
    return (conversation ? this.deps.live.session(conversation)?.title?.trim() : undefined) || undefined
  }

  // ── Following the account (`tools/rules-account.ts`) ──

  /** The person's layers and lessons as the file holds them; undefined while it can't be read, so nothing writes over it. */
  personRulesFile(): PersonRulesFile | undefined {
    const file = this.layers()
    if (file.unreadable) return undefined
    if (this.memoryFiles.get(file)?.needsProjection) this.saveLayers(file, false)
    return file
  }

  /** `change` applied to the file as it stands now; saved, and said to the windows, only when it changed something. */
  changePersonRules(change: (file: PersonRulesFile) => boolean): void {
    const file = this.layers()
    if (file.unreadable) return
    if (!change(file) && !this.memoryFiles.get(file)?.needsProjection) return
    this.saveLayers(file, false)
    this.deps.emit({ type: "apex-rules" })
  }

  /** The project folders the person's rules can be for: those the file names, and those a conversation here works in. */
  ruleFolders(): string[] {
    const file = this.layers()
    const folders = new Set(Object.keys(file.folders))
    // An empty file still belongs to its project, including after the last Thread closes.
    for (const doc of file.memoryFiles ?? []) if (doc.folder) folders.add(doc.folder)
    for (const raw of file.memories) {
      const folder = MemorySchema.safeParse(raw).data?.folder
      if (folder) folders.add(folder)
    }
    // Keep every spelling the file names. Many Sessions can share a project, so resolve each additional spelling
    // just once in this pass. The account's next check must see any worktree or symlink that moved meanwhile.
    const worktrees = this.store()?.worktrees()
    const candidates = new Set<string>()
    for (const summary of this.deps.live.listed()) {
      if (summary.elsewhere) continue
      const cwd = summary.session.cwd
      const found = worktreeIn(worktrees, cwd)
      const folder = found ? projectFolderOf(found, cwd, worktrees) : cwd
      if (folder && !folders.has(folder)) candidates.add(folder)
    }
    const result = [...folders]
    if (!candidates.size) return result
    const known = new Set(result.map(realPath))
    for (const folder of candidates) {
      const path = realPath(folder)
      if (known.has(path)) continue
      known.add(path)
      result.push(folder)
    }
    return result
  }

  /** The person's own layers for a folder, as Settings edits them. */
  personLayers(folder?: string): PersonLayers {
    const file = this.layers()
    const own = folder ? file.folders[folderKey(file.folders, folder)] : undefined
    return { you: file.you ?? "", youFolder: own?.you ?? "", folder: own?.shared ?? "", memories: this.memories(file, folder) }
  }

  // ── The tools ──

  async act(caller: AgentCaller, input: ApexActInput): Promise<ApexActResult> {
    const own = this.callerThread(caller, input.conversation)
    if ("refused" in own) return own
    const by = caller.kind === "agent" ? "agent" : "person"
    const store = this.store()!
    // An API run's tree acts as the person would; a Thread it makes, or one that leaves its tree, keeps the run's binding.
    const bound = by === "agent" ? boundTreeOf(store, own.thread) : undefined
    switch (input.action) {
      case "coordinate":
        if (caller.kind !== "agent" || bound || !this.deps.projectApexes || !store.apex(own.thread) || store.edges().of(own.thread))
          return { refused: "not-apex", why: "Only the local project Apex can coordinate an independent Thread." }
        return this.deps.projectApexes.coordinate(this.deps, caller, own, input)
      case "create": {
        if (by === "agent" && store.edges().of(own.thread)) return { refused: "not-top-level", why: `A ${FIN_WORD} works for its lead: tell it the person wants a new ${APEX_WORD}, and it makes one.` }
        const session = this.deps.live.session(own.conversation)
        const cwd = input.folder ?? session?.cwd
        if (!cwd || !input.name) return { refused: "invalid", why: `create needs a name${cwd ? "" : " and a folder"}.` }
        const description = input.description
        const harness = input.harness ?? session?.harness ?? (await this.deps.defaultHarness?.(cwd))
        if (!harness) return { refused: "invalid", why: "create needs a harness: none runs here." }
        const created = await this.create({
          name: input.name,
          ...(description && { description }),
          cwd,
          harness,
          ...(input.model && { model: input.model }),
          ...(session?.launchMode && { modeId: session.launchMode }),
          clientKey: `${own.thread}:${input.clientKey}`,
        }, by, bound)
        if ("refused" in created) return created
        return { outcome: "created", apex: { thread: created.thread, name: created.name, conversation: created.conversation }, next: AFTER_APEX.created }
      }
      case "describe": {
        if (by !== "agent") return { refused: "invalid", why: "describe is an Apex's proposal; the person edits the description in its Overview." }
        return this.propose(own.thread, input.description ?? input.text, input.why)
      }
      case "promote":
      case "update": {
        if (input.action === "update" && !store.apex(own.thread)) return { refused: "not-apex", why: `This Thread isn't an ${APEX_WORD}: promote makes it one.` }
        // An Apex never rewrites what it handles itself: what it writes is proposed to the person, its name kept as said.
        const current = store.apex(own.thread)
        if (input.action === "update" && by === "agent" && current && input.description !== undefined && input.description !== (apexDescription(current) ?? "")) {
          if (input.name?.trim()) this.promote(own.conversation, { name: input.name }, by)
          return this.propose(own.thread, input.description, input.why ?? "the person asked for this change")
        }
        const made = this.promote(own.conversation, {
          ...(input.name && { name: input.name }),
          ...(input.description !== undefined && { description: input.description }),
        }, by)
        if ("refused" in made) return made
        return { outcome: input.action === "promote" ? "promoted" : "updated", apex: made.apex, next: input.action === "promote" ? AFTER_APEX.promoted : AFTER_APEX.updated }
      }
      case "demote": {
        // The Fins it lets go keep the run's binding as Threads of their own.
        if (bound) for (const edge of store.edges().children(own.thread)) if (edge.origin === "attached") store.keepApiRun(edge.child, bound)
        const done = this.demote(own.thread)
        return "refused" in done ? done : { outcome: "demoted", released: done.released, next: AFTER_APEX.demoted }
      }
      case "list":
        return {
          outcome: "listed",
          apexes: this.entries().map((apex) => ({
            handle: apex.handle,
            name: apex.name,
            ...(apex.description && { description: apex.description }),
            ...(apex.folder && { folder: basename(apex.folder) }),
            fins: store.edges().children(apex.thread).filter((edge) => edge.closedAt === undefined).length,
            ...(apex.thread === own.thread && { you: true as const }),
            ...(apex.proposed && { proposed: true as const }),
          })),
        }
      case "get": {
        const listed = this.list()
        const apex = input.to ? this.findApex(input.to, listed) : listed.find((each) => each.thread === own.thread)
        if (!apex || !apex.conversation) return { refused: "unknown-apex", why: `No ${APEX_WORD} called ${input.to ?? "this"}: apex list names them.` }
        const plan = this.plan(apex.thread).text
        const got: Extract<ApexActResult, { outcome: "got" }> = { outcome: "got", apex, digest: this.digest(apex.conversation, apex, plan) }
        // Another Apex's plan, to read before a handoff; its own is in its note already.
        if (apex.thread !== own.thread) got.plan = plan.slice(0, 4_000)
        return got
      }
      case "gather": {
        if (!store.apex(own.thread)) return { refused: "not-apex", why: `Only an ${APEX_WORD} gathers Threads: promote this one first, or the person moves them from a Thread's menu.` }
        const gathered = await this.gather(own.thread, input.threads ?? [], input.confirm === true, by)
        if ("refused" in gathered) return gathered
        return { outcome: "gathered", moved: gathered.moved, stayed: gathered.stayed, next: AFTER_APEX.gathered }
      }
      case "plan":
        return this.planAct(caller, { action: "read", ...(input.conversation && { conversation: input.conversation }), clientKey: input.clientKey })
      case "plan_write":
      case "plan_edit":
      case "plan_check":
        return this.planAct(caller, {
          action: input.action === "plan_write" ? "write" : input.action === "plan_edit" ? "edit" : "check",
          ...(input.text !== undefined && { text: input.text }),
          ...(input.old !== undefined && { old: input.old }),
          ...(input.new !== undefined && { new: input.new }),
          ...(input.section !== undefined && { section: input.section }),
          ...(input.item !== undefined && { item: input.item }),
          ...(input.done !== undefined && { done: input.done }),
          ...(input.conversation && { conversation: input.conversation }),
          clientKey: input.clientKey,
        })
      case "rules":
      case "rules_write":
      case "rules_edit":
        return this.rulesAct(caller, {
          action: input.action === "rules" ? "read" : input.action === "rules_write" ? "write" : "edit",
          ...(input.layer && { layer: input.layer }),
          ...(input.text !== undefined && { text: input.text }),
          ...(input.old !== undefined && { old: input.old }),
          ...(input.new !== undefined && { new: input.new }),
          ...(input.conversation && { conversation: input.conversation }),
          clientKey: input.clientKey,
        })
      case "hand": {
        const [ref] = input.threads ?? []
        if (!ref || !input.to) return { refused: "invalid", why: "hand needs threads: [the Fin] and to: the Apex." }
        // The Fin goes on under the other Apex still bound to the run's key, which is on a place the key allows: the work
        // it was given keeps its limits.
        if (bound) {
          const unreachable = await this.deps.agents()?.apiRunHandRefusal?.(bound, `${APEX_WORD} ${input.to}`)
          if (unreachable) return { refused: "place-unavailable", why: `${unreachable} ${ref} stays yours.` }
          const fin = this.findThread(ref)
          if (fin) store.keepApiRun(fin.thread, bound)
        }
        const handed = await this.hand(own.thread, ref, input.to, input.confirm === true)
        if ("refused" in handed) return { refused: apexRefusal(handed.refused), why: handed.why }
        return { outcome: "handed", thread: handed.thread, to: handed.to, next: AFTER_APEX.handed }
      }
    }
  }

  planAct(caller: AgentCaller, input: ApexPlanInput): ApexPlanResult {
    const own = this.callerThread(caller, input.conversation)
    if ("refused" in own) return own
    if (!this.keeperOf(own.thread)) return { refused: "not-apex", why: NO_NOTES }
    const current = this.plan(own.thread).text
    const result = this.planActOn(own.thread, current, input)
    // What the Apex read or wrote itself it holds already: the next turn's note needn't send it again.
    if (caller.kind === "agent" && !("refused" in result)) this.planSeen.set(own.thread, this.plan(own.thread).text)
    return result
  }

  private planActOn(thread: string, current: string, input: ApexPlanInput): ApexPlanResult {
    const own = { thread }
    switch (input.action ?? "read") {
      case "read":
        return { outcome: "read", plan: current, chars: current.length }
      case "write": {
        if (input.text === undefined) return { refused: "invalid", why: "write needs text: the whole plan." }
        const saved = this.savePlan(own.thread, input.text)
        return "refused" in saved ? saved : { outcome: "written", chars: saved.chars, next: AFTER_APEX.planWritten }
      }
      case "edit": {
        if (!input.old) return { refused: "invalid", why: "edit needs old: the exact text to replace." }
        const count = current.split(input.old).length - 1
        if (!count) return { refused: "invalid", why: "old isn't in the plan: read it again, then edit." }
        const saved = this.savePlan(own.thread, current.split(input.old).join(input.new ?? ""))
        return "refused" in saved ? saved : { outcome: "edited", replacements: count, chars: saved.chars }
      }
      case "check": {
        if (!input.section || input.item === undefined) return { refused: "invalid", why: "check needs section and item." }
        const saved = this.checkPlan(own.thread, input.section, input.item, input.done ?? true)
        return "refused" in saved ? saved : { outcome: "edited", replacements: 1, chars: saved.chars }
      }
    }
  }

  rulesAct(caller: AgentCaller, input: ApexRulesInput): ApexRulesResult {
    const own = this.callerThread(caller, input.conversation)
    if ("refused" in own) return own
    if (!this.keeperOf(own.thread)) return { refused: "not-apex", why: NO_NOTES }
    if ((input.action ?? "read") === "read") {
      const apex = this.rules(own.thread, "apex")
      const fins = this.rules(own.thread, "fin")
      if ("refused" in apex) return apex
      if ("refused" in fins) return fins
      return { outcome: "read", apex: apex.parts, fins: fins.parts }
    }
    if (!input.layer) return { refused: "invalid", why: `${input.action === "edit" ? "rules_edit" : "rules_write"} needs layer: apex or fins.` }
    const layer = input.layer === "apex" ? "apex" : "apex-fins"
    if (input.action === "edit") {
      if (!input.old) return { refused: "invalid", why: "rules_edit needs old: the exact text to replace, as apex rules reads it now." }
      const current = this.read(own.thread, input.layer === "apex" ? RULES_FILE : FIN_RULES_FILE) ?? ""
      const count = current.split(input.old).length - 1
      if (!count) return { refused: "invalid", why: `old isn't in your ${input.layer === "apex" ? RULES_FILE : FIN_RULES_FILE}: read it again with apex rules, then edit.` }
      const saved = this.saveRule(layer, current.split(input.old).join(input.new ?? ""), { thread: own.thread })
      return "refused" in saved ? saved : { outcome: "edited", layer: input.layer, replacements: count, chars: saved.chars }
    }
    const saved = this.saveRule(layer, input.text ?? "", { thread: own.thread })
    return "refused" in saved ? saved : { outcome: "written", layer: input.layer, chars: saved.chars, next: AFTER_APEX.rulesWritten }
  }

  /** `memory_save` with `rule`: the lesson as a line of its scope's rule layer, applied or proposed (`RuleProposals`). */
  async ruleAct(caller: AgentCaller, input: MemorySaveInput): Promise<MemorySaveResult> {
    const own = this.callerThread(caller, input.conversation)
    if ("refused" in own) return own
    const rules = this.deps.rules?.()
    if (!rules) return { refused: "unavailable", why: "This host keeps no rule layers for agents to change." }
    const here = this.folderOf(own.conversation)
    if (input.folder === undefined || input.folder === here) return rules.act(own.conversation, here, input)
    if (input.scope === "you") return { refused: "invalid", why: "folder goes with scope folder or you-folder: scope you is everywhere already." }
    if (!isAbsolute(input.folder) || !existsSync(input.folder) || !statSync(input.folder).isDirectory()) return { refused: "invalid", why: `folder must be an absolute path of an existing folder: ${input.folder} isn't.` }
    return rules.act(own.conversation, input.folder, input, { propose: true })
  }

  /** `memory_save` with `merges`: one lesson in place of older ones, proposed for the person (`MemoryProposals`). */
  async mergeAct(caller: AgentCaller, input: MemorySaveInput): Promise<MemorySaveResult> {
    const own = this.callerThread(caller, input.conversation)
    if ("refused" in own) return own
    const merges = await this.deps.merges?.()?.load()
    if (!merges) return { refused: "unavailable", why: "This host keeps no lessons for agents to merge." }
    const { reading, folder } = this.reading(own.conversation)
    return merges.act(own.conversation, { thread: own.thread, ...(folder && { folder }), reads: (other) => (other === undefined ? reading.memories : this.memories(this.layers(), other)) }, input)
  }

  /** Read only the caller's scoped sources. A replaced item is kept to invalidate old references. */
  projectMemories(session: string, conversation: string): Memory[] | undefined {
    const own = this.callerThread({ kind: "agent", session })
    if ("refused" in own || own.conversation !== conversation) return
    const result = this.recallSources(conversation)
    if (!("refused" in result)) return result.memories
  }

  private recallSources(conversation: string, scope?: MemoryScope) {
    const folder = this.folderOf(conversation)
    const file = this.layers(false)
    if (file.unreadable) return { refused: "failed" as const, why: "Check the saved rule-layers.json file before recalling memories." }
    const root = this.deps.rulesRoot?.() ?? this.deps.userRoot
    const docs = (file.memoryFiles ?? []).filter(doc =>
      (!scope || doc.scope === scope) && (doc.scope === "you" || sameFolder(doc.folder, folder)))
    try {
      file.memories = new MemoryFiles(root, undefined).read({ memories: file.memories, memoryFiles: docs })
    } catch {
      return { refused: "failed" as const, why: "Check that each MEMORY.md exists and each ## topic has a lesson." }
    }
    const account = folder ? this.deps.accountRules?.(folder) : undefined
    const memories = withAccountMemories(this.memories(file, folder), account, folder)
    return { file, root, docs, memories }
  }

  /** `memory_recall`: what this Thread reads, best answer first, each with where it came from (`recallAnswer`). */
  async recall(caller: AgentCaller, input: MemoryRecallInput): Promise<MemoryRecallResult> {
    const own = this.callerThread(caller, input.conversation)
    if ("refused" in own) return own
    // Recall loads at its first call, not as the host starts.
    const { recallAnswer } = await import("../contracts/memory-recall.js")
    const sources = this.recallSources(own.conversation, input.scope)
    if (sources.refused) return sources
    const { file, root, docs, memories } = sources
    const answer = recallAnswer(memories, input, (id) => this.titleOf(id))
    if ("refused" in answer) return answer
    const device = this.deps.memoryDevice?.()
    const items = answer.memories.map(item => {
      const local = device && !item.account && memories.find(memory => memory.id === item.id && memory.scope === item.scope && liveMemory(memory))
      const marks = local ? file.writers?.[writerKey(local)] : undefined
      return { item, local, marks }
    })
    const directory = items.some(row => row.marks) ? await this.deps.memoryDevices?.().catch(() => undefined) : undefined
    if (device !== this.deps.memoryDevice?.() || root !== (this.deps.rulesRoot?.() ?? this.deps.userRoot)) {
      return { refused: "failed", why: "The account changed. Recall again with the current account." }
    }
    for (const { item, local, marks } of items) {
      const name = (mark: string | undefined, edit: boolean) => {
        if (!mark || !local) return "unknown"
        const match = directory?.find(row => writerKey(local, row.id, edit) === mark)
        if (match) return displayDevice(match.name)
        return !directory && mark === writerKey(local, device, edit) ? "this-device" : "unknown"
      }
      const synced = local && marks?.revision === writerKey(local, undefined, true) ? marks.accountEditor : undefined
      item.devices = { original: name(marks?.original, false), editor: synced ? name(synced, false) : name(marks?.editor, true) }
    }
    return { ...answer, files: docs.map(doc => ({ scope: doc.scope, path: memoryPath(root, doc) })) }
  }

  memoryAct(caller: AgentCaller, input: MemorySaveInput): LessonSaveResult {
    const own = this.callerThread(caller, input.conversation)
    if ("refused" in own) return own
    if (input.folder !== undefined) return { refused: "invalid", why: "folder goes with rule, which the person approves: a lesson is saved only for this Thread's folder." }
    const folder = this.folderOf(own.conversation)
    const saved = this.saveMemory({ scope: input.scope, topic: input.topic, lesson: input.lesson, ...(folder && { folder }), by: own.thread, ...(input.kind && { kind: input.kind }), ...(input.quote && { quote: input.quote }), ...(input.replaces && { replaces: input.replaces }) })
    if ("refused" in saved) return saved
    return { outcome: "saved", file: saved.file, sync: this.deps.accountRules ? "local-only" : "unknown", id: saved.id, ...(saved.replaced && { replaced: true as const }), ...(saved.superseded && { superseded: saved.superseded }), scope: input.scope, next: AFTER_APEX.memorySaved }
  }
}

/**
 * The description a change leaves: a whole one replaces it; a line alone (`purpose`, from a build before descriptions)
 * replaces the first line and keeps the rest; null clears it; nothing keeps what was.
 */
function changedDescription(before: ApexProfile | undefined, change: ApexChange): string | undefined {
  const kept = before && apexDescription(before)
  if (change.description !== undefined) return change.description ?? undefined
  if (change.purpose === null) return undefined
  const line = change.purpose?.trim()
  if (!line) return kept
  const more = descriptionParts(kept)?.more
  return more ? `${line}\n${more}` : line
}

/** The key the person's rules for `folder` are kept under: the one already there for the same folder however it was spelled, else `folder`. */
function folderKey<Kept>(folders: Readonly<Record<string, Kept>>, folder: string): string {
  return folder in folders ? folder : Object.keys(folders).find((key) => sameFolder(key, folder)) ?? folder
}

/** Words a Fin's name leaves out of its Thread's title. */
const NAME_STOP = new Set(["a", "an", "the", "and", "of", "in", "on", "to", "for", "with", "me", "my", "this", "that", "it", "please"])

/** A hand-over's refusal as the tool says it: the gathering's reasons, in the tool's fewer words. */
function apexRefusal(reason: GatherRefused["refused"] | ApexRefused["refused"]): ApexRefused["refused"] {
  switch (reason) {
    case "not-top-level":
    case "is-apex":
    case "unavailable":
    case "no-thread":
    case "not-yours":
    case "not-apex":
    case "invalid":
    case "unknown-apex":
    case "failed":
      return reason
    default:
      return "invalid"
  }
}

const ACCESS_WORDS = { plan: "Plan", chat: "Chat", ask: "Ask first", edits: "Edits", auto: "Auto", full: "Full access", deny: "No access" } as const satisfies Record<AccessTier, string>

function accessWords(tier: AccessTier): string {
  return ACCESS_WORDS[tier]
}

/**
 * How the notes files are kept, for an Apex and a Thread that kept notes before only Apexes did alike. A correction
 * lands in one place: on a real model, "add it under Learned" alone left the same rule written both above and under it.
 */
const NOTES_FILES = `Your files are your memory across turns and sessions; keep them true in the turn things change. PLAN.md is what you're doing and waiting on: update it before ending any turn where that changed, and keep it short (drop finished Now items). NOTES.md beside it is Mako's to write: your briefs' decisions, your answers, and what your ${FIN_WORD}s learned and made, which their briefs then carry, so PLAN.md needn't repeat them. RULES.md is how you work this area: the person's lasting instructions (apex rules_write, layer apex). FIN-RULES.md is what your ${FIN_WORD}s follow: write it when a ${FIN_WORD}'s mistake would repeat (layer fins). When the person corrects you, write it once, in the same turn, as one dated line under "## Learned" in RULES.md, never also as a rule above it; when it repeats or overlaps a rule already there, rewrite that rule with apex rules_edit instead of adding another.`

/** What a Thread that leads Fins and kept notes, not an Apex, is told of them (`keeperOf`), once and again only if it changes. */
export function ledRole(name: string): string {
  return `You lead ${FIN_WORD}s, and ${name} kept notes files from before: read them with apex plan and apex rules, write them with plan_write, plan_edit, plan_check, rules_write and rules_edit. If the person makes this Thread an ${APEX_WORD}, they become its own. ${NOTES_FILES}`
}

/** What a deliberate Apex is to itself, said once and again only if it changes: how it works, what it remembers, when it speaks. */
export function apexRole(name: string, description: string | undefined): string {
  return [
    `You're ${name}, an ${APEX_WORD} the person keeps${description ? `. What you handle, in the person's words:\n${description}\n` : ". It has no description yet. "}You own this area. ${APEX_DECIDE}`,
    NOTES_FILES,
    `What only the person can give goes under Waiting on you in your plan: a question ends with ? and offers its answers as [A | B]; they answer it from your Overview, their Inbox or their phone, and their answer reaches you as their message. Anything else there is a to-do of theirs they tick. A ${FIN_WORD}'s decision is a judgement call (design, scope, whether to ship), never permission: the person's access mode already says what you and your ${FIN_WORD}s may do.`,
    `Speak to the person only when what needs them changed; a report that changes nothing for them ends your turn with a line in your plan, or nothing. When you do speak, lead with the decision, then what you recommend.`,
    `Your ${FIN_WORD}s report to you; they may message each other directly. apex gather takes Threads the person points you to; apex hand gives one to another ${APEX_WORD}. A ${FIN_WORD} waiting for its plan's reset is fine: the person chose that, so don't restart it elsewhere unless they ask.`,
    `When the person asks for the same check twice, or you run the same routine three times, propose an automation for it (automation create): it's yours, its runs come to you, and nothing runs until the person approves it.`,
  ].join(" ")
}

/** Another deliberate Apex as a briefing names it. */
export interface Peer {
  name: string
  handle: string
  line?: string
  /** Where it runs, when that isn't this device: a device's name, or the cloud. */
  place?: string
}

/** The briefing's most peers named; the rest are counted. */
const BRIEFING_PEERS = 8

/**
 * What a deliberate Apex knows of the system it works in, said once and again only when it changes: the person's
 * other Apexes and what each handles, the devices it can start Fins on, and when to prove work works.
 */
export function apexSystem(peers: readonly Peer[], devices: readonly PlaceDevice[]): string {
  const named = peers.slice(0, BRIEFING_PEERS).map((peer) => `${peer.name} (apex:${peer.handle}${peer.place ? `, on ${peer.place}` : ""})${peer.line ? `: ${peer.line}` : ""}`)
  const more = peers.length > named.length ? `; and ${peers.length - named.length} more` : ""
  return [
    peers.length
      ? `The person's other ${APEX_WORD}es (agents_list scope apexes has what each covers and doesn't): ${named.join("; ")}${more}. Work that's theirs goes to them with agents_send kind handoff, everything they need in one message; a question only they can answer, kind ask; news that changes their work, kind fyi, which wakes nobody.`
      : `The person has no other ${APEX_WORD}es yet.`,
    devices.length
      ? `Their other devices: ${devices.map((device) => (device.platform ? `${device.name} (${device.platform})` : device.name)).join(", ")}. To look at one, record or briefly drive something there, run a command, move files or folders, or reach a service on its network, call js on mako-computer with control.device("<name>") yourself (control.devices() lists them; looking needs no more access, and below full access each call that acts asks the person there, with your reason). Its error says whether anything ran: when it says that isn't known, look (observe, status) before repeating it. Start a ${FIN_WORD} there with agents_start place: device:<name> only for work that runs on its own, such as a build or a suite.`
      : undefined,
    PROOF_OF_DONE,
  ].filter(Boolean).join("\n")
}

/** What a Fin of a deliberate Apex is told of its Shiver, once. */
function finRole(apex: string): string {
  return `You're a ${FIN_WORD} of ${apex}, an ${APEX_WORD} the person keeps. Report to it with agents_report; anything for another ${APEX_WORD} goes through ${apex}. When another ${FIN_WORD} of ${apex} owns what you need (its files, its branch, an answer only it has), message it directly with agents_send to fin:<name> (queue, or steer when what it's doing now is wrong; at most 3 an hour to one), never for status or thanks; agents_list scope shiver names them.`
}

/** Resolve a machine snapshot and local saves by the same scoped topic used for edits. A tie stays local. */
function withAccountMemories(local: Memory[], account: ProjectRules | undefined, folder: string | undefined): Memory[] {
  if (!account?.memories.length) return local
  const topic = (item: Memory) => item.scope + ":" + item.topic.trim().toLowerCase()
  const history = local.filter(memory => !liveMemory(memory))
  const replaced = new Set(history.map(topic))
  const topics = new Map(local.filter(liveMemory).map(memory => [topic(memory), memory]))
  for (const snapshot of account.memories) {
    const item = accountMemory(snapshot, folder)
    const key = topic(item)
    if (!topics.has(key) && replaced.has(key)) continue
    const held = topics.get(key)
    if (!held || item.confirmedAt > held.confirmedAt) topics.set(key, item)
  }
  return [...history, ...topics.values()]
}

function accountMemory(memory: AccountMemory, folder: string | undefined): Memory {
  return {
    id: `account-${createHash("sha256").update(`${memory.scope}\0${memory.project ?? ""}\0${memory.topic}\0${memory.lesson}\0${memory.savedAt}`).digest("hex").slice(0, 16)}`,
    scope: memory.scope,
    ...(memory.scope !== "you" && folder && { folder }),
    topic: memory.topic,
    lesson: memory.lesson,
    savedAt: memory.savedAt,
    confirmedAt: memory.confirmedAt,
    ...(memory.by && { by: memory.by }),
  }
}


/** A device label is data. Never substitute an identifier or a multiline instruction for a name. */
function displayDevice(name: string): string {
  const label = name.trim()
  return label.length <= 80 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/iu.test(label) && label ? label : "unknown"
}
