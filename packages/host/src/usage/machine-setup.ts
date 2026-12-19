import { localWords } from "@mako/protocol/computer-words"
import { createHash, randomUUID } from "node:crypto"
import { createReadStream, existsSync, realpathSync } from "node:fs"
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { Readable } from "node:stream"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { hostSpawn } from "../base/host-command.js"
import { onMac } from "../base/platform.js"
import { childInput, endChildInput } from "@mako/sessions/child-input"
import type { HostLogFields } from "../base/host-log.js"
import type { MachineSetup, MachineSetupFix, MachineSetupInput, MachineSetupProblem, MachineSetupState, MachineSetupStep } from "../contracts/machine-setups.js"

export type { MachineSetup, MachineSetupFix, MachineSetupInput, MachineSetupProblem, MachineSetupState, MachineSetupStep }

/**
 * Setting up a Linux machine of the person's own as a device of their account, from this Mac, over SSH: the one way
 * Settings › Devices, an agent's `machine` tool and `mako-host machine add` all take (`MachineSetups`). It needs only
 * that the person can `ssh` there with a key (no password typed, no root), and it carries everything else:
 *
 * - Node, as Mako's Linux image runs it (`MACHINE_NODE`, runtime/host/Dockerfile's), pointer-compressed on arm64 too
 *   where the machine's glibc runs that build (`machineNodeBuild`), checked by its sha256;
 * - this Mac's own host build (`packedBuild`: the lockfile and each workspace's files, as scripts/linux-host/prepare.mjs
 *   gives the image), installed there by `npm ci` for the machine's own system, so its host is the Mac's to the commit;
 * - the join: the machine shows a code, which the person approves on the account's own page, signed in, exactly as
 *   `mako-host join` asks. Nothing here, nor the agent who asked, can approve it;
 * - bubblewrap, which Codex's sandbox runs commands under, by the machine's package manager where its user is root or
 *   sudo asks no password (the one thing done as root, and only then);
 * - the host as a systemd user service (or a process where there's no user systemd), and the harnesses asked for,
 *   installed through that host as Settings › Harnesses installs them.
 *
 * Running it again on the same machine updates its host to this Mac's build and keeps its device: the build is laid out
 * beside the running host, which moves to it once no turn runs there (`MachineSetupUpdate`), never in the middle of one.
 * Such a machine follows this Mac, never the published Linux release (`follows` in its layout, docs/linux-device.md).
 */

/**
 * Node as the host runs it on Linux, as the image installs it (runtime/host/Dockerfile): x64 is Node's
 * pointer-compressed build, as the Mac runs inside Electron's Helper, arm64 Node's own. Node's arm64 pointer-compressed
 * build is built against glibc 2.38 (Ubuntu 24.04, Debian 13; the image is Debian 12): a machine whose glibc runs it
 * runs it, and on arm64 Debian 13 it held an idle host in 182 MB where Node's own held 230 (PSS, 2026-12-06).
 */
export const MACHINE_NODE = {
  version: "24.23.0",
  x64: {
    url: "https://unofficial-builds.nodejs.org/download/release/v24.23.0/node-v24.23.0-linux-x64-pointer-compression.tar.gz",
    sha256: "ba2a27957230a421e4b7fa54a9622940802fe8a994093f49abf90a90aa9e9bb1",
  },
  arm64: {
    url: "https://nodejs.org/dist/v24.23.0/node-v24.23.0-linux-arm64.tar.gz",
    sha256: "bf65da170e4379961830989f2ae8e56cc537797ff836568da955ea66a267a7fd",
  },
  arm64PointerCompressed: {
    url: "https://unofficial-builds.nodejs.org/download/release/v24.23.0/node-v24.23.0-linux-arm64-pointer-compression.tar.gz",
    sha256: "5dba1c53ccc8baa9c9a1dae788b7b6fc72144fce1f607b03f4ca782cefff7b15",
    glibc: [2, 38],
  },
} as const

/** Node 24's Linux builds need glibc 2.28 or later. */
const GLIBC_NEEDED = [2, 28] as const

/** One of `MACHINE_NODE`'s builds, by the name its download is kept under on this Mac. */
export interface MachineNodeBuild {
  name: string
  url: string
  sha256: string
}

/** The Node build a machine of `arch` whose glibc is `glibc` runs: pointer-compressed wherever that build runs. */
export function machineNodeBuild(arch: MachineArch, glibc: string): MachineNodeBuild {
  if (arch === "x64") return { name: "x64-pointer-compression", ...MACHINE_NODE.x64 }
  const compressed = MACHINE_NODE.arm64PointerCompressed
  if (glibcAtLeast(glibc, compressed.glibc)) return { name: "arm64-pointer-compression", url: compressed.url, sha256: compressed.sha256 }
  return { name: "arm64", ...MACHINE_NODE.arm64 }
}

export type MachineArch = "x64" | "arm64"

export interface MachineSetupDeps {
  /** A built checkout of the host this Mac runs: its lockfile and each workspace's `dist`. Undefined: none here. */
  buildRoot(): string | undefined
  /** The cloud this Mac is signed in to, which the machine joins. */
  cloud(): string | undefined
  /** Where this Mac keeps the Node builds it sends, so a second machine doesn't download them again. */
  cacheRoot: string
  /** The harnesses a machine gets when the person didn't name them. */
  harnesses?: () => Promise<readonly string[]>
  changed(setup: MachineSetup): void
  /** The SSH client; `ssh` on PATH by default. */
  ssh?: string
  log?(message: string, fields?: HostLogFields): void
}

/** A setup or a removal that stopped, and the one thing that fixes it. */
export interface MachineSetupStopped {
  problem: MachineSetupProblem
  message: string
  fix: MachineSetupFix
}

/*
 * What the machine's script says, each line parsed where it arrives (`machine-setup-script.ts`).
 */
/** What the machine's sandbox step says: bubblewrap had, installed or missing, whether this user could act as root, and whether it runs. */
const SandboxSaidSchema = z.lazy(() => z.object({ bubblewrap: z.enum(["had", "installed", "missing"]), root: z.boolean(), works: z.boolean() }))
const ProbeSchema = z.lazy(() => z.object({ os: z.string(), arch: z.string(), glibc: z.string(), systemd: z.boolean(), build: z.string(), staged: z.string().optional(), node: z.string(), host: z.string(), user: z.string() }))
const StartedSchema = z.lazy(() => z.object({ service: z.enum(["systemd", "process"]), linger: z.boolean(), update: z.enum(["restarted", "once-idle", "current"]).optional() }))
const LeftSchema = z.lazy(() => z.object({ left: z.boolean() }))
/** `mako-host join --json`: each code, then the device it joined as, or why it didn't. */
const JoinSaidSchema = z.lazy(() => z.union([
  z.object({ code: z.string(), page: z.string(), expiresAt: z.string() }),
  z.object({ joined: z.object({ id: z.string(), name: z.string() }), already: z.boolean() }),
  z.object({ failed: z.string() }),
]))
/** `mako-host harness install --json`, or the script's own line for one that didn't answer. */
const AgentSaidSchema = z.lazy(() => z.object({ harness: z.string(), outcome: z.string() }))
const ManifestSchema = z.lazy(() => z.object({ name: z.string().optional(), files: z.array(z.string()).optional() }))
const KnownMachinesSchema = z.lazy(() => z.record(z.string(), z.string()))
/** The setups that finished, by device, so a later removal knows how to reach each machine. */
const MACHINES_FILE = "machines.json"

/** A line's JSON after `prefix` (or the whole line with none), read by `schema`; undefined for any other line. */
function said<T>(lines: readonly string[], prefix: string, schema: z.ZodType<T>): T | undefined {
  for (const line of lines) {
    if (!line.startsWith(prefix)) continue
    const parsed = parsedJson(line.slice(prefix.length), schema)
    if (parsed !== undefined) return parsed
  }
  return undefined
}

function parsedJson<T>(text: string, schema: z.ZodType<T>): T | undefined {
  try {
    return schema.safeParse(JSON.parse(text)).data
  } catch {
    return undefined
  }
}

/** An SSH destination, split into what `ssh` takes: never one that starts with `-`, which ssh would read as an option. */
export function sshDestination(target: string): { destination: string; port?: number } | undefined {
  const match = /^(?:ssh:\/\/)?((?:[A-Za-z0-9._-]+@)?(?:[A-Za-z0-9][A-Za-z0-9._-]*|\[[0-9A-Fa-f:]+\]))(?::(\d{1,5}))?$/.exec(target.trim())
  if (!match) return undefined
  const port = match[2] ? Number(match[2]) : undefined
  if (port !== undefined && (port < 1 || port > 65_535)) return undefined
  return { destination: match[1]!, ...(port && { port }) }
}

/** One argument as a POSIX shell reads it back: ssh hands the remote command to the machine's shell as one string. */
export function shellWord(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`
}

/** A device name as the account takes it: a few words, no control characters. */
export function deviceNameOk(name: string): boolean {
  return /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,62}$/u.test(name)
}

export function machineArch(uname: string): MachineArch | undefined {
  if (uname === "x86_64" || uname === "amd64") return "x64"
  if (uname === "aarch64" || uname === "arm64") return "arm64"
  return undefined
}

function glibcAtLeast(version: string, [neededMajor, neededMinor]: readonly [number, number]): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number)
  return major > neededMajor || (major === neededMajor && minor >= neededMinor)
}

/** What ssh's own words on a failed connection mean, and the one thing that fixes each. */
export function sshProblem(stderr: string, destination: string): MachineSetupStopped {
  const last = stderr.trim().split("\n").filter(Boolean).at(-1) ?? ""
  if (/Permission denied \(/.test(stderr))
    return {
      problem: "ssh-key",
      message: localWords(`${destination} didn't accept this Mac's SSH key.`),
      fix: { kind: "run", line: `ssh-copy-id ${destination}`, why: localWords("Adds this Mac's key there. It asks for the machine's password once.") },
    }
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/.test(stderr))
    return {
      problem: "ssh-host-key",
      message: localWords(`${destination} answered with a different identity than when this Mac last connected, so Mako stopped.`),
      fix: { kind: "run", line: `ssh ${destination}`, why: "Connect once yourself to check it's the machine you mean." },
    }
  if (/Could not resolve hostname|Name or service not known|nodename nor servname/.test(stderr)) return { problem: "unreachable", message: localWords(`This Mac can't find ${destination}.`), fix: { kind: "retry" } }
  if (/timed out|No route to host|Connection refused|Network is unreachable|Connection closed|Connection reset/.test(stderr))
    return { problem: "unreachable", message: localWords(`This Mac can't reach ${destination} over SSH${last ? `: ${last.replace(/^ssh: /, "")}` : ""}.`), fix: { kind: "retry" } }
  return { problem: "unreachable", message: last ? `SSH to ${destination} stopped: ${last.replace(/^ssh: /, "")}` : `SSH to ${destination} stopped.`, fix: { kind: "retry" } }
}

/** The files of this Mac's host build a machine installs from, as prepare.mjs gives the image's `app/`, and their build ID. */
export async function packedBuild(root: string): Promise<{ paths: string[]; build: string }> {
  const paths = ["package.json", "package-lock.json", "scripts/patch-cursor-sdk.mjs", "scripts/lib/anchored-patch.mjs", "scripts/patch-sdk-schemas.mjs", "scripts/linux-host/prune-install.mjs"]
  if (existsSync(join(root, "LICENSE"))) paths.push("LICENSE")
  for (const path of paths) if (!existsSync(join(root, path))) throw new Error(`${root} has no ${path}: it isn't a built checkout of Mako`)
  if (!existsSync(join(root, "packages/host/dist/mako-host.js"))) throw new Error(`${root}'s host isn't built`)
  for (const entry of await readdir(join(root, "packages"), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const folder = `packages/${entry.name}`
    const manifest = ManifestSchema.parse(JSON.parse(await readFile(join(root, folder, "package.json"), "utf8")))
    paths.push(`${folder}/package.json`)
    // The web client is a browser's: its folder is there so the workspace resolves, and nothing of it runs.
    if (manifest.name === "@mako/web-client") continue
    const tops = new Set((manifest.files ?? []).map((file) => file.split("/")[0]!).filter((top) => !top.includes("*")))
    for (const top of tops) if (existsSync(join(root, folder, top))) paths.push(`${folder}/${top}`)
  }
  const hash = createHash("sha256")
  for (const path of paths) {
    const info = await stat(join(root, path))
    if (!info.isDirectory()) {
      hash.update(`${path}\0${info.size}\0${info.mtimeMs}\n`)
      continue
    }
    for (const file of (await readdir(join(root, path), { recursive: true, withFileTypes: true })).filter((each) => each.isFile()).map((each) => join(each.parentPath, each.name)).sort()) {
      const each = await stat(file)
      hash.update(`${file.slice(root.length)}\0${each.size}\0${each.mtimeMs}\n`)
    }
  }
  return { paths, build: hash.digest("hex").slice(0, 16) }
}

/** The setups this Mac runs, one per machine at a time. */
export class MachineSetups {
  readonly #deps: MachineSetupDeps
  readonly #setups = new Map<string, MachineSetup>()
  readonly #running = new Map<string, AbortController>()

  constructor(deps: MachineSetupDeps) {
    this.#deps = deps
  }

  list(): MachineSetup[] {
    return [...this.#setups.values()].sort((a, b) => b.startedAt - a.startedAt)
  }

  get(id: string): MachineSetup | undefined {
    return this.#setups.get(id)
  }

  /**
   * Starts setting the machine up, or answers the setup of it already under way. What a setup needs that's missing
   * (a destination it can't read, no build, no cloud) is its first state, never a throw: every caller shows a state.
   */
  start(input: MachineSetupInput, auto?: true): MachineSetup {
    const ssh = input.ssh.trim()
    const under = [...this.#setups.values()].find((each) => each.ssh === ssh && this.#running.has(each.id))
    if (under) return under
    const setup: MachineSetup = { id: randomUUID(), ssh, ...(input.name?.trim() && { name: input.name.trim() }), startedAt: Date.now(), state: { step: "reach" }, ...auto && { auto } }
    for (const [id, each] of this.#setups) if (each.ssh === ssh) this.#setups.delete(id)
    this.#setups.set(setup.id, setup)
    const stop = new AbortController()
    this.#running.set(setup.id, stop)
    void this.#run(setup, input, stop.signal).finally(() => this.#running.delete(setup.id))
    return setup
  }

  /** The devices this Mac set up over SSH (`machines.json`), which it can set up again: updated, started, joined again. */
  async machines(): Promise<string[]> {
    return Object.keys(await this.#known())
  }

  /**
   * The machine `device` set up again from this Mac's build, as the place picker's Update, Start Mako and Sign in again
   * do: its host updated to this build, its service started, and joined again if it left. Undefined for a device this
   * Mac didn't set up.
   */
  async again(device: string, name?: string, auto?: true): Promise<MachineSetup | undefined> {
    const ssh = (await this.#known())[device]
    return ssh ? this.start({ ssh, ...name && { name } }, auto) : undefined
  }

  /** The build this Mac would send a machine now (`packedBuild`'s ID); undefined where it has no build to send. */
  async build(): Promise<string | undefined> {
    const root = this.#deps.buildRoot()
    return root ? (await packedBuild(root)).build : undefined
  }

  /**
   * The build a machine this Mac set up runs, and the one laid out to run once its turns end, as it says over SSH (the
   * setup's own probe, which changes nothing there); undefined for a device this Mac didn't set up, or one it can't reach.
   */
  async running(device: string): Promise<{ build?: string; staged?: string } | undefined> {
    const target = sshDestination((await this.#known())[device] ?? "")
    if (!target) return undefined
    const probed = await this.#script(target, ["probe"], {})
    if (probed.code !== 0) return undefined
    const probe = said(probed.lines, "MAKO-PROBE ", ProbeSchema)
    return probe && { ...probe.build && { build: probe.build }, ...probe.staged && { staged: probe.staged } }
  }

  /** Stops a setup under way; what it installed stays, and a new one goes on from there. */
  stop(id: string): MachineSetup | undefined {
    this.#running.get(id)?.abort()
    return this.#setups.get(id)
  }

  /** Waits until a setup asks for the person's approval, is ready, or stopped. */
  async settled(id: string, signal?: AbortSignal): Promise<MachineSetup | undefined> {
    for (;;) {
      const setup = this.#setups.get(id)
      if (!setup || setup.state.step === "approve" || setup.state.step === "ready" || setup.state.step === "failed" || signal?.aborted) return setup
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }

  /**
   * Removes the machine from the account and Mako from the machine: `mako-host leave` there (which removes the device,
   * so the account ends its credential and rotates any sign-in it held), then its service and install, and of its data
   * everything but the person's history (its Thread store, records, memory and attribution): its secrets, sign-ins,
   * keys and settings go.
   */
  async remove(ssh: string): Promise<{ left: boolean } | MachineSetupStopped> {
    const target = sshDestination(ssh)
    if (!target) return { problem: "target", message: `${ssh} isn't an SSH destination Mako can use.`, fix: { kind: "retry" } }
    const ran = await this.#script(target, ["leave"], {})
    if (ran.code === 255) return sshProblem(ran.stderr, target.destination)
    const left = said(ran.lines, "MAKO-LEFT ", LeftSchema)
    if (!left) return { problem: "install", message: `Removing Mako there stopped: ${ran.stderr.trim().split("\n").at(-1) ?? "no words"}`, fix: { kind: "retry" } }
    await this.#forget((known) => Object.keys(known).filter((device) => known[device] === ssh.trim()))
    return left
  }

  /**
   * After the person removed a device in Settings (the account has already ended its credential): a machine this Mac
   * set up over SSH has Mako taken off it too, its host stopped and its service gone. Undefined for a device this Mac
   * didn't set up. A machine it can't reach keeps its record, so a later removal there (`machine remove`) still knows it.
   */
  async uninstall(device: string): Promise<{ left: boolean } | MachineSetupStopped | undefined> {
    const ssh = (await this.#known())[device]
    if (!ssh) return undefined
    const removed = await this.remove(ssh)
    this.#deps.log?.("machine removed in Settings", { device, ...("left" in removed ? { uninstalled: true } : { uninstalled: false, problem: removed.problem, message: removed.message }) })
    return removed
  }

  /** Which machine each device this Mac set up is, by device (`machines.json` beside the cached Node builds). */
  async #known(): Promise<Record<string, string>> {
    return parsedJson(await readFile(join(this.#deps.cacheRoot, MACHINES_FILE), "utf8").catch(() => "{}"), KnownMachinesSchema) ?? {}
  }

  async #remember(device: string, ssh: string): Promise<void> {
    const known = await this.#known()
    known[device] = ssh
    await this.#write(known)
  }

  async #forget(which: (known: Record<string, string>) => string[]): Promise<void> {
    const known = await this.#known()
    const gone = which(known)
    if (!gone.length) return
    for (const device of gone) delete known[device]
    await this.#write(known)
  }

  async #write(known: Record<string, string>): Promise<void> {
    await mkdir(this.#deps.cacheRoot, { recursive: true })
    const file = join(this.#deps.cacheRoot, MACHINES_FILE)
    await writeFile(`${file}.part`, `${JSON.stringify(known, null, 2)}\n`)
    await rename(`${file}.part`, file)
  }

  #set(setup: MachineSetup, state: MachineSetupState): void {
    setup.state = state
    this.#deps.log?.("machine setup", { setup: setup.id, step: state.step, ...(state.step === "failed" && { problem: state.problem, message: state.message }) })
    this.#deps.changed(setup)
  }

  async #run(setup: MachineSetup, input: MachineSetupInput, signal: AbortSignal): Promise<void> {
    let at: MachineSetupStep = "reach"
    const fail = (problem: MachineSetupProblem, message: string, fix: MachineSetupFix = { kind: "retry" }) => this.#set(setup, { step: "failed", at, problem, message, fix })
    try {
      const target = sshDestination(setup.ssh)
      if (!target) return fail("target", `${setup.ssh} isn't an SSH destination. Write it as you'd ssh there: user@host, host, or a name from your SSH config.`)
      if (setup.name && !deviceNameOk(setup.name)) return fail("target", "A machine's name is a few letters, digits, spaces, dots or dashes.")
      const cloud = this.#deps.cloud()
      if (!cloud) return fail("no-cloud", localWords("Sign in to Mako on this Mac first: the machine joins the account it's signed in to."))
      const root = this.#deps.buildRoot()
      if (!root) return fail("no-build", localWords("This Mac has no build of Mako's host to send. Install an update in Settings › Maintenance, then try again."))

      const probed = await this.#script(target, ["probe"], { signal })
      if (signal.aborted) return fail("stopped", "Stopped.")
      if (probed.code === 255) {
        const why = sshProblem(probed.stderr, target.destination)
        return fail(why.problem, why.message, why.fix)
      }
      const machine = said(probed.lines, "MAKO-PROBE ", ProbeSchema)
      if (!machine) return fail("unreachable", `${target.destination} answered, but not as a shell Mako can use: ${probed.stderr.trim().split("\n").at(-1) ?? "no words"}`)
      setup.machine = { os: machine.os, arch: machine.arch, host: machine.host, user: machine.user }
      const arch = machineArch(machine.arch)
      if (machine.os !== "Linux" || !arch) return fail("unsupported", `Mako runs on Linux x64 and arm64 machines; ${target.destination} is ${machine.os} ${machine.arch}.`)
      if (!machine.glibc) return fail("unsupported", `${target.destination} has no glibc (it may be Alpine); Mako's host needs a glibc Linux such as Ubuntu, Debian or Fedora.`)
      if (!glibcAtLeast(machine.glibc, GLIBC_NEEDED)) return fail("unsupported", `${target.destination} has glibc ${machine.glibc}; Mako's host needs ${GLIBC_NEEDED.join(".")} or later (Ubuntu 20.04, Debian 10 or newer).`)

      at = "send"
      this.#set(setup, { step: "send" })
      const { paths, build } = await packedBuild(root)
      if (machine.node !== MACHINE_NODE.version) {
        const node = await this.#node(machineNodeBuild(arch, machine.glibc))
        const sent = await this.#send(target, `node-v${MACHINE_NODE.version}.tar.gz`, createReadStream(node), signal)
        if (signal.aborted) return fail("stopped", "Stopped.")
        if (sent.code !== 0) return this.#sshFailed(sent, target.destination, fail)
      }
      // A build already there, running or waiting to, isn't sent again.
      if (machine.build !== build && machine.staged !== build) {
        const tar = hostSpawn("tar", ["-czf", "-", ...(onMac() ? ["--no-mac-metadata"] : []), "--exclude", "*.map", "--exclude", "*.d.ts", "--exclude", "*.tsbuildinfo", "-C", root, ...paths], {
          env: { ...process.env, COPYFILE_DISABLE: "1" },
          stdio: ["ignore", "pipe", "pipe"],
        })
        const sent = await this.#send(target, `${build}.tgz`, tar.stdout, signal)
        if (signal.aborted) return fail("stopped", "Stopped.")
        if (sent.code !== 0) return this.#sshFailed(sent, target.destination, fail)
      }

      at = "install"
      this.#set(setup, { step: "install" })
      const installed = await this.#script(target, ["install", build, MACHINE_NODE.version], { signal })
      if (signal.aborted) return fail("stopped", "Stopped.")
      if (installed.code !== 0) return this.#scriptFailed(installed, target.destination, "Installing Mako's host there stopped", fail)
      // Bubblewrap for Codex's sandbox, where the machine lets this user install it without a password. Without it
      // Codex says so itself, with its fix, on the machine's Threads; nothing here holds the setup up for it.
      const sandbox = await this.#script(target, ["sandbox"], { signal })
      if (signal.aborted) return fail("stopped", "Stopped.")
      const bubblewrap = said(sandbox.lines, "MAKO-SANDBOX ", SandboxSaidSchema)
      this.#deps.log?.("machine setup sandbox", { setup: setup.id, ...(bubblewrap ?? { said: sandbox.stderr.trim().split("\n").at(-1) ?? "nothing" }) })

      at = "approve"
      let joined: { id: string; name: string; already: boolean } | undefined
      let failed: string | undefined
      const join = await this.#script(target, ["join", setup.name ?? "", cloud], {
        signal,
        onLine: (line) => {
          const heard = said([line], "", JoinSaidSchema)
          if (!heard) return
          if ("code" in heard) this.#set(setup, { step: "approve", code: heard.code, page: heard.page, expiresAt: heard.expiresAt })
          else if ("joined" in heard) joined = { ...heard.joined, already: heard.already }
          else failed = heard.failed
        },
      })
      if (signal.aborted) return fail("stopped", "Stopped.")
      if (join.code === 255) return this.#sshFailed(join, target.destination, fail)
      if (!joined) return fail("join", failed ? `${failed} Try again for a new code.` : `${target.destination} didn't join: ${join.stderr.trim().split("\n").at(-1) ?? "no words"}`)

      at = "start"
      this.#set(setup, { step: "start" })
      const started = await this.#script(target, ["start"], { signal })
      if (signal.aborted) return fail("stopped", "Stopped.")
      if (started.code !== 0) return this.#scriptFailed(started, target.destination, "Starting Mako's host there stopped", fail)
      const how = said(started.lines, "MAKO-STARTED ", StartedSchema) ?? { service: "process" as const, linger: false }

      at = "agents"
      const agents: { harness: string; outcome: string }[] = []
      for (const harness of input.harnesses ?? (await this.#deps.harnesses?.().catch(() => [])) ?? []) {
        if (signal.aborted) return fail("stopped", "Stopped.")
        this.#set(setup, { step: "agents", harness })
        const ran = await this.#script(target, ["agents", harness], { signal })
        const answer = said(ran.lines, "", AgentSaidSchema) ?? said(ran.lines, "MAKO-AGENT ", AgentSaidSchema)
        agents.push({ harness, outcome: answer?.harness === harness ? answer.outcome : "failed" })
      }
      await this.#remember(joined.id, setup.ssh).catch(() => {})
      this.#set(setup, { step: "ready", device: { id: joined.id, name: joined.name }, already: joined.already, service: how.service, linger: how.linger, agents, ...how.update && { update: how.update } })
    } catch (error) {
      fail(at === "send" ? "no-build" : "install", errorMessage({ error }))
    }
  }

  #sshFailed(ran: Ran, destination: string, fail: (problem: MachineSetupProblem, message: string, fix?: MachineSetupFix) => void): void {
    const why = sshProblem(ran.stderr, destination)
    fail(why.problem, why.message, why.fix)
  }

  #scriptFailed(ran: Ran, destination: string, doing: string, fail: (problem: MachineSetupProblem, message: string, fix?: MachineSetupFix) => void): void {
    if (ran.code === 255) return this.#sshFailed(ran, destination, fail)
    const said = ran.lines.map((line) => /^MAKO-FAIL (\S+) (.*)$/.exec(line)).find(Boolean)
    fail(said?.[1] === "start" ? "start" : "install", `${doing}: ${said?.[2]?.trim() || ran.stderr.trim().split("\n").at(-1) || "no words"}`)
  }

  /** One of Node's Linux builds, downloaded once to this Mac and checked by its sha256. */
  async #node({ name, url, sha256 }: MachineNodeBuild): Promise<string> {
    const file = join(this.#deps.cacheRoot, `node-v${MACHINE_NODE.version}-linux-${name}.tar.gz`)
    if (existsSync(file)) return file
    await mkdir(this.#deps.cacheRoot, { recursive: true })
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Downloading Node (linux-${name}): ${response.status}`)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error(`Node (linux-${name}) didn't match its sha256`)
    const part = `${file}.${process.pid}.part`
    await writeFile(part, bytes)
    await rename(part, file)
    return file
  }

  /** One file to the machine's `~/.mako-host/incoming`, from a stream, put in place only once it all arrived. */
  #send(target: { destination: string; port?: number }, name: string, from: Readable, signal: AbortSignal): Promise<Ran> {
    const into = `"$HOME/.mako-host/incoming"`
    return this.#ssh(target, `mkdir -p ${into} && cat > ${into}/${name}.part && mv ${into}/${name}.part ${into}/${name}`, { input: { kind: "stream", stream: from }, signal })
  }

  /** The script's text loads here, at a setup's first step, not with every host's start. */
  async #script(target: { destination: string; port?: number }, args: readonly string[], how: { signal?: AbortSignal; onLine?: (line: string) => void }): Promise<Ran> {
    const { MACHINE_SETUP_SCRIPT } = await import("./machine-setup-script.js")
    return this.#ssh(target, `sh -s -- ${args.map(shellWord).join(" ")}`, { input: { kind: "text", text: MACHINE_SETUP_SCRIPT }, ...how })
  }

  #ssh(target: { destination: string; port?: number }, command: string, how: { input: { kind: "text"; text: string } | { kind: "stream"; stream: Readable }; signal?: AbortSignal; onLine?: (line: string) => void }): Promise<Ran> {
    const args = [
      // Never a password typed, never a host whose key changed; a new one is met as `ssh` itself would.
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
      "-o",
      "StrictHostKeyChecking=accept-new",
      "-o",
      "ServerAliveInterval=15",
      "-o",
      "ServerAliveCountMax=4",
      ...(target.port ? ["-p", String(target.port)] : []),
      "--",
      target.destination,
      command,
    ]
    return new Promise((resolve) => {
      const child = hostSpawn(this.#deps.ssh ?? "ssh", args, { stdio: ["pipe", "pipe", "pipe"], ...(how.signal && { signal: how.signal }) })
      const lines: string[] = []
      let stderr = ""
      let pending = ""
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        pending += chunk
        let at: number
        while ((at = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, at).trimEnd()
          pending = pending.slice(at + 1)
          lines.push(line)
          how.onLine?.(line)
        }
      })
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-8_000)
      })
      const { input } = how
      if (input.kind === "text") endChildInput(child, input.text)
      else input.stream.on("error", () => child.kill()).pipe(childInput(child))
      // No ssh here at all is said as ssh's own failure to connect.
      child.on("error", (error) => resolve({ code: "code" in error && error.code === "ENOENT" ? 255 : 1, lines, stderr: `${stderr}\nssh: ${error.message}` }))
      child.on("close", (code) => {
        if (pending) {
          lines.push(pending)
          how.onLine?.(pending)
        }
        resolve({ code: code ?? 1, lines, stderr })
      })
    })
  }
}

interface Ran {
  code: number
  lines: string[]
  stderr: string
}


/**
 * The built checkout of the host this Mac runs, to send a machine: this host's own checkout when it runs from one, else
 * the checkout Mako's updates built the installed app from (`<data root>/updates/checkout.noindex`, `local-updates.ts`).
 */
export function hostBuildCheckout(dataRoot: string): string | undefined {
  const built = (root: string) => existsSync(join(root, "package-lock.json")) && existsSync(join(root, "packages/host/dist/mako-host.js"))
  const own = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
  if (built(own)) return own
  const updated = join(dataRoot, "updates", "checkout.noindex")
  return built(updated) ? updated : undefined
}

/**
 * The build a machine set up over SSH runs, read from where its host runs: `~/.mako-host/builds/<build>`, the ID this
 * Mac's `packedBuild` gave it. Undefined anywhere else (a Mac, an image, a checkout).
 */
export function setUpBuild(appRoot: string): string | undefined {
  try {
    const real = realpathSync(appRoot)
    return basename(dirname(real)) === "builds" && basename(dirname(dirname(real))) === ".mako-host" ? basename(real) : undefined
  } catch {
    return undefined
  }
}

/** Where this Mac keeps what setting machines up downloads. */
export function machineSetupCache(dataRoot: string): string {
  return join(dataRoot, "machine-setup")
}

