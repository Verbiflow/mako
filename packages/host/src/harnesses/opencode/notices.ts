import type { ToolDelivery } from "../tool-delivery.js"
import type { McpServer, OpenCodeEvent } from "@opencode/client"
import { event, mcpServerFailedEvent, type TranscriptEvent } from "@mako/sessions/events"

type Interruption = Extract<OpenCodeEvent, { type: "session.execution.interrupted" }>["data"]["reason"]

/**
 * Native events with nothing for the transcript: other clients' views and
 * terminals, configuration and install state, and session bookkeeping read
 * elsewhere. A notice is read from its inbox item, a skill from the prompt or
 * tool call that loaded it, a background shell from `OpenCodeShells`. A toast
 * is TUI chrome; the one OpenCode raises for an MCP server is its status. A
 * revert staged or cleared changes no message until it commits, and the next
 * prompt commits a staged one. A location shuts down after rejecting and
 * cancelling its open requests, each with its own event; session metadata is
 * the creating client's own annotation.
 */
export const OPENCODE_IGNORED: ReadonlySet<string> = new Set<OpenCodeEvent["type"]>([
  "server.connected",
  "location.shutdown",
  "credential.updated",
  "credential.switched",
  "config.updated",
  "plugin.updated",
  "project.updated",
  "worktree.updated",
  "worktree.resolved",
  "reference.updated",
  "filesystem.changed",
  "vcs.branch.updated",
  "websearch.updated",
  // OpenCode's own artifacts changed: 2.3.2 says so with no data as its server starts, beside its catalogs. Mako keeps none.
  "artifact.updated",
  "installation.updated",
  "installation.update-available",
  "mcp.resources.changed",
  "pty.created",
  "pty.updated",
  "pty.exited",
  "pty.deleted",
  "persistent-pty.added",
  "persistent-pty.removed",
  "tui.prompt.append",
  "tui.command.execute",
  "tui.toast.show",
  "tui.session.select",
  "shell.created",
  "shell.exited",
  "shell.deleted",
  "session.moved",
  "session.metadata.updated",
  "session.permissions",
  "session.viewed",
  "session.deleted",
  "session.forked",
  "session.inbox.delivery.changed",
  "session.instructions.updated",
  "session.synthetic",
  "session.skill.activated",
  "session.shell.started",
  "session.shell.ended",
  "session.revert.staged",
  "session.revert.cleared",
])

export function openCodeIgnores(event: OpenCodeEvent): boolean {
  return OPENCODE_IGNORED.has(event.type) || event.type.startsWith("rpc.")
}

const STOPPED = {
  shutdown: "OpenCode shut down",
  superseded: "a newer run took its place",
  inactivity: "the workspace was idle too long",
} satisfies Record<Exclude<Interruption, "user">, string>

/**
 * A turn OpenCode ended on its own, or a client other than Mako stopped
 * (OpenCode's service is shared, and every client's interrupt reads "user").
 * One stopped from Mako needs no marker.
 */
export function openCodeStopped(reason: Interruption, requested: boolean): TranscriptEvent | undefined {
  if (reason !== "user") return event("Stopped by OpenCode", STOPPED[reason])
  return requested ? undefined : event("Stopped outside Mako", "another OpenCode client interrupted this turn")
}

type McpStatus = McpServer["status"]["status"]

/**
 * MCP server failures, once each. A server that keeps failing is one marker;
 * one that recovers and fails again is another.
 */
export class OpenCodeMcpHealth {
  private readonly reported = new Map<string, McpStatus>()
  private readonly uncertain = new Set<string>()
  private readonly delivery?: ToolDelivery

  constructor(delivery?: ToolDelivery) {
    this.delivery = delivery
  }

  /** A failed add can lose its reply. Even a connected server with the same name needn't be this grant. */
  addFailed(name: string): void {
    this.uncertain.add(name)
    this.delivery?.record(name, "unconfirmed")
  }

  observe(servers: readonly McpServer[]): TranscriptEvent[] {
    return servers.flatMap(({ name, status: state }) => {
      const connected = state.status === "connected" && !this.uncertain.has(name)
      const unavailable = state.status === "failed" || state.status === "needs_auth" || state.status === "disabled"
      this.delivery?.record(name, unavailable ? "unavailable" : connected ? "offered" : "unconfirmed")
      if (state.status === "failed") return this.report(name, state.status, state.error)
      if (state.status === "needs_auth") return this.report(name, state.status, "sign-in required")
      if (state.status === "connected" || state.status === "disabled") this.reported.delete(name)
      return []
    })
  }

  /** A server OpenCode refused to add. */
  failed(name: string, error: string): TranscriptEvent[] {
    return this.report(name, "failed", error)
  }

  private report(name: string, status: McpStatus, error: string): TranscriptEvent[] {
    if (this.reported.get(name) === status) return []
    this.reported.set(name, status)
    return [mcpServerFailedEvent(name, error)]
  }
}
