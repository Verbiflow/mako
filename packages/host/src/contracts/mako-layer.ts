import { MAKO_COMPUTER_SERVER, MAKO_THREAD_SERVER } from "./mcp-reach.js"
import type { InstructionReach, ProjectInstructionsCapability } from "./instruction-reach.js"
import type { RoutedThread } from "./native-routing.js"

/**
 * The Mako layer: everything Mako adds to an agent, for one launch, written
 * once and harness-blind. The host computes it from the Thread
 * (`layerOf`), never from a harness; each harness's adapter maps it onto
 * that harness's own launch options and declares, capability by capability,
 * how it does so (`LayerCapabilities`). A new harness gets the whole layer
 * by writing one adapter, and the conformance suite grades every adapter on
 * the same cases. Model connections are the driver's own declaration
 * (`ProviderLiveDriver.modelRoutes`, `contracts/model-routes.ts`).
 *
 * What every agent gets, on a Mac and on a cloud machine alike (both run
 * this host's drivers):
 * - Mako's MCP servers, `mako` and `mako-computer` (`MakoLayer.servers`),
 *   beside the person's own;
 * - Mako's instructions (`MakoLayer.instructions`), in the harness's own slot
 *   or Mako's note, with what its reach leaves Mako to say (`carriedBlocks`);
 * - the project's instruction files the harness doesn't load itself
 *   (`instruction-reach.ts`), by its own switch or in Mako's words;
 * - the Thread's environment, its `MAKO_*` values and the attribution hooks
 *   Git reads from `GIT_CONFIG_*` (`applyLayerEnvironment`), on the harness's
 *   process, so every command it runs has them, over the person's login
 *   shell's `PATH` (`base/login-path.ts`), which every launch starts from;
 * - no skills of Mako's own: the person's skills load as the harness loads
 *   them, and one it can't load is handed over in the prompt (`skill-reach.ts`).
 *
 * Adding a harness: declare its `LayerCapabilities` on its live driver
 * (`ProviderLiveDriver.layer`). An ACP agent declares them on its source
 * (`ProviderAcpSource.layer`) and Mako's ACP driver applies the layer
 * (`acpLayer`); any other driver writes a `LayerAdapter` whose `apply` turns
 * the layer into its launch options, and calls `applyLayerEnvironment` on the
 * process it starts. Then add it to `scripts/test-mako-layer.ts`, which fails
 * for a registered harness without a delivery case, and prove it on the real
 * build with `npm run harness:layer -- <harness>`.
 *
 * The registries below are the only lists to extend: a new Mako tool
 * family, native capability or instruction block is one entry, and every
 * adapter reads it from here.
 */

/** Mako's tool families, each served by one of Mako's servers. `hot`: worth serving in-process where an adapter can. */
export const TOOL_FAMILIES = {
  agents: { server: MAKO_THREAD_SERVER, hot: true },
  worktree: { server: MAKO_THREAD_SERVER, hot: true },
  "pull-request": { server: MAKO_THREAD_SERVER, hot: true },
  app: { server: MAKO_THREAD_SERVER, hot: false },
  recipe: { server: MAKO_THREAD_SERVER, hot: false },
  "thread-history": { server: MAKO_THREAD_SERVER, hot: false },
  show: { server: MAKO_THREAD_SERVER, hot: false },
  computer: { server: MAKO_COMPUTER_SERVER, hot: false },
} as const satisfies Record<string, { server: string; hot: boolean }>
export type ToolFamily = keyof typeof TOOL_FAMILIES

/** What a harness can do natively that Mako supplies instead, by what it does; each adapter knows its own tool names for it. */
export const NATIVE_CAPABILITIES = {
  "spawn-subagent": { by: "agents" },
  "agent-team": { by: "agents" },
  worktree: { by: "worktree" },
  "open-pr": { by: "pull-request" },
  "merge-pr": { by: "pull-request" },
  browser: { by: "computer" },
  computer: { by: "computer" },
} as const satisfies Record<string, { by: ToolFamily }>
export type NativeCapability = keyof typeof NATIVE_CAPABILITIES

/** The named blocks of Mako's instructions, so the suite can check each reached the model and an adapter can place them apart. */
export const INSTRUCTION_BLOCKS = {
  "show-media": { cadence: "session" },
  orchestration: { cadence: "session" },
  routes: { cadence: "session" },
  policy: { cadence: "session" },
  /** The `mako` server's instructions, for a harness that doesn't read them from the server (`serverBlock`). */
  server: { cadence: "session" },
  "front-door": { cadence: "per-message" },
  rules: { cadence: "per-message" },
  /** For a harness Mako can't answer per call (`interception` not native): the refused routes as rules, since nothing refuses them there (`UNCHECKED_CALLS`). */
  unchecked: { cadence: "session" },
  /** For a harness whose own prompt teaches its agent tools by name (`LayerCapabilities.ownAgents`): those names, and Mako's tools for the same asks (`ownAgentsBlock`). */
  "own-agents": { cadence: "session" },
  /** The person's standing rules for every Fin and every Apex (`roleRuleLines`): standing lines of Mako's note, read once and again when they change. */
  "person-rules": { cadence: "session" },
  /** The project's instruction files the harness doesn't load itself, quoted or named (`instructionReach`). */
  "project-files": { cadence: "session" },
  /** The skills this Thread reaches that its harness doesn't load itself, by name and description (`skillsBlock`). */
  skills: { cadence: "session" },
} as const satisfies Record<string, { cadence: "session" | "per-message" }>
export type InstructionBlockId = keyof typeof INSTRUCTION_BLOCKS

export interface InstructionBlock {
  id: InstructionBlockId
  text: string
}

/** One of Mako's servers as this launch reaches it, with the families it serves. */
export interface LayerServer {
  name: string
  url: string
  /** The launch's grant, sent as a bearer token. Host-only: never logged or written to a file. */
  token: string
  families: readonly ToolFamily[]
}

/**
 * A native capability Mako supplies instead, and how firmly. `guide` is the
 * usual one: the tool stays offered, and when the agent uses it a short note
 * names Mako's tool and why, and the agent decides. `intercept` refuses the
 * call, and `remove` takes the tool out at launch: only where using the
 * native tool is clearly wrong for this launch, such as a harness starting
 * agents the person can't see.
 */
export interface Replacement {
  native: NativeCapability
  strength: "remove" | "intercept" | "guide"
}

export interface MakoLayer {
  role: RoutedThread["role"]
  instructions: readonly InstructionBlock[]
  servers: readonly LayerServer[]
  replaces: readonly Replacement[]
  /** The project's instruction files for the harness's own switch (`InstructionReach`); the rest are the `project-files` block. */
  projectFiles: Pick<InstructionReach, "fallbackNames" | "paths">
  /** The person's own harness setup (settings, instruction files, skills, hooks, MCP) loads as it would without Mako. */
  keepsPersonSetup: true
}

/** Whether a launch replaces `native`, and how strictly. */
export function replacement(layer: MakoLayer, native: NativeCapability): Replacement["strength"] | undefined {
  return layer.replaces.find((each) => each.native === native)?.strength
}

/** Mako's instructions as one text, in block order, for a harness that takes them in one place. */
export function instructionText(layer: MakoLayer): string | undefined {
  return layer.instructions.length ? layer.instructions.map((block) => block.text).join("\n\n") : undefined
}

// ── What an adapter declares ──

/** The contract's own fallbacks, in the order each capability tries them. */
export type LayerFallback =
  /** Instructions in Mako's note before each prompt, which every reader of history strips. */
  | "prompt-note"
  /** A tool that can't be removed is refused per call. */
  | "intercept"
  /** A tool that can't be removed or intercepted is named in the instructions. */
  | "words"
  /** A tool that can't be served in-process is served by Mako's HTTP MCP. */
  | "http-mcp"

/**
 * How one harness does one capability: natively (`via` names the option, in
 * use or not yet), by one of the contract's fallbacks (`loses` says what),
 * or not at all (`reason`).
 */
export type LayerSupport<Via extends string> =
  | { kind: "native"; via: Via; how: string; inUse: boolean; verified?: { version: string; how: string } }
  | { kind: "fallback"; via: LayerFallback; loses: string }
  | { kind: "absent"; reason: string }

export interface LayerCapabilities {
  /** Where Mako's instructions go. Never a slot that replaces the vendor's own prompt. */
  instructions: LayerSupport<"system-append" | "developer-context" | "instructions-file" | "agent-prompt">
  /** How Mako's servers reach the model, beside the person's own. Must be native: a harness without them has none of Mako's tools. */
  toolServing: LayerSupport<"in-process" | "http-mcp" | "stdio-mcp">
  /** How the Thread's environment (`applyLayerEnvironment`) reaches the commands the agent runs. */
  environment: LayerSupport<"process-env">
  /** Taking a native tool out of what the model is offered, at launch. */
  removal: LayerSupport<"tool-list" | "config-switch" | "environment-switch">
  /** Answering a native call as it's made: a note naming Mako's tool (the call goes on), or a refusal where the replacement says so. */
  interception: LayerSupport<"pre-tool-hook" | "shell-guard" | "plugin" | "client-hook">
  /** Declaring Mako's subagents, so asking for one lands on Mako's primitive without a refusal. */
  subagents: LayerSupport<"declared">
  hooks: LayerSupport<"sdk-hooks" | "config-hooks" | "plugin" | "client-hooks">
  /** How it reads a project's instruction files (its vocabulary's `concepts.instructions`), and how it takes the ones it doesn't. */
  projectInstructions: ProjectInstructionsCapability
  /** Must stay `kept`: Mako's layer never drops the person's own harness setup. */
  personSetup: "kept"
  /**
   * `unread`: the harness never shows the model the `mako` server's
   * instructions, so Mako's note carries them as the `server` block
   * (`serverBlock`). `cut`: it shows only the first `at` characters, so the
   * note carries the lines past the cut (`serverTailBlock`). Absent: the
   * model reads them whole from the server.
   */
  serverInstructions?: { kind: "unread"; reason: string } | { kind: "cut"; at: number; reason: string }
  /**
   * The harness offers its model only as much of its MCP servers' tool listings as fits about `bytes`, smallest tools
   * first, and silently leaves out the rest: Mako lists its `mako` tools to it without their fields' descriptions
   * (`withoutFieldWords`), so every one fits, and hands it only those of the person's servers that fit beside them; the
   * rest it reaches through `mako`'s `more_tools` and `call_tool` (`tools/tool-overflow.ts`).
   */
  toolBudget?: { bytes: number; reason: string }
  /**
   * The harness's own tools that start agents (`start`) and message them (`message`), offered beside Mako's as its own
   * prompt teaches them by name, where Mako can't take them out (`removal` not native). Mako's words name them
   * (`ownAgentsBlock`): a model that reads its harness's prompt doesn't take "your harness's own subagent tool" for them.
   */
  ownAgents?: { start: readonly string[]; message: readonly string[]; reason: string }
}

/** One harness's mapping of the layer: its declared capabilities, and the launch fragment its driver passes on. */
export interface LayerAdapter<Fragment> {
  harness: string
  capabilities: LayerCapabilities
  /** Pure: the part of the harness's launch options the layer decides. `conversation` names the launch in logs. */
  apply(layer: MakoLayer, conversation: string): Fragment
}

/**
 * How a replacement is carried out on a harness: removed at launch only when
 * it's `remove` and the harness can; otherwise answered per call (refused for
 * `intercept`, a note for `guide`) where the harness can; otherwise named in
 * the instructions.
 */
export function replacementPath(capabilities: LayerCapabilities, strength: Replacement["strength"]): "removal" | "intercept" | "guide" | "words" {
  if (strength === "remove" && capabilities.removal.kind === "native") return "removal"
  if (capabilities.interception.kind !== "native") return "words"
  return strength === "guide" ? "guide" : "intercept"
}
