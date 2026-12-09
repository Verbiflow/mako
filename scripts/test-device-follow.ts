import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { z } from "zod"
import { DeviceFollow, RETRY_MS, runsAsNew, selfTarget, type DeviceFollowDeps, type FollowedDevice, type FollowMachines } from "@mako/host/application/device-follow"
import { placeUpdateState } from "@mako/host/application/place-update"
import { compareMakoVersions } from "@mako/host/contracts/account-devices"
import type { JsonValue } from "@mako/host/contracts/json"
import type { MachineSetup } from "@mako/host/contracts/machine-setups"
import type { PlaceUpdate, PlaceVersion } from "@mako/host/contracts/place-update"
import { followedRow, followedUpdating, versionRow } from "@/lib/device-follow-words"

/*
 * The account's other devices brought along to this host's build by themselves (`DeviceFollow`,
 * docs/device-network.md § 4): a machine this Mac set up over SSH set up again when its build differs, any other device
 * asked over the account once per build of this Mac, with backoff, never a device as new, never one asleep until it's
 * back; and the words a row says of it.
 */

const JsonSchema = z.json()
const KeptSchema = z.object({ devices: z.record(z.string(), z.object({ state: z.string() }).loose()) })

const SELF = { version: "0.2.0", build: "aaaaaaaaaaaa" }

interface World {
  devices: FollowedDevice[]
  /** What each device answers, by channel. */
  answers: Map<string, { version?: PlaceVersion | Error; update?: PlaceUpdate | Error }>
  calls: Array<{ device: string; channel: string }>
  now: number
  machines?: FollowMachines
}

async function follower(world: World): Promise<{ follow: DeviceFollow; file: string; done: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "device-follow-"))
  const file = join(root, "device-follow.json")
  const deps: DeviceFollowDeps = {
    self: () => SELF,
    devices: async () => ({ devices: world.devices, current: "me" }),
    ...world.machines && { machines: world.machines },
    call: async (device: string, channel: string, _args: JsonValue[]) => {
      world.calls.push({ device, channel })
      const answer = world.answers.get(device)
      const said = channel === "mako:place-version" ? answer?.version : answer?.update
      if (said instanceof Error) throw said
      if (said === undefined) throw new Error(`No handler for ${channel}`)
      return JsonSchema.parse(JSON.parse(JSON.stringify(said)))
    },
    file,
    changed: () => {},
    log: () => {},
    now: () => world.now,
  }
  return { follow: new DeviceFollow(deps), file, done: () => rm(root, { recursive: true, force: true }) }
}

const mac = (id: string, up = true, appVersion: string | null = "0.1.0"): FollowedDevice => ({ id, name: id, kind: "desktop", appVersion, link: { up } })

test("Mako's versions order releases, and a checkout's against anything is unordered", () => {
  assert.equal(Math.sign(compareMakoVersions("0.1.37", "0.1.38")!), -1)
  assert.equal(compareMakoVersions("0.2.0", "0.2.0"), 0)
  assert.equal(Math.sign(compareMakoVersions("0.10.0", "0.9.9")!), 1)
  assert.equal(compareMakoVersions("0.0.1", "0.2.0"), undefined)
  assert.equal(compareMakoVersions("0.2.0+development", "0.2.0"), undefined)
  assert.equal(runsAsNew({ version: "0.0.1", build: SELF.build }, SELF), true, "the same build is as new, whatever its version")
  assert.equal(runsAsNew({ version: "0.3.0" }, SELF), true)
  assert.equal(runsAsNew({ version: "0.1.9" }, SELF), false)
  assert.equal(runsAsNew({ version: "0.0.1", build: "bbbbbbbbbbbb" }, SELF), undefined)
  assert.equal(selfTarget(SELF), "0.2.0+aaaaaaaaaaaa")
})

test("a device behind is asked once per build of this Mac, and a device as new isn't asked at all", async () => {
  const world: World = {
    devices: [mac("behind"), mac("newer"), mac("same", true, "0.0.1"), { id: "phone", name: "phone", kind: "browser", link: { up: true } }],
    answers: new Map([
      ["behind", { version: { version: "0.1.0" }, update: { kind: "installing", version: "0.2.0" } }],
      ["newer", { version: { version: "0.3.0" } }],
      ["same", { version: { version: "0.0.1", build: SELF.build } }],
    ]),
    calls: [],
    now: 1_000_000,
  }
  const { follow, file, done } = await follower(world)
  try {
    await follow.sweep()
    assert.deepEqual(world.calls.filter((call) => call.channel === "mako:place-update").map((call) => call.device), ["behind"])
    assert.ok(!world.calls.some((call) => call.device === "phone"), "a browser runs no host and is never asked")
    const state = follow.state().devices
    assert.equal(state.behind?.state, "updating")
    assert.equal(state.newer?.state, "current")
    assert.equal(state.same?.state, "current")
    // It said it's updating and nothing changed yet: within the hour it isn't asked to install again unasked-for.
    world.answers.set("behind", { version: { version: "0.1.0", update: { kind: "installing", version: "0.2.0" } } })
    world.calls.length = 0
    world.now += 60_000
    await follow.sweep()
    assert.deepEqual(world.calls.filter((call) => call.channel === "mako:place-update"), [], "its own word says it's under way: not asked again")
    // It restarted into the update: it runs a new build now, and reads Up to date.
    world.answers.set("behind", { version: { version: "0.2.0", build: SELF.build } })
    await follow.sweep(["behind"])
    assert.equal(follow.state().devices.behind?.state, "current")
    assert.equal(follow.versions().get("behind"), "0.2.0", "the account's list says the version it said, not the one it joined with")
    // Kept across a restart on the same build: nothing is asked again.
    const kept = KeptSchema.parse(JSON.parse(await readFile(file, "utf8")))
    assert.equal(kept.devices.behind?.state, "current")
  } finally {
    await done()
  }
})

test("a device that answers current, or doesn't update itself, is asked once for this build and left alone", async () => {
  const world: World = {
    devices: [mac("checkout", true, "0.0.1"), mac("released", true, "0.0.1")],
    answers: new Map([
      ["checkout", { version: { version: "0.0.1" }, update: { kind: "unsupported", why: "Mako there doesn't update itself." } }],
      // An older host: it doesn't know place-version, and its updater has nothing newer.
      ["released", { version: new Error("No handler for mako:place-version"), update: { kind: "current", version: "0.0.1" } }],
    ]),
    calls: [],
    now: 5_000_000,
  }
  const { follow, done } = await follower(world)
  try {
    await follow.sweep()
    await follow.sweep()
    world.now += 3 * 60 * 60_000
    await follow.sweep()
    const asked = world.calls.filter((call) => call.channel === "mako:place-update").map((call) => call.device).sort()
    assert.deepEqual(asked, ["checkout", "released"], "each asked once across three sweeps")
    assert.equal(follow.state().devices.checkout?.state, "unsupported")
    assert.equal(follow.state().devices.released?.state, "current")
  } finally {
    await done()
  }
})

test("a failed ask waits longer each time, and a device asleep is left until it's back", async () => {
  const world: World = {
    devices: [mac("flaky"), mac("asleep", false)],
    answers: new Map([["flaky", { version: { version: "0.1.0" }, update: new Error("The device didn't answer") }]]),
    calls: [],
    now: 10_000_000,
  }
  const { follow, done } = await follower(world)
  try {
    await follow.sweep()
    assert.ok(!world.calls.some((call) => call.device === "asleep"), "nothing is sent to a device the account says is away")
    const first = follow.state().devices.flaky
    assert.equal(first?.state, "retrying")
    assert.equal(first?.retryAt, world.now + RETRY_MS[0])
    // Before its time, a tick doesn't ask it.
    world.calls.length = 0
    world.now += RETRY_MS[0] - 1
    follow.tick()
    await follow.sweep([])
    assert.equal(world.calls.length, 0)
    world.now += 1
    await follow.sweep(["flaky"])
    assert.equal(follow.state().devices.flaky?.retryAt, world.now + RETRY_MS[1], "the second wait is longer")
    // It came back and answers: brought along.
    world.answers.set("flaky", { version: { version: "0.1.0" }, update: { kind: "downloading", progress: 40 } })
    world.now += RETRY_MS[1]
    await follow.sweep(["flaky"])
    assert.equal(follow.state().devices.flaky?.state, "updating")
    // The asleep one wakes: the account says so, and it's looked at then.
    world.devices = [mac("flaky"), mac("asleep", true)]
    world.answers.set("asleep", { version: { version: "0.1.0" }, update: { kind: "installing" } })
    await follow.sweep(["asleep"])
    assert.equal(follow.state().devices.asleep?.state, "updating")
  } finally {
    await done()
  }
})

test("a machine this Mac set up is set up again from this build when it runs another, and only then", async () => {
  const setups: string[] = []
  let running = "old-build"
  let staged: string | undefined
  let stages: string | undefined
  const machines: FollowMachines = {
    known: async () => ["nas"],
    build: async () => "new-build",
    running: async () => ({ build: running, ...staged && { staged } }),
    again: async (device) => {
      setups.push(device)
      staged = stages
      return { id: `setup-${setups.length}`, ssh: "someone@nas.example.com", startedAt: 0, state: { step: "reach" }, auto: true } satisfies MachineSetup
    },
    settled: async (id) => ({ id, ssh: "someone@nas.example.com", startedAt: 0, state: { step: "ready", device: { id: "nas", name: "nas" }, already: true, service: "systemd", linger: true, agents: [] } }),
    stop: () => {},
  }
  const world: World = { devices: [{ id: "nas", name: "nas", kind: "runtime", appVersion: "0.0.1", link: { up: true } }], answers: new Map(), calls: [], now: 0, machines }
  const { follow, done } = await follower(world)
  try {
    await follow.sweep()
    assert.deepEqual(setups, ["nas"])
    assert.equal(follow.state().devices.nas?.state, "current")
    assert.equal(world.calls.length, 0, "a machine this Mac set up isn't asked over the account: this Mac updates it")
    running = "new-build"
    await follow.sweep()
    await follow.sweep()
    assert.deepEqual(setups, ["nas"], "the same build isn't sent twice")
    // This Mac's build changed (an update, or a harness pin with it): set up again once more.
    machines.build = async () => "newer-build"
    await follow.sweep()
    assert.deepEqual(setups, ["nas", "nas"])
    // A machine with a turn at work keeps running its build until the turn ends: Updating… until it moves, never sent twice.
    machines.build = async () => "staged-build"
    staged = "staged-build"
    await follow.sweep()
    assert.equal(follow.state().devices.nas?.state, "updating")
    await follow.sweep()
    assert.deepEqual(setups, ["nas", "nas"], "a build laid out there isn't sent again")
    running = "staged-build"
    staged = undefined
    await follow.sweep()
    assert.equal(follow.state().devices.nas?.state, "current")
    // Set up again while a turn runs there: the setup lays the build out and is ready, the row says Updating… until it moves.
    machines.build = async () => "later-build"
    stages = "later-build"
    await follow.sweep()
    assert.deepEqual([setups.length, follow.state().devices.nas?.state], [3, "updating"])
    stages = undefined
    // A setup that stops retries by itself, later.
    machines.build = async () => "newest-build"
    machines.settled = async (id) => ({ id, ssh: "someone@nas.example.com", startedAt: 0, state: { step: "failed", at: "reach", problem: "unreachable", message: "This Mac can't reach nas over SSH.", fix: { kind: "retry" } } })
    await follow.sweep()
    assert.equal(follow.state().devices.nas?.state, "retrying")
    await follow.sweep()
    assert.equal(setups.length, 4, "not tried again before its wait")
  } finally {
    await done()
  }
})

test("a device's own update, read without starting anything", () => {
  const lifecycle = (operation: { kind: "idle" } | { kind: "waiting"; action: "install" }) => ({ snapshot: () => ({ work: [], revision: "", operation }), command: async () => { throw new Error("read only") } })
  const updates = (state: Parameters<typeof placeUpdateState>[0]["updates"]["state"] extends () => infer S ? S : never) => ({ state: () => state, check: async () => { throw new Error("read only") } })
  assert.deepEqual(placeUpdateState({ updates: updates({ status: "ready", version: "0.1.0", available: "0.2.0" }), lifecycle: lifecycle({ kind: "waiting", action: "install" }) }), { kind: "installing", version: "0.2.0" })
  assert.equal(placeUpdateState({ updates: updates({ status: "ready", version: "0.1.0", available: "0.2.0" }), lifecycle: lifecycle({ kind: "idle" }) }), undefined, "downloaded and not asked: a follower asks")
  assert.deepEqual(placeUpdateState({ updates: updates({ status: "unsupported", version: "0.0.1" }), lifecycle: lifecycle({ kind: "idle" }) }), { kind: "unsupported", why: "Mako there doesn't update itself." })
})

test("a row says Updating… while a device is brought along, Up to date once it's there, and when a try goes again", () => {
  assert.deepEqual(followedRow({ how: "asked", state: "updating", update: { kind: "installing" }, at: 0 }, "Studio"), { chip: "updating", line: "It installs once Studio's turns end, then Mako restarts there", title: "It installs once Studio's turns end, then Mako restarts there" })
  assert.equal(followedRow({ how: "ssh", state: "updating", at: 0 }, "nas", "Installing Mako's host on nas")?.line, "Installing Mako's host on nas")
  assert.equal(followedRow({ how: "asked", state: "current", version: "0.2.0", at: 0 }, "Studio")?.chip, "current")
  const retry = followedRow({ how: "asked", state: "retrying", why: "Studio didn't answer.", retryAt: Date.UTC(2026, 0, 1, 15, 40), at: 0 }, "Studio")
  assert.equal(retry?.chip, "behind")
  assert.match(retry?.line ?? "", /^Studio didn't answer\. Mako tries again at /)
  assert.equal(followedRow({ how: "asked", state: "waiting", target: "0.2.0", at: 0 }, "gpu-rig")?.line, "Updates once gpu-rig is back online.")
  assert.equal(followedRow({ how: "asked", state: "unsupported", at: 0 }, "box"), undefined, "nothing here can: the row reads by its record")
  assert.deepEqual(followedUpdating({ how: "asked", state: "updating", at: 0 }), { kind: "self", update: { kind: "installing" } })
  assert.equal(followedUpdating({ how: "ssh", state: "updating", at: 0 }), undefined, "a setup's row reads the setup")
  assert.equal(versionRow({ version: "0.2.0", update: { kind: "current", version: "0.2.0" } }, "Studio")?.chip, "current")
  assert.equal(versionRow({ version: "0.1.0", update: { kind: "downloading", progress: 40 } }, "Studio")?.line, "Downloading Mako on Studio · 40%")
  assert.equal(versionRow({ version: "0.1.0" }, "Studio"), undefined)
})
