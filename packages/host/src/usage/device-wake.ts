import { createSocket } from "node:dgram"
import { z } from "zod"
import type { Json } from "@mako/protocol"
import { localWords } from "@mako/protocol/computer-words"
import { magicPacket, WAKE_ANSWER_MS, WAKE_HOLD_MS, WAKE_PORTS, WAKE_SEND_CALL, wakePlan, WakeSendAnswerSchema, wakeTrouble, type WakeFacts, type WakeSendAnswer, type WakeWaited } from "@mako/protocol/wake"
import { hostCommand } from "../base/host-command.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { MethodTable } from "../base/methods.js"
import { hostPlatform } from "../base/platform.js"
import { deviceHealth } from "../contracts/account-devices.js"
import type { CloudDevice } from "../contracts/cloud-account.js"
import { readLocalWake, type LocalWake, type LocalWakeLink } from "./wake-facts.js"

/*
 * Waking the account's devices from this one (`@mako/protocol/wake`, `docs/device-wake.md`). While awake, this device
 * tells the account how it could be woken; asked to wake another device that's on one of its networks, it sends that
 * device's links the magic packet; asked by a window or an agent here to wake a device that isn't, it asks one of the
 * account's devices that is; and once woken, asked by whoever woke it, it stays up a while.
 */

/** How often this device reads its facts again, and tells the account when they changed. */
export const WAKE_FACTS_EVERY_MS = 10 * 60_000
/** Facts this old are read again before a packet goes: a network change moves a broadcast address. */
const LOCAL_FRESH_MS = 60_000
/** How many times each packet goes, apart by `REPEAT_GAP_MS`: UDP is lost without a word, and a repeat costs nothing. */
const REPEATS = 3
const REPEAT_GAP_MS = 120

/** Sends one datagram from a local address to a broadcast address. */
export type DatagramSend = (packet: Uint8Array, from: string, to: string, port: number) => Promise<void>

export interface DeviceWakeOptions {
  /** The account as this device is signed in to it; undefined while it isn't. */
  account(): { deviceId(): Promise<string | undefined>; devices?(): Promise<{ devices: ListedDevice[]; current: string }>; putWake?(facts: WakeFacts): Promise<"sent" | "unserved"> } | undefined
  /** A host call to another of the account's devices, as this one, through the account (`placeLink`). */
  callDevice(device: string, channel: string, args: readonly string[]): Promise<Json | undefined>
  /** This device's own links and facts; read from the system unless a test says. */
  read?: () => Promise<LocalWake>
  send?: DatagramSend
  /** The ports each packet goes to: `WAKE_PORTS`, unless a proof names its listener's (`MAKO_WAKE_PORTS`). */
  ports?: readonly number[]
  /** Holds idle sleep off this long (`KeepAwake.holdFor`); undefined where this device keeps nothing awake. */
  holdFor?: (ms: number) => void
  /** Turns waking on, as this device's system lets a person allow it; undefined where Mako can't. */
  turnOn?: () => Promise<void>
  /** Brings a device woken into a dark wake fully up, its display on; undefined where there's no such state. */
  stirUp?: () => void
  now?: () => number
  /** How long a woken device has to answer (`WAKE_ANSWER_MS`), and how often the list is looked at meanwhile; a test's own. */
  answerMs?: number
  pollMs?: number
}

/** The account's devices as its list says them, and which is this one. */
export interface ListedDevices {
  devices: ListedDevice[]
  current: string
}

/** One of the account's devices as the list says it, what waking reads of it. */
export type ListedDevice = { id: string; name: string; createdAt?: string; lastSeenAt?: string } & Partial<Pick<CloudDevice, "link" | "wake">>

/** What a woken device answers the device that woke it: when its hold ends, in ms since the epoch. */
export interface WakeHeld {
  until: number
}

/** How long between looks at the account's list while a woken device is awaited. */
const ANSWER_POLL_MS = 2_000

/** What a wake asked here says: the device that sent the packet, and the links it went to. */
export type WakeOutcome = WakeSendAnswer & { by: string }

export class DeviceWake {
  readonly #options: DeviceWakeOptions
  #local: { at: number; reading: Promise<LocalWake> } | undefined
  /** What the account was last told, without its time, and for which device: told again only when it changes. */
  #told: string | undefined
  #unserved = false

  constructor(options: DeviceWakeOptions) {
    this.#options = options
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now()
  }

  /** This device's facts, read again once `LOCAL_FRESH_MS` old (or at once, `fresh`). */
  local(fresh = false): Promise<LocalWake> {
    if (fresh || !this.#local || this.#now() - this.#local.at > LOCAL_FRESH_MS) {
      const reading = (this.#options.read ?? readLocalWake)()
      this.#local = { at: this.#now(), reading }
      reading.catch(() => {
        if (this.#local?.reading === reading) this.#local = undefined
      })
    }
    return this.#local.reading
  }

  /** Reads this device's facts and tells the account, when signed in and they changed since it last did. */
  async report(fresh = false): Promise<void> {
    const account = this.#options.account()
    const deviceId = await account?.deviceId()
    if (!account || !deviceId) return
    const { facts } = await this.local(fresh)
    const told = `${deviceId}\0${JSON.stringify({ ...facts, at: 0 })}`
    if (told === this.#told) return
    const answer = (await account.putWake?.(facts)) ?? "unserved"
    if (answer === "unserved") {
      // Asked again each time: a cloud that keeps them takes them on its first look after it's deployed.
      if (!this.#unserved) hostLog("wake", "the account keeps no wake facts yet: this device can't be woken from another")
      this.#unserved = true
      return
    }
    this.#told = told
    hostLog("wake", "told the account how this device is woken", { links: facts.links.length, wakes: facts.wakes })
  }

  /**
   * Sends the magic packet to `device`'s links on the networks this device shares with it (`WAKE_SEND_CALL`): asked by
   * another of the account's devices, which chose this one as on its network. The facts come from the account's list,
   * never from the asker, so no one makes this device send packets anywhere else.
   */
  async send(device: string): Promise<WakeSendAnswer> {
    const account = this.#options.account()
    if (!account) throw new Error(localWords("This device isn't signed in to Mako."))
    const [{ devices, current }, local] = await Promise.all([this.#list(account), this.local()])
    if (device === current) throw new Error("This device is awake: it's the one asked.")
    const target = devices.find((each) => each.id === device)
    if (!target) throw new Error("No such device in the account.")
    if (!target.wake?.links.length) throw new Error(`${target.name} never said how it's woken.`)
    if (target.wake.wakes === "off") throw new Error("The target device has wake turned off.")
    let mine = linksByLan(local.links)
    let shared = target.wake.links.filter((link) => mine.has(link.lan))
    if (shared.length === 0) {
      // This device's network may have changed since it last read it.
      mine = linksByLan((await this.local(true)).links)
      shared = target.wake.links.filter((link) => mine.has(link.lan))
    }
    if (shared.length === 0) throw new Error(`This device isn't on ${target.name}'s network.`)
    const send = this.#options.send ?? sendDatagram
    const ports = this.#options.ports ?? WAKE_PORTS
    for (let repeat = 0; repeat < REPEATS; repeat++) {
      if (repeat > 0) await new Promise((resolve) => setTimeout(resolve, REPEAT_GAP_MS))
      await Promise.all(shared.flatMap((link) => {
        const packet = magicPacket(link.mac)
        return mine.get(link.lan)!.flatMap((own) => ports.map((port) => send(packet, own.address, own.broadcast, port)))
      }))
    }
    hostLog("wake", "sent a wake", { device, links: shared.length, ports: ports.join(",") })
    return { sent: shared.map((link) => ({ mac: link.mac, medium: link.medium })) }
  }

  /**
   * Wakes one of the account's devices for a window or an agent here: this device sends the packet itself when it's
   * on that device's network, and otherwise asks the account's device that is (`wakePlan`). Says which device sent it.
   */
  async wake(device: string): Promise<WakeOutcome> {
    const account = this.#options.account()
    if (!account) throw new Error(localWords("This device isn't signed in to Mako."))
    const { devices, current } = await this.#list(account)
    const target = devices.find((each) => each.id === device || each.name === device)
    if (!target) throw new Error(`No device named ${device} in the account.`)
    const now = this.#now()
    const listed = devices.map((each) => ({ id: each.id, name: each.name, wake: each.wake, online: deviceHealth(each, { current: each.id === current, now }).state === "online" }))
    const own = listed.find((each) => each.id === current)
    // Read from this device itself: the list's word on it may be minutes old.
    if (own) own.wake = (await this.local()).facts
    const plan = wakePlan(listed.find((each) => each.id === target.id)!, own ? [own, ...listed.filter((each) => each !== own)] : listed)
    if (plan.kind === "unable") throw new Error(unableWords(target.name, plan.why))
    if (plan.peer.id === current) return { ...(await this.send(target.id)), by: plan.peer.name }
    const answer = WakeSendAnswerSchema.parse(await this.#options.callDevice(plan.peer.id, WAKE_SEND_CALL, [target.id]))
    return { ...answer, by: plan.peer.name }
  }

  async #list(account: NonNullable<ReturnType<DeviceWakeOptions["account"]>>): Promise<ListedDevices> {
    if (!account.devices) throw new Error("This device can't list the account's devices.")
    return account.devices()
  }

  /**
   * Wakes `device` (`wake`) and waits up to `WAKE_ANSWER_MS` for it to answer the account. Once it does, it's asked to
   * stay up (`WAKE_HOLD_CALL`), so the person's next message finds it; if it doesn't, the answer says why it probably
   * didn't wake and the one fix (`wakeTrouble`). What a window's Wake and an agent's `machine` wake both wait on.
   */
  async wakeAndWait(device: string): Promise<WakeWaited> {
    const sent = await this.wake(device)
    const account = this.#options.account()
    if (!account) throw new Error(localWords("This device isn't signed in to Mako."))
    const deadline = this.#now() + (this.#options.answerMs ?? WAKE_ANSWER_MS)
    let target: ListedDevice | undefined
    while (this.#now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, this.#options.pollMs ?? ANSWER_POLL_MS))
      const unread: ListedDevices = { devices: [], current: "" }
      const { devices, current } = await this.#list(account).catch(() => unread)
      target = devices.find((each) => each.id === device || each.name === device) ?? target
      if (target && deviceHealth(target, { current: target.id === current, now: this.#now() }).state === "online") {
        await this.#options.callDevice(target.id, "mako:wake-hold", []).catch((error: Error) => hostWarn("wake", "the device woke, but wasn't asked to stay up", { error: error.message }))
        hostLog("wake", "the device answered", { device: target.id })
        return { answered: true, by: sent.by }
      }
    }
    const name = target?.name ?? device
    const trouble = wakeTrouble(name, target?.wake, target?.wake?.links.filter((link) => sent.sent.some((each) => each.mac === link.mac)) ?? [])
    hostLog("wake", "the device didn't answer", { device })
    return { answered: false, by: sent.by, why: trouble.why, fix: trouble.fix }
  }

  /** Woken by another device (`WAKE_HOLD_CALL`): stays up `WAKE_HOLD_MS`, fully, so the person's next message finds it. */
  hold(): WakeHeld {
    this.#options.stirUp?.()
    this.#options.holdFor?.(WAKE_HOLD_MS)
    hostLog("wake", "woken from another device: held awake", { minutes: WAKE_HOLD_MS / 60_000 })
    return { until: this.#now() + WAKE_HOLD_MS }
  }

  /** Turns waking for network access on, as the person allows it here, and tells the account. */
  async turnOn(): Promise<WakeFacts> {
    if (!this.#options.turnOn) throw new Error("Mako can't turn on waking on this device.")
    await this.#options.turnOn()
    await this.report(true).catch((error: Error) => hostWarn("wake", "the account wasn't told this device wakes now", { error: error.message }))
    return (await this.local()).facts
  }
}

/** Why a device can't be woken now, as an agent's answer or a window's says it. */
export function unableWords(name: string, why: "no-facts" | "off" | "no-peer" | "wifi"): string {
  if (why === "no-facts") return `${name} can't be woken from another device: it never said how (it may run an older Mako).`
  if (why === "off") return `${name} is set not to wake for network access. Turn on Wake from your other devices in Mako's Settings there, next time it's awake.`
  if (why === "wifi") return `${name} is asleep on Wi-Fi, and its network has no Apple TV or HomePod to answer for it, so nothing can wake it from here.`
  return `None of your other devices is awake on ${name}'s network to wake it.`
}

function linksByLan(links: readonly LocalWakeLink[]): Map<string, LocalWakeLink[]> {
  const byLan = new Map<string, LocalWakeLink[]>()
  for (const link of links) byLan.set(link.lan, [...(byLan.get(link.lan) ?? []), link])
  return byLan
}

/** One UDP datagram to a broadcast address, from one of this device's own addresses so it leaves by that link. */
export const sendDatagram: DatagramSend = (packet, from, to, port) =>
  new Promise<void>((resolve, reject) => {
    const socket = createSocket("udp4")
    const done = (error?: Error | null) => {
      socket.close()
      if (error) reject(error)
      else resolve()
    }
    socket.once("error", done)
    socket.bind({ address: from, port: 0 }, () => {
      socket.setBroadcast(true)
      socket.send(packet, port, to, (error) => done(error))
    })
  })

/** What a command that failed said on its error stream, as `hostCommand` attaches it to its error. */
const StderrSchema = z.lazy(() => z.object({ stderr: z.string() }))

/** The ports a proof's listener takes instead of `WAKE_PORTS` (`MAKO_WAKE_PORTS=40009`). */
export function wakePortsOf(env: NodeJS.ProcessEnv): readonly number[] | undefined {
  const ports = env.MAKO_WAKE_PORTS?.split(",").map((each) => Number(each.trim())).filter((each) => Number.isInteger(each) && each > 0 && each < 65_536)
  return ports?.length ? ports : undefined
}

/**
 * Turning on "Wake for network access" on a Mac: `pmset` sets it for every power source, which takes an administrator,
 * so macOS asks the person for their password once, in its own dialog. Elsewhere Mako can't do it for them.
 */
export function systemTurnOn(): (() => Promise<void>) | undefined {
  if (hostPlatform() !== "darwin") return undefined
  return async () => {
    const prompt = localWords("Mako wants to let your other devices wake this Mac.")
    await hostCommand("/usr/bin/osascript", ["-e", `do shell script "/usr/bin/pmset -a womp 1" with prompt "${prompt}" with administrator privileges`], { timeout: 5 * 60_000 }).catch((error: Error) => {
      const said = `${StderrSchema.safeParse(error).data?.stderr ?? ""} ${error.message}`
      throw new Error(/-128|cancel/i.test(said) ? "Turning it on was cancelled." : `macOS didn't turn it on: ${said.trim()}`)
    })
  }
}

/**
 * A Mac a magic packet woke is in a dark wake: up for its network, display off, back asleep within a minute. Saying
 * the person is active (`caffeinate -u`) makes it a full wake, as a key press would.
 */
export function systemStirUp(env: NodeJS.ProcessEnv = process.env): (() => void) | undefined {
  // A host without a screen (a proof's, on a person's own Mac) has no display to bring up, and never stirs the Mac it's on.
  if (hostPlatform() !== "darwin" || env.MAKO_SCREENLESS === "1") return undefined
  return () => void hostCommand("/usr/bin/caffeinate", ["-u", "-t", "5"], { timeout: 15_000 }).catch((error: Error) => hostWarn("wake", "this Mac couldn't be brought fully awake", { error: error.message }))
}

/** `mako:wake-send` (another device asks this one to send), `mako:wake-hold` (the device that woke this one), and this device's own. */
export function declareDeviceWakeMethods(methods: MethodTable, wake: DeviceWake | undefined): void {
  const unavailable = () => {
    throw new Error("This device can't wake others.")
  }
  methods.handle("mako:wake-send", (device: string) => wake?.send(device) ?? unavailable())
  methods.handle("mako:wake-hold", () => wake?.hold() ?? { until: 0 })
  methods.handle("mako:wake-device", (device: string) => wake?.wakeAndWait(device) ?? unavailable())
  methods.handle("mako:wake-facts", async () => (wake ? (await wake.local()).facts : null))
  methods.handle("mako:wake-turn-on", () => wake?.turnOn() ?? unavailable())
}
