import { tmpdir } from "node:os"
import type { SessionModel } from "@mako/sessions/settings"
import { endChildInput } from "@mako/sessions/child-input"
import { closeHostChild, hostExecFile } from "../base/host-command.js"
import { environmentForExecutable, resolveExecutable } from "../base/executable.js"
import type { TokenCounts } from "../contracts/providers-acp.js"
import type { ProviderCapability } from "./registry.js"
import { assertSealedSpawn } from "./sealed-spawn.js"

/** What a one-shot call asks: fixed instructions of Mako's, and the material they're about. */
export interface OneShotRequest {
  instructions: string
  prompt: string
}

/** The model's reply, the model that wrote it, and what it spent as the harness reported it. */
export interface OneShotAnswer {
  text: string
  model: string
  tokens?: TokenCounts
}

/** A command the harness's CLI answers once and exits: no tool, nothing it keeps, the prompt on its standard input. */
export interface OneShotCommand {
  command: string
  /** Never the material: every user of this machine can read a command line (`ps`). */
  args: string[]
  stdin: string
}

/**
 * A small completion through a harness the person is signed into (`oneShot`): what titles a Thread and suggests the
 * next prompt where the harness has no suggestion of its own, so the material goes only to a provider the person
 * already uses, on their own account. It runs no tool, keeps no session the person would see, and reads no project's
 * instructions: it runs in an empty folder.
 */
export interface OneShotCapability extends ProviderCapability {
  /** How it runs, as the harness checklist says it. */
  via: string
  /** The model it asks: the account's cheapest from its catalog, or a name the CLI resolves itself. */
  model(catalog: readonly SessionModel[]): string
  command(request: OneShotRequest, model: string): OneShotCommand
  /** The CLI's whole output as an answer; throws when it carries none, with nothing of the output in the error. */
  read(stdout: string, model: string): OneShotAnswer
}

/** The most a one-shot's output may hold: a title or a line, with the CLI's own wrapping. */
const OUTPUT_BYTES = 4 * 1024 * 1024

/** A one-shot's failure, named so a log can say what went wrong without quoting the provider's words. */
export class OneShotError extends Error {
  readonly reason: "missing" | "exited" | "unreadable" | "refused"
  constructor(reason: OneShotError["reason"]) {
    super(`The one-shot call ${reason === "missing" ? "found no executable" : reason === "exited" ? "exited without an answer" : reason === "refused" ? "was refused by its harness" : "gave an answer Mako couldn't read"}.`)
    this.name = "OneShotError"
    this.reason = reason
  }
}

/**
 * Runs `capability`'s one-shot under `env`, the account's launch environment, in the system's temporary folder, and
 * reads its answer. Aborting `signal` ends the process; nothing of the material or the reply is logged.
 */
export async function runOneShot(
  capability: OneShotCapability,
  request: OneShotRequest,
  launch: { env: NodeJS.ProcessEnv; catalog: readonly SessionModel[] },
  signal: AbortSignal
): Promise<OneShotAnswer> {
  signal.throwIfAborted()
  const model = capability.model(launch.catalog)
  const { command, args, stdin } = capability.command(request, model)
  const executable = resolveExecutable(command, launch.env)
  if (!executable) throw new OneShotError("missing")
  assertSealedSpawn(executable, args, launch.env, tmpdir())
  let stop = () => {}
  const output = new Promise<string>((resolve, reject) => {
    const child = hostExecFile(executable, args, { cwd: tmpdir(), env: environmentForExecutable(executable, launch.env), maxBuffer: OUTPUT_BYTES }, (error, stdout) => {
      if (signal.aborted) reject(signal.reason)
      // The CLI's own words can quote the material, so only what happened is kept.
      else if (error) reject(new OneShotError(stdout.trim() ? "refused" : "exited"))
      else resolve(stdout)
    })
    stop = () => void closeHostChild(child).catch(() => undefined)
    endChildInput(child, stdin)
  })
  signal.addEventListener("abort", stop, { once: true })
  try {
    return capability.read(await output, model)
  } finally {
    signal.removeEventListener("abort", stop)
  }
}
