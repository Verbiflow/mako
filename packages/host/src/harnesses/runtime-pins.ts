import { hostCommand } from "../base/host-command.js"
import { publishFile } from "../base/published-files.js"
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { mkdir, readdir, readFile, rename, rm } from "node:fs/promises"
import { arch, homedir, platform } from "node:os"
import { delimiter, join } from "node:path"
import { z } from "zod"
import { hostLog, hostWarn } from "../base/host-log.js"
import { chooseRuntime, RuntimeChoiceSchema, type RuntimeChoice, type WantedRuntimes } from "../contracts/harness-runtimes.js"
import type { HarnessVersions } from "../contracts/harness-versions.js"


/**
 * The builds of harnesses a cloud machine runs beside its image's, one per Thread's harness, chosen as the Thread
 * arrives (`chooseRuntime`) and kept for as long as the machine has it: a pinned harness's every launch, discovery and
 * restore here is that build's. Each build lives in a folder of its own, `<harness>/<version>`, under the machine's
 * runtimes folder or one its image filled ahead (`prebaked`), complete once its `runtime.json` names its executable;
 * an install writes beside it and renames into place, so a half-written one is never taken.
 *
 * Each harness that can be pinned says how its builds are installed (`ProviderUpdateSource.runtimeKit`, in its folder's
 * `runtime-kit.ts`): the cloud's image record lists those harnesses as the ones its machines follow a device in.
 * Nothing here runs on a person's own computer: only a cloud machine's host makes one.
 */

/** How one harness's builds are put in place, and how a launch is pointed at one. */
export interface RuntimeKit {
  /** Installs `version` into the empty folder `dir`; the executable's path, relative to `dir`. */
  install(version: string, dir: string, signal: AbortSignal): Promise<string>
  /** `env` with the launch pointed at `executable` rather than the build it would find. */
  apply(executable: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv
  /**
   * Whether `version` can still be installed, asked by a device before it moves a Thread, for a vendor that withdraws
   * old builds (Devin): one that can't runs the image's build, which the device says before the move. Absent: always.
   */
  available?(version: string, signal: AbortSignal): Promise<boolean>
}

const RuntimeFileSchema = z.object({ harness: z.string(), version: z.string(), executable: z.string(), installedAt: z.number(), ms: z.number().optional() })
const PinsFileSchema = z.object({ version: z.literal(1), choices: z.record(z.string(), RuntimeChoiceSchema), suggested: z.record(z.string(), z.string().nullable()).optional() })

/** Installs `specs` into `dir` as a prefix of its own, no package's scripts run: what each kit unpacks itself. */
export async function npmRuntimeInstall(specs: readonly string[], dir: string, signal: AbortSignal): Promise<void> {
  await hostCommand("npm", ["install", "--prefix", dir, "--ignore-scripts", "--no-audit", "--no-fund", "--no-save", "--omit=dev", "--loglevel=error", ...specs], {
    cwd: dir, signal, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, npm_config_prefix: dir, npm_config_update_notifier: "false" },
  })
}

/**
 * The first executable among a package's per-platform folders under `node_modules/<scope>` named `<base>` or a
 * variant of it (`-baseline`, `-musl`), the plain one first, that answers `--version` here: a musl or baseline build
 * installed beside the plain one runs only where its libc or CPU does. `inside` is its path within the folder.
 */
export async function runnablePlatformBuild(dir: string, scope: string, base: string, inside: string, signal: AbortSignal): Promise<string> {
  const names = await readdir(join(dir, "node_modules", scope)).catch((): string[] => [])
  const folders = names.filter((name) => name === base || name.startsWith(`${base}-`)).sort((a, b) => (a === base ? -1 : b === base ? 1 : a.length - b.length || a.localeCompare(b)))
  for (const folder of folders) {
    const candidate = join("node_modules", scope, folder, inside)
    if (!existsSync(join(dir, candidate)) || !(await hostCommand(join(dir, candidate), ["--version"], { signal, timeout: 30_000 }).then(() => true, () => false))) continue
    // npm installs every variant whose OS and CPU match (OpenCode's four on Linux x64, 275 MB each); the rest go.
    await Promise.all(folders.filter((other) => other !== folder).map((other) => rm(join(dir, "node_modules", scope, other), { recursive: true, force: true })))
    return candidate
  }
  throw new Error(`no build of ${scope}/${base} runs on ${platform()} ${arch()} (found ${folders.join(", ") || "none"})`)
}

/** A kit's `apply` that names the build in one environment variable, which the harness's launch reads first. */
export function namedBy(variable: string): RuntimeKit["apply"] {
  return (executable, env) => ({ ...env, [variable]: executable })
}

/**
 * The folders a machine's image filled with builds ahead (`MAKO_PREBAKED_RUNTIMES`, separated as `PATH` is): by default
 * the one the host image's build fills (`scripts/linux-host/prebake-runtimes.mjs`).
 */
export function prebakedRuntimes(env: NodeJS.ProcessEnv = process.env): string[] {
  const named = env.MAKO_PREBAKED_RUNTIMES
  return named ? named.split(delimiter).filter(Boolean) : [join(homedir(), ".local", "share", "mako-runtimes")]
}

/** A build in place: the folder it's in and its executable. */
type Installed = { version: string; executable: string; ms?: number; prebaked?: true }

export type RuntimePinsOptions = {
  /** Where this machine installs builds, and keeps which it chose (`pins.json`). */
  folder: string
  /** Folders the image filled with builds ahead (the last few releases of each harness), read before installing. */
  prebaked?: string[]
  versions(harness: string): HarnessVersions | undefined
  /** How a harness's builds are installed here (`ProviderUpdateSource.runtimeKit`), or nothing for one whose image build always runs. */
  kit(harness: string): RuntimeKit | undefined
}

export class RuntimePins {
  readonly #options: RuntimePinsOptions
  readonly #choices = new Map<string, RuntimeChoice>()
  /** The versions the account's devices run, given with the machine's sign-ins (`CloudSignIn.version`): a Thread started here runs them. */
  readonly #suggested = new Map<string, string | null>()
  readonly #installs = new Map<string, Promise<Installed | null>>()
  readonly #ready = new Map<string, Installed>()

  constructor(options: RuntimePinsOptions) {
    this.#options = options
    try {
      const saved = PinsFileSchema.parse(JSON.parse(readFileSync(this.#file, "utf8")))
      for (const [harness, choice] of Object.entries(saved.choices)) this.#choices.set(harness, choice)
      for (const [harness, version] of Object.entries(saved.suggested ?? {})) this.#suggested.set(harness, version)
    } catch {
      // None chosen yet, or a file this build can't read: nothing is pinned.
    }
    // Builds this machine had in place before it restarted are taken again as they're found.
    for (const choice of this.#choices.values()) if (choice.kind === "pinned") void this.#prepare(choice)
  }

  get #file(): string {
    return join(this.#options.folder, "pins.json")
  }

  /**
   * Each harness's build for a device on `wanted`, chosen once: a harness chosen before keeps its choice, whatever is
   * asked now. Resolves once every pinned build is in place, or, where one couldn't be installed, with the image's as
   * a fallback saying why.
   */
  async choose(wanted: WantedRuntimes): Promise<Record<string, RuntimeChoice>> {
    let changed = false
    for (const [harness, version] of Object.entries(wanted)) {
      if (this.#choices.has(harness)) continue
      const choice = chooseRuntime(harness, version, this.#options.versions(harness), this.#options.kit(harness) !== undefined)
      if (choice.kind === "image" && choice.why === "unnamed" && !choice.version) continue
      this.#choices.set(harness, choice)
      changed = true
      hostLog("runtimes", "a harness build was chosen for this Thread", { harness, kind: choice.kind, version: choice.version, ...choice.kind === "fallback" && { wanted: choice.wanted, why: choice.why } })
    }
    if (changed) await this.#save()
    const settled = await Promise.all(Object.keys(wanted).map(async (harness): Promise<[string, RuntimeChoice] | null> => {
      const choice = this.#choices.get(harness)
      if (!choice) return null
      if (choice.kind !== "pinned") return [harness, choice]
      return [harness, await this.#settle(choice)]
    }))
    return Object.fromEntries(settled.filter((each): each is [string, RuntimeChoice] => each !== null))
  }

  /**
   * The versions the account's devices run, as the account gives them with the machine's sign-ins (`CloudSignIn.version`): what a harness runs
   * here when its Thread started in the cloud, chosen at its first start (`ensure`). A Thread that arrives from a device
   * chooses that device's instead, before anything starts.
   */
  async suggest(wanted: WantedRuntimes): Promise<void> {
    let changed = false
    for (const [harness, version] of Object.entries(wanted)) {
      if (this.#suggested.get(harness) === version) continue
      this.#suggested.set(harness, version)
      changed = true
    }
    if (changed) await this.#save()
  }

  /**
   * Before a start of `harness`: its build chosen, from what the account's devices run when nothing chose one yet,
   * and in place. A start waits for an install of the device's build (a few seconds) rather than run another.
   */
  async ensure(harness: string): Promise<void> {
    if (!this.#choices.has(harness) && this.#suggested.has(harness)) await this.choose({ [harness]: this.#suggested.get(harness) ?? null })
    await this.prepared(harness)
  }

  /** Once `harness`'s pinned build is in place, or it fell back: what a restore and a launch of it wait for. */
  async prepared(harness: string): Promise<void> {
    const choice = this.#choices.get(harness)
    if (choice?.kind === "pinned") await this.#settle(choice)
  }

  /** The version a pinned harness runs here, once its build is in place. */
  version(harness: string): string | undefined {
    return this.#ready.get(harness)?.version
  }

  /** What was chosen for each harness. */
  choices(): Record<string, RuntimeChoice> {
    return Object.fromEntries(this.#choices)
  }

  /** `env` pointed at `harness`'s pinned build, or as it is. */
  apply(harness: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const ready = this.#ready.get(harness)
    const kit = this.#options.kit(harness)
    return ready && kit ? kit.apply(ready.executable, env) : env
  }

  /**
   * Puts `version` of `harness` in place in this machine's folder ahead of any Thread (an image's build filling its
   * prebaked folder): the folder it's in.
   */
  async install(harness: string, version: string): Promise<Installed> {
    const kit = this.#options.kit(harness)
    if (!kit) throw new Error(`Mako can't install builds of ${harness}`)
    return this.#installInto(this.#options.folder, harness, version, kit)
  }

  /** A pinned choice once its install settled: still pinned, or fallen back to the image's. */
  async #settle(choice: Extract<RuntimeChoice, { kind: "pinned" }>): Promise<RuntimeChoice> {
    const installed = await this.#prepare(choice)
    if (installed) return choice
    const current = this.#choices.get(choice.harness)
    return current ?? choice
  }

  #prepare(choice: Extract<RuntimeChoice, { kind: "pinned" }>): Promise<Installed | null> {
    const key = `${choice.harness}\n${choice.version}`
    let installing = this.#installs.get(key)
    if (!installing) {
      installing = this.#find(choice.harness, choice.version).then(async (found) => {
        const kit = this.#options.kit(choice.harness)
        if (found) return found
        if (!kit) throw new Error(`Mako can't install builds of ${choice.harness}`)
        return this.#installInto(this.#options.folder, choice.harness, choice.version, kit)
      }).then((installed) => {
        this.#ready.set(choice.harness, installed)
        hostLog("runtimes", "a harness build is in place", { harness: choice.harness, version: installed.version, how: installed.prebaked ? "prebaked" : installed.ms === undefined ? "installed before" : "installed", ...installed.ms !== undefined && { ms: installed.ms } })
        return installed
      }, async (error: Error) => {
        const versions = this.#options.versions(choice.harness)
        const fallback: RuntimeChoice = { kind: "fallback", harness: choice.harness, version: versions?.tested ?? "", wanted: choice.version, why: `its build couldn't be installed here: ${error.message}` }
        this.#choices.set(choice.harness, fallback)
        await this.#save().catch(() => undefined)
        hostWarn("runtimes", "a harness build couldn't be put in place; the image's runs", { harness: choice.harness, wanted: choice.version, error: error.message })
        return null
      })
      this.#installs.set(key, installing)
    }
    return installing
  }

  /** A complete build of `version` already in this machine's folder or a prebaked one. */
  async #find(harness: string, version: string): Promise<Installed | null> {
    for (const [root, prebaked] of [[this.#options.folder, false], ...(this.#options.prebaked ?? []).map((folder) => [folder, true] as const)] as const) {
      const dir = join(root, harness, version)
      const file = await readFile(join(dir, "runtime.json"), "utf8").catch(() => null)
      const parsed = file === null ? undefined : RuntimeFileSchema.safeParse(JSON.parse(file)).data
      if (parsed && existsSync(join(dir, parsed.executable))) return { version, executable: join(dir, parsed.executable), ...prebaked && { prebaked: true } }
    }
    return null
  }

  async #installInto(root: string, harness: string, version: string, kit: RuntimeKit): Promise<Installed> {
    const began = performance.now()
    const dir = join(root, harness, version)
    const partial = join(root, harness, `.${version}-${randomUUID().slice(0, 8)}`)
    await mkdir(partial, { recursive: true })
    try {
      const executable = await kit.install(version, partial, AbortSignal.timeout(5 * 60_000))
      const ms = Math.round(performance.now() - began)
      await publishFile(join(partial, "runtime.json"), JSON.stringify({ harness, version, executable, installedAt: Date.now(), ms }))
      await rm(dir, { recursive: true, force: true })
      await rename(partial, dir)
      return { version, executable: join(dir, executable), ms }
    } catch (error) {
      await rm(partial, { recursive: true, force: true })
      throw error
    }
  }

  async #save(): Promise<void> {
    await publishFile(this.#file, JSON.stringify({ version: 1, choices: Object.fromEntries(this.#choices), suggested: Object.fromEntries(this.#suggested) }))
  }
}
