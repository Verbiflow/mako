import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { totalmem } from "node:os"
import { freeMemory, memoryPressure, windowsMemoryPressure } from "@mako/host/base/machine-load"
import { HostStopping } from "@mako/host/base/host-stopping"
import { onWindows } from "@mako/host/base/platform"
import { physicalFootprints } from "@mako/host/base/process-footprint"
import { parseWindowsMemory, parseWindowsProcesses, windowsMemory, WindowsMachine, windowsProcessRows, type WindowsMemory } from "@mako/host/base/windows-machine"
import { FinCapacity } from "@mako/host/conversations/fin-capacity-host"
import { buildFits } from "@mako/host/conversations/build-lane"
import { FinCostModel } from "@mako/host/conversations/fin-cost"
import { memoryKept } from "@mako/host/conversations/fin-capacity"
import { WARM_FLOOR, warmLimit } from "@mako/host/conversations/warm-limit"
import { readProcessTable, windowsTable } from "@mako/host/usage/mako-footprint"

/**
 * Windows' memory and processes as the host reads them (`npm run test:windows-machine`): what the helper says, the
 * pressure that makes, and that the Fins' number, the idle providers and the build lane each act on it. On Windows it
 * also asks the real helper.
 */

const GB = 1024 ** 3
const PC: WindowsMemory = { availableBytes: 14 * GB, physicalBytes: 32 * GB, commitAvailableBytes: 40 * GB, commitLimitBytes: 91 * GB }

// ── How short Windows is: whichever of memory and commit has less of itself left.
{
  assert.equal(windowsMemoryPressure(PC), "normal")
  assert.equal(windowsMemoryPressure({ ...PC, availableBytes: 5 * GB }), "warning")
  assert.equal(windowsMemoryPressure({ ...PC, availableBytes: 2 * GB }), "critical")
  assert.equal(windowsMemoryPressure({ ...PC, commitAvailableBytes: 12 * GB }), "warning", "commit runs short while memory is free")
  assert.equal(windowsMemoryPressure({ ...PC, commitAvailableBytes: 6 * GB }), "critical", "85 of 91 GB charged")
}

// ── What the helper says, whole or not at all.
{
  assert.deepEqual(parseWindowsMemory(["memory 100 200 300 400"]), { availableBytes: 100, physicalBytes: 200, commitAvailableBytes: 300, commitLimitBytes: 400 })
  for (const said of [undefined, [], ["failed memory 5"], ["memory 1 2 3"], ["memory 0 0 0 0"]]) assert.equal(parseWindowsMemory(said), undefined)
  const started = Date.UTC(2026, 11, 21)
  const lines = [`process 40 4 2048 4096 25000000 ${(started + 11_644_473_600_000) * 1e4} C:\\Program Files\\a b.exe\t"C:\\Program Files\\a b.exe" --x "y z"`, `process 8 0 0 0 0 0 Registry\tRegistry`, "done"]
  const rows = parseWindowsProcesses(lines)!
  assert.deepEqual(rows[0], { pid: 40, ppid: 4, workingSetBytes: 2048, privateBytes: 4096, cpuSeconds: 2.5, startedMs: started, executable: "C:\\Program Files\\a b.exe", command: '"C:\\Program Files\\a b.exe" --x "y z"' })
  assert.equal(rows.length, 2, "a process Windows won't describe is still listed")
  assert.equal(parseWindowsProcesses(lines.slice(0, -1)), undefined, "a list cut short is none")
  assert.equal(parseWindowsProcesses(["process 40 4 2048 4096 25000000 0 no tab", "done"]), undefined, "nor is one with a line it can't read")
  assert.equal(parseWindowsProcesses(["failed processes 5"]), undefined)
  assert.deepEqual(windowsTable(rows, started + 10_000)[0], { pid: 40, ppid: 4, rssKb: 2, cpuPercent: 25, cpuSeconds: 2.5, command: rows[0]!.command })
}

// ── What acts on it: with each pressure read, the Fins' number, the warm providers' and a second build.
{
  const act = async (memory: WindowsMemory) => {
    const capacity = new FinCapacity({
      costs: new FinCostModel(),
      hardware: () => ({ cores: 16, memoryBytes: 32 * GB }),
      now: () => 1_000_000,
      read: async () => ({ cores: 16, memoryBytes: 32 * GB, memoryPressure: windowsMemoryPressure(memory), freeBytes: Math.min(memory.availableBytes, memory.commitAvailableBytes) }),
    })
    let released = 0
    capacity.subscribeMemoryPressure(() => released++)
    const usual = capacity.atOnce()
    await capacity.observe(8, { codex: 8 })
    const { peakBytes, slots, totalBytes, pressed } = capacity.buildReading()
    return { lowered: capacity.atOnce() < usual, released, warm: warmLimit(capacity.warm(), 1_000_000), pressed, second: buildFits({ freeBytes: Math.min(memory.availableBytes, memory.commitAvailableBytes), peakBytes, slots, leaveBytes: memoryKept(totalBytes), pressed, running: [{}] }) }
  }
  const calm = await act({ ...PC, availableBytes: 24 * GB })
  assert.deepEqual({ ...calm, warm: calm.warm > WARM_FLOOR }, { lowered: false, released: 0, warm: true, pressed: false, second: true }, "a PC with room is left as it was")
  for (const [short, memory] of Object.entries({ warning: { ...PC, commitAvailableBytes: 12 * GB }, critical: { ...PC, commitAvailableBytes: 6 * GB } }))
    assert.deepEqual(await act(memory), { lowered: true, released: 1, warm: WARM_FLOOR, pressed: true, second: false }, `${short}: fewer Fins, idle providers let go, no second build`)
}

// ── The real helper, on Windows: one process answers every reading.
if (onWindows()) {
  assert.equal(await windowsMemory(), undefined, "outside a host there is no helper, and Node's own reading stands in")
  const host = new HostStopping()
  host.machine = new WindowsMachine()
  await host.run(readMachine)
  host.machine.close()
}
async function readMachine() {
  const first = await windowsMemory()
  assert.ok(first, "the helper reads memory")
  assert.ok(Math.abs(first.physicalBytes - totalmem()) < GB / 4, `${first.physicalBytes} is this machine's memory`)
  assert.ok(first.commitLimitBytes >= first.physicalBytes && first.availableBytes < first.physicalBytes)
  const times: number[] = []
  for (let read = 0; read < 50; read++) {
    const at = performance.now()
    assert.ok(await windowsMemory())
    times.push(performance.now() - at)
  }
  const at = performance.now()
  const rows = await windowsProcessRows()
  const listed = performance.now() - at
  assert.ok(rows, "the helper lists the processes")
  assert.ok(rows.some((row) => row.pid === process.pid && row.ppid === process.ppid), "it lists this process under its parent")
  assert.equal(rows.find((row) => row.pid === process.pid)!.executable.toLowerCase(), process.execPath.toLowerCase(), "and its program by its whole path")
  assert.equal(rows.filter((row) => row.ppid === process.pid && row.command.endsWith(" machine")).length, 1, "one helper has answered every reading")
  // A child holding 300 MB reads as holding it, by the table and by its footprint.
  const holder = spawn(process.execPath, ["-e", "const b = Buffer.alloc(300 * 1024 ** 2, 1); console.log('held'); setInterval(() => b[0]++, 1000)"], { stdio: ["ignore", "pipe", "ignore"] })
  try {
    await new Promise((resolve) => holder.stdout.once("data", resolve))
    await new Promise((resolve) => setTimeout(resolve, 1_100))
    const held = (await readProcessTable()).find((row) => row.pid === holder.pid)
    assert.ok(held && held.ppid === process.pid && held.rssKb * 1024 > 300 * 1024 ** 2, "the process table finds a child and what it holds")
    assert.ok((await physicalFootprints([holder.pid!])).get(holder.pid!)!.bytes > 300 * 1024 ** 2)
  } finally {
    holder.kill()
  }
  const { freeBytes } = (await freeMemory())!
  times.sort((a, b) => a - b)
  console.log(`memory ${await memoryPressure()}, ${(freeBytes / GB).toFixed(1)} GB to give; a reading takes ${times[25]!.toFixed(2)} ms (median of 50, longest ${times[49]!.toFixed(2)}), ${rows.length} processes ${listed.toFixed(1)} ms`)
}
console.log("PASS: Windows' memory reads short by memory or commit, and the Fins' number, idle providers and builds act on it")
