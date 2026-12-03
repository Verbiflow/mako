import type { LayerCapabilities } from "./mako-layer.js"

/**
 * OIR, Mako's instruction layering: every layer of words an agent Mako
 * launches reads, each with one job, in one order of precedence, reaching
 * every harness. `docs/oir.md` is the map for agents changing it.
 *
 * The texts live where their facts live (the primer, the server, each
 * tool, the Thread's environment, the Apex's files); this registry names
 * them, and `oirCarriers` says how each reaches the model on a harness, from
 * the capabilities its adapter declares (`LayerCapabilities`). A new layer
 * is one entry here, a carrier on every harness, and a line in the doc.
 */

export type OirLayerId = "person" | "turn" | "policy" | "role" | "routes" | "server" | "environment" | "tools" | "calls"

export interface OirLayer {
  id: OirLayerId
  /** Its one job. Anything else it says belongs to another layer. */
  job: string
  /** Where its text is written. */
  source: string
  cadence: "harness" | "message" | "session" | "standing" | "listing" | "call"
}

/**
 * The layers, highest precedence first: where two disagree, the earlier one
 * wins, and a test or a review should make the later one stop saying it.
 */
export const OIR_LAYERS: readonly OirLayer[] = [
  { id: "turn", job: "What the person asked in this message.", source: "the person", cadence: "message" },
  { id: "person", job: "The person's own harness setup: AGENTS.md, CLAUDE.md, skills, hooks, MCP servers, and their rules and memories in Mako, in the order `PERSON_ORDER` gives. Mako never edits their files.", source: "the harness's own files; `apex rules`, `memory_save` (conversations/apexes.ts)", cadence: "harness" },
  { id: "policy", job: "The rules every Thread keeps: do its own Git work with tools, merge only when asked, no secrets, report only what ran.", source: "contracts/primer.ts POLICY", cadence: "session" },
  { id: "role", job: "What this Thread is to others: an Apex's role, plan and Fins, a Fin's brief and report rule, the front door's roster.", source: "conversations/apexes.ts, contracts/children.ts, conversations/agents.ts (front door)", cadence: "standing" },
  { id: "routes", job: "Which Mako tool to prefer over a native route, one line per family: worktrees and Git, pull requests, the app, Fins, the computer and browser, media, history.", source: "contracts/primer.ts routes", cadence: "session" },
  { id: "server", job: "The mako server's own words: waiting by ending the turn, the Fins' and Apexes' rules, what's refused, its glossary.", source: "contracts/primer.ts MAKO_SERVER_INSTRUCTIONS", cadence: "session" },
  { id: "environment", job: "This Thread's values only: ports, folders, recipe, Local Control, a cloud machine. Never a route.", source: "workspaces/thread-environment.ts, base/control-launch.ts", cadence: "standing" },
  { id: "tools", job: "How each tool is called and what it answers: its description, fields, errors and results.", source: "each tool's definition (contracts/agent-tools.ts, contracts/thread-tools.ts, workspaces/tools.ts, …)", cadence: "listing" },
  { id: "calls", job: "A note when the agent takes a native route Mako has a tool for, naming the call to make; a refusal only where the native route is clearly wrong.", source: "contracts/native-calls.ts", cadence: "call" },
]

/**
 * Who wins inside the `person` layer, first first, as the standing lines of Mako's note name them: what they set for
 * this folder, then the project's own files, then what they set for everything.
 */
export const PERSON_ORDER = [
  "their rules for this folder in Mako's note (rules:you-folder, rules:folder)",
  "the project's instruction files (AGENTS.md, CLAUDE.md and the like, a nearer folder's first)",
  "their other rules in Mako's note (rules:you, fin-rules, apex-rules)",
] as const

/** How one layer reaches the model on a harness, or why it doesn't. */
export type OirCarrier = { kind: "slot" | "note" | "server" | "listing" | "hook" | "harness"; how: string } | { kind: "missing"; reason: string }

/** Every layer's carrier on one harness. */
export interface OirCarriers {
  turn: OirCarrier
  person: OirCarrier
  policy: OirCarrier
  role: OirCarrier
  routes: OirCarrier
  server: OirCarrier
  environment: OirCarrier
  tools: OirCarrier
  calls: OirCarrier
}

/** Each layer's carrier on a harness with these capabilities. `missing` is a gap to close or to say plainly. */
export function oirCarriers(capabilities: LayerCapabilities): OirCarriers {
  const slot = capabilities.instructions
  const blocks: OirCarrier = slot.kind === "native" ? { kind: "slot", how: slot.how } : { kind: "note", how: "Mako's note ahead of the person's message, whole once a transcript, then as it changes" }
  const shown = capabilities.serverInstructions
  return {
    turn: { kind: "harness", how: "the person's message" },
    person: { kind: "harness", how: "the harness loads its own setup, and the project's instruction files it doesn't read go beside Mako's blocks (`instructionReach`); Mako's rules and memories ride in its note" },
    policy: blocks,
    role: { kind: "note", how: "standing lines of Mako's note, and a Fin's brief as its first message" },
    routes: blocks,
    // What the harness doesn't show of them goes with Mako's blocks, in its slot or its note (`carriedBlocks`).
    server: shown?.kind === "unread"
      ? { kind: blocks.kind === "slot" ? "slot" : "note", how: "the server block beside Mako's blocks, since the harness never shows server instructions" }
      : shown?.kind === "cut"
        ? { kind: "server", how: `the server's first ${shown.at} characters, and the rest beside Mako's blocks` }
        : { kind: "server", how: "the server's instructions, which the harness shows" },
    environment: { kind: "note", how: "standing lines of Mako's note" },
    tools: { kind: "listing", how: capabilities.toolServing.kind === "native" ? capabilities.toolServing.how : "Mako's HTTP MCP" },
    // Where Mako can't answer a call as it's made, the refused routes go with the routes, as rules (`UNCHECKED_CALLS`).
    calls: capabilities.interception.kind === "native"
      ? { kind: "hook", how: capabilities.interception.how }
      : { kind: blocks.kind === "slot" ? "slot" : "note", how: "the unchecked block beside the routes: what the others are refused, said as rules, since nothing refuses it here" },
  }
}
