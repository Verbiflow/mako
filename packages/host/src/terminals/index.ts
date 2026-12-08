import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { MethodTable } from "../base/methods.js"
import { TerminalClients } from "./clients.js"
import { hostClient } from "../base/host-client.js"
import { buildTag } from "../base/build-identity.js"
import type { HostEnvironment } from "../base/host-environment.js"
import type { TerminalCreateOptions } from "../contracts/terminal.js"

type TerminalEvent = Parameters<ConstructorParameters<typeof TerminalClients>[2]>[0]

/** The daemon's script, built beside this module. */
const daemon = fileURLToPath(new URL("./daemon.js", import.meta.url))

/** The terminal daemon, which outlives the host, and each client's view of it. */
export type { TerminalClients }
export { loginShell, terminalShell } from "./shell.js"

export function openTerminals(environment: Pick<HostEnvironment, "dataRoot" | "version" | "build" | "appRoot">, send: (event: TerminalEvent, owner?: string) => void): TerminalClients {
  return new TerminalClients(daemon, join(environment.dataRoot, "terminal"), send, buildTag(environment))
}

export function declareTerminalMethods(methods: MethodTable, terminals: TerminalClients): void {
  const { reads } = terminals
  const terminal = () => terminals.forOwner(hostClient())
  methods.handle("mako:terminal-list", () => terminal().list())
  methods.handle("mako:terminal-create", (options: TerminalCreateOptions) => terminal().create(options))
  methods.handle("mako:terminal-attach", (sessionId: string) => terminal().attach(sessionId))
  methods.handle("mako:terminal-detach", (sessionId: string) => terminal().detach(sessionId))
  /** Another device's read of a shell here, through the account: what came after `after`, held up to `holdMs` for more. */
  methods.handle("mako:terminal-read", (sessionId: string, after: number, holdMs: number) => reads.read(sessionId, after, holdMs))
  methods.handle("mako:terminal-write", (sessionId: string, data: string) => {
    reads.touched(sessionId)
    return terminal().write(sessionId, data)
  })
  methods.handle("mako:terminal-acknowledge", (sessionId: string, sequence: number) => terminal().acknowledge(sessionId, sequence))
  methods.handle("mako:terminal-resize", (sessionId: string, cols: number, rows: number) => terminal().resize(sessionId, cols, rows))
  methods.handle("mako:terminal-kill", (sessionId: string) => terminal().kill(sessionId))
}
