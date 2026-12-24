import { readFileSync, realpathSync } from "node:fs"
import { homedir, userInfo } from "node:os"
import { resolve } from "node:path"
import { parse as parseJsonc } from "jsonc-parser"
import { parse as parseToml } from "smol-toml"
import { z } from "zod"
import { onMac, onWindows } from "../base/platform.js"

/**
 * A sealed host: one a test, a bench or a development world starts, with `MAKO_SEALED=1` in its environment. It starts
 * a harness for a session, a run or a utility call only when the harness's model is on this computer (a stand-in) and
 * the launch's home isn't the real user's own. The variable passes through whatever starts the host (a wrapper, a
 * shell, Electron, a packaged app), which a check of the command that started it could not follow. The person's own
 * host never has it, and costs one test of a field per launch.
 */
export const SEALED_VARIABLE = "MAKO_SEALED"

/** What a harness's launch is read from: its environment, its working folder and the home it runs in. */
export interface SealedLaunch {
  env: NodeJS.ProcessEnv
  cwd?: string
  home: string
}

/**
 * Where a harness sends its model's requests, read as the harness reads it: its environment and the settings files in
 * the home and folder it runs in. A hosted service is named in words; a stand-in is a URL on this computer.
 */
export interface ModelEndpoint {
  /** Where it reads its endpoint from, in a sentence, for the harness contract. */
  via: string
  read(launch: SealedLaunch): ModelPlace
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

/** `path` as one folder, whatever names it: a link resolved, and the case folded where the file system ignores it. */
function sameFolder(path: string): string {
  let real = resolve(path)
  try { real = realpathSync(real) } catch { /* a folder that isn't there yet is named as given */ }
  return onMac() || onWindows() ? real.toLowerCase() : real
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
  if (isUsersHome(home))
    return `A sealed host (${SEALED_VARIABLE}=1) doesn't start ${provider} in the user's own home (${home}): a test, bench or development world gives it a home of its own.`
  if (!endpoint) return `A sealed host (${SEALED_VARIABLE}=1) can't tell where ${provider}'s model is, so it doesn't start it.`
  const place = endpoint.read({ ...launch, home })
  if (place.here) return undefined
  return `A sealed host (${SEALED_VARIABLE}=1) starts ${provider} only on a model on this computer; this launch sends its prompts to ${place.at}. Point it at a stand-in.`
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
