import { createHash } from "node:crypto"
import { delimiter } from "node:path"
import type { ControlLaunch } from "@mako/control-runtime/session"
import { onWindows } from "./platform.js"

/** A standing line's fingerprint: what the journal keeps of a line a transcript holds, never the line itself. */
export function noteLineMark(line: string): string {
  return createHash("sha256").update(line).digest("base64url").slice(0, 16)
}

/** Provider shell configuration only. Contains no browser/driver credentials. */
export function applyControlEnvironment(
  env: NodeJS.ProcessEnv,
  control?: ControlLaunch
): void {
  delete env.MAKO_CONTROL_URL
  delete env.MAKO_CONTROL_TOKEN
  delete env.MAKO_CONTROL_SESSION_FILE
  delete env.MAKO_CONTROL_COMMAND
  if (!control) return
  // Under the name the environment already has it by: Windows' `Path`, which a second `PATH` would shadow or lose to.
  const key = onWindows() ? (Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH") : "PATH"
  env[key] = `${control.bin}${delimiter}${env[key] ?? ""}`
  env.MAKO_CONTROL_SESSION_FILE = control.sessionFile
  env.MAKO_CONTROL_COMMAND = control.command
}

/**
 * The note's line on browser and computer use, for an agent given a control session. The command is named by its
 * variable, as its folder is new with every start of the harness: named by its path, the line was said again each time,
 * 157 of the 443 times Codex heard it over five days. Windows' shells each write a variable their own way, so it's the path there.
 */
export function controlLine(control: ControlLaunch): string {
  const command = onWindows() ? JSON.stringify(control.command) : '"$MAKO_CONTROL_COMMAND"'
  return `Browser and computer use: use the js tool on the mako-computer MCP server; its first result prints the SDK documentation once. Call control.rewriteDocumentation() only if that documentation is no longer in your context. For shell/file pipelines, ${command} --help exposes the same task session. MCP and CLI share target ownership and program state; do not start another session. Verify results explicitly and never replay an unknown outcome.`
}

/**
 * Mako's note ahead of each prompt. One envelope, whatever it holds: every
 * reader of native history strips exactly this leading envelope.
 */
export function controlNote(lines: readonly string[]): string | undefined {
  return lines.length ? `<mako-local-control>\n${lines.join("\n")}\n</mako-local-control>` : undefined
}

/**
 * A prompt as it goes with Mako's note ahead of it. Every reader of native history takes exactly this off again
 * (`withoutMakoFraming`), so what the prompt says, a Fin's wake header first, reads back as it was sent.
 */
export function notedPrompt(note: string | undefined, text: string): string {
  return [note, text].filter(Boolean).join("\n\n")
}
