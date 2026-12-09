import { execFile, spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createWriteStream } from "node:fs"
import { copyFile, cp, mkdir, readFile, symlink, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { holdHostLease } from "@mako/host/base/host-idle"
import type { JsonValue } from "@mako/host/contracts/json"
import { MACHINE_IMAGE } from "@mako/host/contracts/account-devices"
import { z } from "zod"
import { PinnedBuilds } from "@mako/host/harnesses/pinned-builds"
import { invokeRuntime, runtimeInfo } from "@mako/host/transport/connection"
import { runtimeLocation } from "@mako/host/transport/service"
import { imagePlatform } from "./device-image.ts"
import { assertOwnHarnessStores } from "./proof-host.ts"
import { containerExec, localExec, markerOn, type Exec, type Searched } from "./placed-proof-evidence.ts"
import { assertScratchEnvironment, seedScratchHome } from "../scratch-harness-home.ts"
import { scriptedModel, type ScriptedReply } from "../scripted-model.ts"

/**
 * The devices of a live proof between two of an account's devices: hosts of this checkout's build (`mako-host`, as a
 * machine with no window runs it), each joined with a code of its own (`mako-host join --name`) and its harnesses
 * answered by a scripted model on this computer, never a person's sign-in. A device is a host here, on a scratch home
 * and data root of its own, or a Linux machine: a container of the device image (the `device` stage of
 * `runtime/host/Dockerfile`), reached by the proof only with `docker exec`, as a person at that machine's shell would,
 * and by the other device only through the account.
 *
 * Each joins as its person would: the code is printed as `JOIN {"device","url","code"}` for whoever drives the proof to
 * confirm at its page, signed in to the account the proof runs on.
 */

const run = promisify(execFile)
export const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** Waits for `read` to answer something, asking every quarter second, or throws once `ms` have gone by. */
export async function until<T>(what: string, read: () => Promise<T | undefined>, ms = 3 * 60_000): Promise<T> {
  for (const deadline = Date.now() + ms; ; await pause(250)) {
    const value = await read()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error(`${what} didn't happen within ${Math.round(ms / 1000)} s`)
  }
}

/** One device of the proof, however it runs. */
/** A host's answer, as the wire carries it: what JSON can't hold (an undefined field) is dropped. */
const ANSWER = z.json()
const answered = (value: Awaited<ReturnType<typeof invokeRuntime>>): JsonValue => ANSWER.parse(JSON.parse(JSON.stringify(value ?? null)))

export interface ProofDevice {
  name: string
  kind: "local" | "container"
  /** Each prompt text its scripted model heard, in order. */
  heard: string[]
  /** A call on its host's own socket, as a window or the CLI on that device makes it. */
  call(channel: string, args: JsonValue[]): Promise<JsonValue>
  /** A command on the device, in `cwd`: what it printed, or a throw with what it said. */
  shell(command: string, cwd?: string): Promise<string>
  log(): Promise<string[]>
  searched(name: string): Promise<Searched>
  stop(): Promise<void>
}

export interface DeviceSetup {
  /** The cloud's origin, as the account's pages are named. */
  cloud: string
  /** Where the host's output and logs are kept. */
  out: string
  /** What each device's model answers a conversation's request with, given its text. */
  reply: (heard: string) => ScriptedReply | Promise<ScriptedReply>
  aside: string
  say: (word: string, value: JsonValue) => void
}

/** OpenCode's settings pointing the Anthropic provider at the scripted model, as a person's own `opencode.json` would. */
export const openCodeSettings = (baseURL: string) => JSON.stringify({ $schema: "https://opencode.ai/config.json", enabled_providers: ["anthropic"], provider: { anthropic: { options: { baseURL, apiKey: "device-proof" } } } }, null, 2)
/** Codex's settings and key pointing it at the scripted model, as `scripted-harness-env.ts` writes them. */
const codexConfig = (url: string) => `openai_base_url = "${url}/v1"\nchatgpt_base_url = "${url}/backend-api"\n\n[features]\nplugins = false\n`
const CODEX_AUTH = JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "device-proof" })

/**
 * Mako's own copy of each harness, downloaded once into a cache of this computer's (outside the proof's root, so a
 * second run downloads nothing) and cloned into a device's home, where its host looks first: the device image installs
 * the same pinned builds, so both devices run one version of each.
 */
export async function pinnedInto(home: string, harnesses: readonly string[]): Promise<void> {
  const cache = join(homedir(), "Library", "Caches", "mako-proof-harness-builds")
  await mkdir(cache, { recursive: true })
  const builds = new PinnedBuilds({ root: cache, progress: () => {} })
  for (const harness of harnesses) await builds.install(harness)
  const into = join(home, ".mako", "harness-builds")
  await mkdir(into, { recursive: true })
  // Those asked for alone, each a copy-on-write clone where the disk takes one: nothing is downloaded again.
  for (const harness of harnesses) await run("cp", ["-cR", join(cache, harness), join(into, harness)]).catch(() => cp(join(cache, harness), join(into, harness), { recursive: true }))
}

/**
 * A device as a host on this computer: a scratch home, a data root outside any application-data folder, its own
 * scripted model, and Mako's pinned `harnesses` in its home. `reach` is the cloud as it reaches it (a relay, or the
 * cloud itself).
 */
export async function localDevice(setup: DeviceSetup, options: { root: string; key: string; name: string; reach: string; harnesses: readonly string[]; keep: boolean }): Promise<ProofDevice> {
  const { root, key, name, reach } = options
  const scratch = seedScratchHome(join(root, key), {}, { keep: options.keep })
  const home = scratch.home
  const heard: string[] = []
  const model = await scriptedModel({ reply: async (text) => (heard.push(text), setup.reply(text)), aside: setup.aside })
  await mkdir(join(home, ".config", "opencode"), { recursive: true })
  await writeFile(join(home, ".config", "opencode", "opencode.json"), openCodeSettings(`${model.url}/v1`))
  await mkdir(join(home, ".codex"), { recursive: true })
  await writeFile(join(home, ".codex", "config.toml"), codexConfig(model.url))
  await writeFile(join(home, ".codex", "auth.json"), CODEX_AUTH)
  await pinnedInto(home, options.harnesses)
  // Node alone on the device's PATH, beside the system's tools: the folder this one runs from holds the person's CLIs too.
  const bin = join(root, key, "bin")
  await mkdir(bin, { recursive: true })
  await symlink(process.execPath, join(bin, "node"))
  const dataRoot = join(home, "mako-data")
  const env: NodeJS.ProcessEnv = {
    ...scratch.env,
    MAKO_DATA_ROOT: dataRoot,
    MAKO_PROD: "1",
    MAKO_SCREENLESS: "1",
    MAKO_HARNESS_BUILDS: join(home, ".mako", "harness-builds"),
    // Node and the system's tools alone: a harness the person installed is never this device's, so each device has
    // exactly the pinned builds it was given, as a fresh machine has the ones it installed.
    PATH: [bin, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
    // No keychain of the person's is touched: the sign-in is sealed by a key file in the scratch root, as on a server.
    MAKO_SECRET_KEY_FILE: join(root, key, "host-key"),
    MAKO_GATEWAY_TRACE: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    GIT_AUTHOR_NAME: "Device proof", GIT_AUTHOR_EMAIL: "proof@example.invalid", GIT_COMMITTER_NAME: "Device proof", GIT_COMMITTER_EMAIL: "proof@example.invalid",
  }
  assertScratchEnvironment(env, `the proof's ${name}`)
  const mako = join(process.cwd(), "packages", "host", "dist", "mako-host.js")

  const joining = spawn(process.execPath, [mako, "join", "--name", name, "--cloud", reach], { env, stdio: ["ignore", "pipe", "pipe"] })
  let printed = ""
  let announced = false
  await new Promise<void>((done, fail) => {
    const read = (chunk: Buffer) => {
      printed += chunk.toString()
      const url = /^\s+(https?:\/\/\S+)$/m.exec(printed)?.[1]
      const code = /confirm the code (\S+) there/.exec(printed)?.[1]
      if (url && code && !announced) {
        announced = true
        setup.say("JOIN", { device: name, url: url.replace(reach, setup.cloud), code })
      }
    }
    joining.stdout.on("data", read)
    joining.stderr.on("data", read)
    joining.once("exit", (exit) => (exit === 0 ? done() : fail(new Error(`mako-host join ended ${exit}: ${printed.trim().slice(-600)}`))))
  })

  const output = createWriteStream(join(setup.out, `${key}.host.out`))
  const host: ChildProcess = spawn(process.execPath, [mako], { env, stdio: ["ignore", "pipe", "pipe"] })
  host.stdout?.pipe(output)
  host.stderr?.pipe(output)
  const location = runtimeLocation(dataRoot)
  for (const deadline = Date.now() + 90_000; !(await runtimeInfo(location.socket).catch(() => null)); await pause(250)) {
    if (host.exitCode !== null) throw new Error(`${name}'s host ended ${host.exitCode} as it started; its output is ${join(setup.out, `${key}.host.out`)}`)
    if (Date.now() > deadline) throw new Error(`${name}'s host didn't start within 90 s`)
  }
  const release = await holdHostLease(location.directory)
  const client = randomUUID()
  // A null argument is one left out, as JSON carries it to a container's host too.
  const call = async (channel: string, args: JsonValue[]) => answered(await invokeRuntime(location.socket, client, channel, args.map((arg) => arg ?? undefined)))
  await assertOwnHarnessStores((channel, args) => invokeRuntime(location.socket, client, channel, args), dataRoot)
  const logFile = join(dataRoot, "logs", "host.log")
  const exec: Exec = localExec
  return {
    name,
    kind: "local",
    heard,
    call,
    shell: async (command, cwd) => (await run("sh", ["-c", command], { cwd, env, maxBuffer: 16 * 1024 * 1024 })).stdout,
    log: async () => (await readFile(logFile, "utf8").catch(() => "")).split("\n").filter(Boolean),
    searched: (file) => markerOn(exec, dataRoot, file),
    stop: async () => {
      await run(process.execPath, [mako, "leave"], { env }).catch(() => undefined)
      const exited = host.exitCode === null && host.signalCode === null ? new Promise((done) => host.once("exit", done)) : Promise.resolve()
      host.kill("SIGTERM")
      await Promise.race([exited, pause(30_000)])
      if (host.exitCode === null && host.signalCode === null) host.kill("SIGKILL")
      await release()
      await model.close()
      await copyFile(logFile, join(setup.out, `${key}.host.log`)).catch(() => undefined)
      scratch.dispose()
    },
  }
}

/**
 * The script a container's calls go through: its host's own socket, as a window or the CLI on that machine reaches it,
 * from the build the image holds. Its answer is printed as JSON on one line; a refusal is printed to stderr and exits 1.
 */
const CALL_SCRIPT = `
import { randomUUID } from "node:crypto"
import { invokeRuntime } from "/opt/mako/packages/host/dist/transport/connection.js"
import { runtimeLocation } from "/opt/mako/packages/host/dist/transport/service.js"
// A null argument is one left out: JSON can't say undefined.
const [channel, args] = [process.argv[2], JSON.parse(process.argv[3]).map((arg) => arg ?? undefined)]
try {
  const value = await invokeRuntime(runtimeLocation(process.env.MAKO_DATA_ROOT || "/data").socket, randomUUID(), channel, args)
  process.stdout.write(JSON.stringify(value ?? null))
} catch (error) {
  process.stderr.write(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
`

/**
 * What the device image's container runs with, as Add a machine's line starts it (docs/linux-device.md): its seccomp
 * profile, Docker's default with the user namespaces and mounts that Codex's sandbox (bubblewrap) and Chromium's make,
 * which Docker's own refuses, so every command Codex runs sandboxed would fail; and its AppArmor profile by name, which
 * Docker ignores where it has no AppArmor, as OrbStack and Docker Desktop haven't, and elsewhere needs loaded first
 * (`CONTAINER_APPARMOR_COMMAND`).
 */
export const DEVICE_SECURITY = ["--security-opt", `seccomp=${fileURLToPath(new URL("../../runtime/host/device-seccomp.json", import.meta.url))}`, "--security-opt", `apparmor=${MACHINE_IMAGE}`]

/**
 * A device as a Linux machine: a container of `image`, joined as its entrypoint does, its OpenCode and Codex
 * answered by a scripted model on this computer that it reaches at `host.docker.internal`. Its host runs as the
 * image's user; the proof reaches it only by `docker exec`.
 */
export async function containerDevice(setup: DeviceSetup, options: { name: string; image: string; tag: string }): Promise<ProofDevice> {
  const { name, image } = options
  const heard: string[] = []
  // Reached from inside the container at this computer's address there, so it listens on every interface.
  const model = await scriptedModel({ host: "0.0.0.0", reply: async (text) => (heard.push(text), setup.reply(text)), aside: setup.aside })
  const port = new URL(model.url).port
  const container = `mako-device-moves-${options.tag.toLowerCase()}`
  const volume = `${container}-data`
  const docker = async (args: string[], input?: string) => {
    const child = run("docker", args, { maxBuffer: 64 * 1024 * 1024 })
    if (input !== undefined) child.child.stdin?.end(input)
    return (await child).stdout
  }
  await docker(["volume", "create", volume])
  // The image's own platform: an arm64 image runs natively on Apple silicon, an amd64 one emulated. With the user
  // namespaces Codex's sandbox and Chromium's need, as docs/linux-device.md runs it.
  await docker(["run", "-d", "--init", "--platform", await imagePlatform(image), ...DEVICE_SECURITY, "--name", container, "-v", `${volume}:/data`, "-e", `MAKO_CLOUD_URL=${setup.cloud}`, "-e", "MAKO_GATEWAY_TRACE=1", "-e", "OPENCODE_DISABLE_MODELS_FETCH=1", "-e", "GIT_AUTHOR_NAME=Device proof", "-e", "GIT_AUTHOR_EMAIL=proof@example.invalid", "-e", "GIT_COMMITTER_NAME=Device proof", "-e", "GIT_COMMITTER_EMAIL=proof@example.invalid", "--add-host", "host.docker.internal:host-gateway", image, "--name", name])
  const inside = (command: string, cwd?: string) => docker(["exec", ...(cwd ? ["-w", cwd] : []), container, "sh", "-c", command])
  // Copied rather than read through `exec`, so a container that stopped early still leaves its host's log, and says why it stopped.
  const keepLogs = async () => {
    await docker(["cp", `${container}:/data/logs/host.log`, join(setup.out, "linux.host.log")]).catch(() => undefined)
    const state = await docker(["inspect", "-f", "{{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}} {{.State.Error}}", container]).catch(() => "")
    await run("docker", ["logs", container]).then(({ stdout, stderr }) => writeFile(join(setup.out, "linux.container.log"), `${state}\n${stdout}\n${stderr}`), () => undefined)
  }
  const remove = async () => {
    await docker(["rm", "-f", container]).catch(() => undefined)
    await docker(["volume", "rm", volume]).catch(() => undefined)
    await model.close()
  }
  try {
    await docker(["exec", "-i", container, "sh", "-c", "mkdir -p ~/.config/opencode && cat > ~/.config/opencode/opencode.json"], openCodeSettings(`http://host.docker.internal:${port}/v1`))
    await docker(["exec", "-i", container, "sh", "-c", "mkdir -p ~/.codex && cat > ~/.codex/config.toml"], codexConfig(`http://host.docker.internal:${port}`))
    await docker(["exec", "-i", container, "sh", "-c", "cat > ~/.codex/auth.json"], CODEX_AUTH)
    await docker(["exec", "-i", container, "sh", "-c", "cat > /tmp/mako-proof-call.mjs"], CALL_SCRIPT)
    const joined = await until(`${name}'s code`, async () => {
      const printed = (await run("docker", ["logs", container])).stdout
      const url = /^\s+(https?:\/\/\S+)$/m.exec(printed)?.[1]
      const code = /confirm the code (\S+) there/.exec(printed)?.[1]
      return url && code ? { url, code } : undefined
    })
    setup.say("JOIN", { device: name, url: joined.url, code: joined.code })
    let status = ""
    await until(`${name}'s host`, async () => {
      status = await inside("mako-host status --json 2>&1 || true").catch((error: Error) => error.message)
      return /"connection": "connected"/.test(status) && /"host": "running/.test(status) ? true : undefined
    }, 12 * 60_000).catch((error: Error) => {
      throw new Error(`${error.message}; it last said: ${status.replace(/\s+/g, " ").slice(0, 600)}`)
    })
  } catch (error) {
    await keepLogs()
    await remove()
    throw error
  }
  return {
    name,
    kind: "container",
    heard,
    call: async (channel, args) => {
      const answer = await run("docker", ["exec", container, "node", "/tmp/mako-proof-call.mjs", channel, JSON.stringify(args)], { maxBuffer: 64 * 1024 * 1024 }).catch((error: Error & { stderr?: string }) => {
        throw new Error(`${channel} on ${name}: ${error.stderr?.trim() || error.message}`)
      })
      return ANSWER.parse(JSON.parse(answer.stdout || "null"))
    },
    shell: (command, cwd) => inside(command, cwd),
    log: async () => (await inside("cat /data/logs/host.log 2>/dev/null").catch(() => "")).split("\n").filter(Boolean),
    searched: (file) => markerOn(containerExec(container), "/data", file),
    stop: async () => {
      await keepLogs()
      await inside("mako-host leave").catch(() => undefined)
      await remove()
    },
  }
}

