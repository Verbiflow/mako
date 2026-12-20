/**
 * The `mcp` tool (`docs/agent-abilities.md` §3): an agent lists the MCP servers its Thread reaches, and adds, changes
 * or removes one that Mako serves every harness: its Thread's own (at once, only its launches get it), the project's or
 * the person's on Mako's list (config proposals the person approves, unless they let agents add servers). A server
 * names the secrets it needs; their values are asked of the person on the secure card and never pass through here.
 * `move` proposes taking a harness's own local server (one it keeps for every folder) onto the person's list, where it
 * runs once for every Thread: always the person's to approve.
 */
export type McpAction = "list" | "add" | "edit" | "remove" | "move"
export type McpToolScope = "thread" | "project" | "you"

export interface McpActInput {
  action: McpAction
  /** add, edit, remove, move: the server's name, lowercase. */
  name?: string
  /** add: thread (default), project or you. edit and remove find it where it is. */
  scope?: McpToolScope
  /** add, edit: a local server's command and its arguments. */
  command?: string
  args?: string[]
  /** add, edit: a remote server's URL (streamable HTTP). */
  url?: string
  /** add, edit: the names of the values it needs: a local server's environment variables, a remote one's headers. */
  secrets?: string[]
  /** The reason the person reads on its card. */
  why?: string
  conversation?: string
  clientKey: string
}

/** One server as `list` says it: where it comes from, and the values it waits on by name. */
export interface McpListed {
  name: string
  scope: McpToolScope | "harness"
  transport: "stdio" | "http" | "sse"
  on: boolean
  /** The values it needs that the person hasn't given yet. */
  waiting?: string[]
  /** A harness's own local server for every folder: `move` proposes it for Mako's list, where it runs once for every Thread. */
  movable?: true
}

export type McpActResult =
  | { outcome: "listed"; servers: McpListed[]; more?: number; note?: string }
  | { outcome: "done"; action: "add" | "edit" | "remove"; name: string; scope: McpToolScope; next: string }
  | { outcome: "proposed"; proposal: string; status: "pending"; expiresAt: string; next: string }
  | { refused: "unavailable" | "no-thread" | "invalid" | "missing" | "secret" | "needs-person"; why: string }
