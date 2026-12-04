import { z } from "zod"
import { localWords } from "@mako/protocol/computer-words"
import { RunOutSchema } from "./fin-tuning.js"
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
  /** Under it, when a model runs out: continue with the next, wait for the reset, or ask (`RunOut`). */
  z.object({ name: z.literal("run-out"), value: RunOutSchema }),
  /** The harnesses alone, first to last: what `models` was before it, still taken from an agent that says it. */
  z.object({ name: z.literal("harness-order"), value: z.array(z.string().min(1).max(40)).min(1).max(16) }),
  z.object({ name: z.literal("commit-model"), value: z.string().min(1).max(400) }),
  /** Settings › Git: agents' commits and pull requests credit Mako. */
  z.object({ name: z.literal("commit-attribution"), value: z.boolean() }),
  /** Settings › Conversation: keep this Mac awake while agents work, and with its lid closed on power. */
  z.object({ name: z.literal("keep-awake"), value: z.boolean() }),
  z.object({ name: z.literal("keep-awake-lid-closed"), value: z.boolean() }),
  /** The look on every surface (`theme`, a preference that follows the account). */
  z.object({ name: z.literal("theme"), value: z.enum(["system", "light", "dark"]) }),
  /** Settings › Storage's Free up: removes what Mako may remove by itself now (`ReclaimClass` `now`), nothing needing the person's OK. */
  z.object({ name: z.literal("free-space"), value: z.literal("now") }),
  /** Settings › Storage's days: Threads worked in within them stay whole here; a finished one quiet longer gives back its worktree. */
  z.object({ name: z.literal("hot-days"), value: z.enum(HOT_DAYS) }),
]))

/** The choices of hot days Settings › Storage offers, as the tool takes them. */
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
 * the person's alone, whatever the agent's access. The card takes each value and writes it as Settings does
 * (`mako:project-variables-write`), where it's hidden from then on; the ask's answer never carries one, and the agent
 * hears only the names. `cwd`: the folder it applies in; `thread`: the Thread a `thread` variable is for.
 */
export const VariablesWantSchema = z.object({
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
})
export type VariablesWant = z.infer<typeof VariablesWantSchema>

/** What a card needs to take the values a `variables` ask names, wherever it's drawn: a Fin's ask carries it to its Apex's surfaces. */
export const VariablesProvideSchema = VariablesWantSchema.pick({ names: true, scope: true, cwd: true, thread: true, server: true })
export type VariablesProvide = z.infer<typeof VariablesProvideSchema>

/**
 * What an agent below full access asks the person to let it do through Mako's tools, kept in its conversation's control
 * (`ConversationControl.asks`), so a restart keeps it and the desk, the web app and the phone read one fact. The person
 * answers on any of them (`mako:agent-ask-answer`, on the conversation's owner).
 */
export const AgentAskWantSchema = z.lazy(() => z.union([LegacyProposalSchema, z.discriminatedUnion("kind", [
  /** Move to the cloud. `handsOff`: its Thread works in its own worktree; otherwise it goes onto its own branch first, once its turns end. */
  z.object({ kind: z.literal("move"), move: z.string(), handsOff: z.boolean() }),
  /** Bring it back to this Mac, from inside a cloud Thread: its machine can't reach its Mac, so the person's allow presses it. */
  z.object({ kind: z.literal("back") }),
  /** Rename, Archive and Restore on the Thread's menu. `op`: the operation the answer runs under. */
  z.object({ kind: z.literal("rename"), op: z.string(), title: z.string() }),
  z.object({ kind: z.literal("archive"), op: z.string() }),
  z.object({ kind: z.literal("restore"), op: z.string() }),
  /** Part of an Apex on the Thread's menu, and its Undo. `apex`: the Apex's Thread; `name`: as the card says it. */
  z.object({ kind: z.literal("file"), op: z.string(), apex: z.string(), name: z.string() }),
  z.object({ kind: z.literal("unfile"), op: z.string() }),
  /** A change in Settings. */
  z.object({ kind: z.literal("setting"), setting: SettingSchema }),
  /** Install or Update in Settings › Harnesses: software on the person's machine. */
  z.object({ kind: z.literal("harness"), action: z.enum(["install", "update"]), harness: z.string() }),
  /** Run now, or the switch, on an automation. */
  z.object({ kind: z.literal("automation"), action: z.enum(["run", "on", "off"]), id: z.string(), cwd: z.string().min(1).optional() }),
  /**
   * An agent's config proposal (`contracts/config-proposals.ts`): what it changes (`of`, `target`), the person's alone to
   * answer, never an Apex's, and it doesn't hold the agent. `name` is the target's, as the card says it; `cwd` the
   * project it applies in.
   */
  z.object({ kind: z.literal("proposal"), proposal: z.string(), of: ProposalKindSchema, change: ProposalChangeSchema, target: z.string(), name: z.string().max(120).optional(), cwd: z.string().min(1).optional() }),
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

/** What a row says while the ask waits, in a line. */
export function agentAskLine(want: AgentAskWant): string {
  switch (want.kind) {
    case "move":
      return "Wants to move this Thread to the cloud"
    case "back":
      return localWords("Wants to bring this Thread back to your Mac")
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
    case "variables":
      return want.server ? `Wants ${namesWords(want.names)} for the MCP server ${want.server}` : `Wants ${namesWords(want.names)} for this ${want.scope === "thread" ? "Thread" : "project"}`
  }
}

const PROPOSAL_VERBS = { create: "Wants to add", update: "Wants to change", delete: "Wants to delete", enable: "Wants to turn on" } as const
const PROPOSAL_NOUNS = { automation: "automation", skill: "skill", mcp: "MCP server", rule: "rules", hook: "hook" } as const satisfies Record<ProposalKind, string>

/** Names in a line: "STRIPE_KEY", "STRIPE_KEY and DATABASE_URL", "A, B and C". */
export function namesWords(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
}

/** Whether only the person may answer an ask: an Apex on full access answers its Fins' other asks. */
export function personOnlyAsk(want: AgentAskWant): boolean {
  return want.kind === "proposal" || want.kind === "variables"
}

const RUN_OUT_ASKS = { continue: "continue with the next", wait: "wait for the reset", ask: "ask you" } as const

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

/** How every surface says an ask: `name` is the harness's, as the person reads it. */
export interface AgentAskWords {
  title: string
  description: string
  detail: string
  allow: string
  keep: string
}

export function agentAskWords(want: AgentAskWant, name: string): AgentAskWords {
  const title = `${name} ${agentAskLine(want).replace(/^W/, "w")}`
  switch (want.kind) {
    case "move":
      return {
        title,
        description: want.handsOff ? "with its worktree, branch and sessions" : "onto its own branch first, then the cloud",
        detail: want.handsOff
          ? "Its worktree, branch and every session go to a cloud machine. A turn still running pauses here and goes on there."
          : "Only its own changes leave the project folder for a new branch, once this turn ends; then it moves to a cloud machine.",
        allow: "Move to the cloud",
        keep: "Keep here",
      }
    case "back":
      return { title, description: "with its worktree, branch and sessions", detail: localWords("Its work comes back to the Mac it came from, and the cloud machine ends."), allow: "Bring it back", keep: "Keep in the cloud" }
    case "rename":
      return { title, description: "its title in the list", detail: "The title it shows everywhere; the agent's work goes on as it is.", allow: "Rename", keep: "Keep this title" }
    case "archive":
      return { title, description: "out of the list", detail: "It leaves the list, and a turn still running stops. Restore brings it back.", allow: "Archive", keep: "Keep it" }
    case "setting":
      return { title, description: "in Settings", detail: localWords("It changes this setting for every Thread on this Mac. You can change it back in Settings."), allow: "Change it", keep: "Leave it" }
    case "automation":
      return {
        title,
        description: "in Automations",
        detail: want.action === "run" ? "It starts the automation's agent now, as Run now does." : "It changes whether this automation runs by itself.",
        allow: want.action === "run" ? "Run now" : want.action === "on" ? "Turn on" : "Turn off",
        keep: "Not now",
      }
    case "proposal":
      if (want.of === "skill")
        return {
          title,
          description: want.cwd ? "in this project's .agents/skills" : "in your skills, on every device",
          detail: want.change === "delete"
            ? "It removes this skill; Mako keeps a copy in its backups. Its card shows what it was."
            : want.cwd
              ? "Every agent in this project can use it once it's in the project's files. Its card shows what changes."
              : "Every agent you start, here and on your other devices, can use it. Its card shows what changes.",
          allow: want.change === "delete" ? "Remove" : "Approve",
          keep: "Decline",
        }
      if (want.of === "mcp")
        return {
          title,
          description: want.cwd ? "for this project's Threads, on Mako's list" : "for every Thread, on Mako's list",
          detail: want.change === "delete"
            ? "No agent gets this server once it's off Mako's list. Its card shows what it was."
            : "Every harness Mako starts there gets it, through Mako. Values it needs are asked for on their own card. Its card shows what changes.",
          allow: want.change === "delete" ? "Remove" : "Approve",
          keep: "Decline",
        }
      if (want.of === "rule")
        return {
          title,
          description: want.cwd ? "in this folder's rules" : "in your rules",
          detail: "Agents read these rules at their next turn. Its card shows what changes.",
          allow: "Approve",
          keep: "Decline",
        }
      if (want.of === "hook")
        return {
          title,
          description: want.cwd ? "in this project's files" : "in your harness's settings",
          detail: want.change === "delete"
            ? "It removes this hook; Mako keeps the file as it was in its backups. Its card shows the change."
            : "The harness runs it on its own from its next session. Its card shows the change to its file.",
          allow: want.change === "delete" ? "Remove" : "Approve",
          keep: "Decline",
        }
      return {
        title,
        description: "in Automations",
        detail: want.change === "delete"
          ? "It removes this automation from the project's .mako/automations.json. Automations shows what it was."
          : want.change === "enable"
            ? "It lets this automation start Threads on its own, as its triggers say. Automations shows what it runs."
            : "It writes this automation to the project's .mako/automations.json; it stays off until you turn it on. Automations shows what changes.",
        allow: want.change === "delete" ? "Delete" : want.change === "enable" ? "Turn on" : "Approve",
        keep: "Decline",
      }
    case "harness":
      return {
        title,
        description: localWords("on this Mac"),
        detail: want.action === "install" ? localWords("It installs this harness on this Mac, as Settings does.") : localWords("It updates this harness on this Mac, as Settings does. Sessions running on it keep their version until they restart."),
        allow: want.action === "install" ? "Install" : "Update",
        keep: "Not now",
      }
    case "restore":
      return { title, description: "back in the list", detail: "It comes back to the list as it was.", allow: "Restore", keep: "Leave it archived" }
    case "file":
      return { title, description: "as one of its Fins", detail: `It becomes one of ${want.name}'s Fins, history and all, and works under its rules. Undo takes it back out.`, allow: "File it", keep: "Keep it on its own" }
    case "unfile":
      return { title, description: "a Thread of its own again", detail: "It leaves the Thread it was filed under and keeps its history and reports.", allow: "Take it out", keep: "Keep it filed" }
    case "variables":
      return {
        title,
        description: want.why,
        // Where the values go is said beside the fields (`variablesDetail`), which load where they're drawn.
        detail: "",
        allow: "Provide",
        keep: "Not now",
      }
  }
}
