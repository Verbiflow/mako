import { z } from "zod"
import { localWords } from "@mako/protocol/computer-words"
import { needsYouWaiting, type Waiting } from "@mako/protocol/attention"
import { RunOutSchema } from "./fin-tuning.js"
import { commandWords, WAIT_COMMAND_MAX, WAIT_DESCRIPTION_MAX, WAIT_ITEMS_MAX } from "./wait-commands.js"
import { MODEL_ORDER_MAX } from "./model-order.js"
import { ProposalChangeSchema, ProposalKindSchema, type ProposalKind } from "./config-proposals.js"

/** The settings an agent may change for the person, each with its value. `commit-model`: the model that drafts commit messages (Settings › Utility models). */
export const SettingSchema = z.lazy(() => z.discriminatedUnion("name", [
  z.object({ name: z.literal("hand-off-on-sleep"), value: z.boolean() }),
  z.object({ name: z.literal("continue-after-restart"), value: z.boolean() }),
  /**
   * Settings › Models' Your models, top to bottom (`model-order.ts`): `claude` for a harness's default, `claude:opus`
   * for a pinned model. A harness left out keeps its rows after these.
   */
  z.object({ name: z.literal("models"), value: z.array(z.string().min(1).max(330)).min(1).max(MODEL_ORDER_MAX) }),
  /**
   * Under it, when a model runs out: wait for the reset, or ask (`RunOutChoice`). Never `continue`: every move at a limit
   * is the person's click, and the host keeps `continue` as ask.
   */
  z.object({ name: z.literal("run-out"), value: RunOutSchema.exclude(["continue"]) }),
  /** The harnesses alone, first to last: what `models` was before it, still taken from an agent that says it. */
  z.object({ name: z.literal("harness-order"), value: z.array(z.string().min(1).max(40)).min(1).max(16) }),
  z.object({ name: z.literal("commit-model"), value: z.string().min(1).max(400) }),
  /** Settings › Projects & Git: agents' commits and pull requests credit Mako. */
  z.object({ name: z.literal("commit-attribution"), value: z.boolean() }),
  /** Settings › General: keep this Mac awake while agents work, and with its lid closed on power. */
  z.object({ name: z.literal("keep-awake"), value: z.boolean() }),
  z.object({ name: z.literal("keep-awake-lid-closed"), value: z.boolean() }),
  /** The look on every surface (`theme`, a preference that follows the account). */
  z.object({ name: z.literal("theme"), value: z.enum(["system", "light", "dark"]) }),
  /** Settings › Maintenance's Free up: removes what Mako may remove by itself now (`ReclaimClass` `now`), nothing needing the person's OK. */
  z.object({ name: z.literal("free-space"), value: z.literal("now") }),
  /** Settings › Maintenance's days: Threads worked in within them stay whole here; a finished one quiet longer gives back its worktree. */
  z.object({ name: z.literal("hot-days"), value: z.enum(HOT_DAYS) }),
]))

/** A `run-out` ask kept while agents could still ask for `continue`, read as the ask it now is. */
const LegacyRunOutSchema = z.lazy(() => z.object({ name: z.literal("run-out"), value: z.literal("continue") }).transform(({ name }) => ({ name, value: "ask" as const })))

/** The choices of hot days Settings › Maintenance offers, as the tool takes them. */
export const HOT_DAYS = ["3", "7", "14", "30"] as const
export type Setting = z.infer<typeof SettingSchema>

/** A setting from a tool's arguments; undefined when the name or its value isn't one. */
export function settingValue(name: string, value: boolean | string | string[] | undefined): Setting | undefined {
  return SettingSchema.safeParse({ name, value }).data
}

/** An ask kept before proposals had kinds (2026-12-03), read as the automation proposal it is. */
const LegacyProposalSchema = z.lazy(() => z.object({ kind: z.literal("automation-proposal"), proposal: z.string(), change: ProposalChangeSchema, id: z.string(), name: z.string().max(120).optional(), cwd: z.string().min(1) })
  .transform(({ proposal, change, id, name, cwd }) => ({ kind: "proposal" as const, proposal, of: "automation" as const, change, target: id, ...(name && { name }), cwd })))

/** The most names one ask for variables carries. */
export const VARIABLES_ASKED_MAX = 8

/**
 * Values for environment variables an agent names (`environment_variables` `request`), for its Thread or its project:
 * the person's alone, whatever the agent's access. The card takes each value and writes it to the account as Settings
 * does (`VariablePut`), where it's hidden from then on; the ask's answer never carries one, and the agent hears only the
 * names. `cwd`: the folder it applies in; `thread`: the Thread a `thread` variable is for.
 */
const VariablesWantSchema = z.object({
  kind: z.literal("variables"),
  names: z.array(z.string().min(1).max(64)).min(1).max(VARIABLES_ASKED_MAX),
  why: z.string().max(300),
  scope: z.enum(["thread", "project"]),
  cwd: z.string().min(1),
  thread: z.string().max(128).optional(),
  /**
   * Values for an MCP server Mako serves (`mcp` tool), not the project's variables: each is kept in `Secrets` for that
   * server alone (on Mako's list, or the Thread's own with `scope: thread`), and reaches no harness.
   */
  server: z.string().max(64).optional(),
  /** With `server`: it needs the person to sign in (OAuth) rather than values; `names` is the server's. Its card's one button opens their browser. */
  signIn: z.literal(true).optional(),
  /**
   * The project's GitHub repository, which the account keeps its variables by: a card on any surface (the desk, a
   * browser, the phone) writes each value straight to the account with it, sealed there, wherever the Thread runs.
   */
  repository: z.string().max(300).optional(),
  /** The agent runs on a cloud machine: its `cwd` is the machine's, and the values reach it as the account places them there. */
  machine: z.literal(true).optional(),
})
export type VariablesWant = z.infer<typeof VariablesWantSchema>

/** What a card needs to take the values a `variables` ask names, wherever it's drawn: a Fin's ask carries it to its Apex's surfaces. */
export const VariablesProvideSchema = VariablesWantSchema.pick({ names: true, scope: true, cwd: true, thread: true, server: true, signIn: true, repository: true, machine: true })
export type VariablesProvide = z.infer<typeof VariablesProvideSchema>

export const ModelProposalSchema = z.object({
  kind: z.literal("model"),
  model: z.string().min(1).max(300),
  request: z.string().uuid(),
  binding: z.string().uuid(),
  scope: z.string(),
})
export type ModelProposal = z.infer<typeof ModelProposalSchema>

/**
 * What an agent below full access asks the person to let it do through Mako's tools, kept in its conversation's control
 * (`ConversationControl.asks`), so a restart keeps it and the desk, the web app and the phone read one fact. The person
 * answers on any of them (`mako:agent-ask-answer`, on the conversation's owner).
 */
export const AgentAskWantSchema = z.lazy(() => z.union([LegacyProposalSchema, z.discriminatedUnion("kind", [
  ModelProposalSchema,
  /**
   * Move to the cloud, or to another of the person's devices (`to`, by its ID and name). `handsOff`: its Thread works in
   * its own worktree; otherwise it goes onto its own branch first, once its turns end.
   */
  z.object({ kind: z.literal("move"), move: z.string(), handsOff: z.boolean(), to: z.object({ device: z.string(), name: z.string() }).optional() }),
  /**
   * Bring it back to this Mac, from inside a cloud Thread: its machine can't reach its Mac, so the person's allow presses
   * it. `to`: another of the person's devices, by the name the agent gave, which takes it (docs/device-network.md).
   */
  z.object({ kind: z.literal("back"), to: z.object({ name: z.string() }).optional() }),
  /** Rename, Archive and Restore on the Thread's menu. `op`: the operation the answer runs under. */
  z.object({ kind: z.literal("rename"), op: z.string(), title: z.string() }),
  z.object({ kind: z.literal("archive"), op: z.string() }),
  z.object({ kind: z.literal("restore"), op: z.string() }),
  /** Part of an Apex on the Thread's menu, and its Undo. `apex`: the Apex's Thread; `name`: as the card says it. */
  z.object({ kind: z.literal("file"), op: z.string(), apex: z.string(), name: z.string() }),
  z.object({ kind: z.literal("unfile"), op: z.string() }),
  /** A change in Settings. */
  z.object({ kind: z.literal("setting"), setting: z.union([SettingSchema, LegacyRunOutSchema]) }),
  /** Install or Update in Settings › Harnesses: software on the person's machine. */
  z.object({ kind: z.literal("harness"), action: z.enum(["install", "update"]), harness: z.string() }),
  /** Run now, or the switch, on an automation. */
  z.object({ kind: z.literal("automation"), action: z.enum(["run", "on", "off"]), id: z.string(), cwd: z.string().min(1).optional() }),
  /**
   * An agent's config proposal (`contracts/config-proposals.ts`): what it changes (`of`, `target`), the person's alone to
   * answer, never an Apex's, and it doesn't hold the agent. `name` is the target's, as the card says it; `cwd` the
   * project it applies in; `startOff` an automation's create that stays off once approved.
   */
  z.object({ kind: z.literal("proposal"), proposal: z.string(), of: ProposalKindSchema, change: ProposalChangeSchema, target: z.string(), name: z.string().max(120).optional(), cwd: z.string().min(1).optional(), startOff: z.literal(true).optional() }),
  /**
   * What a wait would run (`wait` with `run` or `passes`), for a Thread whose access asks before a command: each command
   * as it would run, and where. `why`: what the wait is for. `wait`: the call itself (`TurnWaitInput`), as JSON, run once
   * the person allows it.
   */
  z.object({
    kind: z.literal("command"),
    why: z.string().max(WAIT_DESCRIPTION_MAX),
    commands: z.array(z.object({ command: z.string().min(1).max(WAIT_COMMAND_MAX), passes: z.literal(true).optional(), cwd: z.string() })).min(1).max(WAIT_ITEMS_MAX),
    wait: z.string(),
  }),
  VariablesWantSchema,
])]))
export type AgentAskWant = z.infer<typeof AgentAskWantSchema>

export const AgentAskSchema = z.lazy(() => z.object({ id: z.string(), at: z.number(), want: AgentAskWantSchema }))
export type AgentAsk = z.infer<typeof AgentAskSchema>

/** Only a fresh accepted choice can begin a client action; joined and missing answers confer no new permission. */
export const AgentAskAnswerSchema = z.lazy(() => z.discriminatedUnion("outcome", [
  z.object({ outcome: z.enum(["answered", "joined"]), ask: z.string(), allow: z.boolean(), want: AgentAskWantSchema }),
  z.object({ outcome: z.enum(["missing", "unavailable"]), ask: z.string() }),
]))
export type AgentAskAnswer = z.infer<typeof AgentAskAnswerSchema>

/** An ask's two answers as an approval's options, on the path a Fin's asks take to its Apex and the person. */
export const AGENT_ASK_ALLOW = "allow"
/** Why an allow for an agent's automation proposal is refused wherever it's sent through its ask. */
export const PROPOSAL_ELSEWHERE = "A proposal is approved where its change is shown: its card in Automations or the Inbox. Its ask only declines."
export const AGENT_ASK_KEEP = "keep"

/**
 * What a conversation's first open ask waits on the person for, as its row and its listing line say it: the listing
 * carries it so a window that hasn't read the conversation in still lists the ask in its Inbox and marks its row.
 */
export function askedWaiting(asks: readonly AgentAsk[] | undefined): Waiting | undefined {
  const ask = asks?.[0]
  return ask && needsYouWaiting(agentAskLine(ask.want))
}

/** What a row says while the ask waits, in a line. */
export function agentAskLine(want: AgentAskWant): string {
  switch (want.kind) {
    case "move":
    case "back":
      if (want.kind === "back" && !want.to) return localWords("Wants to bring this Thread back to your Mac")
      return `Wants to move this Thread to ${want.to?.name ?? "the cloud"}`
    case "model":
      return `Wants to use ${want.model} from the next message`
    case "rename":
      return `Wants to rename this Thread to ${want.title}`
    case "archive":
      return "Wants to archive this Thread"
    case "restore":
      return "Wants to restore this Thread"
    case "file":
      return `Wants to file this Thread under ${want.name}`
    case "unfile":
      return "Wants to make this a Thread of its own again"
    case "setting":
      return settingLine(want.setting)
    case "harness":
      return `Wants to ${want.action} ${want.harness}`
    case "automation":
      return want.action === "run" ? `Wants to run the automation ${want.id}` : `Wants to turn ${want.action} the automation ${want.id}`
    case "proposal":
      return `${PROPOSAL_VERBS[want.change]} the ${PROPOSAL_NOUNS[want.of]} ${want.name ?? want.target}`
    case "command":
      return `Wants to run ${want.commands.map(({ command, passes }) => `${commandWords(command)}${passes ? " until it passes" : ""}`).join(", and ")}`
    case "variables":
      if (want.server && want.signIn) return `Wants you to sign in to the MCP server ${want.server}`
      return want.server ? `Wants ${namesWords(want.names)} for the MCP server ${want.server}` : `Wants ${namesWords(want.names)} for this ${want.scope === "thread" ? "Thread" : "project"}`
  }
}

const PROPOSAL_VERBS = { create: "Wants to add", update: "Wants to change", delete: "Wants to delete", enable: "Wants to turn on" } as const
const PROPOSAL_NOUNS = { automation: "automation", skill: "skill", mcp: "MCP server", rule: "rules", hook: "hook", memory: "lessons on" } as const satisfies Record<ProposalKind, string>

/** Names in a line: "STRIPE_KEY", "STRIPE_KEY and DATABASE_URL", "A, B and C". */
export function namesWords(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
}

/**
 * Whether only the person may answer an ask: an Apex on full access answers its Fins' other asks. It reads an ask's
 * line alone, so a command the line cuts short is the person's, whose card shows it whole.
 */
export function personOnlyAsk(want: AgentAskWant): boolean {
  if (want.kind === "command") return want.commands.some(({ command }) => commandWords(command) !== command.trim())
  return want.kind === "model" || want.kind === "proposal" || want.kind === "variables"
}

const RUN_OUT_ASKS = { wait: "wait for the reset", ask: "ask you" } as const

function settingLine(setting: Setting): string {
  switch (setting.name) {
    case "hand-off-on-sleep":
      return localWords(`Wants to turn ${setting.value ? "on" : "off"} handing agents off when this Mac sleeps`)
    case "continue-after-restart":
      return `Wants to turn ${setting.value ? "on" : "off"} continuing turns a restart cut short`
    case "models":
      return `Wants to put ${setting.value[0]} first in your models`
    case "run-out":
      return `Wants Mako to ${RUN_OUT_ASKS[setting.value]} when a model runs out`
    case "harness-order":
      return `Wants to put ${setting.value[0]} first in your models`
    case "commit-model":
      return `Wants to draft commit messages with ${setting.value}`
    case "commit-attribution":
      return `Wants to turn ${setting.value ? "on" : "off"} crediting Mako in agents' commits and pull requests`
    case "keep-awake":
      return localWords(`Wants to turn ${setting.value ? "on" : "off"} keeping this Mac awake while agents work`)
    case "keep-awake-lid-closed":
      return localWords(`Wants to turn ${setting.value ? "on" : "off"} keeping this Mac awake with its lid closed`)
    case "theme":
      return `Wants to switch Mako to the ${setting.value === "system" ? "system's" : setting.value} look`
    case "free-space":
      return localWords("Wants to free up space on this Mac: what Mako can make again, which nothing uses")
    case "hot-days":
      return localWords(`Wants to keep the last ${setting.value} days of Threads whole on this Mac`)
  }
}
