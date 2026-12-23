import { existsSync, readFileSync } from "node:fs"
import { homedir, userInfo } from "node:os"
import { basename, dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { z } from "zod"
import { BuildMetadataSchema, type BuildMetadata } from "./build-identity.js"
import { nodePlatform } from "./platform.js"

/**
 * Where the host runs and what it is, from its files and environment alone, so
 * the answer is the same under Electron, under Electron's Helper in Node mode
 * and under Node on Linux. Electron's `app.getPath`, `getAppPath`,
 * `getVersion` and `isPackaged` gave these before; the host reads them here.
 */
export interface HostEnvironment {
  /** This host's data: every store, log and lock. Electron called it `userData`. */
  readonly dataRoot: string
  /** The installed app's data root, which a profile's host is told apart from. */
  readonly defaultDataRoot: string
  /** The folder every profile's data root sits in. Electron called it `appData`. */
  readonly appData: string
  /** The app's own files: a checkout's root, or the bundle's `app.asar`. */
  readonly appRoot: string
  /**
   * The name Electron gives the app: the manifest's productName, else its
   * name. Its data folder and its keychain items (`safeStorage`'s, and each
   * binary's wrapping key) are named after it.
   */
  readonly appName: string
  readonly version: string
  /** What a packaged build was stamped with; a checkout has none of it. */
  readonly build: BuildMetadata
  /** Running from an installed bundle rather than a checkout. */
  readonly packaged: boolean
  /** A checkout's host, unless `MAKO_PROD` asks it to behave as installed. */
  readonly development: boolean
  /** The named profile; empty for the installed app's own data. */
  readonly profile: string
  /** What every host of this user shares, like saved keys: see {@link userRootFor}. */
  readonly userRoot: string
  /**
   * Its user root is its own data root, apart from the person's `~/.mako`:
   * a test's, a proof's or a `--sandbox` desk's host. Everything Mako keeps per user stays in it,
   * and it shares no process of the person's Mako either: no sync daemon at
   * login, no shared catalog reader. A cloud machine's root is its user's
   * `~/.mako`, so it isn't isolated.
   */
  readonly isolated: boolean
}

/**
 * Where a prompt's attachments are staged, in a user root: the files the window hands its agent, which each harness
 * lets its agent read unasked (`AcpLaunchOptions.attachments`) and nothing else in the folder holds.
 */
export function stagedAttachmentsFolder(userRoot: string): string {
  return join(userRoot, "attachments")
}

/**
 * `folder` as a harness's permission rule can name it, or undefined where it can't be named literally: a character a
 * rule reads as a glob or as the rule's own syntax would widen it or break it, so no grant is made.
 */
export function ruleFolder(folder: string | undefined): string | undefined {
  return folder && !/[*?[\]{}()!,"'\\]/.test(folder) ? folder : undefined
}

/** The installed app's, `dev`'s and a fixture desk's roots: in the person's home, only their hosts share `~/.mako`. */
const SHARING_PROFILE_ROOT = /^mako(?:-dev|-fixture-.+)?$/i

/** The account's home, whatever `HOME` says; `MAKO_PERSON_HOME` stands another in for a test, only isolating more. */
export function personsHome(env: NodeJS.ProcessEnv = process.env): string {
  if (env.MAKO_PERSON_HOME) return resolve(env.MAKO_PERSON_HOME)
  try {
    return resolve(userInfo().homedir)
  } catch {
    return resolve(homedir())
  }
}

/**
 * `~/.mako`, or the host's own root: a sandbox's or proof's in the person's home keeps its own, so it leaves nothing
 * in theirs; in a home a test made, every profile is that stand-in's. The root's place decides, not `MAKO_DATA_ROOT`.
 */
export function userRootFor({ dataRoot, appData, home, person = personsHome() }: { dataRoot: string; appData: string; home: string; person?: string }): string {
  const root = resolve(dataRoot)
  const applications = resolve(appData)
  if (root !== applications && !root.startsWith(applications + sep)) return root
  if (resolve(home) !== person) return join(home, ".mako")
  return dirname(root) === applications && SHARING_PROFILE_ROOT.test(basename(root)) ? join(home, ".mako") : root
}

export function dataKeyPath(userRoot: string): string {
  return join(userRoot, "secrets", "data-key")
}

interface HostEnvironmentInput {
  env: NodeJS.ProcessEnv
  appRoot: string
  platform: NodeJS.Platform
  home: string
}

const ManifestSchema = BuildMetadataSchema.extend({ name: z.string().min(1), productName: z.string().min(1).optional(), version: z.string().min(1) })
const ProfileSchema = z.string().regex(/^[a-zA-Z0-9_.-]{1,80}$/, "A Mako profile name is letters, digits, dots, dashes and underscores, up to 80")

/** Marks what a provider started (`ProviderGroups`); no KEY, SECRET or TOKEN in it, which a shell policy drops. */
export const PROVIDER_MARK = "MAKO_STARTED_BY"

/** Electron's `appData`: the per-user folder applications keep their data in. */
export function appDataFor(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv): string {
  if (platform === "darwin") return join(home, "Library", "Application Support")
  if (platform === "win32") return env.APPDATA ?? join(home, "AppData", "Roaming")
  return env.XDG_CONFIG_HOME ?? join(home, ".config")
}

/**
 * A packaged app keeps itself in `app.asar`, or `app` when unpacked: a Mac bundle's in `Contents/Resources`, a Windows
 * install's in `resources` beside `Mako.exe`.
 */
function bundled(appRoot: string, platform: NodeJS.Platform): boolean {
  return basename(dirname(appRoot)) === (platform === "win32" ? "resources" : "Resources") && /^app(\.asar)?$/.test(basename(appRoot))
}

export function resolveHostEnvironment({ env, appRoot, platform, home }: HostEnvironmentInput): HostEnvironment {
  const { name, productName, version, ...build } = ManifestSchema.parse(JSON.parse(readFileSync(join(appRoot, "package.json"), "utf8")))
  const packaged = bundled(appRoot, platform)
  const development = !packaged && !env.MAKO_PROD
  const profile = env.MAKO_PROFILE ? ProfileSchema.parse(env.MAKO_PROFILE) : development ? "dev" : ""
  const appData = appDataFor(platform, home, env)
  const appName = productName ?? name
  const defaultDataRoot = join(appData, appName)
  const dataRoot = env.MAKO_DATA_ROOT
    ? resolve(env.MAKO_DATA_ROOT)
    : profile ? `${defaultDataRoot}-${profile}` : defaultDataRoot
  const userRoot = userRootFor({ dataRoot, appData, home, person: personsHome(env) })
  return { dataRoot, defaultDataRoot, appData, appRoot, appName, version, build, packaged, development, profile, userRoot, isolated: userRoot !== join(home, ".mako") }
}

/** The package a module was built into: the nearest folder above it with a `package.json`, as Node looks a package up. */
export function appRootOf(moduleDirectory: string): string {
  for (let directory = resolve(moduleDirectory); ; directory = dirname(directory)) {
    if (existsSync(join(directory, "package.json"))) return directory
    if (dirname(directory) === directory) throw new Error(`No package.json above ${moduleDirectory}`)
  }
}

/**
 * The app the package a module was built into is installed in: the package
 * above that one, which is where Node puts a dependency (the bundle's
 * `app.asar/node_modules/@mako/host`) and a workspace keeps its packages (a
 * checkout's `packages/host`).
 */
export function installedAppRoot(moduleDirectory: string): string {
  return appRootOf(dirname(appRootOf(moduleDirectory)))
}

/**
 * This process's environment, from its variables and the app it was
 * installed in. A process's start-up resolves it once and hands it to
 * everything it builds; nothing reads it for itself.
 */
export function processHostEnvironment(env: NodeJS.ProcessEnv = process.env): HostEnvironment {
  return Object.freeze(resolveHostEnvironment({
    env,
    appRoot: installedAppRoot(dirname(fileURLToPath(import.meta.url))),
    platform: nodePlatform(),
    home: homedir(),
  }))
}
