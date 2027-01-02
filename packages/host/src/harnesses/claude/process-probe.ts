import { hostCommand } from "../../base/host-command.js"
import { readdir, readFile, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { z } from "zod"
import { findExecutable } from "../../base/executable.js"
import { probeOpenFiles } from "../open-files-probe.js"
import { processIdentityMatches } from "../../base/process-liveness.js"
import type {
  ProviderActivitySession,
  ProviderProcessProbe,
} from "../../threads/index.js"
import { onWindows } from "../../base/platform.js"
import { parentOfAncestor } from "../../base/path-style.js"

const run = hostCommand
const MAX_REGISTRY_ENTRY_BYTES = 64 * 1024
const ClaudeAgentSchema = z.lazy(() => z.object({
  id: z.string().min(1).max(160).optional(),
  pid: z.number().int().positive().optional(),
  sessionId: z.string().min(1).max(160).optional(),
  startedAt: z.union([z.number(), z.string()]).optional(),
  state: z.string().max(80).optional(),
  status: z.string().max(80).optional(),
  waitingFor: z.string().max(256).optional(),
}))
const ClaudeAgentsSchema = z.lazy(() => z.array(ClaudeAgentSchema).max(1_000))

function activity(agent: z.infer<typeof ClaudeAgentSchema>) {
  const waiting =
    agent.state === "blocked" ||
    agent.status === "waiting" ||
    agent.status === "needs_input" ||
    agent.status === "needs-input"
  return {
    nativeId: agent.sessionId ?? agent.id,
    status: waiting
      ? "needs-input"
      : ["working", "running", "busy"].includes(
            agent.state ?? agent.status ?? ""
          )
        ? "active"
        : "open",
    detail: waiting ? agent.waitingFor : undefined,
  } satisfies ProviderActivitySession
}

export function parseClaudeActiveSessions<Value>(
  value: Value
): ProviderActivitySession[] {
  return ClaudeAgentsSchema.parse(value).flatMap((agent) =>
    agent.sessionId || agent.id ? [activity(agent)] : []
  )
}

/** A registry record's text, or nothing when it was removed since the folder was listed. */
async function registryEntry(path: string, signal: AbortSignal): Promise<string | undefined> {
  try {
    const info = await stat(path)
    if (info.size > MAX_REGISTRY_ENTRY_BYTES)
      throw new Error("Claude activity record exceeds the read limit")
    return await readFile(path, { encoding: "utf8", signal })
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  }
}

async function registrySessionsRoot(
  configRoot: string,
  signal: AbortSignal
): Promise<ProviderActivitySession[] | null> {
  const root = join(configRoot, "sessions")
  let files: string[]
  try {
    files = await readdir(root)
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null
    throw error
  }
  if (files.length > 1_000) throw new Error("Claude activity inventory exceeds the read limit")
  // Read first, then ask about every pid in one turn: the start times asked together are one process listing
  // (`HostProbes.startedAt`). Asked one record at a time, each cost a listing of its own, and a wake's check ran out
  // of time on a busy Mac with a dozen sessions open.
  const texts = await Promise.all(
    files.filter((file) => file.endsWith(".json")).map((file) => registryEntry(join(root, file), signal))
  )
  signal.throwIfAborted()
  // Claude Code removes its record as it exits: one gone since the listing is a process that ended.
  const agents = texts.flatMap((text) => (text === undefined ? [] : [ClaudeAgentSchema.parse(JSON.parse(text))]))
  const owners = agents.map((agent) => {
    if (!agent.pid || !agent.sessionId)
      throw new Error("Claude activity record has no ownership identity")
    return { agent, pid: agent.pid }
  })
  const live = await Promise.all(owners.map(({ agent, pid }) => processIdentityMatches({ pid, startedAt: agent.startedAt, signal })))
  const sessions = owners.flatMap(({ agent }, index) => (live[index] ? [activity(agent)] : []))
  return sessions
}

export function claudeProcessProbeFor(home = homedir()): ProviderProcessProbe {
  return {
    provider: "claude",
    pollIntervalMs: 5_000,
    staleAfterMs: 15_000,
    async probe(signal, target) {
      const configRoot = target ? parentOfAncestor(target.path, "projects") : join(home, ".claude")
      if (!configRoot || !isAbsolute(configRoot)) return { kind: "unavailable", reason: "unsupported" }
      let registered: ProviderActivitySession[] | null
      try {
        registered = await registrySessionsRoot(configRoot, signal)
      } catch {
        return {
          kind: "unavailable",
          reason: signal.aborted ? "timeout" : "failed",
        }
      }
      if (registered) return { kind: "available", sessions: registered }
      const running = await probeOpenFiles({
        processNames: ["claude"],
        signal,
        accept: () => false,
      })
      if (running.kind === "available" && !running.processFound)
        return { kind: "available", sessions: [] }
      if (running.kind === "unavailable" && !onWindows())
        return running
      try {
        const command = await findExecutable("claude", process.env, homedir(), signal)
        signal.throwIfAborted()
        if (!command) return { kind: "unavailable", reason: "unsupported" }
        const { stdout } = await run(command, ["agents", "--json"], {
          maxBuffer: 8 * 1024 * 1024,
          timeout: 4_000,
          signal,
          env: { ...process.env, CLAUDE_CONFIG_DIR: configRoot },
        })
        return {
          kind: "available",
          sessions: parseClaudeActiveSessions(JSON.parse(stdout)),
        }
      } catch {
        return {
          kind: "unavailable",
          reason: signal.aborted ? "timeout" : "failed",
        }
      }
    },
  }
}

export const claudeProcessProbe = claudeProcessProbeFor()
