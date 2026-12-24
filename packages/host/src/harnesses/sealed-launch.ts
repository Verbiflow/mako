import { existsSync, readFileSync, realpathSync } from "node:fs"
import { homedir, userInfo } from "node:os"
import { dirname, join, resolve } from "node:path"
import { parse as parseJsonc } from "jsonc-parser"
import { parse as parseToml } from "smol-toml"
import { z } from "zod"
import { onMac, onWindows } from "../base/platform.js"
import { HARNESS_RUNS_AS } from "./runs-as.js"

/**
 * A sealed host: one a test, a bench or a development world starts, with `MAKO_SEALED=1` in its environment. It starts
 * a harness only when the harness's model is on this computer (a stand-in) and the launch's home isn't the real user's
 * own: every launch, for a session, a run, a utility call, a sign-in or a reading of its models or usage. The variable
 * passes through whatever starts the host (a wrapper, a shell, Electron, a packaged app), which a check of the command
 * that started it could not follow. The person's own host never has it, and costs one test of a field per launch.
 */
export const SEALED_VARIABLE = "MAKO_SEALED"

/** Whether this process is a sealed host's. */
export function sealedHost(): boolean {
  return process.env[SEALED_VARIABLE] === "1"
}

/** What a harness's launch is read from: its environment, its working folder, the home it runs in and its arguments. */
export interface SealedLaunch {
  env: NodeJS.ProcessEnv
  cwd?: string
  home: string
  /** Its command line after the executable, where a harness takes settings over its files'; a host's own reads none. */
  args?: readonly string[]
}

/**
 * Where a harness sends its model's requests, read as the harness reads it: its environment, its command line and the
 * settings files in the home and folder it runs in. A hosted service is named in words; a stand-in is a URL on this
 * computer. A sealed host and a script's launch guard (`scripts/lib/harness-launch-guard.mjs`) both read it.
 */
export interface ModelEndpoint {
  /** Where it reads its endpoint from, in a sentence, for the harness contract. */
  via: string
  read(launch: SealedLaunch): ModelPlace
}

/** A variable that names one of a harness's folders, and where that folder is in a home by default. */
export interface HarnessFolder {
  variable: string
  inHome: readonly string[]
}

/**
 * What tells a launch of a harness apart and what signs it in, declared by the harness (`HarnessDefinition.runsAs`):
 * the names its command goes by, the script it is when Node runs it, the variables that name its folders, and the
 * variables that sign it, or a model provider it uses, in or say where its model is. A script's launch guard knows a
 * harness's launch by these, a sealed host knows the user's own home by its folders, and a run kept off the person's
 * accounts takes none of its variables (`scripts/lib/account-variables.mjs`). Data only, so a script reads it without
 * loading the rest of the host.
 */
export interface HarnessRunsAs {
  executables: readonly string[]
  scripts?: RegExp
  folders: readonly HarnessFolder[]
  accountVariables: RegExp
}

/** Where a launch's model is: the URL or service, and whether it's on this computer. */
export interface ModelPlace {
  at: string
  here: boolean
}

/** A URL or a hosted service by name, placed: here only when it's a URL on this computer. */
export function placed(at: string): ModelPlace {
  return { at, here: onThisComputer(at) }
}

/** Whether `endpoint` is a URL on this computer: a loopback address, as every stand-in model listens on. */
export function onThisComputer(endpoint: string): boolean {
  const url = URL.parse(endpoint)
  if (!url) return false
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase()
  return host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host)
}

/** `path` as one file or folder, whatever names it: a link resolved, and the case folded where the file system ignores it. */
export function sameFolder(path: string): string {
  let real = resolve(path)
  try { real = realpathSync(real) } catch { /* one that isn't there yet is named as given */ }
  return onMac() || onWindows() ? real.toLowerCase() : real
}

/** The real user's own home and each harness's folder in it, by the variable that names it; read once. */
let usersFolders: [string, string][] | undefined
function personsFolders(): [string, string][] {
  if (usersFolders) return usersFolders
  const home = userInfo().homedir
  const folders = [...HARNESS_RUNS_AS.values()].flatMap((runsAs) => runsAs.folders)
  usersFolders = [["HOME", sameFolder(home)], ["USERPROFILE", sameFolder(home)], ...folders.map(({ variable, inHome }): [string, string] => [variable, sameFolder(join(home, ...inHome))])]
  return usersFolders
}

/**
 * The variable that puts a launch in the real user's own home, or nothing: its `HOME` or `USERPROFILE`, or a harness's
 * folder in that home (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `XDG_CONFIG_HOME` and the rest each harness declares). A
 * launch with neither `HOME` nor `USERPROFILE` runs in it too. On Windows a launch given a `HOME` of its own still finds
 * the user's profile through `USERPROFILE`, so each is checked.
 */
export function inUsersHome(env: NodeJS.ProcessEnv): string | undefined {
  if (!env.HOME && !env.USERPROFILE) return "HOME"
  return personsFolders().find(([variable, folder]) => env[variable] && sameFolder(env[variable]) === folder)?.[0]
}

/** Whether `home` is the real user's own home, however it's named. */
export function isUsersHome(home: string): boolean {
  return sameFolder(home) === sameFolder(userInfo().homedir)
}

/** The home a launch runs in: its `HOME` (`USERPROFILE` on Windows), else this process's. */
export function launchHome(env: NodeJS.ProcessEnv): string {
  return env.HOME || env.USERPROFILE || homedir()
}

/** Why a sealed host doesn't start `provider` with this launch, or nothing when it may. */
export function sealedRefusal(provider: string, endpoint: ModelEndpoint | undefined, launch: Omit<SealedLaunch, "home">): string | undefined {
  const home = launchHome(launch.env)
  const own = inUsersHome(launch.env)
  if (own)
    return `A sealed host (${SEALED_VARIABLE}=1) doesn't start ${provider} in the user's own home (its ${own}): a test, bench or development world gives it a home of its own.`
  if (!endpoint) return `A sealed host (${SEALED_VARIABLE}=1) can't tell where ${provider}'s model is, so it doesn't start it.`
  const place = endpoint.read({ ...launch, home })
  if (place.here) return undefined
  return `A sealed host (${SEALED_VARIABLE}=1) starts ${provider} only on a model on this computer; this launch sends its prompts to ${place.at}. Point it at a stand-in.`
}

/**
 * The check where a harness starts outside `HarnessAccounts.launch` (the Cursor SDK's child, Claude's usage probe):
 * throws in a sealed host when `sealedRefusal` would refuse. The person's host reads one variable.
 */
export function assertSealedLaunch(provider: string, endpoint: ModelEndpoint, launch: Omit<SealedLaunch, "home">): void {
  if (!sealedHost()) return
  const refusal = sealedRefusal(provider, endpoint, launch)
  if (refusal) throw new Error(refusal)
}

/** The value after `name` on a command line (`--model x`, `--model=x`, or one of several names). */
export function flag(args: readonly string[] | undefined, ...names: string[]): string | undefined {
  for (const [index, arg] of (args ?? []).entries()) {
    for (const name of names) {
      if (arg === name) return args?.[index + 1]
      if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1)
    }
  }
  return undefined
}

/** Each folder from the repository `folder` is in (the nearest with `.git`) down to `folder`; `folder` alone outside one. */
export function foldersDownTo(folder: string): string[] {
  const chain = [resolve(folder)]
  let at = resolve(folder)
  while (!existsSync(join(at, ".git")) && dirname(at) !== at) {
    at = dirname(at)
    chain.unshift(at)
  }
  return existsSync(join(at, ".git")) ? chain : [resolve(folder)]
}

/** The text of a settings file, or nothing when it can't be read. */
export function settingsText(path: string | undefined): string | undefined {
  if (!path) return undefined
  try { return readFileSync(path, "utf8") } catch { return undefined }
}

/** A setting that is non-empty text; anything else a settings file holds there reads as nothing. */
export const Setting = z.lazy(() => z.string().min(1).optional().catch(undefined))

/** `value` when it's non-empty, else nothing. */
export function text(value: string | undefined): string | undefined {
  return value || undefined
}

/**
 * A JSON or JSONC settings file read through `schema`, whose every field falls back to nothing (`Setting`, `.catch`):
 * what a settings file holds is whatever was written there, and a file that isn't there reads as an empty one.
 */
export function jsoncSettings<T>(path: string | undefined, schema: z.ZodType<T>): T {
  return jsoncContent(settingsText(path), schema)
}

/** JSONC text read through `schema`, as `jsoncSettings` reads a file. */
export function jsoncContent<T>(source: string | undefined, schema: z.ZodType<T>): T {
  return schema.parse(source === undefined ? {} : parseJsonc(source) ?? {})
}

/** A TOML settings file read through `schema`, as `jsoncSettings` reads JSON; one that doesn't parse reads as empty. */
export function tomlSettings<T>(path: string | undefined, schema: z.ZodType<T>): T {
  const source = settingsText(path)
  if (source === undefined) return schema.parse({})
  try { return schema.parse(parseToml(source)) } catch { return schema.parse({}) }
}

/**
 * Settings a command line gives as dotted keys (`-c model_providers.local.base_url="http://…"`), read as the TOML they
 * are through `schema`: each value as TOML when it is, else as the bare word; ones that don't parse together read as none.
 */
export function tomlOverrides<T>(pairs: readonly (readonly [string, string])[], schema: z.ZodType<T>): T {
  const literal = (value: string) => {
    try {
      parseToml(`v = ${value}`)
      return value
    } catch {
      return JSON.stringify(value)
    }
  }
  try { return schema.parse(parseToml(pairs.map(([key, value]) => `${key} = ${literal(value)}`).join("\n"))) } catch { return schema.parse({}) }
}
