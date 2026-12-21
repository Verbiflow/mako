import type { ChildProcessWithoutNullStreams } from "node:child_process"
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js"
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js"
import { endChildInput, writeChildInput } from "@mako/sessions/child-input"
import { spawnFollowed } from "../base/followed-child.js"
import { heavy } from "../base/heavy-packages.js"
import { closeHostChild } from "../base/host-command.js"

export interface StdioServer {
  /** The name on the list, for the record of the process. */
  name: string
  command: string
  args: readonly string[]
  env: NodeJS.ProcessEnv
  cwd?: string
}

/** How long a server gets to end by itself once its input closes, as MCP asks of it, and again after SIGTERM. */
const END_MS = 2_000

/**
 * MCP over the stdio of a server the host starts, in place of the SDK's transport: that one starts the server in the
 * host's own process group and ends only the process it started, so a server behind a wrapper (`npx`, `uv run`), or a
 * browser a server had started, ran on after its conversation, and after a host that was killed. This one's server is
 * a followed child (`spawnFollowed`), which ends with everything it started.
 */
export class HostStdioTransport implements Transport {
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: <T extends JSONRPCMessage>(message: T) => void
  #child: ChildProcessWithoutNullStreams | undefined
  #encode: ((message: JSONRPCMessage) => string) | undefined
  readonly #server: StdioServer

  constructor(server: StdioServer) {
    this.#server = server
  }

  async start(): Promise<void> {
    const { ReadBuffer, serializeMessage } = await heavy.mcpStdioMessages.load("a stdio server the host starts")
    const { name, command, args, env, cwd } = this.#server
    const child = spawnFollowed(command, args, { env, windowsHide: true, ...cwd !== undefined && { cwd } }, { kind: "mcp-server", owner: `mcp:${name}`, session: null })
    this.#child = child
    this.#encode = serializeMessage
    const read = new ReadBuffer()
    const failed = (error: Error) => this.onerror?.(error)
    child.stderr.resume()
    for (const stream of [child.stdout, child.stderr]) stream.on("error", failed)
    child.stdout.on("data", (chunk: Buffer) => {
      try { read.append(chunk) } catch (error) {
        // More than a message may hold: nothing after it can be read.
        failed(error instanceof Error ? error : new Error(String(error)))
        void this.close()
        return
      }
      for (;;) {
        try {
          const message = read.readMessage()
          if (message === null) return
          this.onmessage?.(message)
        } catch (error) {
          failed(error instanceof Error ? error : new Error(String(error)))
        }
      }
    })
    child.once("close", () => {
      if (this.#child === child) this.#child = undefined
      this.onclose?.()
    })
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve)
      child.on("error", (error) => {
        reject(error)
        failed(error)
      })
    })
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (!this.#child || !this.#encode) throw new Error("Not connected")
    await writeChildInput(this.#child, this.#encode(message))
  }

  async close(): Promise<void> {
    const child = this.#child
    if (!child) return
    this.#child = undefined
    const closed = new Promise<true>((resolve) => { child.once("close", () => resolve(true)) })
    const within = async () => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), END_MS) })
      return Promise.race([closed, late]).finally(() => clearTimeout(timer))
    }
    endChildInput(child)
    if (await within()) return
    child.kill("SIGTERM")
    if (await within()) return
    await closeHostChild(child)
  }
}
