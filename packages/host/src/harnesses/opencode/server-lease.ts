import type { OpenCodeEvent } from "@opencode/client"
import type { OpenCodeApi } from "./native-api.js"

/** How a server ended for one conversation: it exited, or the conversation left it (`reason`, when it was made to). */
export interface OpenCodeLeaseEnd {
  code: number | null
  signal: NodeJS.Signals | null
  memory: boolean
  reason?: string
}

/**
 * A conversation's hold on an OpenCode server: one of its own, or its folder's place on a server several conversations
 * share (`OpenCodePool`). The driver speaks to either the same way.
 */
export interface OpenCodeLease extends Omit<OpenCodeApi, "close" | "exited" | "share" | "endPart"> {
  /** When the server stopped being this conversation's: it exited, or the conversation left it. */
  exited: Promise<OpenCodeLeaseEnd>
  /** The folder Mako's plugin loads from, which the person-code check accepts as Mako's own. */
  pluginFolder?: string
  /** The server's events for this conversation, from `server.connected` on, until `signal` or the lease ends. */
  events(signal: AbortSignal): AsyncIterable<OpenCodeEvent>
  /** The conversation's own session, which its events and its plugin's requests are bound to. */
  adopt(root: string): void
  /** MCP servers the conversation added at its folder, which a shared server removes when it leaves. */
  added(names: readonly string[]): void
  /** The conversation is done with the server. */
  close(): Promise<void>
  /**
   * Nothing the conversation started may continue: its own server ends; a shared one refuses its sessions everything
   * from now on, interrupts its turn, and takes no other conversation again.
   */
  kill(reason: string): Promise<void>
}

/** A server of the conversation's own: its events are all the conversation's, and it ends with it. */
export function dedicatedLease(api: OpenCodeApi, pluginFolder: string | undefined): OpenCodeLease {
  return {
    client: api.client,
    watch: api.watch,
    info: api.info,
    signal: api.signal,
    exited: api.exited,
    stderr: api.stderr,
    newWatch: api.newWatch,
    pluginFolder,
    events: (signal) => api.client.event.subscribe({ signal }),
    adopt() {},
    added() {},
    close: () => api.close(),
    kill: () => api.close(),
  }
}
