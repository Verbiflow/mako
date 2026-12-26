import { realpathSync } from "node:fs"
import { basename, resolve } from "node:path"
import { antigravityRunsAs } from "./antigravity/runs-as.js"
import { claudeRunsAs } from "./claude/runs-as.js"
import { codexRunsAs } from "./codex/runs-as.js"
import { cursorRunsAs } from "./cursor/runs-as.js"
import { devinRunsAs } from "./devin/runs-as.js"
import { grokRunsAs } from "./grok/runs-as.js"
import { openCodeRunsAs } from "./opencode/runs-as.js"
import type { HarnessRunsAs } from "./sealed-launch.js"

/**
 * Every harness Mako ships, in Mako's order: the order it tries them in when it must pick one itself, such as setting
 * a project up or drafting a commit message, until the person reorders them in Settings › Models. The one list a
 * harness joins. The host installs each (`harnessModules`) and reads where each finds its model
 * (`HARNESS_MODEL_ENDPOINTS`) by an id from it, which the compiler holds to it; a sealed host and a script's launch
 * guard know each harness's launch by what it runs as. Data only, so a script reads it without loading a harness.
 */
export const HARNESSES = [
  { provider: "claude", runsAs: claudeRunsAs },
  { provider: "codex", runsAs: codexRunsAs },
  { provider: "cursor", runsAs: cursorRunsAs },
  { provider: "opencode", runsAs: openCodeRunsAs },
  { provider: "grok", runsAs: grokRunsAs },
  { provider: "devin", runsAs: devinRunsAs },
  { provider: "antigravity", runsAs: antigravityRunsAs },
] as const satisfies readonly { provider: string; runsAs: HarnessRunsAs }[]

/** A harness Mako ships, by its id. */
export type HarnessId = (typeof HARNESSES)[number]["provider"]

/** Whether `provider` is a harness Mako ships. */
export function isHarnessId(provider: string): provider is HarnessId {
  return HARNESSES.some((harness) => harness.provider === provider)
}

/** What each harness runs as, by its id. */
export const HARNESS_RUNS_AS: ReadonlyMap<string, HarnessRunsAs> = new Map(HARNESSES.map(({ provider, runsAs }) => [provider, runsAs]))

/** The name a command goes by: `claude.exe`, `/usr/bin/codex` and `opencode.cmd` as `claude`, `codex` and `opencode`. */
export function commandName(command: string): string {
  return basename(command).replace(/\.(?:exe|cmd|bat|ps1|com)$/i, "").toLowerCase()
}

/** The harness whose command goes by `name` (`commandName`), or undefined; the first on the list when two do (`agent`). */
export function harnessNamed(name: string): HarnessId | undefined {
  return HARNESSES.find(({ runsAs }) => runsAs.executables.includes(name))?.provider
}

/** The harness a program by another name starts given these arguments (`cursor agent`, `runsAs.launchers`), or undefined. */
export function harnessLaunchedBy(name: string, args: readonly string[]): HarnessId | undefined {
  return HARNESSES.find(({ runsAs }) => runsAs.launchers?.some(({ program, subcommand }) => program === name && args[0] === subcommand))?.provider
}

/** The harness a program's file starts given these arguments, as itself or the file a link to it names (`cur agent`). */
export function harnessLaunchedByFile(path: string, args: readonly string[]): HarnessId | undefined {
  let real = path
  try { real = realpathSync(path) } catch { /* named as given */ }
  return harnessLaunchedBy(commandName(real), args) ?? harnessLaunchedBy(commandName(path), args)
}

/**
 * The harness a file on disk is: by the file a link to it names, as that file's name, its install's layout
 * (`runsAs.installs`) or the script it is on Node (`runsAs.scripts`), else by its own name. So Claude Code started by
 * `~/.local/share/claude/versions/2.1.354` or a link named anything is still Claude Code. Undefined for anything else.
 */
export function harnessOfFile(path: string): HarnessId | undefined {
  let real: string
  try { real = realpathSync(path) } catch { return harnessNamed(commandName(path)) }
  const name = commandName(real)
  return HARNESSES.find(({ runsAs }) => runsAs.executables.includes(name) || runsAs.installs?.test(real) || runsAs.scripts?.test(real))?.provider
    ?? harnessNamed(commandName(path))
}

/**
 * The harness a launch starts, from its command and arguments: a command by a harness's name, a path to a harness's
 * file (`harnessOfFile`), a program that starts one given its first argument, by name or by the file a link names
 * (`harnessLaunchedBy`, `harnessLaunchedByFile`), or Node given a
 * harness's script. Undefined for anything else.
 */
export function harnessOfLaunch(command: string, args: readonly string[], cwd: string | undefined): HarnessId | undefined {
  const path = /[\\/]/.test(command) ? resolve(cwd ?? process.cwd(), command) : undefined
  const harness = path ? harnessOfFile(path) ?? harnessLaunchedByFile(path, args) : harnessNamed(commandName(command)) ?? harnessLaunchedBy(commandName(command), args)
  if (harness) return harness
  for (const arg of args) {
    const script = HARNESSES.find(({ runsAs }) => runsAs.scripts?.test(arg))?.provider
    if (script) return script
  }
  return undefined
}
