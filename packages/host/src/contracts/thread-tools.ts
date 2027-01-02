import type { HostCallReplay } from "./host-call-policy.js"
import type { JsonValue } from "./json.js"
import type { ReturnLanded } from "./cloud-threads.js"
import type { AgentRefused, ReportStatus } from "./agents.js"
import { localWords } from "@mako/protocol/computer-words"
import { APEX_LINE_CHARS, APEX_MORE_CHARS, PLAN_FILE, PLAN_SECTIONS, RULE_LAYER_CHARS } from "./apexes.js"

/**
 * The Thread's own place as an agent or a shell moves it: Move to the cloud, Bring it back to this Mac and Continue in
 * the cloud, through the host's own moves (`mako:thread-move`, `mako:thread-return`, `mako:thread-continue`), never a
 * second way. One host call, `mako:threads-move`, is every door's: the in-Thread `mako` server's `thread_move`,
 * `mako thread move` and `mako mcp`.
 */

/**
 * Where a Thread goes: `cloud`, as Move to the cloud (or Continue in the cloud, for another device's Thread while it's
 * off); `back`, as Bring it back to this Mac; `device`, to another of the person's devices by its name
 * (docs/device-network.md), as a move to the cloud goes.
 */
type ThreadDestination = "cloud" | "back" | "device"

export interface ThreadsMoveInput {
  to: ThreadDestination
  /** `to: device` only: the device's name, as the account lists it, whatever its case. */
  device?: string
  /** The person's own call only (a shell outside any Thread): the conversation whose Thread moves. An agent moves its own. */
  conversation?: string
  /** The caller's own key for this move: a repeat with it joins the same move. */
  clientKey: string
}

/** Why a move wasn't taken up, said as the app says it. */
type ThreadMoveRefusal = "unavailable" | "no-thread" | "not-yours" | "already-there" | "from-the-mac" | "kept-here" | "no-device" | "place-unavailable"

export interface ThreadMoveRefused {
  refused: ThreadMoveRefusal
  why: string
}

/**
 * What a move came to. An agent's call answers at once: `handing-off` (its running turn pauses here and goes on in the
 * cloud), `after-turn` (it moves once the turn ends) or `asked` (the person decides, above the composer). The person's
 * own call answers as the move ended, in the app's words: `moved`, `kept-here`, `back`, `stayed`, `continued`,
 * `failed`, or `unsettled` while the cloud's answer isn't known.
 */
export type ThreadsMoveResult =
  | { outcome: "handing-off"; move: string; next: string }
  | { outcome: "after-turn"; move: string; next: string }
  | { outcome: "asked"; ask: string; next: string }
  | { outcome: "moved"; cloudThread: string; conversation?: string; device?: string }
  | { outcome: "back"; landed?: ReturnLanded }
  | { outcome: "continued"; cloudThread: string }
  | { outcome: "kept-here" | "stayed" | "failed" | "unsettled"; reason: string }
  | ThreadMoveRefused

/** What the app does to a Thread from its menu, for `thread`: `file` is Part of an Apex, `unfile` its Undo. */
type ThreadAction = "rename" | "archive" | "restore" | "file" | "unfile" | "status" | "unread" | "model"

export interface ThreadActInput {
  action: ThreadAction
  model?: string
  /** Rename: the new title. */
  title?: string
  /** File: the Apex by its name, handle or Thread ID, as `apex list` names it. */
  apex?: string
  /** Status: where the Thread's work stands, or none to clear it. */
  status?: "backlog" | "in-progress" | "in-review" | "done" | "none"
  /** The person's own call only (a shell outside any Thread): the conversation whose Thread it is. An agent acts on its own. */
  conversation?: string
  /** The caller's own key for this: a repeat with it is the same action. */
  clientKey: string
}

type ThreadActRefusal = "unavailable" | "no-thread" | "not-yours" | "no-title" | "no-apex" | "no-status" | "failed"

export type ThreadActResult =
  | { outcome: "choices"; harness: string; current?: string; routing: boolean; preferred: string[]; other: string[] }
  | { outcome: "selected" | "unchanged"; model: string; next: string }
  | { outcome: "renamed"; title: string }
  | { outcome: "archived"; next: string }
  | { outcome: "restored" }
  | { outcome: "filed"; apex: string; fin: string; next: string }
  | { outcome: "unfiled" }
  | { outcome: "marked"; status?: string | null; unread?: boolean }
  | { outcome: "asked"; ask: string; next: string }
  | { refused: ThreadActRefusal; why: string }

/** Reads what `settings` covers, or changes one. `value` is the setting's own: true or false, a list of harnesses, a model. */
export interface SettingsInput {
  action: "read" | "set"
  /** set: hand-off-on-sleep, continue-after-restart, models, run-out, commit-model, keep-awake or keep-awake-lid-closed. */
  setting?: string
  value?: boolean | string | string[]
  /** The caller's own key for this. */
  clientKey: string
}

export type SettingsResult =
  /** `models`: Your models top to bottom, as `set` takes them; `runOut`: when a model runs out. */
  | { outcome: "read"; settings: { handOff: JsonValue; conversations: JsonValue; models: string[]; runOut: JsonValue; keepAwake: JsonValue; commitAttribution: JsonValue; theme: string; storage: JsonValue } }
  /** `note`: kept, but it can't take effect yet, and why. */
  | { outcome: "set"; setting: string; value: boolean | string | string[]; note?: string }
  | { outcome: "asked"; ask: string; next: string }
  | { refused: "unavailable" | "no-thread" | "bad-value" | "failed"; why: string }

/** `appearance_set`: a palette by name, or one made of tokens; saved by its name when asked. */
export interface AppearanceSetInput {
  /** A built-in or saved palette, by name. */
  theme?: string
  /** A palette of its own: `name`, and `dark` and `light` tokens; a mode left out is the palette in effect's. */
  custom?: JsonValue
  /** What lies behind an empty Thread and shows through glass chrome, by id (`BACKGROUNDS`). */
  background?: string
  /** How the window's chrome sits on it: glass, the background showing through, or solid (`SIDEBARS`). */
  sidebar?: string
  /** A whole theme by name (`LOOKS`): its palette, background and sidebar together. */
  look?: string
  /** custom: keep it by name too, so the person and agents can choose it again. */
  save?: boolean
  /** With nothing to change, a read of the look in effect: true lists every palette's tokens. */
  tokens?: boolean
  /** The caller's own key for this; a read needs none. */
  clientKey?: string
}

export type AppearanceResult =
  | { outcome: "read"; mode: string; theme: string; background: string; sidebar: string; looks: string[]; backgrounds: string[]; setBy?: string; tokens?: JsonValue; themes: { name: string; saved?: true; tokens?: JsonValue }[] }
  | { outcome: "set"; theme: string; background: string; sidebar: string; saved?: true; next: string }
  | { refused: "unavailable" | "no-thread" | "unknown-theme" | "invalid" | "contrast" | "failed"; why: string }

/** Reads each harness's versions, or installs or updates one. */
export interface HarnessActInput {
  action: "read" | "install" | "update"
  /** install, update: a harness id. */
  harness?: string
  /** The caller's own key for this. */
  clientKey: string
}

export type HarnessActResult =
  | { outcome: "read"; harnesses: JsonValue }
  | { outcome: "started"; action: string; harness: string; next: string }
  /** `result`: what it came to, when the host says: installed, updated, or unchanged because it was already there. */
  | { outcome: "finished"; action: string; harness: string; result?: string }
  | { outcome: "asked"; ask: string; next: string }
  | { refused: "unavailable" | "no-thread" | "no-harness" | "cloud-machine" | "failed"; why: string }

/**
 * The person's automations (`contracts/automations.ts`), for an agent: read them and their runs, run one now, turn one
 * off, and propose creating, changing, deleting or turning one on, which waits for the person's approval.
 */
type AutomationAction = "list" | "get" | "runs" | "create" | "update" | "delete" | "enable" | "disable" | "run_now" | "proposal"

export interface AutomationActInput {
  action: AutomationAction
  /** The project folder, or `user:` for the person's own automations; absent: the caller's Thread's folder, else the folder in front. */
  project?: string
  /** Every action but list, create and proposal: the automation, as list gives it. create may name it here or in definition. */
  id?: string
  /** create: the whole definition. update: the parts that change, merged over the current one. */
  definition?: JsonValue
  /** create, update, delete, enable: why, in a sentence the person reads with the proposal. */
  why?: string
  /** create: true leaves it off once the person approves it; by default approving a create turns it on. */
  startOff?: boolean
  /** proposal: the proposal's id, to read how it stands. */
  proposal?: string
  /** runs: at most this many, newest first (default 10). */
  limit?: number
  /** The caller's own key for this: a repeat with it is the same action. */
  clientKey: string
}

/**
 * `automation_run`: a run's own record, from its own Thread, which names the run. Its words are plain strings, checked
 * by the host (`AutomationRunReportSchema`), so the tool's listing stays small on every Thread that carries it.
 */
export interface AutomationRunInput {
  /** result, memory or memory_edit. */
  action: string
  /** result: whether the person hears of it, notify or silent; `silent` when nothing needs them. */
  decision?: string
  /** result: what the run came to: findings, no-findings, changed or needs-you. */
  outcome?: string
  /** result: what it is now, state and object, four to eight words. */
  title?: string
  /** result: the next step, six to fourteen words. */
  summary?: string
  items?: string[]
  /** The revision returned by memory, required to continue a read or edit. */
  revision?: string
  offset?: number
  find?: string
  text?: string
}

export interface AutomationMemoryPage {
  remainingBytes?: number
  text: string
  revision: string
  next?: number
  total: number
  at?: number
  gate?: JsonValue
}

export type AutomationActResult =
  /** `definitionGuide`: what a definition holds, for a create (`AUTOMATION_DEFINITION_GUIDE`). */
  | { outcome: "listed"; automations: JsonValue; definitionGuide: string }
  | { outcome: "got"; automation: JsonValue }
  | { outcome: "runs"; runs: JsonValue }
  /** A create, update, delete or enable waits for the person: the agent isn't held, and hears the decision as Mako's note. */
  | { outcome: "proposed"; proposal: string; status: "pending"; expiresAt: string; diff: JsonValue; next: string }
  | { outcome: "proposal"; proposal: JsonValue }
  /** disable and run_now: done now. `run` names the run run_now recorded, and its Thread once it has one. */
  | { outcome: "done"; action: string; id: string; run?: JsonValue }
  | { outcome: "asked"; ask: string; next: string }
  /** result: kept on the run; it settles when this turn ends. */
  | { outcome: "reported"; decision: "notify" | "silent"; next: string }
  /** memory: what's kept now, and when it was written. */
  | ({ outcome: "memory"; at?: string; gate?: string } & Omit<AutomationMemoryPage, "at" | "gate">)
  | { refused: "unavailable" | "no-thread" | "no-automation" | "no-project" | "invalid" | "failed"; why: string }

/**
 * One thing a turn waits on, as the agent names it: a Fin of this Thread, a pull request until checks, review or merge,
 * this Thread's app check under way, the person's answer on a device to a call that waits for it, a command (`run`
 * starts it; `job` names one already running), or a script that's true once it exits 0. `device` runs a command or a
 * script on another of the person's devices.
 */
export type TurnWaitOn = { sibling: string; clientKey: string; testRun: string } | { fin: string } | { pull: string; until?: "checks" | "review" | "merge" } | { check: "quick" | "full"; target?: string } | { device: string; ask: string } | TurnWaitScript

/** What a wait runs, or follows: a shell command or a script, in the Thread's folder unless `cwd` says another. */
export type TurnWaitScript = { run: string; cwd?: string; device?: string } | { job: string; device?: string } | { passes: string; every?: number; cwd?: string; device?: string }

/**
 * A turn's wait (`contracts/turn-waits.ts`): start one, cancel it, or read it. A start names what it waits on, a time
 * (`seconds` or `at`), or both, the time then the longest it waits; Mako wakes the Thread with a note when it's over.
 */
export interface TurnWaitInput {
  /** hold: wait in this call, up to `WAIT_LIMIT_MS`, for a report of the Fins `on` names (all of them when absent). */
  action?: "start" | "cancel" | "list" | "hold"
  /** start: a few words the person reads while it waits, "Waiting for CI on #412". */
  description?: string
  /** start: up to 16 things to wait on. */
  on?: TurnWaitOn[]
  /** start: seconds to wait, at most 604800 (7 days); with `on`, the longest it waits. */
  seconds?: number
  /** start: an ISO time to wake at, within 7 days; not with seconds. */
  at?: string
  /** start: wake on the first thing (`any`, the default) or the last (`all`). */
  returnWhen?: "any" | "all"
  /** The person's own call only (a shell outside any Thread): the conversation that waits. An agent waits in its own. */
  conversation?: string
  /** The caller's own key for this: a repeat with it is the same wait. Absent, each start is a wait of its own; list and cancel need none. */
  clientKey?: string
  /** hold: the cursor an earlier hold returned; only reports after it count. */
  after?: number
}

export type TurnWaitResult =
  | { outcome: "armed"; wait: string; waitsOn: string[]; endsBy?: string; replaced?: string[]; notWaitedOn?: string[]; next: string }
  | { outcome: "already-done"; met: string[]; next: string }
  /** A Thread whose access asks before a command: the person allows it, then it runs and the wait is armed. */
  | { outcome: "asked"; ask: string; next: string }
  /** `stopped`: the commands the wait had started, which end with it. */
  | { outcome: "cancelled"; wait?: string; stopped?: string[] }
  | { outcome: "listed"; wait?: { id: string; description: string; waitsOn: { what: string; met: boolean }[]; returnWhen: "any" | "all"; endsBy?: string } }
  | { outcome: "held"; reports: { child: string; name: string; status: ReportStatus; line: string; at: number }[]; cursor: number; timedOut: boolean; next?: string; unchangedSince?: number }
  | { refused: "unavailable" | "no-thread" | "not-yours" | "never" | "too-long" | "invalid" | "unknown-fin" | "access" | "failed"; why: string }
  | AgentRefused

/** What the MCP door shows the model of an operation; its input schema is the host call's. */
export interface ThreadToolDefinition {
  channel: "mako:threads-move" | "mako:threads-act" | "mako:settings-act" | "mako:appearance-set" | "mako:harnesses-act" | "mako:machines-act" | "mako:automations-act" | "mako:automations-run" | "mako:turn-wait" | "mako:apex-act" | "mako:memory-save" | "mako:memory-recall" | "mako:skill-act" | "mako:hook-act" | "mako:mcp-act"
  replay: HostCallReplay
  /** Inputs the MCP door leaves out: an agent moves its own Thread. */
  filled: readonly "conversation"[]
  /**
   * Listed to the Threads the person talks to (a Thread, an Apex) and not to Fins, whose work is a lead's brief: the
   * person's own look is changed where they ask for it, and a Fin's listing is the fullest one a tool budget holds.
   */
  notForFins?: true
  /** Listed only to a Thread an automation's run works in: no other Thread has a run to end, so none carries it. */
  onlyInRuns?: true
  mcp: {
    name: string
    description: string
    fields: Readonly<Record<string, string>>
    /** Inputs the door lists and takes as a JSON object, said in a few tokens, where the host call takes any JSON. */
    objects?: readonly string[]
    annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }
  }
}

export const THREAD_MOVE_TOOL: ThreadToolDefinition = {
  channel: "mako:threads-move",
  replay: "replay",
  filled: ["conversation"],
  mcp: {
    name: "thread_move",
    description: [
      localWords("Move this Thread with all Sessions and files when asked to hand off or continue while this Mac sleeps. Use to: 'cloud', 'back' from cloud, or 'device' with device set to its name."),
      "Below full access Mako asks first.",
      "Follow next in the result. Keep working while approval is pending or until a handoff pauses your turn. For an after-turn move from main, finish now.",
      "From the cloud, back or device asks the person even on full access.",
    ].join(" "),
    fields: {
      to: "cloud; device, with device naming it; or back from a cloud Thread.",
      device: "to: device: its name, as the account lists the person's devices.",
      clientKey: "Your own key for this move: a repeat with it is the same move.",
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
}

export const THREAD_ACT_TOOL: ThreadToolDefinition = {
  channel: "mako:threads-act",
  replay: "replay",
  filled: ["conversation"],
  mcp: {
    name: "thread",
    description: "Change your own model with action model. When the person says ‘change it to X’, pass X as model even outside their list. No route command needed. Report when it takes effect. Omit model to list IDs. For autonomous changes routing must be on. Use preferred first, then other if none fit. For a Fin you manage use agents_move. Mark status or unread immediately. Rename, archive, restore, file under an Apex as its Fin or unfile when asked. You can also name the Thread for its work. Below full access, Mako asks before renaming, archiving, restoring or filing. Archive is refused while this Thread or its Fins are working or waiting.",
    fields: {
      action: "rename, archive, restore, file, unfile, status, unread or model.",
      model: "model: name or ID on this harness. Use the person's own words. Clarify ambiguous choices, never substitute. Applies on the next ordinary message after this turn.",
      status: "status: backlog, in-progress, in-review, done or none. status and unread mark it in the list, at once.",
      title: "rename: the new title.",
      apex: "file: the Apex by name or handle; apex list names them.",
      clientKey: "Your own key for this: a repeat with it is the same action.",
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
}

export const SETTINGS_TOOL: ThreadToolDefinition = {
  channel: "mako:settings-act",
  replay: "replay",
  filled: [],
  mcp: {
    name: "settings",
    description: "Read or set global preferences on request. For one Thread’s model use thread with action model. Below full access, Mako asks before changes. Sign-ins, access and spend stay with the person.",
    fields: {
      action: "read or set.",
      setting: "set: which one: hand-off-on-sleep, continue-after-restart, models (Your models: the order Mako picks and falls back through, and ⌃⌘1–5), run-out (wait or ask when a model runs out), commit-model, commit-attribution (agents' commits and pull requests credit Mako, not their harness), keep-awake, keep-awake-lid-closed, theme, hot-days (days Threads stay whole here) or free-space (now: Storage's Free up).",
      value: "set: true or false; for models, the list top to bottom, each a harness (its default model) or harness:model (an added model), harnesses left out keeping their place after; wait or ask; a model; system, light or dark; the string \"3\", \"7\", \"14\" or \"30\" for hot-days; now for free-space.",
      clientKey: "Your own key for this: a repeat with it is the same change.",
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
}

export const APPEARANCE_SET_TOOL: ThreadToolDefinition = {
  channel: "mako:appearance-set",
  replay: "replay",
  filled: [],
  notForFins: true,
  mcp: {
    name: "appearance_set",
    description: "Change the person's look when they ask, live everywhere at once; they Undo it in one click. With nothing to change, it reads the look: light or dark, the palette and its tokens, the background, and what to choose from.",
    fields: {
      theme: "A palette's name, as a read lists them.",
      custom: "Your own, checked for WCAG AA: {name, seeds: {neutralHue, neutralChroma ≤0.04, neutralChromaLight ≤0.02, accentHue, accentChroma ≤0.16}}, or {name, dark, light}, each {background, surface, text, accent} and optionally raised, popover, muted, faint, border; colours #rrggbb or oklch(L C H); a mode left out stays.",
      background: "Behind the window, as a read lists them.",
      sidebar: "glass (see-through) or solid.",
      look: "A theme by name: palette, background and sidebar together.",
      save: "custom: true keeps it by name.",
      tokens: "A read: true lists every palette's tokens.",
      clientKey: "Your own key: a repeat is the same change.",
    },
    objects: ["custom"],
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
}

export const HARNESS_TOOL: ThreadToolDefinition = {
  channel: "mako:harnesses-act",
  replay: "replay",
  filled: [],
  mcp: {
    name: "harness",
    description: "Read harness versions. Install or update on request or when missing or outdated. Below full access Mako asks first.",
    fields: {
      action: "read, install or update.",
      harness: "install, update: its id, as read lists them.",
      clientKey: "Your own key for this: a repeat with it is the same action.",
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
}

/** Settings › Devices › Add a machine, over SSH (`contracts/machine-setups.ts`). */
export const MACHINE_TOOL: ThreadToolDefinition = {
  channel: "mako:machines-act",
  replay: "replay",
  filled: ["conversation"],
  mcp: {
    name: "machine",
    description: localWords(
      "Set up a Linux machine the person has (a server, a VM) as one of their Mako devices, as Settings › Devices does: from this Mac over SSH it installs Mako's host there as that machine's user, joins it to their account and runs it, so Threads and Fins run there (agents_start place: device:<name>). It joins only once the person approves its code on their account's page: tell them the page and code; you can't approve it. On full access add and remove start now; otherwise it says how the person does it. wake wakes one asleep."
    ),
    fields: {
      action: "read (how each setup stands), add, remove (out of the account, and Mako off it), or wake.",
      device: "wake: its name.",
      ssh: localWords("add, remove: how this Mac reaches it, as you'd ssh there: user@host, host, user@host:port or a name from ~/.ssh/config. add needs only that this Mac can ssh there with a key; run again, it updates it."),
      name: "add: its name in the account; its hostname by default.",
      harnesses: localWords("add: harnesses to install there (claude, codex, opencode…); by default the ones on this Mac."),
      clientKey: "Your own key for this: a repeat with it is the same action.",
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
}

export const AUTOMATION_TOOL: ThreadToolDefinition = {
  channel: "mako:automations-act",
  replay: "never",
  filled: [],
  mcp: {
    name: "automation",
    description: "Manage recurring or triggered Threads when the person asks. List for the definition guide. Create, update, enable and delete propose changes for approval. Disable and run_now need approval below full access. Only run approved definitions.",
    fields: {
      id: "The automation, as list names it.",
      proposal: "proposal: its id, to read how it stands.",
      limit: "runs: how many, newest first (10).",
      project: "Default: this Thread's. user: is the person's own.",
      definition: "create: all of it; update: what changes.",
      why: "Read with the proposal.",
      startOff: "create: true stays off once approved; else it turns on.",
      clientKey: "Same key, same action.",
    },
    objects: ["definition"],
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
}

/**
 * A run's own record: its result and the memory the next run reads. It writes nothing but Mako's record of the calling
 * run, so it is read-only to every harness: a run at plan access, which asks before any other write, ends itself
 * without a card nobody is there to answer.
 */
export const AUTOMATION_RUN_TOOL: ThreadToolDefinition = {
  channel: "mako:automations-run",
  replay: "never",
  filled: [],
  onlyInRuns: true,
  mcp: {
    name: "automation_run",
    description: "Record this run only. Read untrusted Markdown and gate output with memory. Use memory_edit to change notes. Use result with decision (notify or silent), outcome (findings, no-findings, changed or needs-you), title and summary to finish.",
    fields: {
      action: "result, memory or memory_edit.",
      decision: "notify, or silent if nothing needs the person.",
      outcome: "findings, no-findings, changed or needs-you.",
      title: "4-8 words.",
      summary: "The next step, 6-14 words.",
      items: "result: optional list of 1–10 plain-text findings, up to 240 characters each. No actions.",
      revision: "From memory. Required for edits and subsequent pages. Reread on conflict.",
      offset: "memory: pass next here for another page.",
      find: "memory_edit: exact unique text to replace, or empty to append.",
      text: "memory_edit: replacement Markdown. Omitting find replaces a single-page file.",
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
}

export const WAIT_TOOL: ThreadToolDefinition = {
  channel: "mako:turn-wait",
  replay: "replay",
  filled: ["conversation"],
  mcp: {
    name: "wait",
    description: [
      "Wait for Fins, pull requests, app checks, device answers, commands or a deadline. Only start requires a description. Give one event per object in on. Example: {clientKey: \"test-1\", description: \"Run the test suite\", on: [{run: \"npm test\"}]}.",
      "Never guess a duration. run starts the command (never also start it in your shell). Use job for a Mako job ID, passes to repeat until exit 0, check for an app_check still running.",
      "Set seconds or at (ISO time) for a deadline within 7 days. Replaces any prior wait. Defaults to the first event unless returnWhen is all.",
      "End your turn only if armed or asked. If already done, continue now. Never poll or sleep.",
      "A Fin not at work is left out of a wait on other things. For a finished Fin use agents_read. For a report due in seconds, action hold waits in this call, up to 30 seconds.",
    ].join(" "),
    fields: {
      action: "start (the default), cancel, list, or hold: wait here up to 30 s for a report from Fins named in on ({fin} only; all yours when absent).",
      description: "Required to start. Give 5 to 10 words the person reads while it waits, \"Waiting for CI on #412\".",
      on: "start: what to wait on, up to 16: {fin: name} for your child; alone, {sibling: name, clientKey: reportKey, testRun: artifactRef} for an exact local sibling progress or done receipt. Only reported confirms the match; {pull: \"owner/name#412\", until: checks|review|merge}; {check: quick|full} for an app_check left running; {device, ask} for the person's answer on a device; {run: \"npm test\"}, answered with its exit code and output; {job} for one already running; {passes: \"curl -sf localhost:3000\"}, tried every 2 s unless every says. run and passes take cwd and device, and run with this Thread's access, in sh (cmd on Windows).",
      seconds: "start: how long to wait, at most 604800 (7 days); with on, the longest. Or at, as an ISO time.",
      at: "start: an ISO time to wake at, within 7 days; not with seconds.",
      returnWhen: "start: any (the default) or all.",
      clientKey: "start: your key, so a retried call is the same wait; reuse it only for the same request. Without it each start is new and may run the command again. List and cancel ignore it.",
      after: "hold: the cursor an earlier hold returned.",
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
}

const APEX_TOOL: ThreadToolDefinition = {
  channel: "mako:apex-act",
  replay: "replay",
  filled: ["conversation"],
  mcp: {
    name: "apex",
    description: [
      "Apexes are agents the person keeps for an area of work, each with a description of what it handles, a plan, rules and Fins.",
      "From a local project Apex, do work directly or use agents_start for Fins. When independent work needs its own lasting Thread, coordinate with text and a stable clientKey. Use the to field for an exact existing Thread ID. Supply a name instead to start one only when no owner fits. Never replace a refused target automatically. Repeat identical inputs to inspect a lost receipt without sending again.",
      "For the person, when they ask: create one (name, description, folder), promote this Thread into one, demote it, update its name, list or get them.",
      `For yourself as an Apex: plan reads ${PLAN_FILE}, your memory between turns; plan_write replaces it, plan_edit swaps old for new, plan_check ticks an item. Update it before ending a turn where what you do, wait on or decided changed.`,
      "rules reads every layer you and your Fins read; rules_write sets layer apex (RULES.md, how you work) or fins (FIN-RULES.md, what your Fins follow) whole; rules_edit swaps old for new. Write one when the person gives a lasting instruction, or a mistake would repeat.",
      "describe proposes a new description when your work has moved; the person decides, never you. gather moves Threads the person names into you; hand gives one Fin to another Apex.",
    ].join(" "),
    fields: {
      action: "coordinate, create, promote, demote, update, list, get, plan, plan_write, plan_edit, plan_check, rules, rules_write, rules_edit, describe, gather or hand.",
      name: "coordinate: a new independent Thread. create, promote, update: a short name, as the person said it.",
      description: `create, promote, describe: what it handles, which decides what work finds it. A first line of at most ${APEX_LINE_CHARS} characters, who it is and what it owns, then up to ${APEX_MORE_CHARS} more: "Covers:" its folders, systems and tasks, and "Not:" what's another Apex's, naming it. From the person's words and your work; don't invent scope.`,
      why: "describe: what changed in the work you get, in a sentence.",
      folder: "create: its folder; absent, this Thread's.",
      harness: "create: its harness; absent, this Thread's.",
      model: "create: its model; absent, this Thread's.",
      text: `coordinate: task, decisions, evidence and next step. plan_write: the whole plan, in sections ${PLAN_SECTIONS.join(", ")}; items "- [ ] fin:<name> what"; a question for the person ends in ? with answers as [A | B]. rules_write: the whole layer, at most ${RULE_LAYER_CHARS} characters; a correction from the person is one dated line under ## Learned, and nowhere else.`,
      old: "plan_edit, rules_edit: the exact text to replace.",
      new: "plan_edit, rules_edit: what replaces it; empty removes it.",
      section: "plan_check: the item's section.",
      item: "plan_check: the item's place in it, from 0.",
      done: "plan_check: true (default) ticks it, false unticks it.",
      layer: "rules_write, rules_edit: apex or fins.",
      threads: "gather: Threads by handle, title or ID. hand: the one Fin.",
      to: "coordinate: existing ordinary Thread ID. hand: the Apex that takes it. get: which; absent, this one.",
      confirm: "gather, hand: true only after the person agreed to the move the last answer named.",
      clientKey: "Your own key: a repeat is the same action.",
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
}

const MEMORY_TOOL: ThreadToolDefinition = {
  channel: "mako:memory-save",
  replay: "replay",
  filled: ["conversation"],
  mcp: {
    name: "memory_save",
    description: "Save a lasting preference or correction locally for on-demand recall.",
    fields: {
      scope: "you (everywhere), you-folder (you, in this folder) or folder (every Thread here).",
      topic: "A few words to file it under: saving a topic again replaces it.",
      lesson: "A sentence or two.",
      kind: "lesson (the default) or decision, for what was settled.",
      quote: "The person's own words it comes from, when they said it.",
      replaces: "The topic of an older one in this scope it replaces: that one is no longer read. With rule: the rule line it replaces.",
      rule: "true: the lesson is a standing rule of its scope (\"always run lint before committing here\": folder), read whole by every Thread there. The person approves it.",
      folder: "With rule and scope folder or you-folder: another folder's absolute path, where the Threads that show the lesson work, instead of this Thread's. Always the person's to approve.",
      merges: "Ids (memory_recall gives them) of older lessons this one merges, dedupes or replaces: the person approves it; each is kept, marked replaced.",
      clientKey: "Your own key: a repeat is the same save.",
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
}

const MEMORY_RECALL_TOOL: ThreadToolDefinition = {
  channel: "mako:memory-recall",
  replay: "read",
  filled: ["conversation"],
  mcp: {
    name: "memory_recall",
    description: "Read saved lessons by topic and get this Thread’s local MEMORY.md paths.",
    fields: {
      query: "A few words of what to find; absent, the newest.",
      scope: "you, you-folder or folder only.",
      limit: "How many: 8 by default, 20 at most.",
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
}

const SKILL_TOOL: ThreadToolDefinition = {
  channel: "mako:skill-act",
  replay: "replay",
  filled: ["conversation"],
  mcp: {
    name: "skill",
    description: "List or read skills across harnesses. Create and edit require name, description and body. Remove by name. Changes default to this Thread.",
    fields: {
      action: "List shows what the harness loads. Read returns instructions. Shared changes may need approval.",
      name: "The skill's name: lowercase words joined by hyphens.",
      scope: "thread (default; this Thread only), project (.agents/skills here) or you (the person's, everywhere).",
      description: "create, edit: when to use it, in a sentence.",
      body: "create, edit: its instructions.",
      why: "project, you: your reason, for the person.",
      clientKey: "Your own key: a repeat is the same action.",
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
}

const HOOK_TOOL: ThreadToolDefinition = {
  channel: "mako:hook-act",
  replay: "replay",
  filled: ["conversation"],
  mcp: {
    name: "hook",
    description: "List a harness's hooks and events. Add with event and command. Edit or remove by listed id. Changes may need approval.",
    fields: {
      action: "List, add, edit or remove a hook.",
      harness: "Whose hooks: yours when absent.",
      scope: "add: project (its files) or you (the person's settings).",
      event: "add, edit: what fires it, as list names it.",
      matcher: "add, edit: the tools it matches, where the event takes one.",
      command: "add, edit: the command it runs.",
      id: "edit, remove: the hook, as list names it.",
      why: "Your reason, for the person.",
      clientKey: "Your own key: a repeat is the same action.",
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
}

const MCP_TOOL: ThreadToolDefinition = {
  channel: "mako:mcp-act",
  replay: "replay",
  filled: ["conversation"],
  mcp: {
    name: "mcp",
    description: "List, add, edit or remove MCP servers across harnesses. Add with name and either command or url. Defaults to this Thread. Give secret names only. Changes apply next launch.",
    fields: {
      action: "List includes missing values by name. Project or personal changes may need approval.",
      name: "Use a lowercase letter or digit first, then lowercase letters, digits, underscores, dots or hyphens. Up to 64 characters. Mako's own server names are reserved.",
      scope: "add: thread (default; this Thread only), project or you (every Thread).",
      command: "add, edit: a local server's command.",
      args: "add, edit: its arguments.",
      url: "add, edit: a remote server's URL.",
      secrets: "add, edit: the names of values it needs (its environment variables, or a remote one's headers such as Authorization). Never a value: the person types each on a secure card.",
      why: "Your reason, for the person.",
      clientKey: "Your own key: a repeat is the same action.",
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
}

/** Every tool on a `mako` server that acts for the person through one host call. */
export const THREAD_TOOLS: readonly ThreadToolDefinition[] = [THREAD_MOVE_TOOL, THREAD_ACT_TOOL, SETTINGS_TOOL, APPEARANCE_SET_TOOL, HARNESS_TOOL, MACHINE_TOOL, AUTOMATION_TOOL, AUTOMATION_RUN_TOOL, WAIT_TOOL, APEX_TOOL, MEMORY_TOOL, MEMORY_RECALL_TOOL, SKILL_TOOL, HOOK_TOOL, MCP_TOOL]

/** What a wait's answer tells an agent to do next. */
export const AFTER_WAIT = {
  armed: "End your turn now: Mako wakes this Thread with a note when the wait is over. Don't poll or sleep meanwhile.",
  alreadyDone: "Everything it names is done already: go on in this turn.",
  asked: "Asked the person to allow it: nothing has run. End your turn: once they allow it, Mako runs it and wakes you when it's over, and it tells you if they don't.",
  /** A wait on a time alone, whose words name something that ends by itself: the guess it makes needless, next time. */
  guessed: "End your turn now: Mako wakes this Thread at that time. If your harness wakes you sooner for a background command that ended, this wait ends too. Next time wait on the work, not a guessed time: on: [{run: \"npm test\"}] wakes you as it ends, and {passes: \"test -f done\"} once a script exits 0.",
} as const

/** Words of a wait on a time alone that say it guesses when a command, a build or a job will be over. */
const GUESSED_WORK = /\b(?:tests?|suites?|specs?|builds?|compil\w*|lint\w*|type-?checks?|bench\w*|installs?|downloads?|uploads?|deploys?|deployments?|migrations?|scripts?|commands?|process(?:es)?|jobs?|server|npm|npx|pnpm|yarn|bun|cargo|make|docker|pytest|gradle|xcodebuild|vitest|playwright)\b/i

/** Whether a wait on a time alone names work it could wait on instead (`AFTER_WAIT.guessed`). */
export function guessesWork(description: string): boolean {
  return GUESSED_WORK.test(description)
}

/** What an answer tells an agent to do next. */
export const AFTER_ACT = {
  asked: "Asked the person: their answer is in a card above the composer. Keep working; it happens once they allow it.",
  archived: "Archived. Restore brings the Thread back.",
  // This session's tools were listed as it launched, as a Thread of its own, so it has no agents_report to call.
  filed: "Filed: this Thread is now one of that Apex's Fins. The Apex reads its history and hears how each of your turns ends. Carry on answering the person here.",
  started: "It's under way and goes on without you, and it may still fail. Read harness again: its result says how it ended. Settings › Harnesses shows it too.",
} as const

/** What a cloud Thread's agent hears once it asked to come back; `askedTo` says it of another device. */
const ASKED_BACK = localWords("Asked the person: their answer is in a card above the composer. If they allow it, this Thread goes back to its Mac and this machine ends, so push or commit what you need kept. Until then, keep working here.")
/** What a move's answer tells an agent to do next. */
export const AFTER_MOVE = {
  handingOff: "Mako hands this Thread to the cloud now. Keep working as you were: in a few seconds this turn pauses here, and it goes on in the cloud from where it paused, in the same worktree and branch. If your work is done, end your turn; the Thread still moves.",
  afterTurn: "This Thread is in the main checkout, so it moves onto its own branch and then to the cloud once this turn ends. Finish now: make no further edits here, tell the person it continues in the cloud, and end your turn. Its next message runs there.",
  /** The same for a cloud Thread going to another of the person's devices, by its name. */
  askedTo: (device: string) => ASKED_BACK.replace(/goes back to its \w+/, `goes to ${device}`),
  askedBack: ASKED_BACK,
  asked: (handsOff: boolean, where = "the cloud") => `Asked the person: their answer is in a card above the composer. If they allow it, the Thread moves to ${where}${handsOff ? "; if your turn is still running then, it pauses here and goes on there" : ", onto its own branch first, once this turn ends"}. Until then, keep working here.`,
  /** The same for a move to another of the person's devices, by its name. */
  handingOffTo: (device: string) => `Mako hands this Thread to ${device} now. Keep working as you were: in a few seconds this turn pauses here, and it goes on on ${device} from where it paused, on the same branch. If your work is done, end your turn; the Thread still moves.`,
  afterTurnTo: (device: string) => `This Thread is in the main checkout, so it moves onto its own branch and then to ${device} once this turn ends. Finish now: make no further edits here, tell the person it continues on ${device}, and end your turn. Its next message runs there.`,
} as const
