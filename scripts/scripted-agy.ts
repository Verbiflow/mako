import { spawn } from "node:child_process"
import { delimiter, join } from "node:path"
import { z } from "zod"
import { AGY_KEY_DATA } from "@mako/sessions"
import { rpcPeer, stop } from "./harness-sandbox.ts"
import type { Harness } from "./native-harnesses.ts"

const AgyNewSchema = z.object({ sessionId: z.string() }).loose()
const AgyUpdateSchema = z.object({ update: z.object({ sessionUpdate: z.string(), content: z.object({ text: z.string().optional() }).loose().optional() }).loose() }).loose()
const AgyPermissionSchema = z.object({ options: z.array(z.object({ optionId: z.string(), kind: z.string() }).loose()) }).loose()
/**
 * One agy turn over ACP, as Mako runs it with a key (`agyAcpArgs`: its own data folder), by the build first on PATH:
 * in a new session, or in the session `load` names. Its permission asks are allowed once, as an access mode would.
 */
async function agyTurn(env: NodeJS.ProcessEnv, cwd: string, prompt: string, load?: string): Promise<{ id: string; out: string }> {
  const child = spawn(join((env.PATH ?? "").split(delimiter)[0] ?? "", "agy"), ["acp", "--process-per-session", "--app-data-dir", AGY_KEY_DATA], { cwd, env, stdio: ["pipe", "pipe", "pipe"] })
  let said = ""
  const peer = rpcPeer(child, {
    jsonrpc: true, timeoutMs: 120_000, refusal: "the scripted driver doesn't answer this",
    received: (message) => {
      const update = message.method === "session/update" ? AgyUpdateSchema.safeParse(message.params).data?.update : undefined
      if (update?.sessionUpdate === "agent_message_chunk") said += update.content?.text ?? ""
    },
    answer: (message) => {
      if (message.method !== "session/request_permission") return undefined
      const option = AgyPermissionSchema.parse(message.params).options.find((each) => each.kind === "allow_once")
      return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : undefined
    },
  })
  try {
    await peer.call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
    await peer.call("authenticate", { methodId: "gemini-api-key" })
    const id = load ?? AgyNewSchema.parse(await peer.call("session/new", { cwd, mcpServers: [] })).sessionId
    if (load) await peer.call("session/load", { sessionId: load, cwd, mcpServers: [] })
    said = ""
    await peer.call("session/prompt", { sessionId: id, prompt: [{ type: "text", text: prompt }] })
    return { id, out: said }
  } finally {
    peer.close()
    await stop(child)
  }
}

export const AGY: Harness = { start: (cwd, prompt, env) => agyTurn(env, cwd, prompt), resume: async (cwd, id, prompt, env) => (await agyTurn(env, cwd, prompt, id)).out }
