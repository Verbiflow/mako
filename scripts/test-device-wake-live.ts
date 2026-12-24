import { withoutAccounts } from "./lib/account-variables.mjs"
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createSocket } from "node:dgram"
import { mkdtempSync } from "node:fs"
import { connect, createServer, type Server, type Socket } from "node:net"
import { mkdir, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { z } from "zod"
import { magicPacket, type WakeFacts } from "@mako/protocol/wake"
import { holdHostLease } from "@mako/host/base/host-idle"
import { gatewayHostCalls } from "@mako/host/contracts/gateway-host-calls"
import { decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { invokeRuntime, runtimeInfo } from "@mako/host/transport/connection"
import { hostCommand, runtimeLocation } from "@mako/host/transport/service"
import { Gateway } from "../src/web-client/gateway.ts"
import { assertOwnHarnessStores } from "./lib/proof-host.ts"
import { removeScratch } from "./lib/scratch-processes.mjs"
import { fakeCloud } from "./lib/sync-bench-cloud.ts"

/**
 * Waking a device, live (`npm run test:device-wake-live`): two screenless hosts of this checkout, each in a scratch
 * HOME, sign in to one account on the fake cloud (`lib/sync-bench-cloud.ts`, with each device's link on its list). Each
 * reads how it's woken from this computer's own interfaces and says it to the account. Studio reaches the cloud
 * through a network the proof closes, as sleep closes a device's, so its link drops. Its facts on the list are pinned
 * to a made-up, locally administered address on the network the Laptop said it's on, so no device answers the packet. A UDP listener on the proof's port
 * (`MAKO_WAKE_PORTS`) stands in for Studio's network card and checks every packet's bytes.
 *
 * 1. The phone's Wake: through the gateway to the Laptop (`mako:wake-send`), which sends the packet from its own address
 *    to its network's broadcast.
 * 2. A window's Wake on the Laptop (`mako:wake-device`), Studio's network opening as the packet arrives: Studio
 *    reconnects by itself, and the Laptop sees it answer and asks it to stay up (`mako:wake-hold`).
 * 3. The same with Studio staying asleep: within `WAKE_ANSWER_MS` the Laptop says why it probably didn't wake, and
 *    the fix.
 *
 * Nothing here sleeps or wakes this computer: the packet names no real address, its port isn't 9 or 7, and a
 * screenless host never runs `caffeinate -u` nor holds this Mac awake for a wake (`systemStirUp`).
 */
const root = mkdtempSync(join(tmpdir(), "mako-wake-live-"))
const electron = z.string().parse(createRequire(import.meta.url)("electron"))
const SLEEPER_MAC = "02:00:5e:77:00:01"
const cloud = await fakeCloud({ links: true })
await cloud.account()
const listener = createSocket({ type: "udp4", reuseAddr: true })
await new Promise<void>((resolve) => listener.bind(0, "0.0.0.0", resolve))
const port = listener.address().port
const heard: Array<{ bytes: Buffer; from: string }> = []
listener.on("message", (bytes, from) => heard.push({ bytes, from: from.address }))

const AccountSchema = z.object({ state: z.object({ status: z.string(), url: z.string().optional(), device: z.object({ id: z.string() }).loose().optional(), account: z.object({ entitlements: z.array(z.string()) }).loose().optional() }).loose() }).loose()
const TextSchema = z.string()
const PortSchema = z.object({ port: z.number() })
const NotWokenSchema = z.object({ answered: z.literal(false), by: z.string(), why: z.string(), fix: z.string() })
const WokenSchema = z.object({ answered: z.literal(true), by: z.string() })
const HeldSchema = z.object({ until: z.number() })
type Host = { name: string; deviceId: string; process: ChildProcess; call: (channel: string, args: unknown[]) => ReturnType<typeof invokeRuntime>; release: () => Promise<void> }
const started: Host[] = []

async function startHost(name: string, reach = cloud.url): Promise<Host> {
  const home = join(root, name, "home")
  const dataRoot = join(home, "Library", "Application Support", "mako-wake-live", "profile")
  await mkdir(join(home, ".mako"), { recursive: true })
  await writeFile(join(home, ".mako", "syncd-login-optout"), "")
  await mkdir(join(dataRoot, "cloud"), { recursive: true, mode: 0o700 })
  await writeFile(join(dataRoot, "cloud", "sign-ins.json"), JSON.stringify({ version: 2, sharing: false, accessOnly: true, inStep: {} }), { mode: 0o600 })
  const { socket } = runtimeLocation(dataRoot)
  const env: NodeJS.ProcessEnv = { ...withoutAccounts(process.env), HOME: home, MAKO_DATA_ROOT: dataRoot, MAKO_WEB_SOCKET: socket, MAKO_CLOUD_URL: reach, MAKO_SCREENLESS: "1", MAKO_DIRECT_ROUTES: "0", MAKO_WAKE_PORTS: String(port) }
  for (const variable of ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "XDG_DATA_HOME", "OPENCODE_DB", "MAKO_THREAD_URL", "OPENAI_API_KEY", "OPENAI_BASE_URL"]) delete env[variable]
  const command = hostCommand({ executable: electron, args: [process.cwd()], env })
  const child = spawn(command.executable, command.args, { env: command.env, stdio: "ignore" })
  process.once("exit", () => child.kill("SIGKILL"))
  for (const deadline = Date.now() + 90_000; !(await runtimeInfo(socket).catch(() => null)); await sleep(250))
    if (Date.now() > deadline) throw new Error(`host ${name} didn't start; its log is ${join(dataRoot, "logs", "host.log")}`)
  const release = await holdHostLease(runtimeLocation(dataRoot).directory)
  const client = randomUUID()
  const call = (channel: string, args: unknown[]) => invokeRuntime(socket, client, channel, args)
  await assertOwnHarnessStores(call, dataRoot)
  let account = AccountSchema.parse(await call("mako:cloud-account", []))
  if (account.state.status !== "signed-in") {
    account = AccountSchema.parse(await call("mako:cloud-sign-in", []))
    if (account.state.status === "signing-in") await cloud.signIn(TextSchema.parse(account.state.url))
  }
  for (const deadline = Date.now() + 2 * 60_000; account.state.status !== "signed-in"; await sleep(300)) {
    if (Date.now() > deadline) throw new Error(`host ${name} isn't signed in: ${account.state.status}`)
    account = AccountSchema.parse(await call("mako:cloud-account", []))
  }
  const host: Host = { name, deviceId: TextSchema.parse(account.state.device?.id), process: child, call, release }
  started.push(host)
  return host
}

async function stop(host: Host): Promise<void> {
  await host.release().catch(() => undefined)
  const exited = new Promise((resolve) => host.process.once("exit", resolve))
  host.process.kill("SIGTERM")
  await Promise.race([exited, sleep(10_000).then(() => host.process.kill("SIGKILL"))])
}

async function until<T>(what: string, check: () => T | undefined | false, ms = 60_000): Promise<T> {
  for (const deadline = Date.now() + ms; ; await sleep(250)) {
    const value = check()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
  }
}

/**
 * A device's way to the cloud, which the proof can close as sleep closes a device's network: every connection through
 * it ends and a new one is refused, until it opens again on the same port and the device reconnects by itself.
 */
async function network(upstream: string) {
  const target = new URL(upstream)
  const sockets = new Set<Socket>()
  let server: Server | undefined
  const port = await new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = PortSchema.parse(probe.address())
      probe.close(() => resolve(free))
    })
  })
  const open = () =>
    new Promise<void>((resolve) => {
      server = createServer((a) => {
        const b = connect({ port: Number(target.port), host: target.hostname })
        for (const each of [a, b]) {
          sockets.add(each)
          each.on("close", () => sockets.delete(each)).on("error", () => undefined)
        }
        a.pipe(b)
        b.pipe(a)
        a.on("close", () => b.destroy())
        b.on("close", () => a.destroy())
      }).listen(port, "127.0.0.1", () => resolve())
    })
  const close = async () => {
    const closing = new Promise((resolve) => server?.close(resolve))
    for (const socket of sockets) socket.destroy()
    await closing
  }
  await open()
  return { url: `http://127.0.0.1:${port}`, open, close }
}

/** Every packet heard since `from`, each the sleeper's magic packet whole. */
function packetsSince(from: number): string[] {
  const expected = Buffer.from(magicPacket(SLEEPER_MAC))
  return heard.slice(from).map(({ bytes, from: sender }) => {
    assert.equal(bytes.length, 102, "a magic packet is 102 bytes")
    assert.ok(bytes.equals(expected), "six 0xff, then the sleeper's address sixteen times")
    return sender
  })
}

try {
  console.error("starting the Laptop and Studio")
  const laptop = await startHost("laptop")
  const studioNetwork = await network(cloud.url)
  const studio = await startHost("studio", studioNetwork.url)

  // Each says how it's woken, read from this computer's own interfaces without root; a network by its name alone.
  const laptopSaid = await until("the Laptop's wake facts", () => cloud.wakeSaid(laptop.deviceId), 90_000)
  await until("Studio's wake facts", () => cloud.wakeSaid(studio.deviceId), 90_000)
  const lan = laptopSaid.links[0]?.lan
  assert.ok(lan, `the Laptop said a network it's on: ${JSON.stringify({ ...laptopSaid, links: laptopSaid.links.length })}`)
  assert.ok(!JSON.stringify(laptopSaid).match(/\d+\.\d+\.\d+\.\d+/), "no address leaves the device")
  const pinned: WakeFacts = { links: [{ mac: SLEEPER_MAC, medium: "ethernet", lan }], wakes: "on", setup: true, at: Date.now() }
  cloud.pinWake(studio.deviceId, pinned)

  // Studio goes to sleep: its network closes, so its link drops and the account says it's quiet.
  await studioNetwork.close()
  await until("Studio quiet on the account's list", () => cloud.linkOf(studio.deviceId)?.up === false, 15_000)
  console.error("Studio asleep; waking it from the phone")

  // 1. The phone's Wake: the gateway carries it to the Laptop, which sends it.
  const phone = new Gateway({ origin: cloud.url, connect: () => cloud.phone() })
  const { deviceId: phoneDevice } = await phone.connection()
  let mark = heard.length
  const answer = decodeRuntimeValue(await gatewayHostCalls(phone.session, { runtimeId: `d-${laptop.deviceId}`, actor: { kind: "client", client: "web", deviceId: phoneDevice }, history: false, passive: false }).call("mako:wake-send", [studio.deviceId])(1))
  assert.deepEqual(answer, { sent: [{ mac: SLEEPER_MAC, medium: "ethernet" }] })
  await until("the phone's packets", () => heard.length - mark >= 3, 5_000)
  const senders = packetsSince(mark)
  assert.equal(senders.length, 3, "sent three times on the one port")
  assert.equal(new Set(senders).size, 1, "all from the Laptop's one address on that network")
  console.error(`phone → Laptop → broadcast: ${senders.length} packets of 102 bytes, each the sleeper's`)

  // 2. A window's Wake on the Laptop: Studio wakes as the packet arrives (its network opens, it reconnects by itself),
  // and the Laptop sees it answer and asks it to stay up.
  mark = heard.length
  const startedAt = Date.now()
  const waking = laptop.call("mako:wake-device", [studio.deviceId])
  await until("the Laptop's packet", () => heard.length > mark, 10_000)
  assert.ok(packetsSince(mark).length >= 1, "the Laptop sent it itself, on Studio's network")
  await studioNetwork.open()
  const woke = WokenSchema.parse(await waking)
  assert.ok(woke.by, "it says which device sent it, by its name")
  const held = HeldSchema.parse(await studio.call("mako:wake-hold", []))
  assert.ok(held.until > Date.now(), "a woken device holds itself up a while")
  console.error(`Studio answered in ${Date.now() - startedAt} ms; woken by the Laptop`)

  // 3. Studio asleep again and staying so: within the answer's time the Laptop says why it probably didn't wake, and the fix.
  await studioNetwork.close()
  await until("Studio quiet again", () => cloud.linkOf(studio.deviceId)?.up === false, 15_000)
  mark = heard.length
  const askedAt = Date.now()
  const failed = NotWokenSchema.parse(await laptop.call("mako:wake-device", [studio.deviceId]))
  const tookMs = Date.now() - askedAt
  assert.ok(tookMs < 40_000, `it said so in ${tookMs} ms`)
  assert.ok(packetsSince(mark).length >= 3)
  assert.match(failed.why, /didn't wake/)
  assert.match(failed.fix, /Press a key on/)
  console.error(`unanswered wake said in ${tookMs} ms, with why and the fix`)
  console.log("device-wake-live: ok")
} finally {
  for (const host of started) await stop(host).catch(() => undefined)
  listener.close()
  await cloud.close()
  await removeScratch(root).catch(() => undefined)
}
