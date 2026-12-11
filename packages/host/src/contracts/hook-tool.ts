/**
 * The `hook` tool (`docs/agent-abilities.md` §4): an agent lists a harness's hooks and adds, changes or removes one in
 * the project's files or the person's settings, through the same preview and write as Settings › Rules & skills
 * (`native-authoring`). Hooks live in a harness's files, so there's no Thread's own: each change is a config proposal
 * the person approves, unless they let agents change hooks (`agents.editHooks`).
 */
export type HookAction = "list" | "add" | "edit" | "remove"

export interface HookActInput {
  action: HookAction
  /** The harness whose hooks: this Thread's own when absent. */
  harness?: string
  /** add: the project's (its files) or the person's (their harness's settings). */
  scope?: "project" | "you"
  /** add, edit: what fires it, in the harness's words (`list` names them). */
  event?: string
  /** add, edit: which tools or sources it matches, where the event reads one; absent matches everything. */
  matcher?: string
  /** add, edit: the command it runs. */
  command?: string
  /** edit, remove: the hook, as `list` names it. */
  id?: string
  /** The reason the person reads on its card. */
  why?: string
  conversation?: string
  clientKey: string
}

/** One hook as `list` says it. */
export interface HookListed {
  id: string
  event: string
  matcher?: string
  run: string
  scope: "project" | "you" | "managed"
  enabled: boolean
}

export type HookActResult =
  | { outcome: "listed"; harness: string; hooks: HookListed[]; events: string[] }
  | { outcome: "done"; action: "add" | "edit" | "remove"; path: string; next: string }
  | { outcome: "proposed"; proposal: string; status: "pending"; expiresAt: string; next: string }
  | { refused: "unavailable" | "no-thread" | "invalid" | "missing" | "secret" | "needs-person"; why: string }
