import assert from "node:assert/strict"
import { createSocket } from "node:dgram"
import { test } from "node:test"
import type { Json } from "@mako/protocol"
import { magicPacket, WAKE_PORTS, WakeFactsSchema, wakePlan, wakeTrouble, type WakeDevice, type WakeFacts } from "@mako/protocol/wake"
import { CloudDeviceSchema, type CloudDevice } from "@mako/host/contracts/cloud-account"
import { DeviceWake, sendDatagram, unableWords, wakePortsOf, type DeviceWakeOptions, type ListedDevice } from "@mako/host/usage/device-wake"
import {
  bsdDefaultRoutes,
  bsdNeighbours,
  ethtoolWakes,
  hardwarePorts,
  lanName,
  linuxDefaultRoutes,
  linuxNeighbours,
  normalMac,
  ownLinks,
  pmsetWakes,
  readLocalWake,
  subnetOf,
  type LocalWake,
  type WakeProbe,
} from "@mako/host/usage/wake-facts"

/*
 * Waking one of the account's devices from another (`@mako/protocol/wake`, `usage/device-wake.ts`): the packet's bytes,
 * which device can wake which, why a wake that didn't take probably didn't, what a device reads of itself without root,
 * and a wake asked of a host: sent from its own links to the sleeper's as the account lists them, or passed to the
 * device that's on the sleeper's network, then awaited.
 */

const HOME = lanName("192.168.1.0", 24, "aa:bb:cc:00:11:22")
const OFFICE = lanName("10.0.0.0", 24, "aa:bb:cc:99:88:77")
const facts = (links: WakeFacts["links"], wakes: WakeFacts["wakes"] = "on"): WakeFacts => ({ links, wakes, setup: true, at: 1 })
const wired = (mac: string, lan = HOME) => ({ mac, medium: "ethernet" as const, lan })
const wifi = (mac: string, lan = HOME, proxy?: boolean) => ({ mac, medium: "wifi" as const, lan, ...(proxy !== undefined && { proxy }) })

test("the magic packet is six 0xff and the address sixteen times", () => {
  const packet = magicPacket("0A:1b:2C:3d:4E:5f")
  assert.equal(packet.length, 102)
  assert.deepEqual([...packet.subarray(0, 6)], [0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
  for (let copy = 0; copy < 16; copy++) assert.deepEqual([...packet.subarray(6 + copy * 6, 12 + copy * 6)], [0x0a, 0x1b, 0x2c, 0x3d, 0x4e, 0x5f])
  assert.throws(() => magicPacket("not-a-mac"))
  assert.deepEqual(WAKE_PORTS, [9, 7])
})

test("a device is woken by another awake on its network, a wired one first", () => {
  const studio: WakeDevice = { id: "studio", name: "Studio", online: false, wake: facts([wifi("02:00:00:00:00:01"), wired("02:00:00:00:00:02")]) }
  const laptop: WakeDevice = { id: "laptop", name: "Laptop", online: true, wake: facts([wifi("02:00:00:00:00:03")]) }
  const box: WakeDevice = { id: "box", name: "box", online: true, wake: facts([wired("02:00:00:00:00:04", OFFICE)]) }
  const asleep: WakeDevice = { id: "mini", name: "mini", online: false, wake: facts([wired("02:00:00:00:00:05")]) }
  const plan = wakePlan(studio, [studio, box, asleep, laptop])
  assert.equal(plan.kind, "ready")
  assert.equal(plan.kind === "ready" && plan.peer.id, "laptop", "the one awake on its network, not the one elsewhere nor the one asleep")
  assert.deepEqual(plan.kind === "ready" && plan.links.map((link) => link.mac), ["02:00:00:00:00:01", "02:00:00:00:00:02"])

  assert.deepEqual(wakePlan({ ...studio, wake: undefined }, [laptop]), { kind: "unable", why: "no-facts" }, "a device that never said, a browser or an older build, has no Wake")
  assert.deepEqual(wakePlan({ ...studio, wake: { ...studio.wake!, wakes: "off" } }, [laptop]), { kind: "unable", why: "off" })
  assert.deepEqual(wakePlan(studio, [box, asleep]), { kind: "unable", why: "no-peer" }, "none awake on its network")
  const onlyWifi: WakeDevice = { ...studio, wake: facts([wifi("02:00:00:00:00:01", HOME, false)]) }
  assert.deepEqual(wakePlan(onlyWifi, [laptop]), { kind: "unable", why: "wifi" }, "asleep on Wi-Fi with no Sleep Proxy looked for and not found")
  assert.equal(wakePlan({ ...studio, wake: facts([wifi("02:00:00:00:00:01", HOME, true)]) }, [laptop]).kind, "ready", "a Sleep Proxy answers for it")
  assert.equal(wakePlan({ ...studio, wake: facts([wifi("02:00:00:00:00:01")]) }, [laptop]).kind, "ready", "where it couldn't look, it's tried")
  assert.equal(wakePlan(studio, [{ ...laptop, wake: undefined }]).kind, "unable", "a peer that never said its own networks can't be placed")
})

test("why a wake didn't take, and its one fix", () => {
  assert.match(wakeTrouble("Studio", facts([wired("02:00:00:00:00:01")], "unknown"), []).fix, /turn on Wake from your other devices in Mako's Settings there/)
  assert.match(wakeTrouble("box", { links: [wired("02:00:00:00:00:01")], wakes: "unknown", at: 1 }, []).fix, /wake-on-LAN on box/, "a device that can't turn it on itself says the system's word")
  assert.match(wakeTrouble("Studio", facts([wifi("02:00:00:00:00:01")]), [wifi("02:00:00:00:00:01")]).why, /Apple TV or HomePod/)
  assert.match(wakeTrouble("Studio", facts([wired("02:00:00:00:00:01")]), [wired("02:00:00:00:00:01")]).fix, /Press a key on Studio/)
  assert.match(unableWords("Studio", "no-peer"), /None of your other devices is awake on Studio's network/)
})

test("the account's list carries a device's facts, and an older cloud's none", () => {
  const record = { id: "d", kind: "desktop", name: "Studio", platform: "macOS", appVersion: null, enrolledBy: "browser", createdAt: "x", lastSeenAt: "x" }
  assert.deepEqual(CloudDeviceSchema.parse({ ...record, wake: facts([wired("02:00:00:00:00:01")]) }).wake?.links[0]?.mac, "02:00:00:00:00:01")
  assert.equal(CloudDeviceSchema.parse(record).wake, undefined)
  assert.equal(CloudDeviceSchema.parse({ ...record, wake: { links: "garbage" } }).wake, undefined, "facts it can't read are none, never a refusal of the list")
  assert.equal(WakeFactsSchema.safeParse({ links: [{ mac: "02:00:00:00:00:01", medium: "ethernet", lan: "192.168.1.0/24" }], wakes: "on", at: 1 }).success, false, "a network is named, never its address")
})

test("what a device reads of its own networks", () => {
  assert.deepEqual(subnetOf("192.168.1.69", "255.255.255.0"), { network: "192.168.1.0", prefix: 24, broadcast: "192.168.1.255" })
  assert.deepEqual(subnetOf("10.1.2.3", "255.255.240.0"), { network: "10.1.0.0", prefix: 20, broadcast: "10.1.15.255" })
  assert.equal(normalMac("0:1c:42:a:b:c"), "00:1c:42:0a:0b:0c", "macOS's arp drops leading zeros")
  assert.equal(normalMac("AA-BB-CC-DD-EE-FF"), "aa:bb:cc:dd:ee:ff")
  assert.equal(normalMac("(incomplete)"), undefined)
  assert.notEqual(lanName("192.168.1.0", 24, "aa:bb:cc:00:11:22"), lanName("192.168.1.0", 24, "aa:bb:cc:00:11:23"), "two homes on one subnet are two networks")
  assert.match(lanName("192.168.1.0", 24, ""), /^[0-9a-f]{16}$/)

  const netstat = "Routing tables\n\nInternet:\nDestination        Gateway            Flags               Netif Expire\ndefault            192.168.1.254      UGScg                 en0\ndefault            10.0.0.1           UGScIg                en7\n127                127.0.0.1          UCS                   lo0\n"
  assert.deepEqual([...bsdDefaultRoutes(netstat)], [["en0", "192.168.1.254"], ["en7", "10.0.0.1"]])
  const arp = "? (192.168.1.254) at 0:1c:42:a:b:c on en0 ifscope [ethernet]\n? (169.254.169.254) at (incomplete) on en0 [ethernet]\n"
  assert.deepEqual([...bsdNeighbours(arp)], [["192.168.1.254", "00:1c:42:0a:0b:0c"]])
  const ports = "\nHardware Port: Ethernet\nDevice: en7\nEthernet Address: 66:cf:e4:53:4f:96\n\nHardware Port: Thunderbolt Bridge\nDevice: bridge0\n\nHardware Port: Wi-Fi\nDevice: en0\nEthernet Address: 60:3e:5f:8b:49:9b\n"
  assert.deepEqual([...hardwarePorts(ports)], [["en7", "ethernet"], ["bridge0", "other"], ["en0", "wifi"]])
  assert.equal(pmsetWakes("System-wide power settings:\nCurrently in use:\n standby              1\n womp                 1\n"), "on")
  assert.equal(pmsetWakes(" womp                 0\n"), "off")
  assert.equal(pmsetWakes(" standby 1\n"), undefined, "a Mac with no such setting can't say")
  assert.deepEqual([...linuxDefaultRoutes("Iface\tDestination\tGateway \tFlags\neth0\t00000000\t0101A8C0\t0003\neth0\t0001A8C0\t00000000\t0001\n")], [["eth0", "192.168.1.1"]])
  assert.deepEqual([...linuxNeighbours("IP address       HW type     Flags       HW address            Mask     Device\n192.168.1.1      0x1         0x2         aa:bb:cc:00:11:22     *        eth0\n")], [["192.168.1.1", "aa:bb:cc:00:11:22"]])
  assert.equal(ethtoolWakes("Settings for eth0:\n\tSupports Wake-on: pumbg\n\tWake-on: g\n"), "on")
  assert.equal(ethtoolWakes("\tSupports Wake-on: pumbg\n\tWake-on: d\n"), "off")
  assert.equal(ethtoolWakes("Cannot get wake-on-lan settings: Operation not permitted\n"), undefined)

  const links = ownLinks({
    en0: [{ address: "192.168.1.69", netmask: "255.255.255.0", family: "IPv4", mac: "60:3e:5f:8b:49:9b", internal: false, cidr: null }],
    lo0: [{ address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: true, cidr: null }],
    utun3: [{ address: "10.8.0.2", netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: null }],
    en9: [{ address: "100.101.102.103", netmask: "255.192.0.0", family: "IPv4", mac: "02:00:00:00:00:09", internal: false, cidr: null }],
  })
  assert.deepEqual(links.map((link) => link.name), ["en0"], "a tunnel, loopback and a CGNAT address aren't the device's own network")
})

test("a Mac reads its facts without root, and a Linux machine where it may", async () => {
  const interfaces = () => ({ en0: [{ address: "192.168.1.69", netmask: "255.255.255.0", family: "IPv4" as const, mac: "60:3e:5f:8b:49:9b", internal: false, cidr: null }] })
  const ran: string[] = []
  const mac: WakeProbe = {
    platform: "darwin",
    interfaces,
    now: () => 7,
    read: async () => undefined,
    run: async (file) => {
      ran.push(file)
      if (file.endsWith("netstat")) return "default 192.168.1.254 UGScg en0\n"
      if (file.endsWith("arp")) return "? (192.168.1.254) at aa:bb:cc:0:11:22 on en0 ifscope [ethernet]\n"
      if (file.endsWith("networksetup")) return "Hardware Port: Wi-Fi\nDevice: en0\n"
      if (file.endsWith("pmset")) return " womp 1\n"
      return ""
    },
  }
  const read = await readLocalWake(mac)
  assert.deepEqual(read.facts, { links: [{ mac: "60:3e:5f:8b:49:9b", medium: "wifi", lan: lanName("192.168.1.0", 24, "aa:bb:cc:00:11:22"), proxy: false }], wakes: "on", setup: true, at: 7 })
  assert.deepEqual(read.links.map(({ address, broadcast }) => [address, broadcast]), [["192.168.1.69", "192.168.1.255"]])
  assert.ok(ran.every((file) => !/sudo|systemsetup/.test(file)), "nothing that needs root")

  const linux: WakeProbe = {
    platform: "linux",
    interfaces: () => ({ eth0: [{ address: "192.168.1.20", netmask: "255.255.255.0", family: "IPv4" as const, mac: "52:54:00:12:34:56", internal: false, cidr: null }] }),
    now: () => 8,
    read: async (path) => (path === "/proc/net/route" ? "Iface\tDestination\tGateway\neth0\t00000000\t0101A8C0\n" : path === "/proc/net/arp" ? "IP\nx\n" : path.endsWith("/type") ? "1\n" : undefined),
    run: async () => "",
  }
  const box = await readLocalWake(linux)
  assert.deepEqual(box.facts, { links: [{ mac: "52:54:00:12:34:56", medium: "ethernet", lan: lanName("192.168.1.0", 24, "192.168.1.1") }], wakes: "unknown", at: 8 }, "without ethtool's word it can't say, and it doesn't set itself up")
  assert.deepEqual((await readLocalWake({ ...linux, platform: "other" })).facts.links, [])
})

/** A host's DeviceWake against a stand-in account and its own links. */
function host(options: { devices: ListedDevice[]; current: string; local?: LocalWake; calls?: Array<[string, string, readonly string[]]>; answer?: (device: string, channel: string) => Json | undefined }) {
  const sent: Array<{ bytes: number[]; from: string; to: string; port: number }> = []
  const put: WakeFacts[] = []
  const calls = options.calls ?? []
  const local: LocalWake = options.local ?? { facts: facts([wired("02:00:00:00:00:aa")]), links: [{ ...wired("02:00:00:00:00:aa"), name: "en7", address: "192.168.1.10", broadcast: "192.168.1.255" }] }
  const wakeOptions: DeviceWakeOptions = {
    account: () => ({ deviceId: async () => options.current, devices: async () => ({ devices: options.devices, current: options.current }), putWake: async (said) => (put.push(said), "sent") }),
    callDevice: async (device, channel, args) => {
      calls.push([device, channel, args])
      return options.answer?.(device, channel)
    },
    read: async () => local,
    send: async (packet, from, to, port) => void sent.push({ bytes: [...packet], from, to, port }),
    answerMs: 300,
    pollMs: 20,
  }
  return { wake: new DeviceWake(wakeOptions), sent, put, calls }
}

const link = (up: boolean) => ({ up, at: new Date().toISOString(), quiet: !up })

test("a host sends the packet from its own links to the sleeper's, as the account lists them", async () => {
  const studio: ListedDevice = { id: "studio", name: "Studio", link: link(false), wake: facts([wired("02:00:00:00:00:02"), wired("02:00:00:00:00:03", OFFICE)]) }
  const { wake, sent } = host({ devices: [studio, { id: "me", name: "Laptop", link: link(true) }], current: "me" })
  assert.deepEqual(await wake.send("studio"), { sent: [{ mac: "02:00:00:00:00:02", medium: "ethernet" }] }, "only to its link on a network this host is on")
  assert.equal(sent.length, 3 * 2, "three times, to each of the two ports")
  assert.ok(sent.every((each) => each.from === "192.168.1.10" && each.to === "192.168.1.255"), "from this host's own address, to that network's broadcast")
  assert.deepEqual(sent.map((each) => each.port).slice(0, 2), [9, 7])
  assert.deepEqual(sent[0]!.bytes, [...magicPacket("02:00:00:00:00:02")])
  await assert.rejects(wake.send("me"), /awake/)
  await assert.rejects(wake.send("nobody"), /No such device/)
  const disabled = host({ devices: [{ ...studio, wake: facts(studio.wake!.links, "off") }], current: "me" })
  await assert.rejects(disabled.wake.send("studio"), /turned off/)
  assert.equal(disabled.sent.length, 0)
  const elsewhere = host({ devices: [{ ...studio, wake: facts([wired("02:00:00:00:00:03", OFFICE)]) }], current: "me" })
  await assert.rejects(elsewhere.wake.send("studio"), /isn't on Studio's network/, "a host off its network sends nothing")
  assert.equal(elsewhere.sent.length, 0)
})

test("a host off the sleeper's network asks the device that's on it, then waits for an answer and holds it up", async () => {
  const devices: ListedDevice[] = [
    { id: "studio", name: "Studio", link: link(false), wake: facts([wired("02:00:00:00:00:02")]) },
    { id: "mini", name: "mini", link: link(true), wake: facts([wired("02:00:00:00:00:07")]) },
    { id: "me", name: "Laptop", link: link(true) },
  ]
  const away: LocalWake = { facts: facts([wifi("02:00:00:00:00:aa", OFFICE)]), links: [{ ...wifi("02:00:00:00:00:aa", OFFICE), name: "en0", address: "10.0.0.5", broadcast: "10.0.0.255" }] }
  const calls: Array<[string, string, readonly string[]]> = []
  const { wake, sent } = host({
    devices,
    current: "me",
    local: away,
    calls,
    answer: (_device, channel): Json => {
      if (channel === "mako:wake-send") {
        // The sleeper wakes: its link is up on the account's next read.
        devices[0] = { ...devices[0]!, link: link(true) }
        return { sent: [{ mac: "02:00:00:00:00:02", medium: "ethernet" }] }
      }
      return { until: 1 }
    },
  })
  assert.deepEqual(await wake.wakeAndWait("Studio"), { answered: true, by: "mini" }, "named as the account lists it")
  assert.equal(sent.length, 0, "this host sent nothing itself")
  assert.deepEqual(calls, [["mini", "mako:wake-send", ["studio"]], ["studio", "mako:wake-hold", []]], "the device on its network sends it; the woken one is asked to stay up")
})

test("a wake that isn't answered says why, and one that can't be sent says what would let it", async () => {
  const studio: ListedDevice = { id: "studio", name: "Studio", link: link(false), wake: facts([wired("02:00:00:00:00:02")], "unknown") }
  const { wake } = host({ devices: [studio, { id: "me", name: "Laptop", link: link(true) }], current: "me" })
  const waited = await wake.wakeAndWait("studio")
  assert.equal(waited.answered, false)
  assert.match(!waited.answered ? waited.fix : "", /Wake from your other devices/)
  const off = host({ devices: [{ ...studio, wake: facts([wired("02:00:00:00:00:02")], "off") }], current: "me" })
  await assert.rejects(off.wake.wake("studio"), /set not to wake/)
})

test("a device tells the account its facts when they change, and only then", async () => {
  const { wake, put } = host({ devices: [], current: "me" })
  await wake.report()
  await wake.report()
  assert.equal(put.length, 1)
  await wake.report(true)
  assert.equal(put.length, 1, "read again, the same facts are said once")
})

test("a proof names its listener's port; a real packet leaves and arrives whole", async () => {
  assert.deepEqual(wakePortsOf({ MAKO_WAKE_PORTS: "40009, 7" }), [40009, 7])
  assert.equal(wakePortsOf({ MAKO_WAKE_PORTS: "x" }), undefined)
  assert.equal(wakePortsOf({}), undefined)
  const listener = createSocket("udp4")
  const got = new Promise<Buffer>((resolve) => listener.once("message", resolve))
  await new Promise<void>((resolve) => listener.bind(0, "127.0.0.1", resolve))
  await sendDatagram(magicPacket("02:00:00:00:00:02"), "127.0.0.1", "127.0.0.1", listener.address().port)
  assert.deepEqual([...(await got)], [...magicPacket("02:00:00:00:00:02")])
  listener.close()
})

test("a device record's facts reach a plan as the list holds them", () => {
  const listed: CloudDevice = CloudDeviceSchema.parse({ id: "d", kind: "runtime", name: "box", platform: "Linux", appVersion: null, enrolledBy: "device-code", createdAt: "x", lastSeenAt: "x", wake: facts([wired("02:00:00:00:00:02")]) })
  assert.equal(wakePlan({ id: listed.id, name: listed.name, online: false, wake: listed.wake }, [{ id: "me", name: "Laptop", online: true, wake: facts([wired("02:00:00:00:00:aa")]) }]).kind, "ready", "a machine of the person's own, like a Mac: a capability of its record, not of its kind")
})
