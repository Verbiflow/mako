import { createHash } from "node:crypto"
import { z } from "zod"
import { readFile } from "node:fs/promises"
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os"
import type { WakeFacts, WakeLink } from "@mako/protocol/wake"
import { hostCommand } from "../base/host-command.js"
import { hostPlatform } from "../base/platform.js"
import { NOT_LOCAL_NETWORK, privateIPv4 } from "../transport/index.js"

/*
 * How this device could be woken from another, read while it's awake (`@mako/protocol/wake`): each of its own network
 * links (a private IPv4 address on a real interface, as its direct routes read them), the network each is on, and
 * whether it's set to wake for a magic packet. Everything here reads without root: `pmset -g` and `networksetup` on a
 * Mac, `/proc` and `/sys` on Linux. A device on anything else says no links, and is never offered Wake.
 */

/** One of this device's links as it sends from it: what it says to the account, and the addresses only it needs. */
export interface LocalWakeLink extends WakeLink {
  /** The interface's name (`en0`, `eth0`). */
  name: string
  address: string
  /** Its subnet's broadcast address, where a magic packet for a device on that network goes. */
  broadcast: string
}

export interface LocalWake {
  facts: WakeFacts
  links: LocalWakeLink[]
}

/** Runs a reading command, answering what it printed: what it printed before its time ran out too, and "" where it couldn't run. */
export type WakeRun = (file: string, args: readonly string[], timeoutMs: number) => Promise<string>

/** What reading this device's facts asks of it; a test hands in its own. */
export interface WakeProbe {
  platform: "darwin" | "linux" | "other"
  interfaces(): NodeJS.Dict<NetworkInterfaceInfo[]>
  run: WakeRun
  read(path: string): Promise<string | undefined>
  now(): number
}

/** What a command that failed or ran out of time printed before it did, as `hostCommand` attaches it to its error. */
const PrintedSchema = z.lazy(() => z.object({ stdout: z.string() }))

/** How long a reading command may take; a Sleep Proxy browse runs for `PROXY_LOOK_MS` and is then stopped. */
const READ_MS = 4_000
const PROXY_LOOK_MS = 2_500

export function hostWakeProbe(): WakeProbe {
  const platform = hostPlatform()
  return {
    platform: platform === "darwin" || platform === "linux" ? platform : "other",
    interfaces: () => networkInterfaces(),
    run: async (file, args, timeoutMs) => {
      try {
        return (await hostCommand(file, args, { timeout: timeoutMs, killSignal: "SIGKILL" })).stdout
      } catch (error) {
        // A browse stopped at its time still said what it found.
        return PrintedSchema.safeParse(error).data?.stdout ?? ""
      }
    },
    read: (path) => readFile(path, "utf8").catch(() => undefined),
    now: () => Date.now(),
  }
}

/** This device's links and facts as they stand. */
export async function readLocalWake(probe: WakeProbe = hostWakeProbe()): Promise<LocalWake> {
  const own = ownLinks(probe.interfaces())
  if (probe.platform === "other" || own.length === 0) return { facts: { links: [], wakes: "unknown", at: probe.now() }, links: [] }
  const mac = probe.platform === "darwin"
  const [routes, neighbours, media, wakes, proxy] = await Promise.all([
    mac ? probe.run("/usr/sbin/netstat", ["-rn", "-f", "inet"], READ_MS).then(bsdDefaultRoutes) : probe.read("/proc/net/route").then((text) => linuxDefaultRoutes(text ?? "")),
    mac ? probe.run("/usr/sbin/arp", ["-an"], READ_MS).then(bsdNeighbours) : probe.read("/proc/net/arp").then((text) => linuxNeighbours(text ?? "")),
    mac ? probe.run("/usr/sbin/networksetup", ["-listallhardwareports"], READ_MS).then(hardwarePorts) : linuxMedia(probe, own.map((link) => link.name)),
    mac ? probe.run("/usr/bin/pmset", ["-g"], READ_MS).then(pmsetWakes) : linuxWakes(probe, own.map((link) => link.name)),
    sleepProxy(probe),
  ])
  const links = own.map((link): LocalWakeLink => {
    const gateway = routes.get(link.name)
    const router = gateway === undefined ? "" : (neighbours.get(gateway) ?? gateway)
    const medium = media.get(link.name) ?? "other"
    return { name: link.name, address: link.address, broadcast: link.broadcast, mac: link.mac, medium, lan: lanName(link.network, link.prefix, router), ...(medium === "wifi" && proxy !== undefined && { proxy }) }
  })
  const facts: WakeFacts = {
    links: links.slice(0, 8).map(({ mac: address, medium, lan, proxy: answered }) => ({ mac: address, medium, lan, ...(answered !== undefined && { proxy: answered }) })),
    wakes: wakes ?? (mac ? "off" : "unknown"),
    ...(mac && wakes !== undefined && { setup: true }),
    at: probe.now(),
  }
  return { facts, links }
}

/** One of this device's own links as its interfaces say it, before the network it's on is named. */
export interface OwnLink extends Subnet {
  name: string
  address: string
  mac: string
}

/** An address's subnet: its network, its prefix length and its broadcast address. */
export interface Subnet {
  network: string
  prefix: number
  broadcast: string
}

/** Each private IPv4 address of a real interface with a hardware address: the links a magic packet can reach or leave by. */
export function ownLinks(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): OwnLink[] {
  const links: OwnLink[] = []
  for (const [name, entries] of Object.entries(interfaces)) {
    if (NOT_LOCAL_NETWORK.test(name)) continue
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal || !privateIPv4(entry.address)) continue
      const mac = normalMac(entry.mac)
      if (!mac || mac === "00:00:00:00:00:00") continue
      links.push({ name, address: entry.address, mac, ...subnetOf(entry.address, entry.netmask) })
    }
  }
  return links
}

/** An address's network, prefix length and broadcast address under its mask. */
export function subnetOf(address: string, netmask: string): Subnet {
  const ip = ipv4Number(address)
  const mask = ipv4Number(netmask)
  const network = (ip & mask) >>> 0
  const broadcast = (network | (~mask >>> 0)) >>> 0
  let prefix = 0
  for (let bit = 31; bit >= 0 && (mask >>> bit) & 1; bit--) prefix++
  return { network: ipv4String(network), prefix, broadcast: ipv4String(broadcast) }
}

function ipv4Number(address: string): number {
  return address.split(".").reduce((sum, part) => ((sum << 8) | (Number(part) & 0xff)) >>> 0, 0)
}

function ipv4String(value: number): string {
  return [24, 16, 8, 0].map((shift) => (value >>> shift) & 0xff).join(".")
}

/** A hardware address as the account keeps it: lowercase, each byte two digits (macOS's `arp` drops leading zeros). */
export function normalMac(mac: string): string | undefined {
  const parts = mac.trim().toLowerCase().split(/[:-]/)
  if (parts.length !== 6 || parts.some((part) => !/^[0-9a-f]{1,2}$/.test(part))) return undefined
  return parts.map((part) => part.padStart(2, "0")).join(":")
}

/**
 * The network a link is on, by name only: its subnet and its router (the router's hardware address where this device
 * has it, else its address). Two homes on 192.168.1.0/24 have different routers; the account sees neither address.
 */
export function lanName(network: string, prefix: number, router: string): string {
  return createHash("sha256").update(`mako-lan\0${network}/${prefix}\0${router}`).digest("hex").slice(0, 16)
}

/** Each interface's default router, from `netstat -rn -f inet`. */
export function bsdDefaultRoutes(text: string): Map<string, string> {
  const routes = new Map<string, string>()
  for (const line of text.split("\n")) {
    const [destination, gateway, , netif] = line.trim().split(/\s+/)
    if (destination === "default" && gateway && netif && /^\d+\.\d+\.\d+\.\d+$/.test(gateway) && !routes.has(netif)) routes.set(netif, gateway)
  }
  return routes
}

/** The hardware address of each neighbour, from `arp -an`: `? (192.168.1.1) at 0:1c:42:a:b:c on en0 ifscope [ethernet]`. */
export function bsdNeighbours(text: string): Map<string, string> {
  const neighbours = new Map<string, string>()
  for (const match of text.matchAll(/\((\d+\.\d+\.\d+\.\d+)\) at ([0-9a-f:]+) on/gi)) {
    const mac = normalMac(match[2]!)
    if (mac) neighbours.set(match[1]!, mac)
  }
  return neighbours
}

/** Each device's medium, from `networksetup -listallhardwareports`: Wi-Fi, an Ethernet port, or something else (a bridge, a phone). */
export function hardwarePorts(text: string): Map<string, WakeLink["medium"]> {
  const media = new Map<string, WakeLink["medium"]>()
  for (const block of text.split(/\n\s*\n/)) {
    const port = /Hardware Port: (.+)/.exec(block)?.[1]?.trim()
    const device = /Device: (\S+)/.exec(block)?.[1]
    if (!port || !device) continue
    media.set(device, /wi-?fi|airport/i.test(port) ? "wifi" : /ethernet|lan|thunderbolt ethernet/i.test(port) && !/bridge/i.test(port) ? "ethernet" : "other")
  }
  return media
}

/** Whether this Mac wakes for network access on the power it's on now: `womp` in `pmset -g`; undefined where it has no such setting. */
export function pmsetWakes(text: string): WakeFacts["wakes"] | undefined {
  const womp = /^\s*womp\s+(\d)/m.exec(text)?.[1]
  return womp === undefined ? undefined : womp === "1" ? "on" : "off"
}

/** Each interface's default router, from `/proc/net/route`: its gateway in hex, little-endian. */
export function linuxDefaultRoutes(text: string): Map<string, string> {
  const routes = new Map<string, string>()
  for (const line of text.split("\n").slice(1)) {
    const [iface, destination, gateway] = line.trim().split(/\s+/)
    if (!iface || destination !== "00000000" || !gateway || gateway === "00000000" || routes.has(iface)) continue
    const value = Number.parseInt(gateway, 16)
    routes.set(iface, [0, 8, 16, 24].map((shift) => (value >>> shift) & 0xff).join("."))
  }
  return routes
}

/** The hardware address of each neighbour, from `/proc/net/arp`. */
export function linuxNeighbours(text: string): Map<string, string> {
  const neighbours = new Map<string, string>()
  for (const line of text.split("\n").slice(1)) {
    const [address, , , mac] = line.trim().split(/\s+/)
    const normal = mac ? normalMac(mac) : undefined
    if (address && normal && normal !== "00:00:00:00:00:00") neighbours.set(address, normal)
  }
  return neighbours
}

async function linuxMedia(probe: WakeProbe, names: readonly string[]): Promise<Map<string, WakeLink["medium"]>> {
  const media = new Map<string, WakeLink["medium"]>()
  for (const name of names) {
    if ((await probe.read(`/sys/class/net/${name}/uevent`))?.includes("DEVTYPE=wlan")) media.set(name, "wifi")
    else if ((await probe.read(`/sys/class/net/${name}/type`))?.trim() === "1") media.set(name, "ethernet")
  }
  return media
}

/** `Wake-on: g` in `ethtool <link>`, which answers only where it may read it (as root, mostly); undefined elsewhere. */
export function ethtoolWakes(text: string): WakeFacts["wakes"] | undefined {
  const said = /^\s*Wake-on:\s*(\w+)/m.exec(text)?.[1]
  return said === undefined ? undefined : said.includes("g") ? "on" : "off"
}

async function linuxWakes(probe: WakeProbe, names: readonly string[]): Promise<WakeFacts["wakes"] | undefined> {
  const said = await Promise.all(names.map(async (name) => ethtoolWakes(await probe.run("ethtool", [name], READ_MS))))
  if (said.includes("on")) return "on"
  return said.length > 0 && said.every((each) => each === "off") ? "off" : undefined
}

/**
 * Whether a Bonjour Sleep Proxy answers on this device's networks (an Apple TV, a HomePod, a Mac sharing its
 * connection): what a Mac asleep on Wi-Fi needs to be woken. Undefined where this device can't look.
 */
async function sleepProxy(probe: WakeProbe): Promise<boolean | undefined> {
  if (probe.platform === "darwin") return /\sAdd\s/.test(await probe.run("/usr/bin/dns-sd", ["-B", "_sleep-proxy._udp", "local."], PROXY_LOOK_MS))
  const browsed = await probe.run("avahi-browse", ["-t", "-p", "_sleep-proxy._udp"], READ_MS)
  return browsed === "" ? undefined : browsed.split("\n").some((line) => line.startsWith("+;"))
}
