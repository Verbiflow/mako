import { VOCABULARIES, type HarnessVocabulary, type NativeTool } from "@mako/sessions/harnesses"
import { backgroundRole } from "@mako/sessions/background-roles"
import {
  byDefault,
  capabilityText,
  harnessLacks,
  implemented,
  makoLacks,
  type Capability,
  type LiveCapabilities,
} from "../contracts/harness-capabilities.js"
import type { HarnessFeatures } from "../contracts/harness-features.js"
import type { AccountIsolation } from "../contracts/several-accounts.js"
import type { HarnessUsage } from "../contracts/harness-usage.js"
import type { ProjectInstructionsCapability } from "../contracts/instruction-reach.js"
import type { LayerCapabilities, LayerSupport } from "../contracts/mako-layer.js"
import type { NativeRoutingCapability } from "../contracts/native-routing.js"
import type { HarnessDefinition } from "./harness-definition.js"
import type { DriverAbsent } from "./live-driver.js"

/**
 * The harness contract: every capability a harness has, or says why it hasn't, in one catalog. Each entry names the
 * one place on the definition that declares it (`declared`), what it asks of the harness (`asks`), what proves it on
 * the real build (`proof`), and reads the harness's standing from that declaration alone (`read`). Nothing is
 * inferred from what happened to arrive.
 *
 * Adding a capability is one entry here: `HarnessContract` is the catalog's keys, so the window, the checklist
 * (`docs/adding-a-harness.md`) and the conformance suite (`scripts/test-harness-definitions.ts`) each fail to compile
 * or pass until they read it. Adding a harness is one definition: `installHarness` refuses one whose entries don't
 * all read with words.
 */

/** What a harness's sessions show as a turn streams, held to its recordings by `scripts/test-harness-definitions.ts`. */
export interface RenderingDeclaration {
  /** The reply's text, as it arrives. */
  text: Capability
  /** The model's thinking, where the harness hands it over. */
  thinking: Capability
  /** Its tool calls, each drawn from the harness's vocabulary with its input, status and output. */
  tools: Capability
  /** A running command's output, as it runs, before its call returns. */
  toolOutput: Capability
}

/** What its model catalog offers beside the models, held to the catalog `npm run harness:catalogs` records. */
export interface ModelCatalogDeclaration {
  /** A reasoning level per model (an option with the `reasoning` role). */
  reasoning: Capability
  /** A faster tier of the same model (an option with the `speed` role). */
  fast: Capability
}

/** The groups the catalog lists its entries in, in order. */
export const CONTRACT_AREAS = {
  sessions: "Sessions",
  turns: "Turn control",
  rendering: "Streaming and rendering",
  plans: "Plans and permissions",
  models: "Models",
  usage: "Usage and limits",
  accounts: "Accounts and sign-in",
  layer: "The Mako layer",
  agents: "Skills and subagents",
  history: "Fork, rewind and attachments",
  records: "Records and versions",
  install: "Install, local and cloud",
} as const
export type ContractArea = keyof typeof CONTRACT_AREAS

/** What an entry reads: the definition, with what `installHarness` resolved of it. */
interface ContractInput {
  definition: HarnessDefinition
  capabilities: LiveCapabilities
  usage: HarnessUsage
  features: HarnessFeatures
}

interface ContractEntry {
  area: ContractArea
  label: string
  /** What it asks of a harness, in one sentence. */
  asks: string
  /** The one place on the definition that declares it. */
  declared: string
  /** What proves it on the real build. */
  proof: string
  read(input: ContractInput): Capability
}

/** An isolation's kind, as the contract's cell begins. */
const ISOLATION = {
  "login-only": "Only the login is per account; sessions are shared",
  key: "A key per account over one session store",
  "separate-stores": "Each account keeps sessions of its own",
} as const satisfies Record<AccountIsolation["kind"], string>

const driverAbsent = (value: DriverAbsent): Capability => value.kind === "unavailable" ? harnessLacks(value.reason) : makoLacks(value.reason)

/** A layer capability as the contract reads it: native, Mako's fallback (named, with what it loses), or a gap. */
function layerCell(support: LayerSupport<string>): Capability {
  if (support.kind === "native") return implemented(`${support.how}${support.verified ? ` (verified on ${support.verified.version}: ${support.verified.how})` : ""}`)
  if (support.kind === "fallback") return byDefault(`Mako's fallback, \`${support.via}\`: ${support.loses}`)
  return makoLacks(support.reason)
}

const layer = (key: Exclude<keyof LayerCapabilities, "personSetup" | "serverInstructions" | "projectInstructions" | "toolBudget" | "ownAgents" | "instructionsStay">) => ({ definition }: ContractInput) => layerCell(definition.live.layer[key])

/** How Mako hands over the files a harness doesn't read itself (`InstructionHandover`), as the contract's cell ends. */
const HANDOVER = {
  "fallback-names": "its own `project_doc_fallback_filenames` for a folder's `CLAUDE.md`, the rest in Mako's `project-files` block",
  "instruction-paths": "its own list of instruction files, by path, what's too long named in Mako's `project-files` block",
  block: "Mako's `project-files` block, quoted up to 24 KiB and named past it",
} as const satisfies Record<ProjectInstructionsCapability["via"], string>

/** What a harness reads of a project's instruction files itself, and how Mako hands over the rest. */
function projectInstructionsCell({ reads, via }: ProjectInstructionsCapability): Capability {
  const walk = { filesystem: "every folder from the filesystem's root", repository: "the repository's root", "working-directory": "the working directory alone" }[reads.walk]
  return implemented(`Reads ${reads.files.join(", ") || "no file"} from ${walk} down; folders below ${reads.below === "never" ? "never" : reads.below === "lazy" ? "as it touches them" : "at the start"}; @path imports ${reads.imports === "none" ? "never" : reads.imports === "every-file" ? "in every file" : "only at or below the working directory"}${reads.limit ? `; cut at ${reads.limit.bytes} bytes ${reads.limit.of === "each" ? "a file" : "in all"}` : ""}. Mako hands over the rest by ${HANDOVER[via]}.`)
}

interface FamilyAbsent { absent: "harness" | "mako"; reason: string }
const absentFamily = <T extends object>(value: T | FamilyAbsent): value is FamilyAbsent => "absent" in value && "reason" in value
/** A family as the contract reads it: `present` for the capability, or its absence with the reason it gave. */
function family<T extends object>(value: T | FamilyAbsent, present: (value: T) => Capability): Capability {
  if (absentFamily(value)) return value.absent === "harness" ? harnessLacks(value.reason) : makoLacks(value.reason)
  // SAFETY: a family is its capability or `FamilyAbsent`, which the guard above took.
  return present(value as T)
}

export const HARNESS_CONTRACT = {
  // ── Sessions
  start: {
    area: "sessions", label: "Start",
    asks: "A new session in a folder, on the account admission chose, with the start's own work run ahead while a cloud machine boots.",
    declared: "`live.start`, `live.launchEnvironment`, `live.startPrefetch`",
    proof: "session flows `first-turn`; `test:seventh-harness`",
    read: ({ definition: { live } }) => live.launchEnvironment.kind === "prepared"
      ? implemented(`${live.launchEnvironment.via} Ahead of it: ${live.startPrefetch.via}`)
      : makoLacks(live.launchEnvironment.reason),
  },
  resume: {
    area: "sessions", label: "Resume",
    asks: "Reopening its session in a new process, as the next message after Mako closed it does.",
    declared: "`live.resume`",
    proof: "session flows `restart`; decode pairs `resumed`, `resumed-turn`",
    read: ({ capabilities }) => capabilities.resume,
  },
  moveFolder: {
    area: "sessions", label: "Resume in another folder",
    asks: "The same session going on in another folder, as a Thread's move into its worktree needs; without it the move forks the conversation with its history.",
    declared: "`live.resume.elsewhere`, or `live.resume.staysPut` where it was measured not to",
    proof: "a `test-<harness>-relocate-live.ts` run, named in `elsewhere.verified` or `staysPut.verified`",
    read: ({ definition: { live } }) => live.resume.kind !== "native" ? driverAbsent(live.resume)
      : live.resume.elsewhere ? implemented(`${live.resume.elsewhere.via} Verified: ${live.resume.elsewhere.verified}${live.resume.elsewhere.fromWindows ? ` From a Windows folder: ${live.resume.elsewhere.fromWindows}` : ""}`)
        : live.resume.staysPut ? harnessLacks(`${live.resume.staysPut.reason} A move into another folder forks the conversation with its history. Verified: ${live.resume.staysPut.verified}`)
          : byDefault("Not verified against the harness, so a move into another folder forks the conversation with its history."),
  },
  crossDevice: {
    area: "sessions", label: "Resume on another device",
    asks: "A Thread moving between a device and a cloud machine, its session's records carried and resumed there; where the build there may not read them, its conversation goes on from Mako's transcript in a new session of the harness.",
    declared: "`live.resume` with `accounts.cloudSignIn`; the builds each side runs are `records`' entries",
    proof: "`npm run test:shared-continuation`; `scripts/test-arrival-transcript.ts`; the cloud moves proof (`moves-e2e`)",
    read: ({ definition: { live, accounts } }) => {
      if (live.resume.kind !== "native") return driverAbsent(live.resume)
      if (absentFamily(accounts) || !accounts.cloudSignIn) return makoLacks("Its sign-in doesn't reach a cloud machine, so a session there can't run as the person.")
      return implemented(`Its records travel with the Thread and the other side resumes them: ${live.resume.via}`)
    },
  },
  turnRecovery: {
    area: "sessions", label: "Process death mid-turn",
    asks: "When a prompt counts as accepted and how a process death reaches the host, so a turn whose process died is continued once.",
    declared: "`live.turnRecovery`",
    proof: "the tests `turnRecovery.tests` names; session flows `killed-turn`",
    read: ({ capabilities }) => capabilities.turnRecovery,
  },

  // ── Turn control
  queue: {
    area: "turns", label: "Queue",
    asks: "Messages sent while a turn runs, held and sent in order as the next prompts.",
    declared: "Mako's own for every harness: the live driver's `prompt`",
    proof: "`scripts/test-message-queue.ts`",
    read: () => implemented("Mako's queue holds each message sent during a turn, which the person can edit, pause or remove, and sends it as the next prompt once the turn ends."),
  },
  steer: {
    area: "turns", label: "Steer",
    asks: "A message sent into the running turn: how it reaches the agent, and when the agent hears it.",
    declared: "`live.steering` (`hears`)",
    proof: "session flows `steer`; decode pairs `steered-shell`; `scripts/probe-steer-semantics.ts`",
    read: ({ definition: { live } }) => live.steering.kind !== "supported" ? driverAbsent(live.steering)
      : implemented(`${live.steering.via} Heard ${live.steering.hears}.`),
  },
  interrupt: {
    area: "turns", label: "Interrupt and Stop",
    asks: "Stop ends the running turn, keeping what it did, and late events from it stay its own.",
    declared: "`live.cancel`, with background work as `backgroundStop` says",
    proof: "session flows `interrupt`; decode pairs `stopped-shell`; `test:harness-conformance` cancel",
    read: ({ capabilities }) => implemented(`The driver's \`cancel\`. Background work: ${capabilityText(capabilities.backgroundStop)}`),
  },
  hibernate: {
    area: "turns", label: "Pause and hibernate",
    asks: "An idle conversation's process closing, to be woken by the next message; never while a turn, approval, background task or subagent runs (`pendingWake`).",
    declared: "`live.resume` (`wake`), `live.idleWindow`",
    proof: "session flows `restart`; `scripts/test-control-hibernation.ts`",
    read: ({ capabilities, definition: { live } }) => capabilities.residency.state === "implemented" && live.idleWindow
      ? implemented(`${capabilities.residency.via} It stays warm ${Math.round(live.idleWindow.ms / 1000)} s first: ${live.idleWindow.evidence}`)
      : capabilities.residency,
  },
  background: {
    area: "turns", label: "Background work",
    asks: "Work the agent leaves running past its turn, and how Stop ends it.",
    declared: "`live.backgroundStop`",
    proof: "session flows `background-stop`; decode pairs `still-running`, `monitor-event`",
    read: ({ capabilities }) => capabilities.backgroundStop,
  },
  roster: {
    area: "turns", label: "Roster",
    asks: "The subagents and background tasks at work, in the Agents panel, each stopped alone where the harness can.",
    declared: "`live.nativeAgents`, `live.stopNativeAgent`",
    proof: "session flows `subagent`, `background-stop`; decode pairs `subagent`, `subagent-wake`",
    read: ({ capabilities, definition: { live } }) => capabilities.nativeAgents.state !== "implemented" ? capabilities.nativeAgents
      : implemented(`${capabilities.nativeAgents.via} ${live.stopNativeAgent ? "One entry stops alone." : "Stop ends them together; one entry can't be stopped alone."}`),
  },

  compaction: {
    area: "turns", label: "Compaction",
    asks: "Compacting the conversation's context: started by Mako, or the harness's own as the window fills.",
    declared: "`live.compaction`",
    proof: "session flows `compaction`; decode pairs `compaction`",
    read: ({ capabilities }) => capabilities.compaction,
  },
  promptSuggestions: {
    area: "turns", label: "Next-prompt suggestion",
    asks: "Its own suggestion of the person's next prompt once a turn they sent completes, offered in the empty composer; without one, a one-shot on the person's own sign-in suggests it (`oneShot`).",
    declared: "`live.promptSuggestions`",
    proof: "`scripts/test-prompt-suggestions.ts`",
    read: ({ definition: { live } }) => {
      const own = live.promptSuggestions
      return own.kind === "pushed" || own.kind === "asked" ? implemented(own.via) : driverAbsent(own)
    },
  },
  sessionTitle: {
    area: "sessions", label: "Session title",
    asks: "The Thread's generated title given to the harness's own session, so its own list shows the same name.",
    declared: "`live.sessionTitle`",
    proof: "`scripts/test-one-shot.ts`",
    read: ({ definition: { live } }) => live.sessionTitle.kind === "native" ? implemented(live.sessionTitle.via) : driverAbsent(live.sessionTitle),
  },
  oneShot: {
    area: "turns", label: "One-shot call",
    asks: "A small tool-free completion on the person's own sign-in, keeping no session: what titles a Thread and suggests a next prompt where the harness has none of its own, so no other provider sees the material. Without one, another signed-in harness's or the person's API key answers.",
    declared: "`oneShot`",
    proof: "`scripts/test-one-shot.ts`",
    read: ({ definition }) => family(definition.oneShot, (oneShot) => implemented(oneShot.via)),
  },

  // ── Streaming and rendering
  text: {
    area: "rendering", label: "Text",
    asks: "The reply's text as it arrives.",
    declared: "`rendering.text`",
    proof: "every recording, replayed by `test-harness-definitions.ts`",
    read: ({ definition }) => definition.rendering.text,
  },
  thinking: {
    area: "rendering", label: "Thinking",
    asks: "The model's thinking, where the harness hands it over.",
    declared: "`rendering.thinking`",
    proof: "the recordings that show it, replayed by `test-harness-definitions.ts`",
    read: ({ definition }) => definition.rendering.thinking,
  },
  tools: {
    area: "rendering", label: "Tool calls",
    asks: "Each tool call drawn from the harness's vocabulary: its kind, input, status and output.",
    declared: "`rendering.tools`, with the vocabulary in `@mako/sessions`",
    proof: "decode pairs `shell-and-edit` and the rest; `audit:tools -- --unresolved`; `test-tool-identity.ts`",
    read: ({ definition }) => definition.rendering.tools,
  },
  backgroundRows: {
    area: "rendering", label: "Background work in the transcript",
    asks: "Each tool that starts or acts on work outliving its call mapped to the transcript's two shapes, drawn alike for every harness: a command left running is one row named by its command, with a live state and its later reads, input and stops folded in, never its handle; a subagent is one agent card. A tool that acts names its work by a handle the starting call states, in its arguments or its result.",
    declared: "the vocabulary's tool kinds, and `BACKGROUND_ROLES` (`@mako/sessions/background-roles`) for what a kind doesn't say",
    proof: "`npm run test:background-rows`; `npm run prove:background-rows-live`",
    read: ({ definition }) => backgroundRowsCell(VOCABULARIES.find((vocabulary) => vocabulary.harness === definition.provider)),
  },
  toolOutput: {
    area: "rendering", label: "Live tool output",
    asks: "A running command's output as it runs, before its call returns.",
    declared: "`rendering.toolOutput`",
    proof: "the recordings that show it, replayed by `test-harness-definitions.ts`",
    read: ({ definition }) => definition.rendering.toolOutput,
  },

  // ── Plans and permissions
  planning: { area: "plans", label: "Plans", asks: "Planning natively, the plan on Mako's plan card, and a reply to it reaching the harness.", declared: "`live.planning`", proof: "session flows `plan`, `plan-proposed`; decode pairs `plan-mode`; `npm run probe:plan-turn`", read: ({ capabilities }) => capabilities.planning },
  approvals: { area: "plans", label: "Approvals", asks: "Asking before acting, and reporting the decision applied.", declared: "`live.approvalEvidence`, `live.modes`", proof: "`scripts/test-approval-reconciliation.ts`; `test:full-access-questions`", read: ({ capabilities }) => capabilities.approvals },
  questions: { area: "plans", label: "Questions", asks: "The agent asking the person a question, answered from Mako.", declared: "`live.questions`", proof: "session flows `question`, `question-pending`; decode pairs `question`", read: ({ capabilities }) => capabilities.questions },
  modes: { area: "plans", label: "Modes", asks: "Its permission modes on Mako's access ladder, switched mid-conversation.", declared: "`live.modes`, `live.modeSwitching`, `live.defaultMode`", proof: "`validateLiveDriver`; `src/dev/mock-bridge.ts`", read: ({ capabilities }) => capabilities.modes },

  // ── Models
  models: {
    area: "models", label: "Models",
    asks: "Its models through its own discovery, and the one Mako starts on until the person picks.",
    declared: "`profile`, `profile.defaults`",
    proof: "`npm run harness:catalogs`; `test-model-defaults.ts`",
    read: ({ definition: { profile } }) => profile.defaults.work.length
      ? implemented(`Its own discovery; new conversations start on ${profile.defaults.work.map((pick) => pick.model).join(", then ")}.`)
      : byDefault(profile.defaults.none ?? ""),
  },
  reasoning: { area: "models", label: "Reasoning levels", asks: "A reasoning level per model.", declared: "`models.reasoning`", proof: "its recorded catalog (`scripts/fixtures/model-catalogs`)", read: ({ definition }) => definition.models.reasoning },
  fast: { area: "models", label: "Fast tier", asks: "A faster tier of the same model, as an option.", declared: "`models.fast`", proof: "its recorded catalog (`scripts/fixtures/model-catalogs`)", read: ({ definition }) => definition.models.fast },
  modelRoutes: {
    area: "models", label: "The person's model connections",
    asks: "Running on a model connection of the person's own (Settings › Models).",
    declared: "`live.modelRoutes`",
    proof: "`scripts/test-model-connections.ts`",
    read: ({ definition: { live } }) => live.modelRoutes.kind === "accepts" ? implemented(live.modelRoutes.via)
      : live.modelRoutes.kind === "planned" ? makoLacks(live.modelRoutes.via) : harnessLacks(live.modelRoutes.reason),
  },

  // ── Usage and limits
  contextMeter: { area: "usage", label: "Context meter", asks: "How full its context window is, and how big.", declared: "`usage.context`, `usage.window`", proof: "`test-usage-declarations.ts`; `test-harness-usage.ts`", read: ({ usage }) => usage.context },
  spend: { area: "usage", label: "Tokens spent", asks: "The tokens a session spent.", declared: "`usage.tokens`", proof: "`test-usage-declarations.ts`; `test-session-usage.ts`", read: ({ usage }) => usage.tokens },
  cost: { area: "usage", label: "Cost", asks: "What a session cost.", declared: "`usage.cost`", proof: "`test-usage-declarations.ts`", read: ({ usage }) => usage.cost },
  limits: { area: "usage", label: "Limits", asks: "Each account's limits, and another account offered as one nears its limit.", declared: "`usage.limitSwitch`, `accounts.accountUsage`", proof: "`scripts/test-limit-or-cut.ts`; the harness's usage tests", read: ({ usage }) => usage.limitSwitch },
  modelTrace: {
    area: "usage", label: "What the model saw",
    asks: "Each turn's context as its model received it, under the turn's debug view: the instruction layers with Mako's named, the words delivered, compactions with the verbatim tail kept, what was cut, and each response's metadata; and what it can't show, said rather than guessed.",
    declared: "`live.modelTrace`",
    proof: "`scripts/test-model-trace.ts`",
    read: ({ definition: { live } }) => {
      const trace = live.modelTrace
      const unknown = trace.unknowable.length ? ` Not shown: ${trace.unknowable.join(" ")}` : ""
      if (trace.kind === "recorded") return implemented(`${trace.via}${unknown}`)
      return driverAbsent({ ...trace, reason: `${trace.reason}${unknown}` })
    },
  },
  contextBreakdown: { area: "usage", label: "Context breakdown", asks: "What fills the context window, itemized.", declared: "`live.contextBreakdown`", proof: "the harness's live context test", read: ({ capabilities }) => capabilities.contextBreakdown },
  limitsRead: {
    area: "usage", label: "Limits kept current",
    asks: "Its accounts' limits read again by themselves: each minute while a usage surface is shown, as often as its read's cost allows, and every few minutes while a window is open where its plan is spent outside Mako too (its web app, its own CLI).",
    declared: "`accounts.usedElsewhere`, `accounts.shownReads`",
    proof: "`scripts/test-account-usage.ts`",
    read: ({ definition }) => family(definition.accounts, (accounts) => {
      const minutes = (ms: number) => `${Math.round(ms / 60_000)} min`
      const shown = accounts.usedElsewhere ? "each minute through that read" : accounts.shownReads ? `every ${minutes(accounts.shownReads.everyMs)}: ${accounts.shownReads.reason}` : "each minute"
      return accounts.usedElsewhere
        ? implemented(`Read every ${minutes(accounts.usedElsewhere.everyMs)} while a window is open, in one request: ${accounts.usedElsewhere.reason} While a usage surface is shown, ${shown}.`)
        : byDefault(`Read when asked and after a turn on it; while a usage surface is shown, ${shown}.`)
    }),
  },
  outsideMako: { area: "usage", label: "Spend outside Mako", asks: "Spend its own store records, sessions outside Mako included.", declared: "`usageHistory`", proof: "`test:usage`", read: ({ usage }) => usage.outsideMako },

  // ── Accounts and sign-in
  accounts: {
    area: "accounts", label: "Accounts",
    asks: "Which of the person's accounts a session runs as.",
    declared: "`accounts`",
    proof: "`scripts/test-account-threads.ts`",
    read: ({ definition }) => family(definition.accounts, (accounts) => accounts.mode === "selectable"
      ? implemented("The person's accounts of it, each kept apart; a conversation runs on the one selected or pinned.")
      : byDefault("Mako reads the sign-in the harness uses and never chooses one.")),
  },
  signIn: {
    area: "accounts", label: "Sign-in",
    asks: "Signing in from Mako: the harness's own login, a pasted key, another kind of account it signs in (`loginKinds`, each asking only for its own fields), or a connection Settings drives.",
    declared: "`accounts` (`prepareAccountLogin`, `loginKinds`, `addApiKey`, `keyModels`), `connection`",
    proof: "`scripts/test-sign-in-pause.ts`; the harness's account tests",
    read: ({ definition }) => {
      const ways: string[] = []
      if (!absentFamily(definition.accounts) && definition.accounts.mode === "selectable") {
        if (definition.accounts.nativeLogin) ways.push("its own login, run by Mako")
        if (definition.accounts.addApiKey) ways.push(definition.accounts.keyModels ? "a pasted API key, its models listed before it's kept" : "a pasted API key")
      }
      if (!absentFamily(definition.connection)) ways.push("a connection driven from Settings")
      if (ways.length) return implemented(`${ways.join("; ")}.`)
      return absentFamily(definition.connection) && definition.connection.absent === "mako" ? makoLacks(definition.connection.reason)
        : byDefault(absentFamily(definition.connection) ? definition.connection.reason : "")
    },
  },
  signInChanges: {
    area: "accounts", label: "Sign-ins made elsewhere",
    asks: "A sign-in or sign-out made outside Mako, in a terminal or another app, reaching the picker without anyone opening it: the stores it keeps one in, watched by their metadata alone.",
    declared: "`profile.signIn`",
    proof: "`scripts/test-sign-in-watch.ts`",
    read: ({ definition: { profile: { signIn } } }) => !signIn
      ? makoLacks("It doesn't say where it keeps a sign-in; one made elsewhere shows once the picker opens, or in six hours.")
      : implemented(`Watched: ${signIn.where} Read again while it reads signed out.`),
  },
  severalAccounts: {
    area: "accounts", label: "Several accounts",
    asks: "More than one of the person's accounts of it, each login kept apart, and how.",
    declared: "`severalAccounts.several`",
    proof: "`scripts/prove-<harness>-account-switch.ts`; `scripts/test-account-profiles.ts`",
    read: ({ definition: { severalAccounts: { several } } }) => several.kind === "supported"
      ? implemented(`${ISOLATION[several.isolation.kind]}: ${several.isolation.via}`)
      : harnessLacks(several.reason),
  },
  accountContinuation: {
    area: "accounts", label: "Account continuation",
    asks: "Its session going on under another of the person's accounts, when they click to continue there: resumed natively, or handed the conversation.",
    declared: "`live.accountContinuation`",
    proof: "`scripts/prove-<harness>-account-switch.ts`; `scripts/test-fin-fallback.ts`",
    read: ({ definition: { live } }) => {
      const continuation = live.accountContinuation
      if (continuation.kind === "resumes") return implemented(`${continuation.via}${continuation.verified ? ` Verified: ${continuation.verified}` : ""} A transcript the provider still refuses there is handed to a new session with its history.`)
      if (continuation.kind === "handoff") return byDefault(`Another account starts a session of its own, handed the conversation's history: ${continuation.reason}${continuation.verified ? ` Verified: ${continuation.verified}` : ""}`)
      return harnessLacks(continuation.reason)
    },
  },
  limitDetection: {
    area: "accounts", label: "Limit detection",
    asks: "A turn refused at a limit recognized with its reset, each account's windows read, an account's limit told from one model's, and a short throttle from a plan's limit.",
    declared: "`severalAccounts.limits`",
    proof: "`scripts/test-provider-failure.ts`; `scripts/test-delivery-retry.ts`; the harness's usage tests",
    read: ({ definition: { severalAccounts: { limits } } }) => implemented(`Refused: ${limits.refusal} Read: ${limits.reading} Scope: ${limits.scopes} Throttle: ${limits.throttle}`),
  },

  // ── The Mako layer
  mcp: { area: "layer", label: "Mako's MCP servers", asks: "Mako's servers beside the person's own, so the agent has Mako's tools.", declared: "`live.layer.toolServing`", proof: "`npm run harness:layer`; `test-mako-layer.ts`", read: layer("toolServing") },
  instructions: { area: "layer", label: "Mako's instructions", asks: "Mako's words in the harness's own slot, or Mako's note.", declared: "`live.layer.instructions`", proof: "`npm run harness:layer`; `test-mako-instructions.ts`", read: layer("instructions") },
  projectInstructions: {
    area: "layer", label: "Project instructions",
    asks: "The project's instruction files reach the agent wherever it starts: AGENTS.md, CLAUDE.md, GEMINI.md, their imports, CLAUDE.local.md and rule folders, in the folders above, at and below the working directory.",
    declared: "the vocabulary's `concepts.instructions`, and `live.layer.projectInstructions`",
    proof: "`npm run harness:instructions`; `test-instruction-reach.ts`",
    read: ({ definition }) => projectInstructionsCell(definition.live.layer.projectInstructions),
  },
  environment: { area: "layer", label: "Thread environment", asks: "The Thread's values, Git attribution and the person's login-shell PATH on every command the agent runs.", declared: "`live.layer.environment`", proof: "`npm run harness:layer`", read: layer("environment") },
  hooks: { area: "layer", label: "Mako's hooks", asks: "Mako's code run at the harness's own hook points.", declared: "`live.layer.hooks`", proof: "`npm run harness:layer`; `test-mako-layer.ts`", read: layer("hooks") },
  nativeTools: {
    area: "layer", label: "Native tools Mako replaces",
    asks: "A native tool Mako supplies instead (subagents, worktrees, pull requests, the browser), answered per call or taken out at launch.",
    declared: "`live.layer.interception`, `live.layer.removal`",
    proof: "`test-mako-layer.ts`; `test:native-routing-live`",
    read: ({ definition: { live } }) => live.layer.interception.kind === "native" ? layerCell(live.layer.interception) : layerCell(live.layer.removal),
  },
  personMcp: {
    area: "layer", label: "The person's MCP servers",
    asks: "The person's own MCP servers, read for the registry and edited in the harness's configuration.",
    declared: "`mcp`, `mcpEditing`",
    proof: "`test-native-authoring.ts`; `test:native-authoring-live`",
    read: ({ definition }) => family(definition.mcp, () => absentFamily(definition.mcpEditing)
      ? byDefault(`Read for the registry; not edited from Mako: ${definition.mcpEditing.reason}`)
      : implemented("Read for the registry, and copied in, turned off and on, and removed in its own configuration.")),
  },

  // ── Skills and subagents
  skills: {
    area: "agents", label: "Skills",
    asks: "The person's skills loaded as the harness loads them, imported and removed in its folders, and handed over in the prompt where it can't load one.",
    declared: "`skills`, `skillEditing`",
    proof: "session flows `universal-skill`",
    read: ({ definition }) => family(definition.skills, (skills) => implemented(`Its own skill folders${skills.readsUniversalRoot ? ", and `.agents/skills`" : ""}; ${absentFamily(definition.skillEditing) ? `not edited: ${definition.skillEditing.reason}` : "imported and removed there from Settings"}.`)),
  },
  subagents: {
    area: "agents", label: "Subagents",
    asks: "The subagents the harness starts, observed with their progress, and its own agent-starting tools kept from starting any on every Thread with `agents_start`, an Apex's or not, as firmly as the harness allows: refused per call with words naming `agents_start` (a harness that decides each call declares every tool of its that can start an agent, `spawns`), else switched off at launch, else Mako's instructions, with the reason.",
    declared: "`live.nativeAgents`, `live.nativeRouting`, `live.layer.subagents`",
    proof: "session flows `subagent`; decode pairs `subagent`, `subagent-wake`; `test:native-routing`; `test:native-routing-live`",
    read: ({ capabilities, definition: { live } }) => capabilities.nativeAgents.state !== "implemented" ? capabilities.nativeAgents
      : implemented(`${capabilities.nativeAgents.via} Its own spawns, on every Thread: ${nativeRoutingText(live.nativeRouting)}`),
  },

  // ── Fork, rewind and attachments
  fork: { area: "history", label: "Fork", asks: "Forking a conversation at any answer.", declared: "`live.fork`", proof: "session flows `fork`, `steered-fork`", read: ({ capabilities }) => capabilities.fork },
  rewind: { area: "history", label: "Rewind", asks: "Files put back as they were before a turn.", declared: "`features.fileRewind`", proof: "`scripts/test-native-rewind.ts`; decode pairs `rewound-turn`", read: ({ features }) => features.fileRewind.mako },
  images: { area: "history", label: "Images", asks: "An image attached to a prompt, seen by the model.", declared: "`live.attachments.images`", proof: "session flows `image`; decode pairs `image-prompt`", read: ({ definition: { live } }) => attachment(live.attachments.images, "Its model is only told where the image is.") },
  files: { area: "history", label: "Files", asks: "Any other file attached to a prompt.", declared: "`live.attachments.files`", proof: "session flows `files`; decode pairs `file-prompt`; where the model is a service's own, `test-attachment-pipeline.ts` (what Mako hands the SDK or CLI)", read: ({ definition: { live } }) => attachment(live.attachments.files) },

  // ── Records and versions
  checkpoint: {
    area: "records", label: "Checkpoint",
    asks: "A digest of the session's source that moves when the session does, so a stale reopen is caught.",
    declared: "`live.resume.checkpoint`",
    proof: "`scripts/test-closed-record-handoff.ts`",
    read: ({ definition: { live } }) => live.resume.kind === "native" ? implemented("A digest of the session's source, read as each turn ends (`resume.checkpoint`).") : driverAbsent(live.resume),
  },
  sessionStore: {
    area: "records", label: "Session store",
    asks: "Its saved sessions read into Mako's history and carried with a Thread, in every encoding and layout it writes.",
    declared: "the vocabulary's `storage` and the saved-history reader in `@mako/sessions`",
    proof: "`packages/sessions/test/record-storage.mjs`; decode pairs; `test-follow-convergence.ts`",
    read: ({ definition }) => {
      const storage = VOCABULARIES.find((vocabulary) => vocabulary.harness === definition.provider)?.storage
      return storage ? implemented(storage.where) : makoLacks("No vocabulary declares where it keeps its sessions.")
    },
  },
  versions: {
    area: "records", label: "Tested versions",
    asks: "The build the session flows passed on, the oldest proven, and the feed its vendor publishes to.",
    declared: "`updates.versions`",
    proof: "`test-harness-definitions.ts`; `harness:doctor`",
    read: ({ definition }) => family(definition.updates, (updates) => updates.versions
      ? implemented(`Tested on ${updates.versions.tested}${updates.versions.oldest ? `, proven back to ${updates.versions.oldest}` : ", no older build proven"}.`)
      : makoLacks("No versions declared.")),
  },
  restoreGate: {
    area: "records", label: "Restore across builds",
    asks: "Which builds take each other's records, so a Thread moves between devices on different builds; each record names the build that wrote it.",
    declared: "`updates.versions.interchangeable`",
    proof: "`scripts/measure-cross-version.ts`; `packages/sessions` restore tests",
    read: ({ definition }) => family(definition.updates, (updates) => updates.versions?.interchangeable
      ? implemented(`Builds ${updates.versions.interchangeable.from} to ${updates.versions.interchangeable.through} take each other's records: ${updates.versions.interchangeable.how}`)
      : byDefault("No span measured: records go only into the build that wrote them or a newer one (`restoreGate`).")),
  },

  // ── Install, local and cloud
  install: {
    area: "install", label: "Install and availability",
    asks: "Finding the harness here, and installing the tested build where it's missing; the person's own install is never run, updated or changed.",
    declared: "`live.available`, `updates` (`pinned`, `install`, `versions.bundled`)",
    proof: "`scripts/test-own-harness-builds.ts`; `test-runtime-updates.ts`",
    read: ({ definition }) => family(definition.updates, (updates) => updates.versions?.bundled
      ? implemented(`Bundled with Mako as ${updates.versions.bundled.package}${updates.pinned ? `, its executable Mako's pinned build of ${updates.versions.tested}` : ""}.`)
      : updates.pinned ? implemented(`Mako's own copy of its tested build, downloaded from the vendor's per-target build (\`updates.pinned\`) and checked against its sha256.`)
        : updates.install.length ? implemented(`Installed at its tested build by Mako (${updates.install.length} way${updates.install.length === 1 ? "" : "s"}, the first that runs here).`)
          : makoLacks("Mako has no way to install it.")),
  },
  sealedLaunch: {
    area: "install", label: "Sealed launches",
    asks: "Where its model is, read from a launch's environment, command line and the files it reads, and what tells its launch apart (its command's names, its installs' files, its scripts, its folders and which a launch must name, its account variables, and `noAccount`: what else would put its sign-in outside its home, a folder derived from the home, a credential file, or a setting every launch gets), so a sealed host (a test's, a bench's or a development world's, `MAKO_SEALED=1`) and a script's launch guard start it only on a stand-in on this computer and outside the user's own home, and the guard's seal keeps every sign-in it reads in a test's own home (docs/development.md, \"The seal\").",
    declared: "`runsAs` in `HARNESSES` (`harnesses/harness-list.ts`), and `modelEndpoint` in `harnesses/model-endpoints.ts`, keyed by that list; `npm run generate:host-inputs` writes the seal's copy",
    proof: "`test:real-model-guard`, `test:credential-seal`",
    read: ({ definition }) => implemented(`${definition.modelEndpoint.via} Runs as ${definition.runsAs.executables.map((name) => `\`${name}\``).join(" or ")}${definition.runsAs.folders.length ? `, its folders ${definition.runsAs.folders.map(({ variable, named }) => `\`${variable}\`${named ? " (named on every launch)" : ""}`).join(", ")}` : ""}.`),
  },
  pinnedBuild: {
    area: "install", label: "Pinned build",
    asks: "Where the vendor publishes each release's build per target, so Mako runs its own copy of `tested`, and the switch that keeps that copy from updating itself.",
    declared: "`updates.pinned` (`<harness>/pinned-build.ts`)",
    proof: "`harness-builds.ts`, written by `npx tsx scripts/pin-harness-builds.ts <harness>` and held to `tested` by its `--check`",
    read: ({ definition }) => family(definition.updates, (updates) => updates.pinned
      ? implemented(`Its vendor's per-target build of each release${updates.pinned.environment ? `, launched with ${Object.keys(updates.pinned.environment).map((name) => `\`${name}\``).join(", ")} so it never updates itself` : ""}.`)
      : updates.versions?.bundled ? byDefault(`It runs on the SDK Mako bundles (\`${updates.versions.bundled.package}\`), which is its build.`)
        : makoLacks("No pinned build: sessions run the person's own install.")),
  },
  cloudSignIn: {
    area: "install", label: "Cloud sign-in",
    asks: "The sign-in a device runs it under, exported to a cloud machine, refresh token withheld.",
    declared: "`accounts.cloudSignIn`",
    proof: "`test-cloud-sign-ins.ts`",
    read: ({ definition }) => family(definition.accounts, (accounts) => accounts.cloudSignIn
      ? implemented(`Exported to cloud machines${accounts.cloudSignIn.unshared ? `; what stays on the Mac: ${accounts.cloudSignIn.unshared}` : "."}`)
      : makoLacks("Its sign-in doesn't reach cloud machines.")),
  },
  cloudMachine: {
    area: "install", label: "Cloud machine",
    asks: "A cloud machine runs it at its tested build, as Mako's copy runs on a device.",
    declared: "`updates.versions.tested`, `updates.pinned`",
    proof: "the machine image's build; `scripts/test-own-harness-builds.ts`",
    read: ({ definition }) => family(definition.updates, (updates) => !updates.versions ? makoLacks("No tested build for a cloud machine to run.")
      : updates.pinned ? implemented(`It runs Mako's pinned build of ${updates.versions.tested}, as a device does.`)
        : updates.versions.bundled ? implemented(`It runs ${updates.versions.tested} in the SDK Mako bundles, as a device does.`)
          : byDefault(`The image installs ${updates.versions.tested}; a device runs the person's own install, which may be another build.`)),
  },
  cloud: {
    area: "install", label: "Runs in the cloud",
    asks: "A Mako Cloud machine runs it as the person: its build in the machine image, their sign-in carried, a session there proven. Every place that puts work in the cloud reads this (a cloud start, a move, a Fin placed or moved there, a fallback, an automation's cloud run) and never takes a harness without it. The expectation is yes: a harness without it is a gap to close.",
    declared: "`cloud` (`cloudAvailable(via, verified)`, or `cloudMakoLacks`/`cloudHarnessLacks` with why)",
    proof: "the run `cloud.verified` names",
    read: ({ definition: { cloud } }) => cloud.kind === "available" ? implemented(`${cloud.via} Verified: ${cloud.verified}`)
      : cloud.lacks === "harness" ? harnessLacks(cloud.reason) : makoLacks(cloud.reason),
  },
} as const satisfies Record<string, ContractEntry>

export type ContractKey = keyof typeof HARNESS_CONTRACT
/** One harness's standing on every entry of the contract. */
export type HarnessContract = { readonly [Key in ContractKey]: Capability }

export const CONTRACT_KEYS = /* SAFETY: the catalog's own keys, in its order. */ Object.keys(HARNESS_CONTRACT) as ContractKey[]

const COMMAND_ACTS: ReadonlySet<string> = new Set(["shell-output", "shell-input", "shell-stop"])
const AGENT_ACTS: ReadonlySet<string> = new Set(["agent-wait", "agent-message"])

/**
 * Where a harness's background tools land in the transcript (`backgroundRows`): which start a command or an agent and
 * where they state its handle, and which fold into those rows. A harness whose tools read a command it can't match to
 * the command that started it is a gap: those reads would stand as rows of their own.
 */
function backgroundRowsCell(vocabulary: HarnessVocabulary | undefined): Capability {
  if (!vocabulary) return makoLacks("No vocabulary declares its tools, so none of them is known to start or act on background work.")
  const tools = Object.entries<NativeTool>(vocabulary.tools).filter(([, tool]) => !tool.unlisted).map(([name, tool]) => ({ name, kind: tool.kind, role: backgroundRole(vocabulary.harness, name) }))
  type Listed = (typeof tools)[number]
  const names = (list: readonly Listed[]) => list.map(({ name, role }) => {
    const handle = role?.handle
    const states = handle?.args ? `names it in \`${[handle.args].flat().join("`, `")}\`` : handle?.result ? "its result names it" : undefined
    return `\`${name}\`${states ? ` (${states})` : ""}`
  }).join(", ")
  // What a tool acts on, where it acts on earlier work: what it declares, else what its kind says.
  const actsOn = ({ kind, role }: Listed) => role?.on ?? (COMMAND_ACTS.has(kind) || role?.acts || role?.by ? "command" : AGENT_ACTS.has(kind) ? "agent" : undefined)
  const acting = (on: "command" | "agent") => tools.filter((tool) => actsOn(tool) === on || actsOn(tool) === "either")
  const commands = tools.filter((tool) => tool.kind === "shell")
  const agents = tools.filter((tool) => tool.kind === "agent")
  const commandActs = acting("command")
  const agentActs = acting("agent")
  if (commandActs.length && !commands.some((tool) => tool.role?.handle)) return makoLacks(`${names(commandActs)} act on a command, but no shell (${names(commands)}) declares where it names the command (\`BACKGROUND_ROLES\`), so each would stand as a row of its own.`)
  const commandWords = commands.length ? `Commands: ${names(commands)}, each one row named by its command${commandActs.length ? `, ${names(commandActs)} folded in` : ", read by no later tool"}.` : "It runs no command of its own."
  const agentWords = agents.length ? ` Agents: ${names(agents)}, each one agent card${agentActs.length ? `, ${names(agentActs)} folded in where they name it` : ""}.` : ""
  return implemented(`${commandWords}${agentWords}`)
}

/** How a harness keeps its own spawns from starting, as the contract states it: refused per call, switched off at launch, or words. */
function nativeRoutingText(routing: NativeRoutingCapability): string {
  if (routing.kind === "instructions") return `Mako's instructions alone (${routing.reason})`
  const how = routing.kind === "per-call" ? `refused per call (${Object.keys(routing.spawns.tools).map((tool) => `\`${tool}\``).join(", ")}): ` : "switched off at launch: "
  return `${how}${routing.via}`
}

function attachment(value: { kind: string; via: string } | DriverAbsent, pathOnly?: string): Capability {
  if ("reason" in value) return driverAbsent(value)
  return value.kind === "path" && pathOnly ? byDefault(`${pathOnly} ${value.via}`) : implemented(value.via)
}

/** Every entry read for one harness. An entry that reads without words is refused: each says how, or why not. */
export function harnessContract(input: ContractInput): HarnessContract {
  const cells = new Map<ContractKey, Capability>()
  for (const key of CONTRACT_KEYS) {
    const cell = HARNESS_CONTRACT[key].read(input)
    if (!capabilityText(cell).trim()) throw new Error(`${input.definition.provider} doesn't say where it stands on ${HARNESS_CONTRACT[key].label}`)
    cells.set(key, cell)
  }
  // SAFETY: the loop read every key of the catalog, and each became an entry.
  return Object.fromEntries(cells) as HarnessContract
}
