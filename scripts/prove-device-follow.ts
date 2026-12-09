import "./lib/scratch-git.mjs"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createWriteStream, existsSync } from "node:fs"
import { appendFile, chmod, mkdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises"
import { request, type ClientRequest } from "node:http"
import { join, resolve } from "node:path"
import { parseArgs, promisify } from "node:util"
import { z } from "zod"
import { holdHostLease } from "@mako/host/base/host-idle"
import { accessModeId } from "@mako/host/contracts/access"
import { DESKTOP_PATH, DESKTOP_ROLE_HEADER, DesktopAskSchema, readDesktopLine } from "@mako/host/contracts/desktop-channel"
import type { JsonValue } from "@mako/host/contracts/json"
import { invokeRuntime, runtimeInfo } from "@mako/host/transport/connection"
import { runtimeConnection } from "@mako/host/transport/pipe"
import { runtimeLocation } from "@mako/host/transport/service"
import { openCodeSettings, pause, pinnedInto, until } from "./lib/proof-devices.ts"
import { assertScratchEnvironment, seedScratchHome } from "./scratch-harness-home.ts"
import { scriptedModel } from "./scripted-model.ts"

/**
 * The account's devices brought along to a newer Mako with nobody pressing Update (`DeviceFollow`,
 * docs/device-network.md § 4), live against a deployed cloud: two hosts on this Mac, each on a scratch home and data
 * root of its own, joined to one account (whoever drives the proof confirms each `JOIN` code, as the person would).
 *
 * - "the Mac" runs this checkout's build stamped as a newer release, and serves its desk on `--desk-port`, so its
 *   Settings › Devices can be looked at;
 * - "the other Mac" runs the same build stamped as the release before, with a turn at work that its scripted model
 *   holds open. Its updater is the desktop app's (Squirrel's), which a host without a window lacks, so the proof plays
 *   the desktop's part on the host's own `/desktop` channel: asked to check, it says the newer release downloaded;
 *   asked to install, it answers and the host leaves, and the proof starts it again from the newer build, as the app
 *   comes back on its new version. Everything between is the host's own: `mako:place-update`, its lifecycle's wait
 *   for its turns to end, and its install.
 *
 * Then, each step timed: the Mac's host asks the other for its update by itself; the other waits, its turn still at
 * work; the turn is let finish, and only then does the other install; it comes back on the newer build, and the Mac
 * says it's current. Nothing presses Update anywhere. `DESK {"url"}` is printed once the Mac's desk serves, `STEP …`
 * lines as each step ends, `WAITING` while the other waits (a screenshot's moment), then `DONE {"ok",…}`.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-device-follow.ts --cloud https://… --out <folder> \
 *     [--root <empty folder>] [--desk-port 5173] [--hold-ms 60000] [--keep] [--ssh [--ssh-port 22422]]
 *
 * `--ssh` proves a machine this Mac set up over SSH instead: a Linux container (Docker's, with sshd and a key made for
 * the run) that the Mac sets up as Add a machine does (its join is the code to confirm), then the Mac's host build
 * changes and the host starts again on it, as after an update, and the Mac sets the machine up again from it by itself:
 * the machine's `~/.mako-host/current` moves to the new build and the Mac says it's current. Needs Docker running.
 */
const { values } = parseArgs({
  options: {
    root: { type: "string" },
    out: { type: "string" },
    cloud: { type: "string" },
    "desk-port": { type: "string", default: "5173" },
    // How long the other Mac's turn is held open after it's asked to update: the wait is what's proved.
    "hold-ms": { type: "string", default: "60000" },
    keep: { type: "boolean", default: false },
    ssh: { type: "boolean", default: false },
    "ssh-port": { type: "string", default: "22422" },
  },
})
if (!values.cloud || !values.out) throw new Error("--cloud <the cloud's origin> and --out <folder> are required")
const cloud = new URL(values.cloud)
const out = resolve(values.out)
const root = resolve(values.root ?? join(process.env.MAKO_THREAD_SCRATCH_DIR ?? "/tmp", `device-follow-${randomUUID().slice(0, 8)}`))
await mkdir(out, { recursive: true })
await mkdir(root, { recursive: true })
const run = promisify(execFile)
const checkout = process.cwd()
const OLDER = { version: "0.1.90", id: "0190a0b0c0d0e0f0" }
const NEWER = { version: "0.1.91", id: "0191a0b0c0d0e0f0" }

const JsonSchema = z.json()
const ManifestSchema = z.record(z.string(), z.json())
const VersionSchema = z.object({ version: z.string(), build: z.string().optional() }).loose()
const LifecycleSchema = z.object({ work: z.array(z.object({ title: z.string(), status: z.string() }).loose()), operation: z.object({ kind: z.string(), action: z.string().optional() }).loose() }).loose()
const FollowSchema = z.object({ devices: z.record(z.string(), z.object({ how: z.string(), state: z.string(), version: z.string().optional(), update: z.unknown().optional() }).loose()) })
const SetupSchema = z.object({ id: z.string(), state: z.object({ step: z.string(), code: z.string().optional(), page: z.string().optional(), message: z.string().optional(), device: z.object({ id: z.string(), name: z.string() }).optional() }).loose() }).loose()
const SetupsSchema = z.array(SetupSchema)
const AccountSchema = z.object({ state: z.object({ status: z.string(), connection: z.string().optional(), device: z.object({ id: z.string(), name: z.string() }).loose().optional() }).loose() }).loose()

const say = (word: string, value: JsonValue) => console.log(`${word} ${JSON.stringify(value)}`)
const report: Array<{ step: string; ms: number; at: string; found?: JsonValue; error?: string }> = []
const began = performance.now()
async function step<T>(name: string, work: () => Promise<T>, found?: (value: T) => JsonValue): Promise<T> {
  const start = performance.now()
  try {
    const value = await work()
    const entry = { step: name, ms: Math.round(performance.now() - start), at: new Date().toISOString(), ...(found && { found: found(value) }) }
    report.push(entry)
    say("STEP", entry)
    return value
  } catch (error) {
    const entry = { step: name, ms: Math.round(performance.now() - start), at: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) }
    report.push(entry)
    say("STEP", entry)
    throw error
  }
}

/**
 * This checkout's build as an app of its own stamped `stamp`: its manifest says the version and build ID a packaged
 * build carries, and its workspaces are copy-on-write clones of this checkout's, so a host started from it is this
 * build under that name. Its dependencies are this checkout's.
 */
async function stampedApp(name: string, stamp: { version: string; id: string }): Promise<string> {
  const app = join(root, name)
  await mkdir(app, { recursive: true })
  const manifest = ManifestSchema.parse(JSON.parse(await readFile(join(checkout, "package.json"), "utf8")))
  await writeFile(join(app, "package.json"), `${JSON.stringify({ ...manifest, version: stamp.version, makoBuild: { id: stamp.id, builtAt: new Date().toISOString(), revision: null, dirty: true } }, null, 2)}\n`)
  for (const file of ["package-lock.json", "LICENSE"]) if (existsSync(join(checkout, file))) await run("cp", ["-c", join(checkout, file), join(app, file)])
  await mkdir(join(app, "scripts", "lib"), { recursive: true })
  await mkdir(join(app, "scripts", "linux-host"), { recursive: true })
  for (const file of ["scripts/patch-cursor-sdk.mjs", "scripts/lib/anchored-patch.mjs", "scripts/patch-sdk-schemas.mjs", "scripts/linux-host/prune-install.mjs"]) await run("cp", ["-c", join(checkout, file), join(app, file)])
  await run("cp", ["-cR", join(checkout, "packages"), join(app, "packages")])
  await symlink(join(checkout, "node_modules"), join(app, "node_modules"))
  return app
}

interface Host {
  name: string
  dataRoot: string
  socket: string
  heard: string[]
  call(channel: string, args: JsonValue[]): Promise<JsonValue>
  /** Starts its host again from `app`, once the one running has left. */
  again(app: string): Promise<void>
  /** Stops its host and starts it again from `app`, as the app does after an update. */
  restart(app: string): Promise<void>
  running(): boolean
  stop(): Promise<void>
}

/** One device: a scratch home, its OpenCode answered by a scripted model here, joined to the account, its host started from `app`. */
async function host(key: string, name: string, app: string, reply: (text: string) => Promise<string>, bins: Record<string, string> = {}): Promise<Host> {
  const scratch = seedScratchHome(join(root, key), {}, { keep: values.keep })
  const home = scratch.home
  const heard: string[] = []
  const model = await scriptedModel({ reply: async (text) => (heard.push(text), { text: await reply(text) }), aside: "Device follow proof" })
  await mkdir(join(home, ".config", "opencode"), { recursive: true })
  await writeFile(join(home, ".config", "opencode", "opencode.json"), openCodeSettings(`${model.url}/v1`))
  await pinnedInto(home, ["opencode"])
  const bin = join(root, key, "bin")
  await mkdir(bin, { recursive: true })
  await symlink(process.execPath, join(bin, "node"))
  for (const [file, text] of Object.entries(bins)) {
    await writeFile(join(bin, file), text)
    await chmod(join(bin, file), 0o755)
  }
  const dataRoot = join(home, "mako-data")
  const env: NodeJS.ProcessEnv = {
    ...scratch.env,
    MAKO_DATA_ROOT: dataRoot,
    MAKO_PROD: "1",
    MAKO_SCREENLESS: "1",
    MAKO_HARNESS_BUILDS: join(home, ".mako", "harness-builds"),
    PATH: [bin, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
    MAKO_SECRET_KEY_FILE: join(root, key, "host-key"),
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    GIT_AUTHOR_NAME: "Device proof", GIT_AUTHOR_EMAIL: "proof@example.invalid", GIT_COMMITTER_NAME: "Device proof", GIT_COMMITTER_EMAIL: "proof@example.invalid",
  }
  assertScratchEnvironment(env, `the proof's ${name}`)
  const entry = (from: string) => join(from, "packages", "host", "dist", "mako-host.js")
  const joining = spawn(process.execPath, [entry(app), "join", "--name", name, "--cloud", cloud.origin], { env, stdio: ["ignore", "pipe", "pipe"] })
  let printed = ""
  let announced = false
  await new Promise<void>((done, fail) => {
    const read = (chunk: Buffer) => {
      printed += chunk.toString()
      const url = /^\s+(https?:\/\/\S+)$/m.exec(printed)?.[1]
      const code = /confirm the code (\S+) there/.exec(printed)?.[1]
      if (url && code && !announced) {
        announced = true
        say("JOIN", { device: name, url, code })
      }
    }
    joining.stdout.on("data", read)
    joining.stderr.on("data", read)
    joining.once("exit", (exit) => (exit === 0 ? done() : fail(new Error(`mako-host join ended ${exit}: ${printed.trim().slice(-600)}`))))
  })
  const location = runtimeLocation(dataRoot)
  let child: ChildProcess | undefined
  let lease: (() => Promise<void>) | undefined
  const start = async (from: string) => {
    const output = createWriteStream(join(out, `${key}.host.out`), { flags: "a" })
    child = spawn(process.execPath, [entry(from)], { env, stdio: ["ignore", "pipe", "pipe"] })
    child.stdout?.pipe(output)
    child.stderr?.pipe(output)
    for (const deadline = Date.now() + 90_000; !(await runtimeInfo(location.socket).catch(() => null)); await pause(250)) {
      if (child.exitCode !== null) throw new Error(`${name}'s host ended ${child.exitCode} as it started`)
      if (Date.now() > deadline) throw new Error(`${name}'s host didn't start within 90 s`)
    }
    lease = await holdHostLease(location.directory)
  }
  await start(app)
  const client = randomUUID()
  const exited = () => child === undefined || child.exitCode !== null || child.signalCode !== null
  return {
    name,
    dataRoot,
    socket: location.socket,
    heard,
    call: async (channel, args) => JsonSchema.parse(JSON.parse(JSON.stringify((await invokeRuntime(location.socket, client, channel, args)) ?? null))),
    running: () => !exited(),
    again: async (from) => {
      await until(`${name}'s host to leave`, async () => (exited() ? true : undefined), 120_000)
      await lease?.()
      await start(from)
    },
    restart: async (from) => {
      child?.kill("SIGTERM")
      await until(`${name}'s host to leave`, async () => (exited() ? true : undefined), 60_000)
      await lease?.()
      await start(from)
    },
    stop: async () => {
      await run(process.execPath, [entry(app), "leave"], { env }).catch(() => undefined)
      if (!exited()) {
        const gone = new Promise((done) => child!.once("exit", done))
        child!.kill("SIGTERM")
        await Promise.race([gone, pause(30_000)])
        if (!exited()) child!.kill("SIGKILL")
      }
      await lease?.()
      await model.close()
      await run("cp", [join(dataRoot, "logs", "host.log"), join(out, `${key}.host.log`)]).catch(() => undefined)
      scratch.dispose()
    },
  }
}

/**
 * The desktop app's part on a host, as `electron/desktop-link.ts` plays it, for its updater alone: it says where the
 * updater is, and asked to check, that `available` downloaded; asked to install, it answers, as Squirrel's app answers
 * before it quits into the installer. `installed` is told when.
 */
interface DesktopStandIn {
  close(): void
  /** The methods the host asked of it, in order. */
  asked: string[]
}

function desktopUpdater(socket: string, from: string, available: string, installed: () => void): DesktopStandIn {
  const asked: string[] = []
  let state: JsonValue = { status: "idle", version: from }
  const req: ClientRequest = request({ ...runtimeConnection(socket), path: DESKTOP_PATH, method: "POST", headers: { "content-type": "application/x-ndjson", [DESKTOP_ROLE_HEADER]: "desktop" } })
  const send = (frame: JsonValue) => req.write(`${JSON.stringify(frame)}\n`)
  req.on("response", (response) => {
    let buffered = ""
    response.on("data", (chunk: Buffer) => {
      buffered += chunk.toString()
      const lines = buffered.split("\n")
      buffered = lines.pop() ?? ""
      for (const line of lines) {
        const ask = line.trim() ? readDesktopLine(DesktopAskSchema, line) : undefined
        if (!ask) continue
        asked.push(ask.method)
        if (ask.method === "update-check") {
          state = { status: "ready", version: from, available, progress: 100 }
          send({ kind: "update", state })
          send({ kind: "reply", id: ask.id, ok: true, value: state })
        } else if (ask.method === "update-install") {
          send({ kind: "reply", id: ask.id, ok: true, value: null })
          installed()
        } else send({ kind: "reply", id: ask.id, ok: false, error: `This stand-in answers only the updater, not ${ask.method}.` })
      }
    })
  })
  req.on("error", () => undefined)
  send({ kind: "hello", pid: process.pid, methods: ["update-check", "update-install"] })
  send({ kind: "update", state })
  return { close: () => req.destroy(), asked }
}

/** The Mac's desk, served from this checkout against its host, as `npm run web` serves one against the dev profile's. */
async function desk(socket: string, port: number): Promise<{ url: string; close(): Promise<void> }> {
  const { createServer } = await import("vite")
  // SAFETY: the proxy module is plain JavaScript; this is the shape `electron/start.mjs` calls it with.
  const { webHostProxy } = (await import("../electron/web-dev-proxy.mjs")) as { webHostProxy: (socket: string, options: { clients: unknown }) => import("vite").Plugin }
  const { DeskClients } = await import("@mako/host/base/desk-clients")
  const cacheDir = join(root, "vite-cache")
  const server = await createServer({
    cacheDir,
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true", "import.meta.env.MAKO_SHARED_RUNTIME": "true", "import.meta.env.MAKO_CLIENT_PROFILE": JSON.stringify(""), "import.meta.env.MAKO_SOURCE_ROOT": JSON.stringify(checkout) },
    plugins: [webHostProxy(socket, { clients: new DeskClients() })],
    root: checkout,
    server: { host: "127.0.0.1", port, strictPort: true },
  })
  await server.listen()
  return { url: `http://127.0.0.1:${port}/`, close: () => server.close() }
}

const hosts: Host[] = []
let closeDesk: (() => Promise<void>) | undefined
let updater: DesktopStandIn | undefined
let ok = false
let container: string | undefined
const linked = (device: Host) => until(`${device.name}'s link`, async () => {
  const account = AccountSchema.parse(await device.call("mako:cloud-account", []))
  return account.state.status === "signed-in" && account.state.connection === "connected" && account.state.device ? account.state.device : undefined
})

/** A Linux machine to reach over SSH: sshd in a container, which takes only the key made for this run. */
const MACHINE_DOCKERFILE = `FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssh-server ca-certificates procps bubblewrap && rm -rf /var/lib/apt/lists/* && mkdir -p /run/sshd && useradd -m -s /bin/bash someone
COPY authorized_keys /home/someone/.ssh/authorized_keys
RUN chown -R someone:someone /home/someone/.ssh && chmod 700 /home/someone/.ssh && chmod 600 /home/someone/.ssh/authorized_keys
CMD ["/usr/sbin/sshd", "-D", "-e"]
`

async function sshMachine(newer: string): Promise<boolean> {
  const port = Number(values["ssh-port"])
  const folder = join(root, "machine")
  const key = join(folder, "id_ed25519")
  await mkdir(folder, { recursive: true })
  await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "device-follow-proof", "-f", key])
  // The Mac's `ssh`, with this run's key and known hosts, never the person's.
  const ssh = `#!/bin/sh\nexec /usr/bin/ssh -F /dev/null -i '${key}' -o IdentitiesOnly=yes -o UserKnownHostsFile='${join(folder, "known_hosts")}' "$@"\n`
  const onMachine = async (command: string) => (await run("/bin/sh", ["-c", `"$0" -o BatchMode=yes -o StrictHostKeyChecking=accept-new -p ${port} someone@127.0.0.1 '${command}'`, join(root, "mac", "bin", "ssh")])).stdout.trim()
  const image = `mako-device-follow-machine:${randomUUID().slice(0, 8)}`
  container = image.replace(":", "-")
  await step("a Linux machine reachable over SSH (a container)", async () => {
    await writeFile(join(folder, "Dockerfile"), MACHINE_DOCKERFILE)
    await writeFile(join(folder, "authorized_keys"), await readFile(`${key}.pub`, "utf8"))
    await run("docker", ["build", "-q", "-t", image, folder], { maxBuffer: 1 << 24 })
    await run("docker", ["run", "-d", "--rm", "--name", container!, "-p", `127.0.0.1:${port}:22`, image])
    return image
  }, (made) => made)
  const mac = await step("the Mac joins and its host starts", () => host("mac", "Proof Mac A", newer, async () => "ok", { ssh }), (made) => ({ name: made.name }))
  hosts.push(mac)
  await step("the Mac is connected", () => linked(mac), (device) => JsonSchema.parse(device))
  await until("the machine's sshd", async () => ((await onMachine("echo ready").catch(() => "")) === "ready" ? true : undefined), 60_000)
  const served = await step("the Mac's desk serves", () => desk(mac.socket, Number(values["desk-port"])), (made) => ({ url: made.url }))
  closeDesk = served.close
  const setUp = await step("the Mac sets the machine up over SSH, as Add a machine does", async () => {
    const started = SetupSchema.parse(await mac.call("mako:machine-setup-start", [{ ssh: `someone@127.0.0.1:${port}`, name: "Proof Linux", harnesses: [] }]))
    let announced = false
    return until("the machine's setup", async () => {
      const setup = SetupsSchema.parse(await mac.call("mako:machine-setups", [])).find((each) => each.id === started.id)
      if (setup?.state.step === "failed") throw new Error(`its setup failed: ${setup.state.message ?? ""}`)
      if (setup?.state.step === "approve" && !announced) {
        announced = true
        say("JOIN", { device: "Proof Linux", url: setup.state.page ?? "", code: setup.state.code ?? "" })
      }
      return setup?.state.step === "ready" ? setup : undefined
    }, 15 * 60_000)
  }, (setup) => JsonSchema.parse(setup))
  const device = setUp.state.device!
  const first = await step("the machine runs the Mac's build", async () => (await onMachine("basename \"$(readlink ~/.mako-host/current)\"")), (build) => build)
  say("DESK", { url: served.url, device: device.id })
  // The Mac's build changes, as an update or a new harness pin brings: its host starts again on it.
  await step("the Mac's host build changes and its host starts again on it", async () => {
    const now = new Date()
    await utimes(join(newer, "packages", "host", "dist", "mako-host.js"), now, now)
    await mac.restart(newer)
    await linked(mac)
    return true
  }, () => true)
  await step("nobody presses anything: the Mac sets the machine up again by itself", async () => {
    const said = await until("the Mac's follower to set it up again", async () => {
      const follow = FollowSchema.parse(await mac.call("mako:device-follow", []))
      const there = follow.devices[device.id]
      return there?.state === "updating" ? there : undefined
    }, 4 * 60_000)
    say("WAITING", { device: device.id })
    return said
  }, (said) => JsonSchema.parse(said))
  const moved = await step("the machine runs the new build, and the Mac says it's current", async () => {
    const said = await until("the Mac's follower to say the machine is current", async () => {
      const follow = FollowSchema.parse(await mac.call("mako:device-follow", []))
      const there = follow.devices[device.id]
      if (there?.state === "retrying") throw new Error(`its setup again failed: ${JSON.stringify(there)}`)
      return there?.state === "current" ? there : undefined
    }, 15 * 60_000)
    say("CURRENT", { device: device.id })
    const now = await onMachine("basename \"$(readlink ~/.mako-host/current)\"")
    if (now === first) throw new Error(`the machine still runs ${first}`)
    return { before: first, after: now, said }
  }, (found) => JsonSchema.parse(found))
  return moved.after !== moved.before
}

/** Two Macs: the other, on the older release with a turn at work, brought along by the Mac on the newer one. */
async function twoMacs(): Promise<boolean> {
  const [older, newer] = await step("this build, stamped as two releases", async () => [await stampedApp("app-older", OLDER), await stampedApp("app-newer", NEWER)])

  // The other Mac's turn answers only once it's let: it's at work while the Mac asks it to update.
  let release!: () => void
  const released = new Promise<void>((done) => (release = done))
  const WORD = `held-${randomUUID().slice(0, 6)}`
  const other = await step("the other Mac, on the older release, joins and its host starts", () => host("other", "Proof Mac B", older, async (text) => {
    if (text.includes(WORD)) await released
    return `Done: ${WORD}`
  }), (made) => ({ name: made.name }))
  hosts.push(other)
  const otherDevice = await step("the other Mac is connected", () => linked(other), (device) => JsonSchema.parse(device))
  let installAskedAt: number | undefined
  updater = desktopUpdater(other.socket, OLDER.version, NEWER.version, () => (installAskedAt = Date.now()))

  const project = join(root, "other", "home", "projects", "notes")
  await mkdir(project, { recursive: true })
  await run("git", ["init", "-q", project])
  await writeFile(join(project, "README.md"), "# Notes\n")
  await run("git", ["-C", project, "add", "."])
  await run("git", ["-C", project, "commit", "-qm", "First"])
  const conversation = randomUUID()
  await step("a turn starts on the other Mac and is held at work", async () => {
    await other.call("mako:live-start", ["opencode", project, { conversationId: conversation, title: "Held turn", modeId: accessModeId("full"), initialRequest: { id: randomUUID(), text: `Reply with ${WORD} once you're let.`, attachments: [] } }])
    await until("the other Mac's model to hear the turn", async () => (other.heard.some((text) => text.includes(WORD)) ? true : undefined))
    const lifecycle = LifecycleSchema.parse(await other.call("mako:lifecycle-state", []))
    if (!lifecycle.work.length) throw new Error("the other Mac lists no work at work")
    return lifecycle.work.map((work) => `${work.title}: ${work.status}`)
  }, (work) => work)

  const mac = await step("the Mac, on the newer release, joins and its host starts", () => host("mac", "Proof Mac A", newer, async () => "ok"), (made) => ({ name: made.name }))
  hosts.push(mac)
  await step("the Mac is connected", () => linked(mac), (device) => JsonSchema.parse(device))
  const served = await step("the Mac's desk serves", () => desk(mac.socket, Number(values["desk-port"])), (made) => ({ url: made.url }))
  closeDesk = served.close
  say("DESK", { url: served.url, device: otherDevice.id })

  const askedAt = await step("nobody presses anything: the Mac asks the other for its update by itself", async () => {
    const said = await until("the Mac's follower to say the other is updating", async () => {
      const follow = FollowSchema.parse(await mac.call("mako:device-follow", []))
      const there = follow.devices[otherDevice.id]
      return there?.state === "updating" ? there : undefined
    }, 4 * 60_000)
    return { at: Date.now(), said }
  }, (asked) => JsonSchema.parse(asked.said))
  await step("the other Mac waits to install: its turn is still at work and its host still runs", async () => {
    await until("the other Mac's install to wait", async () => {
      const state = LifecycleSchema.parse(await other.call("mako:lifecycle-state", []))
      return state.operation.kind === "waiting" && state.operation.action === "install" ? state : undefined
    }, 60_000)
    say("WAITING", { device: otherDevice.id, holdMs: Number(values["hold-ms"]) })
    await pause(Number(values["hold-ms"]))
    if (!other.running()) throw new Error("the other Mac's host left mid-turn")
    if (installAskedAt !== undefined) throw new Error("the other Mac installed with its turn at work")
    const still = LifecycleSchema.parse(await other.call("mako:lifecycle-state", []))
    if (!still.work.length || still.operation.kind !== "waiting") throw new Error(`the other Mac's wait ended early: ${JSON.stringify(still.operation)}`)
    return { waited: still.operation, work: still.work.map((work) => `${work.title}: ${work.status}`), desktopAsked: updater!.asked }
  }, (found) => JsonSchema.parse(found))
  const turnEnded = await step("the turn is let finish, and only then does the other Mac install", async () => {
    const letAt = Date.now()
    release()
    await until("the other Mac to install", async () => (installAskedAt !== undefined ? true : undefined), 120_000)
    return { turnLetAt: new Date(letAt).toISOString(), installAt: new Date(installAskedAt!).toISOString(), afterTurnMs: installAskedAt! - letAt, askedMsBeforeInstall: installAskedAt! - askedAt.at }
  }, (found) => found)
  updater.close()
  await step("the other Mac comes back on the newer release", async () => {
    await other.again(newer)
    await linked(other)
    const version = VersionSchema.parse(await other.call("mako:place-version", []))
    if (version.version !== NEWER.version) throw new Error(`it runs ${version.version}`)
    return version
  }, (found) => JsonSchema.parse(found))
  await step("the Mac says it's up to date, by itself", async () => {
    // The account says it's back (`device-quiet`), or the minute's tick looks again.
    const said = await until("the Mac's follower to say the other is current", async () => {
      const follow = FollowSchema.parse(await mac.call("mako:device-follow", []))
      const there = follow.devices[otherDevice.id]
      return there?.state === "current" ? there : undefined
    }, 4 * 60_000)
    say("CURRENT", { device: otherDevice.id })
    return said
  }, (found) => JsonSchema.parse(found))
  const transcript = await other.call("mako:live-state", [conversation]).catch(() => null)
  await writeFile(join(out, "held-turn.json"), JSON.stringify(transcript, null, 2))
  return Boolean(turnEnded)
}

try {
  ok = values.ssh ? await sshMachine(await step("this build, stamped as a release", () => stampedApp("app-newer", NEWER))) : await twoMacs()
  // A moment for whoever drives the proof to look at Settings › Devices once it's current.
  await pause(Number(process.env.DEVICE_FOLLOW_LINGER_MS ?? 20_000))
} catch (error) {
  say("FAILED", { error: error instanceof Error ? error.message : String(error) })
} finally {
  updater?.close()
  if (container) await run("docker", ["rm", "-f", container]).catch(() => undefined)
  if (container) await run("docker", ["rmi", "-f", container.replace(/-([^-]+)$/, ":$1")]).catch(() => undefined)
  await closeDesk?.().catch(() => undefined)
  for (const each of hosts.reverse()) await each.stop().catch(() => undefined)
  await writeFile(join(out, "report.json"), JSON.stringify({ ok, ms: Math.round(performance.now() - began), steps: report }, null, 2))
  await appendFile(join(out, "report.json"), "")
  if (!values.keep) await rm(root, { recursive: true, force: true }).catch(() => undefined)
  say("DONE", { ok, report: join(out, "report.json") })
  process.exit(ok ? 0 : 1)
}
