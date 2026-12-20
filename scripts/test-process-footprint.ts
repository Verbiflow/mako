import assert from "node:assert/strict"
import { spawn, execFileSync, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { onLinux, onMac } from "@mako/host/base/platform"
import { macRecords, physicalFootprints, pssBytes } from "@mako/host/base/process-footprint"
import { readProcessTable } from "@mako/host/usage/mako-footprint"

/**
 * A process tree's memory is its physical footprint, not its resident size: resident size counts a shared binary again
 * in every process that maps it, so the Fin cost sampler's sum over a tree read two or three times what it costs.
 * `physicalFootprints` reads `ri_phys_footprint` on macOS, which must agree with `footprint`, and `Pss` on Linux.
 */

// The record `osascript` prints: a 16-byte uuid, then `rusage_info_v4`'s 64-bit fields.
const record = Buffer.alloc(296)
record.writeBigUInt64LE(100n * 1024n * 1024n, 64)
record.writeBigUInt64LE(35n * 1024n * 1024n, 72)
record.writeBigUInt64LE(48n * 1024n * 1024n, 240)
const parsed = macRecords(`12 ${record.toString("base64")}\nnot a line\n13 AAAA\n`)
assert.deepEqual([...parsed], [[12, { bytes: 35 * 1024 * 1024, peakBytes: 48 * 1024 * 1024 }]], "ri_phys_footprint and its lifetime peak; a short record is no reading")
assert.equal(pssBytes("Rss:              104576 kB\nPss:               40210 kB\nPss_Dirty:  1 kB\n"), 40_210 * 1024)
assert.equal(pssBytes(""), undefined)

/** A tree like a provider's: a parent holding 64 MB of its own, and two children that run the same binary as it. */
async function tree(): Promise<ChildProcess> {
  const holder = `
    const held = Buffer.alloc(64 * 1024 * 1024, 1)
    const { spawn } = require("node:child_process")
    const kids = [0, 1].map(() => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }))
    setTimeout(() => console.log(kids.map((kid) => kid.pid).join(" ")), 500)
    process.on("SIGTERM", () => { for (const kid of kids) kid.kill(); process.exit(0) })
    setInterval(() => held[0]++, 1000)`
  const parent = spawn(process.execPath, ["-e", holder], { stdio: ["ignore", "pipe", "inherit"] })
  await once(parent.stdout!, "data")
  return parent
}

if (onMac() || onLinux()) {
  const parent = await tree()
  try {
    const rows = await readProcessTable()
    const pids = [parent.pid!, ...rows.filter((row) => row.ppid === parent.pid).map((row) => row.pid)]
    assert.equal(pids.length, 3, "the parent and its two children")
    const read = await physicalFootprints(pids)
    assert.deepEqual([...read.keys()].sort(), [...pids].sort(), "each process of the tree is read")
    const resident = rows.filter((row) => pids.includes(row.pid)).reduce((sum, row) => sum + row.rssKb * 1024, 0)
    const footprint = [...read.values()].reduce((sum, one) => sum + one.bytes, 0)
    if (onMac()) {
      for (const pid of pids) {
        const text = execFileSync("/usr/bin/footprint", ["--noCategories", "-f", "bytes", "-p", String(pid)], { encoding: "utf8" })
        const expected = Number(/\]: [^\n]*Footprint: (\d+) B/.exec(text)?.[1])
        const got = read.get(pid)!.bytes
        // Read moments apart from a live process: within 2% or 1 MB.
        assert.ok(Math.abs(got - expected) <= Math.max(expected * 0.02, 1024 * 1024), `pid ${pid}: ${got} read, footprint says ${expected}`)
        assert.ok(read.get(pid)!.peakBytes >= got, "the peak is at least the reading")
      }
    }
    assert.ok(read.get(parent.pid!)!.bytes >= 60 * 1024 * 1024, "the parent's own 64 MB is counted")
    assert.ok(footprint < resident, `the tree's footprint (${Math.round(footprint / 2 ** 20)} MB) is under its summed resident size (${Math.round(resident / 2 ** 20)} MB), which counts node three times`)
    console.log(`tree of 3: footprint ${Math.round(footprint / 2 ** 20)} MB, summed resident ${Math.round(resident / 2 ** 20)} MB`)
  } finally {
    parent.kill("SIGTERM")
  }
  assert.equal((await physicalFootprints([2 ** 30])).size, 0, "a pid that doesn't exist is left out")
}
assert.equal((await physicalFootprints([])).size, 0)
console.log("Process footprint: ri_phys_footprint agrees with footprint for a sample tree, Pss parsed, and a tree's footprint reads under its summed resident size")
