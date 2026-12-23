import { CloudFinStatusSchema, CloudFinStartSchema } from "@mako/protocol/cloud-fins"
import { cloudFinLimits } from "@mako/host/conversations/fin-capacity"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { join } from "node:path"
import { CapacityGovernor, cloudCapacity, deviceCapacity, memoryKept, PRIOR_COST, DEVICE_CEILING, roomNow, type MachineLook } from "@mako/host/conversations/fin-capacity"
import { FinRestarts } from "@mako/host/conversations/fin-restarts"
import { FinCapacity } from "@mako/host/conversations/fin-capacity-host"
import { placeFull } from "@mako/host/contracts/fin-tuning"
import { FinCostModel } from "@mako/host/conversations/fin-cost"
import { FinCostSampler } from "@mako/host/conversations/fin-cost-sampler"
import type { ProcessRow } from "@mako/host/usage/mako-footprint"
import { MacCapacity, type MacReading } from "@mako/host/conversations/mac-capacity"
import { replay, TRACES, type Point } from "./lib/fin-capacity-traces.ts"

/**
 * A Fin's capacity (`npm run test:fin-capacity`): each machine's number from its hardware and what a Fin costs there,
 * what the machine has left now lowering it a step at a time, whole days of a machine replayed against it, the cost each
 * machine learns of its own Fins, and the cloud's sandboxes. Fake hardware, readings and clock only.
 */
const GB = 1024 ** 3

// ── Each machine's number, from its hardware and a Fin's cost.
{
  const mac = deviceCapacity({ cores: 14, memoryBytes: 36 * GB })
  assert.equal(mac.atOnce, 17, "the person's 14-core, 36 GB Mac lands where they expect, between 10 and 20")
  assert.equal(mac.builds, 1)
  assert.equal(mac.why, "14 cores, 36 GB · a Fin ≈ 0.35 core, 0.8 GB · room for 1 build")
  assert.equal(deviceCapacity({ cores: 8, memoryBytes: 16 * GB }).atOnce, 8, "a MacBook Air takes fewer")
  assert.equal(deviceCapacity({ cores: 2, memoryBytes: 8 * GB, headless: true }).atOnce, 2, "a 2 vCPU, 8 GB box takes a couple")
  const big = deviceCapacity({ cores: 64, memoryBytes: 256 * GB, headless: true })
  assert.equal(big.atOnce, DEVICE_CEILING, "a big Linux box takes many, up to the device ceiling")
  assert.equal(big.builds, 4)
  assert.ok(big.cpu > 100)
  assert.equal(deviceCapacity({ cores: 1, memoryBytes: 2 * GB }).atOnce, 1, "a tiny machine still runs one")
  // Memory bounds it when a Fin's memory is what's dear.
  const heavy = deviceCapacity({ cores: 14, memoryBytes: 36 * GB }, { ...PRIOR_COST, memoryBytes: 3 * GB })
  assert.equal(heavy.atOnce, 8)
  assert.ok(heavy.memory < heavy.cpu)
  // A lighter harness on the same Mac takes more.
  assert.equal(deviceCapacity({ cores: 14, memoryBytes: 36 * GB }, { ...PRIOR_COST, cores: 0.25 }).atOnce, 24)
}

const MAC = { cores: 14, memoryBytes: 36 * GB }

// ── What one look finds room for: the Fins at work and as many more as what's left fits.
{
  const base = deviceCapacity(MAC)
  const room = (look: Partial<MachineLook>) => roomNow(base, MAC, { working: 0, ...look })
  assert.deepEqual(room({}), { atOnce: 17 }, "what can't be read lowers nothing")
  assert.deepEqual(room({ freeBytes: 30 * GB, busyCores: 4, diskFreeBytes: 200 * GB }), { atOnce: 17 })
  assert.equal(memoryKept(MAC.memoryBytes), 2.25 * GB)
  // 6.25 GB free is 4 past what's kept: five more at 0.8 GB each.
  assert.deepEqual(room({ working: 6, freeBytes: 6.25 * GB }), { atOnce: 11, by: "memory" })
  // A Fin that started and took what it was counted for doesn't move the number.
  assert.deepEqual(room({ working: 7, freeBytes: 5.45 * GB }), { atOnce: 11, by: "memory" })
  assert.deepEqual(room({ working: 10, freeBytes: 1 * GB }), { atOnce: 8, by: "memory" }, "less left than is kept takes fewer than are at work")
  assert.deepEqual(room({ working: 10, freeBytes: 0 }), { atOnce: 7, by: "memory" })
  assert.deepEqual(room({ working: 16, freeBytes: 0, memory: "critical" }), { atOnce: 5, by: "pressure" }, "the system's own word weighs more than what's free")
  assert.deepEqual(room({ working: 10, memory: "warning" }), { atOnce: 9, by: "pressure" })
  assert.deepEqual(room({ working: 3, diskFreeBytes: 7 * GB }), { atOnce: 5, by: "disk" }, "a gigabyte of disk for each more")
  assert.deepEqual(room({ busyCores: 9 }), { atOnce: 17 }, "five idle cores are room, whatever keeps the rest busy")
  assert.deepEqual(room({ busyCores: 14 }), { atOnce: 9, by: "cpu" }, "no core idle takes it to half, never lower: a Fin that thinks needs next to none")
  assert.deepEqual(room({ hot: true }), { atOnce: 9, by: "hot" })
  assert.deepEqual(roomNow(deviceCapacity({ cores: 8, memoryBytes: 8 * GB }), { cores: 8, memoryBytes: 8 * GB }, { working: 0, freeBytes: 0 }), { atOnce: 1, by: "memory" }, "one always runs")
}

// ── The number moves there a step at a time: never far on one reading, down in seconds, back within a minute.
{
  const base = deviceCapacity(MAC)
  const governor = new CapacityGovernor()
  let now = 0
  const look = (over: Partial<MachineLook>, looks = 1) => {
    for (let at = 0; at < looks; at += 1) governor.look((now += 10_000), base, MAC, { working: 0, ...over })
    return governor.allow(now, base)
  }
  assert.deepEqual(governor.allow(0, base), { atOnce: 17 }, "before any look, its usual number")
  assert.deepEqual(look({}), { atOnce: 17 })
  assert.deepEqual(look({ memory: "critical" }), { atOnce: 10, lowered: { why: "memory pressure", lately: 17 } }, "one critical reading leaves more than half")
  assert.deepEqual(look({}), { atOnce: 13, lowered: { why: "recovering from memory pressure", lately: 17 } })
  assert.equal(look({}, 3).atOnce, 17, "and it's back in half a minute")
  assert.equal(look({}).lowered, undefined)
  // Short for good: at the number the reading gives in half a minute, and held there.
  assert.equal(look({ memory: "critical" }, 3).atOnce, 5)
  assert.equal(governor.allow(now, base).lowered?.lately, 17, "which may still be a dip: it took its usual number a moment ago")
  assert.equal(look({ memory: "critical" }, 8).lowered?.lately, 17)
  assert.equal(look({ memory: "critical" }, 4).lowered?.lately, 5, "past two minutes it's no dip")
  assert.equal(look({ memory: "critical" }, 45).atOnce, 5, "steady while it lasts")
  assert.equal(look({}).lowered?.lately, 17, "and as it eases, what it has room for again counts")
  assert.equal(look({}, 5).atOnce, 17, "back within a minute")
  // A burst of starts looks at one reading together: it counts once.
  for (let at = 0; at < 20; at += 1) governor.look(now, base, MAC, { working: 0, memory: "critical" })
  assert.equal(governor.allow(now, base).atOnce, 17)
  // The cores are averaged: a type check that fills them for ten seconds moves little, minutes of it take it to half.
  assert.ok(look({ busyCores: 14 }).atOnce >= 16)
  assert.equal(look({ busyCores: 14 }, 60).atOnce, 9)
  // With nobody looking, what the last look said is no longer so.
  assert.equal(governor.allow(now + 59_000, base).atOnce, 9)
  assert.deepEqual(governor.allow(now + 60_000, base), { atOnce: 17 }, "a device idle since a bad reading offers its usual number")
  // A machine of two never goes to one on one reading, however bad.
  const small = deviceCapacity({ cores: 2, memoryBytes: 8 * GB, headless: true })
  assert.equal(small.atOnce, 2)
  const two = new CapacityGovernor()
  two.look(0, small, { cores: 2, memoryBytes: 8 * GB }, { working: 2, freeBytes: 0, memory: "critical", busyCores: 2, hot: true })
  assert.equal(two.allow(0, small).atOnce, 2)
}

// ── Machines over time (`lib/fin-capacity-traces.ts`): the number as the host reads it, with Fins starting by it.
{
  const runs = new Map<string, Point[]>()
  for (const trace of TRACES) {
    const points = await replay(trace, ({ read, now, sampler }) => new FinCapacity({ read, costs: new FinCostModel(), hardware: () => trace.hardware, now, sampler }))
    runs.set(trace.name, points)
    for (const [at, point] of points.entries()) if (at > 0)
      assert.ok(point.number >= Math.floor(points[at - 1]!.number / 2), `${trace.name}: at ${point.s} s one look took it from ${points[at - 1]!.number} to ${point.number}`)
  }
  const run = (name: string) => runs.get(name)!
  const numbers = (name: string, from = 0, to = Infinity) => run(name).filter((point) => point.s >= from * 60 && point.s < to * 60).map((point) => point.number)
  const waited = (name: string) => run(name).reduce((sum, point) => sum + point.waiting, 0)
  const leastFree = (name: string) => Math.min(...run(name).map((point) => point.freeGb))
  assert.deepEqual([...new Set(numbers("idle Mac"))], [17], "an idle machine stands at its usual number")
  // Readings that say nothing of the machine's room never hold a Fin up.
  for (const name of ["many thinking Fins, swap file growing", "several builds", "one short reading"]) assert.equal(waited(name), 0, name)
  assert.ok(Math.min(...numbers("one short reading")) >= 17, "one short reading on a Mac of light Fins leaves room for more than ever ran")
  // A spike lowers it for as long as it lasts, and it's back within a minute.
  const spike = "a memory spike"
  const usual = numbers(spike, 9, 10)[0]!
  assert.ok(Math.min(...numbers(spike, 10, 12)) < usual / 3, "it takes the number down")
  assert.ok(Math.min(...numbers(spike)) >= 8, `never near one: ${Math.min(...numbers(spike))}`)
  assert.ok(numbers(spike, 13.2).every((number) => number >= usual), "and gives it back")
  // Memory short for good: nothing starts past what fits, and as the Fins at work end fewer take their place.
  const short = run("memory short for good")
  assert.ok(short.filter((point) => point.s >= 25 * 60).every((point) => point.number <= 5 && point.working <= 5), "it settles at a few")
  // A small machine and a big one stay with memory to spare, and never go to one.
  assert.ok(leastFree("a small 8 GB machine") >= 0.5 && Math.min(...numbers("a small 8 GB machine")) >= 2)
  assert.ok(leastFree("a headless Linux box") > 20 && Math.min(...numbers("a headless Linux box")) > 40)
  for (const [name, points] of runs) console.log(`fin capacity: ${name}: ${Math.min(...points.map((point) => point.number))} to ${Math.max(...points.map((point) => point.number))} at once, ${Math.round(waited(name) / 6)} Fin-minutes waited, ${leastFree(name).toFixed(1)} GB least free`)
}

// ── A reading is the CPU time really spent since the last one: what isn't busy is idle, whatever the load average says.
{
  let at = 0
  let ticks = { busy: 0, total: 0 }
  const mac = new MacCapacity({ now: () => at, ticks: () => ticks })
  const cores = availableParallelism()
  const spend = (busyShare: number) => {
    at += 10_000
    ticks = { busy: ticks.busy + busyShare * 10_000 * cores, total: ticks.total + 10_000 * cores }
  }
  spend(0.25)
  assert.equal((await mac.read()).busyCores, cores * 0.25)
  spend(0.75)
  assert.equal((await mac.read()).busyCores, cores * 0.75, "each reading covers only the time since the last")
  at += 1_000
  ticks = { busy: ticks.busy + 1_000 * cores, total: ticks.total + 1_000 * cores }
  assert.equal((await mac.read()).busyCores, cores * 0.75, "a burst of starts reads the Mac once")
  // Reads side by side: the first takes the CPU time spent, and the next would find none and call a full Mac idle.
  spend(1)
  assert.deepEqual((await Promise.all([mac.read(), mac.read(), mac.read()])).map((reading) => reading.busyCores), [cores, cores, cores], "they share one reading")
  assert.equal((await mac.read()).busyCores, cores, "and it stays what's kept")
  // Time passed, but no CPU time did: that says nothing of the cores, whichever reading came before.
  at += 10_000
  assert.equal((await mac.read()).busyCores, cores, "no time spent keeps the last reading")
  assert.equal((await new MacCapacity({ now: () => at, ticks: () => ticks }).read()).busyCores, undefined, "and a first reading says nothing")
}

// ── The cost each machine learns of its own Fins, per harness, kept across hosts.
{
  const folder = mkdtempSync(join(tmpdir(), "mako-fin-cost-"))
  try {
    const file = join(folder, "fin-cost.json")
    const costs = new FinCostModel(file)
    assert.deepEqual(costs.cost(), PRIOR_COST, "a machine that read nothing is on the prior")
    assert.equal(costs.measured(), false)
    // A light harness: about 0.1 core and 300 MB, 1 in 4 readings a little more; its builds take 3 cores and 1.5 GB.
    for (let at = 0; at < 4_000; at += 1) {
      const busy = at % 4 === 0
      costs.add({ harness: "codex", cores: busy ? 0.3 : 0.1, memoryBytes: (busy ? 0.45 : 0.3) * GB })
      if (at % 10 === 0) costs.add({ harness: "codex", cores: 3, memoryBytes: 1.5 * GB, build: true })
    }
    const codex = costs.of("codex")
    assert.ok(codex.cores >= 0.1 && codex.cores <= 0.3, `light cores near the 75th percentile: ${codex.cores}`)
    assert.ok(codex.memoryBytes >= 0.3 * GB && codex.memoryBytes <= 0.45 * GB, `memory near the 75th percentile: ${codex.memoryBytes / GB}`)
    assert.ok(Math.abs(codex.buildCores - 3) < 0.5, `a build's cores: ${codex.buildCores}`)
    assert.equal(costs.measured(), true)
    assert.deepEqual(costs.of("claude"), PRIOR_COST, "a harness it never read is the prior")
    const mixed = costs.cost({ codex: 1, claude: 1 })
    assert.ok(mixed.cores > codex.cores && mixed.cores < PRIOR_COST.cores, "the mix of Fins at work weighs each harness")
    costs.add({ harness: "codex", cores: Number.NaN, memoryBytes: 1 })
    assert.deepEqual(costs.of("codex"), codex, "a reading that isn't a number changes nothing")
    await costs.save()
    assert.deepEqual(new FinCostModel(file).of("codex"), codex, "kept for the next host")
    // Saved off the host's thread, one write at a time: a save asked for during one writes what came since, after it.
    costs.add({ harness: "claude", cores: 0.2, memoryBytes: 0.5 * GB })
    const writing = costs.save()
    costs.add({ harness: "grok", cores: 0.2, memoryBytes: 0.5 * GB })
    const after = costs.save()
    await writing
    await after
    const kept = new FinCostModel(file)
    assert.deepEqual([kept.of("claude"), kept.of("grok")], [costs.of("claude"), costs.of("grok")], "what came during a write is written after it")
    // A burst of builds-sized readings doesn't move the light cost: they're builds.
    for (let at = 0; at < 50; at += 1) costs.add({ harness: "codex", cores: 8, memoryBytes: 4 * GB })
    assert.equal(costs.of("codex").cores, codex.cores)
    assert.ok(deviceCapacity({ cores: 14, memoryBytes: 36 * GB }, costs.cost({ codex: 1 })).atOnce > 17, "a Mac that measured lighter Fins takes more")
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

// ── A version 1 file measured resident sizes: its memory estimates move once, by the first reading's footprint share.
{
  const folder = mkdtempSync(join(tmpdir(), "mako-fin-cost-"))
  try {
    const file = join(folder, "fin-cost.json")
    const estimate = (value: number) => ({ value, scale: value / 4 })
    const harness = (memory: number) => ({ light: 148_069, builds: 47_104, cores: estimate(0.063), memory: estimate(memory), buildCores: estimate(4), buildMemory: estimate(0.75 * GB) })
    writeFileSync(file, JSON.stringify({ version: 1, harnesses: { claude: harness(0.36 * GB), codex: harness(0.8 * GB) } }))
    const costs = new FinCostModel(file)
    assert.ok(Math.abs(costs.of("claude").memoryBytes - 0.36 * GB) < 1, "until a reading, version 1's estimate stands")
    // One reading: 0.13 GB of footprint where the resident sum is 0.3 GB.
    costs.add({ harness: "claude", cores: 0.063, memoryBytes: 0.13 * GB, residentBytes: 0.3 * GB })
    const claude = costs.of("claude")
    assert.ok(claude.memoryBytes > 0.14 * GB && claude.memoryBytes < 0.17 * GB, `scaled by 0.13 / 0.3, then the reading counted: ${claude.memoryBytes / GB}`)
    assert.ok(Math.abs(claude.buildMemoryBytes - 0.75 * GB * (0.13 / 0.3)) < 0.01 * GB, "builds' memory by the same share")
    assert.ok(Math.abs(claude.cores - 0.063) < 0.001, "the cores, unchanged by memory's unit, keep what they learned")
    costs.add({ harness: "claude", cores: 0.063, memoryBytes: 0.13 * GB, residentBytes: 0.3 * GB })
    assert.ok(costs.of("claude").memoryBytes > 0.14 * GB, "scaled once, not each reading")
    await costs.save()
    // SAFETY: save() just wrote this file from the model's own record of each harness.
    const stored = JSON.parse(readFileSync(file, "utf8")) as { version: number; harnesses: Record<string, { resident?: true }> }
    assert.equal(stored.version, 2)
    assert.equal(stored.harnesses.claude!.resident, undefined, "claude's estimates are footprint now")
    assert.equal(stored.harnesses.codex!.resident, true, "codex's wait for a reading of its own, across hosts")
    assert.ok(Math.abs(new FinCostModel(file).of("codex").memoryBytes - 0.8 * GB) < 1)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

// ── The cloud: sandboxes the plan runs at once and the spend ceiling pays an hour of, times Fins per sandbox.
{
  assert.equal(cloudCapacity({}), undefined, "nothing bounds it without a plan or a ceiling")
  assert.equal(cloudCapacity({ planSandboxes: 32 }), 32)
  assert.equal(cloudCapacity({ planSandboxes: 32, finsPerSandbox: 4 }), 128, "a bigger sandbox runs several")
  assert.equal(cloudCapacity({ planSandboxes: 32, sandboxCentsPerHour: 20, dailySpendCents: 2_000, spentTodayCents: 1_000 }), 32, "the ceiling has room for more than the plan")
  assert.equal(cloudCapacity({ planSandboxes: 32, sandboxCentsPerHour: 20, dailySpendCents: 2_000, spentTodayCents: 1_900 }), 5, "near the ceiling it takes what an hour more pays for")
  assert.equal(cloudCapacity({ planSandboxes: 32, sandboxCentsPerHour: 20, dailySpendCents: 2_000, spentTodayCents: 2_500, runningSandboxes: 3 }), 3, "past it, only what runs")
}

// ── The device's number: its capacity, and why while it has less left.
{
  let now = 0
  let reading: MacReading = { ...MAC, busyCores: 2, freeBytes: 20 * GB }
  const capacity = new FinCapacity({ read: async () => reading, costs: new FinCostModel(), hardware: () => MAC, now: () => now })
  let wakes = 0
  capacity.subscribe(() => { wakes += 1 })
  const look = async (working: number, looks = 1) => {
    for (let at = 0; at < looks; at += 1) {
      now += 10_000
      await capacity.observe(working, working ? { claude: working } : {})
    }
  }
  await look(0)
  assert.deepEqual(capacity.reading(), { atOnce: 17, why: "14 cores, 36 GB · a Fin ≈ 0.35 core, 0.8 GB · room for 1 build", measured: false })
  assert.equal(capacity.lowered(), undefined)
  wakes = 0
  // Swap nearly gone says nothing while the disk has room: macOS makes the next swap file as it needs one.
  reading = { ...reading, swapFreeBytes: 100 * 1024 ** 2, diskFreeBytes: 200 * GB }
  await look(5, 6)
  assert.equal(capacity.atOnce(), 17)
  reading = { ...reading, diskFreeBytes: 9 * GB }
  await look(5, 6)
  assert.equal(capacity.atOnce(), 5, "with no disk left to grow it, memory is short")
  reading = { ...reading, diskFreeBytes: 200 * GB, memoryPressure: "warning" }
  await look(5, 6)
  assert.deepEqual(capacity.reading(), { atOnce: 9, usual: 17, pressure: "memory pressure", why: "14 cores, 36 GB · a Fin ≈ 0.35 core, 0.8 GB · room for 1 build", measured: false })
  assert.equal(capacity.builds(), 1, "builds go one at a time meanwhile")
  // A waiting or refused start says the usual number and why it's lower.
  assert.deepEqual(capacity.lowered(), { normal: 17, why: "memory pressure", lately: 10 })
  assert.equal(placeFull({ place: "device", atOnce: 9, lowered: capacity.lowered()! }, 11),
    "11 Fins are at work on this device, and it takes 9 at once for now, not its usual 17: memory pressure. 2 past it: Fins already at work keep going when the number drops, and a Fin given new work goes on without waiting for room; a new start waits until fewer are at work")
  wakes = 0
  reading = { ...reading, memoryPressure: "normal" }
  await look(5)
  assert.equal(capacity.lowered()?.why, "recovering from memory pressure")
  assert.equal(wakes, 1, "what waits hears each rise")
  await look(5, 4)
  assert.equal(capacity.lowered(), undefined)
  // A Fin's own compiler taking gigabytes leaves the number alone while the machine has the room, and only then.
  const heavy = new FinCapacity({
    read: async () => reading, costs: new FinCostModel(), hardware: () => MAC, now: () => now,
    sampler: { sample: async () => [{ harness: "test", cores: 1, memoryBytes: 6 * GB, build: true }] },
  })
  await heavy.observe(1, { test: 1 }, [{ conversation: "worker", harness: "test" }])
  assert.ok(heavy.atOnce() >= 17, "20 GB free is room, whatever a build took")
  // A reading that fails lowers nothing and raises nothing.
  const blind = new FinCapacity({ read: async () => { throw new Error("sysctl failed") }, costs: new FinCostModel(), hardware: () => MAC, now: () => now })
  await blind.observe(3, { claude: 3 })
  assert.equal(blind.atOnce(), 17)
  const fixed = new FinCapacity({ read: async () => reading, costs: new FinCostModel(), fixed: 8 })
  assert.equal(fixed.atOnce(), 8, "MAKO_FIN_SLOTS sets a test host's whatever else")
  assert.equal(fixed.lowered(), undefined)
}

// Ten siblings left both a cut turn and paused work. Only a free place admits a restart.
{
  const queue = new FinRestarts()
  let running = 0
  const sent: string[] = []
  const stopped = new Set<string>()
  for (let i = 0; i < 10; i += 1) {
    const id = String(i)
    const current = () => !stopped.has(id)
    queue.hold(id, current, "turn", () => { running += 1; sent.push(id) })
    queue.hold(id, current, "paused", () => { sent.push("paused " + id) })
  }
  const drain = (batch = 1) => queue.drain(() => running < 2, () => running > 0, batch)
  drain()
  drain()
  assert.deepEqual(sent, ["0", "paused 0"])
  stopped.add("1")
  queue.observed()
  drain()
  assert.deepEqual(sent, ["0", "paused 0", "2", "paused 2"])
  queue.observed()
  drain()
  assert.equal(queue.size, 7, "the device limit still holds")
  running = 0
  drain()
  assert.equal(queue.size, 6)
  for (let remaining = 5; remaining >= 0; remaining -= 1) {
    running = 0
    drain()
    assert.equal(queue.size, remaining, "one Fin can always progress on an idle device")
  }
  assert.equal(new Set(sent).size, 18)
  assert.equal(sent.length, 18)
  // A look lets a batch back, as many as there's room for: what they take is read before the next.
  const back: string[] = []
  for (let i = 0; i < 10; i += 1) queue.hold(`b${i}`, () => true, "turn", () => { back.push(`b${i}`) })
  const batch = () => queue.drain((released) => back.length + released < 40, () => true, 4)
  queue.observed()
  batch()
  batch()
  assert.deepEqual(back, ["b0", "b1", "b2", "b3"], "four at one look, however often what waits is gone over")
  queue.observed()
  batch()
  assert.equal(back.length, 8)
}

// ── What a Fin costs here is learned from its processes, read only on the looks that pass the Fins at work.
{
  let now = 0
  let reads = 0
  let cpuSeconds = 100
  const table = async (): Promise<ProcessRow[]> => {
    reads += 1
    return [{ pid: 10, ppid: 1, rssKb: 400 * 1024, cpuPercent: 0, cpuSeconds, command: "/opt/codex/bin/codex app-server" }]
  }
  const costs = new FinCostModel()
  const capacity = new FinCapacity({
    read: async () => ({ cores: 14, memoryBytes: 36 * GB, busyCores: 2 }),
    costs,
    sampler: new FinCostSampler({ table, owned: () => [{ pid: 10, owner: "codex-fin" }], now: () => now }),
   
    hardware: () => ({ cores: 14, memoryBytes: 36 * GB }),
    now: () => now,
  })
  const fins = [{ conversation: "codex-fin", harness: "codex" }]
  await capacity.observe(1, { codex: 1 })
  assert.equal(reads, 0, "a start's look doesn't read every Fin's processes")
  await capacity.observe(0, {}, [])
  assert.equal(reads, 0, "the periodic look with no Fin at work reads no process table")
  for (let at = 0; at < 6; at += 1) {
    now += 10_000
    cpuSeconds += 1
    await capacity.observe(1, { codex: 1 }, fins)
  }
  assert.equal(reads, 6)
  const codex = costs.of("codex")
  assert.ok(codex.cores < PRIOR_COST.cores && codex.memoryBytes < PRIOR_COST.memoryBytes, `a lighter Fin than the prior moves its cost down: ${JSON.stringify(codex)}`)
  assert.deepEqual(costs.of("claude"), PRIOR_COST, "a harness not at work isn't read")
}

console.log("fin capacity: each machine's number from its hardware, its Fins' cost and what it has left, a step at a time")

// Account readings include held spend; unknown policy/usage cannot become unlimited local admission.
{
  const base = { at: 1, day: "2026-11-16", planSandboxes: 5, sandboxCentsPerHour: 20, runningSandboxes: 1, dailySpendCents: 100, spentTodayCents: 20, reservedTodayCents: 40 }
  const noon = Date.UTC(2026, 10, 16, 12)
  assert.equal(cloudFinLimits(CloudFinStatusSchema.parse(base), noon).spentTodayCents, 20)
  assert.equal(cloudFinLimits(base, noon).reservedTodayCents, 40)
  assert.equal(cloudFinLimits(base, noon).atOnce, 2)
  assert.equal(cloudFinLimits(base, noon).running, 1, "the machines running, as the reading says, for agents_status")
  assert.equal(cloudFinLimits(undefined, noon).atOnce, 0)
  assert.equal(cloudFinLimits({ ...base, unavailable: "usage" }, noon).atOnce, 0)
  // Past midnight UTC the day's spend starts over, before the next reading arrives: yesterday's full ceiling holds no Fin back.
  const spent = { ...base, spentTodayCents: 90, reservedTodayCents: 10 }
  assert.equal(cloudFinLimits(spent, Date.UTC(2026, 10, 16, 23, 59)).atOnce, 1, "today, the ceiling is spent: only the running sandbox")
  const after = cloudFinLimits(spent, Date.UTC(2026, 10, 17, 0, 0, 1))
  assert.equal(after.atOnce, 5, "a new day: the plan's sandboxes, which the ceiling pays an hour of each")
  assert.equal(after.spentTodayCents, 0)
  assert.equal(after.reservedTodayCents, 0)
  assert.equal(CloudFinStatusSchema.safeParse({ at: 1, day: base.day, runningSandboxes: 0, reservedTodayCents: 0 }).success, false)
  assert.equal(CloudFinStartSchema.safeParse({ op: "start:a:b", inputSha256: "a".repeat(64), thread: "t-" + "a".repeat(16), dailySpendCents: 9999 }).success, false, "no client policy overrides")
}
