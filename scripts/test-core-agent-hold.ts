/**
 * The hold a host puts on another device's agents calls, as the core installs it (`declareCoreConversationMethods`):
 * on a cloud machine, which keeps no grants, an Apex's call is held to its account's own list of its devices, read on
 * the machine's credential. Without it every Apex's call on the machine's Fins is refused as from no device, and a
 * Fin placed in the cloud can't be listed, read or stopped from its Apex's device.
 *
 *   npx tsx scripts/test-core-agent-hold.ts
 */
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mock } from "node:test"
import { machineDevicesPath } from "@mako/protocol/device-control"
import { unwatchedWork } from "../packages/host/src/base/event-loop.ts"
import { MachineRunner } from "../packages/host/src/control/machine-runner.ts"
import { declareCoreConversationMethods } from "../packages/host/src/core-conversation-methods.ts"
import { HostMethods } from "../packages/host/src/transport/methods.ts"

type Parts = Parameters<typeof declareCoreConversationMethods>[0]

/** A part the hold never reads, as the declarations read it: each read of it, and each call, another such part. */
interface StandInPart {
  (): StandInPart
  readonly [key: string]: StandInPart
}

/** A stand-in for such a part: any read of it answers with itself, and a call with another. */
function standInPart(): StandInPart {
  // SAFETY: the proxy answers every read with itself and every call with another stand-in, as `StandInPart` says.
  return new Proxy(function standIn() {}, {
    get: (_target, key, self) => {
      if (key === "then") return undefined
      if (key === Symbol.toPrimitive) return () => "stand-in"
      if (key === Symbol.iterator || key === Symbol.asyncIterator) return function* none() {}
      if (key === "toJSON") return () => null
      return self
    },
    apply: () => standInPart(),
    construct: () => ({}),
  }) as StandInPart
}
const standIn = standInPart()

const link = { gatewayUrl: "https://gateway.test", machine: "m-0123456789abcdef", credential: "machine-secret" }
const mac = randomUUID()
const unlisted = randomUUID()
const asked: string[] = []
const answering = mock.method(globalThis, "fetch", async (url: URL | string) => {
  asked.push(new URL(String(url)).pathname)
  return new Response(JSON.stringify({ devices: [{ id: mac, name: "MacBook", kind: "desktop" }] }), { status: 200, headers: { "content-type": "application/json" } })
})
try {
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  // A cloud machine's parts as the core has them: no device trust, a runner on the machine's own link.
  const real: Partial<Parts> = { methods, deviceTrust: undefined, machineRunner: new MachineRunner(() => link), machineLink: () => link, arrival: undefined, deviceArrivals: undefined, journalBackups: null, cloudConversations: undefined, cloudHandOffs: undefined }
  const given = new Map(Object.entries(real))
  // SAFETY: every part the hold doesn't read is a stand-in that answers whatever the declarations read of it; the
  // agents' methods read only the hold before they reach an engine, which is a stand-in too.
  const parts = new Proxy(real, { get: (_target, key) => (given.has(String(key)) ? given.get(String(key)) : standIn), has: () => true }) as Parts
  declareCoreConversationMethods(parts)

  const listOf = async (device: string): Promise<string> => {
    const caller = { kind: "apex", device, thread: `t-${randomUUID()}`, session: randomUUID(), access: "full" }
    try {
      return JSON.stringify(await methods.invoke("mako:agents-list", [caller, {}], `gateway:desktop:${device}`))
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }
  const listed = await listOf(mac)
  // Past the hold, the call reaches the engine, a stand-in here: no refusal of any kind.
  assert.doesNotMatch(listed, /refused/, `the account's Mac gets past the hold the core installed (${listed})`)
  assert.deepEqual(asked, [machineDevicesPath(link.machine)], "the hold read the account's devices on the machine's link")
  assert.match(await listOf(unlisted), /doesn't list the device/, "a device not on the account's list is held back")
  console.log("core agent hold: on a cloud machine the core installs the hold that reads the account's devices; a listed Mac gets past it, an unlisted device doesn't")
} finally {
  answering.mock.restore()
}
