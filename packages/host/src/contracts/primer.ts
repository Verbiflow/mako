import { SHOW_MEDIA_LINE } from "@mako/sessions/turn-media"
import { ORCHESTRATION_INSTRUCTIONS } from "./agent-tools.js"
import type { InstructionBlock, LayerCapabilities } from "./mako-layer.js"
import { NATIVE_OVERRIDE } from "./native-calls.js"
import { PERSON_ORDER } from "./oir.js"
import type { RoutedThread } from "./native-routing.js"

/**
 * Mako's standing words to every agent, each fact said once:
 * - `routes`: which Mako tool to prefer over a native route, and why.
 * - `policy`: the rules every Thread keeps.
 * - `MAKO_SERVER_INSTRUCTIONS`: what the `mako` server is, its words, and the
 *   rules of its tools the routes don't give, the Fins' first.
 * - the Thread environment line (`threadEnvironmentInstructions`): only this
 *   Thread's values, never a route.
 *
 * `routes` and `policy` are the layer's instruction blocks
 * (`INSTRUCTION_BLOCKS`). `layerOf` puts them on a launch, and each adapter
 * places that text in the append slot it already has. A harness that never
 * shows the model the server's instructions (Devin), or that Mako serves
 * without them (Codex, whose tool lookups repeat them on every entry), hears
 * them as the `server` block instead (`serverBlock`).
 */

/** What the blocks depend on, read from the Thread at launch. */
export interface PrimerThread {
  role: RoutedThread["role"]
  /** The project is known to have no recipe, so `app_start` can't run its app yet. Unknown reads as having one. */
  noRecipe: boolean
  /** The launch has Mako's `mako-computer` server. */
  computer: boolean
}

export const ROUTES_LEAD = "Prefer Mako's tool for this Thread. The mako server's instructions and each tool's description say the rest."

const APP_LINE = {
  recipe: "- Prefer app_start to start this Thread's app, never a server started by hand: its processes stay this Thread's and outlive your turn. app_status says whether it's up (its address and each process's state), app_logs why a process isn't answering, app_check runs the recipe's checks, and port_holder says who has a port before you assume it's free or stop anything. A change to how the project installs, starts or is checked updates the recipe in the same turn: recipe_save, then recipe_publish once it works.",
  none: "- Prefer recipe_guide when this project has no recipe yet, so app_start can run its app: the guide is how to set one up. Prefer port_holder to see who has a port before you assume it's free or stop anything.",
}

function routes(thread: PrimerThread): string {
  return [
    ROUTES_LEAD,
    "- Prefer worktree_move for a branch of this Thread (it takes the branch's name and a base, and moves only this Thread's own changes, so others' work in the checkout is no reason not to), and worktree_status to see where you edit: Mako's Changes panel, pull request, app and checks follow only this Thread's checkouts. git worktree add, a new branch in the main checkout, and EnterWorktree are refused; never copy the checkout either.",
    "- Prefer pull_request_open to open or update this branch's pull request, and pull_request_status for its checks, reviews and failed logs: they do what the Git sidebar's buttons do. Prefer pull_request_merge to merge; gh pr merge is refused.",
    thread.noRecipe ? APP_LINE.none : APP_LINE.recipe,
    "- Prefer agents_start when the person asks for an agent, a subagent, someone else or a cloud agent, or names another harness or model (\"a cloud agent on Opus 5.5\"), and for background or parallel work: an agent started from the shell isn't a Fin the person can open and steer, and nothing wakes you when it ends. agents_status or agents_list says what their agents are doing, agents_stop stops one, agents_send tells one, or one of their Apexes, something.",
    ...thread.computer ? [
      "- Prefer the js tool on mako-computer for the browser, the screen and Mac apps, here or on the person's other devices (control.device), over osascript, screencapture, open -a or a browser library of your own: it shares targets and recordings with the person's view of this Thread.",
      "- Prefer working where this Thread runs, and the person's online device (control.device) only for what is only there: its localhost, LAN or VPN services (d.forward), its signed-in browser (drive its tabs; never ask for cookies), its files (d.pull, d.push), and commands that need its tools or sign-ins (d.run: the AWS CLI on the device rather than its keys here). Copy a sign-in (d.cookies, d.credential) only when the work must run where you are, and say so. Never ask the person to copy, upload or run what d.* does.",
    ] : [],
    "- Prefer Mako's own tools to change Mako for the person: thread renames, archives or files this Thread under an Apex, settings, automation for recurring work (never a crontab), apex for Apexes. Never tell them to click what a tool does.",
    `- Prefer show for media the person should see: ${SHOW_MEDIA_LINE}`,
    "- Prefer thread_history for what this Thread, in any harness, and the threads it referenced already said and did, read whole, instead of guessing; search it with thread project for what another of the project's Threads decided.",
    "- Prefer memory_save when the person says to remember something or how they always want it (\"remember to always use pnpm here\" → memory_save, then go on), skill to make or change a skill, and mcp to add an MCP server (never your harness's own mcp add or config file): every harness gets all three, unlike your harness's own memory, skill and MCP files. Prefer environment_variables to ask them for a key or secret on a secure card, never in chat.",
  ].join("\n")
}

export const POLICY = [
  // The OIR order (`OIR_LAYERS`): turn, person, policy, then role.
  `When instructions disagree, the earlier wins: the person's latest message; ${PERSON_ORDER.join("; ")}; these lines; your Apex's rules (rules:apex, rules:apex-fins).`,
  "Do this Thread's own Git work yourself with Mako's tools: moving onto its branch, bringing or putting back what a move left, committing, pushing, updating from main, and opening or updating its pull request. Never ask the person to do in the app what a tool does; ask them only for a decision that is theirs, with your question tool, or agents_report if you're a Fin.",
  "Merge a pull request or a branch only when the person asks, or when this Thread is on full access and merging is the next step of its work.",
  "Mako credits itself on each commit and pull request made here: add no Co-authored-by trailer or \"Generated with\" line for yourself or your harness.",
  "Never put a token, key, password or other secret in your output, a commit, or a report.",
  "Report only what you ran and saw. Say what wasn't run or verified.",
  "Link files with ordinary Markdown links to their absolute path, optionally followed by :line, so the person can open them.",
].join("\n")

/**
 * What an agent reads about the `mako` server before calling any of its
 * tools. Grok shows a server's instructions only up to about 2,047
 * characters, so the rules agents worked around come first: waiting by
 * ending the turn, then the Fins' and the Apexes' (`ORCHESTRATION_INSTRUCTIONS`).
 * What's refused says why and the call to make when it's refused, so that line
 * can fall past the cut. Routes the primer gives aren't repeated here.
 */
export const MAKO_SERVER_INSTRUCTIONS = [
  "Mako's tools for the Thread this Session belongs to. Each acts on this Thread only.",
  "wait: to wait on your Fins, a pull request, an app check or a time, call wait and end your turn; Mako wakes you. Never poll or sleep.",
  ORCHESTRATION_INSTRUCTIONS,
  `Mako refuses git worktree add, a new branch in the main checkout, gh pr merge, agent CLIs and waiting by sleeping or gh --watch, naming the call to make; ${NATIVE_OVERRIDE} before one runs it anyway, never a worktree or a wait, and only when that call failed or can't do what was asked. Other native routes run with a note naming the better tool. Commit, push, diff and log stay plain Git.`,
  "thread_move: this Thread itself to the cloud, when the person asks. That's this Thread going on elsewhere, not new work for a Fin.",
  "Their words:",
  "- main checkout: the project's own folder, the user's.",
  "- worktree: a Git worktree Mako made for one Thread, on its own branch; worktree_* choose which checkout you edit in.",
  "- checkout: either; this Session edits in one.",
  "- project folder: several repositories as one project; its worktree has one per repository on the Thread's branch.",
  "- app: the project running from a checkout on this Thread's ports; app_* run and check it.",
  "- recipe: how every Thread of the project installs, starts and checks its app; recipe_* change it.",
  "- pull request: this branch's, with its checks, reviews and merge; pull_request_* read and act on it.",
].join("\n")

/**
 * What a harness whose calls Mako can't see before they run (Antigravity: ACP offers no hook, `interception` words)
 * hears in place of its refusals and notes: the routes the others are refused, as rules.
 */
export const UNCHECKED_CALLS = "Mako can't check this harness's commands before they run, so nothing refuses them here and these are rules: never git worktree add or a new branch in the main checkout (worktree_move), gh pr create or gh pr merge (pull_request_open, pull_request_merge), an agent CLI or nohup for other work (agents_start), a dev server started by hand (app_start), or sleep, a loop or --watch to wait (wait, then end your turn). For the screen, the browser and Mac apps, the js tool on mako-computer, never osascript or screencapture."

/**
 * What a harness's own reach leaves Mako to say beside the primer, wherever Mako's blocks go (its own slot or Mako's
 * note): the `mako` server's instructions it never shows the model, whole or past its cut, and the `unchecked` rules
 * where Mako can't answer its calls as they're made. Read from its declaration (`LayerCapabilities`), never its name.
 */
export function carriedBlocks(capabilities: Pick<LayerCapabilities, "interception" | "serverInstructions">): InstructionBlock[] {
  const shown = capabilities.serverInstructions
  const server = shown?.kind === "unread" ? serverBlock() : shown?.kind === "cut" ? serverTailBlock(shown.at) : undefined
  return [...server ? [server] : [], ...capabilities.interception.kind === "native" ? [] : [{ id: "unchecked" as const, text: UNCHECKED_CALLS }]]
}

/** The server's instructions as a block, for a harness that doesn't read them from the server. */
export function serverBlock(): InstructionBlock {
  return { id: "server", text: MAKO_SERVER_INSTRUCTIONS }
}

/**
 * What a harness that shows only the first `cut` characters of the server's
 * instructions never read whole, from the sentence its cut falls in, as the
 * `server` block; undefined when they all fit.
 */
export function serverTailBlock(cut: number): InstructionBlock | undefined {
  const text = MAKO_SERVER_INSTRUCTIONS
  if (text.length <= cut) return undefined
  const from = Math.max(text.lastIndexOf("\n", cut), text.lastIndexOf(". ", cut) + 1)
  return { id: "server", text: text.slice(from).trim() }
}

/** The blocks for one launch: `routes`, then `policy`. Both are once per session, then again when the text changes. */
export function primerBlocks(thread: PrimerThread): InstructionBlock[] {
  return [{ id: "routes", text: routes(thread) }, { id: "policy", text: POLICY }]
}

/** The blocks as one text, for a harness that takes them in one append slot. */
export function primerText(thread: PrimerThread): string {
  return primerBlocks(thread).map((block) => block.text).join("\n\n")
}

/** Mako's Fin as a subagent a harness can declare: asking it for "a subagent" for durable work starts one. */
export const FIN_SUBAGENT = {
  name: "fin",
  description: "Any work for a subagent, as a Mako Fin the person can open and steer: every other agent type is refused here.",
  prompt: "You hand this work to Mako. Call agents_start once, with the task as the brief: its objective, what done means, its boundaries, and anything the task names. Don't do the work yourself and don't call another tool. Return what agents_start answered: the Fin's name and state.",
  tools: ["agents_start"],
} as const
