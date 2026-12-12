import assert from "node:assert/strict"
import test from "node:test"
import { annexB, caseErrors, counter, distinctness, spread } from "./lib/bench-media-frames.mjs"
import { account, macRows, sampleProcesses } from "./lib/bench-media-processes.mjs"

test("A wrapper, a log reader and a different run do not count as helpers", () => {
  const helper = "/scratch/space here/mako-video"
  const meter = account({ host: 1, helper, chromium: 5 })
  const rows = macRows(`
    1 0 1-02:30:00.00 400 node script
    2 1 0:00.02 50 /bin/bash ${helper} frames
    3 2 0:00.01 40 tee /scratch/mako-video.log
    4 0 0:01.00 65 ${helper} frames --fps 60
    5 1 0:00.00 100 Chromium
    6 5 0:00.00 200 Chromium Helper --type=gpu-process
    7 1 0:00.00 450 /scratch/space here/mako-video-wrapper frames
  `)
  assert.equal(rows[0].cpu, 95400)
  meter.sample(rows)
  meter.sample([...rows, ...macRows(`8 2 0:01.50 2000 ${helper} frames --fps 60`)])
  meter.sample(rows)
  const { groups } = meter.report(2)
  assert.deepEqual(groups.helper, { processes: 1, cores: 0.75, peakRssMb: 2 })
  assert.equal(groups.chromium.processes, 2)
  assert.equal(groups["chromium.gpu-process"].processes, 1)
})

test("The sampler starts and stops asynchronously and returns only aggregates", async () => {
  const sampler = await sampleProcesses({})
  const result = await sampler.stop()
  assert.ok(result.samples >= 2)
  assert.equal(result.groups.host.processes, 1)
  assert.equal(JSON.stringify(result).includes("command"), false)
})

test("Reject blank cells, count unique frames once and flag backwards movement", () => {
  const marker = Buffer.alloc(16 * 4)
  assert.equal(counter(marker, 16, 4), null)
  marker[16 + 15] = 255
  marker.fill(255, 48, 63)
  assert.equal(counter(marker, 16, 4), 1)
  const decoded = distinctness([1, 2, 2, 1, null, 3], 2)
  assert.deepEqual(decoded, { frames: 6, invalid: 1, regressions: 1, uniqueCounters: 3, distinctFps: 1.5, longestHoldFrames: 2 })
  assert.equal(caseErrors({ decoded }).length, 2)
  assert.deepEqual(spread([]), { p50: null, p95: null, max: null })
})

test("A helper can have one process and many frames. Mismatches and empty runs fail.", () => {
  const result = { mode: "recording", resources: { groups: { helper: { processes: 1 } } },
    receipt: { status: "finished", encodedFrames: 130 }, decoded: { frames: 130, uniqueCounters: 129 }, helperSummary: [{ frames: 130 }] }
  assert.deepEqual(caseErrors(result), [])
  assert.ok(caseErrors({ ...result, helperSummary: [{ frames: 129 }] }).length)
  assert.ok(caseErrors({ ...result, helperSummary: [] }).length)
  assert.ok(caseErrors({ ...result, resources: { groups: {} } }).length)
  assert.ok(caseErrors({ mode: "frames", slots: 300, units: 0 }).length)
  assert.ok(caseErrors({ screenshots: { jpeg: { error: "capture failed" } } }).length)
})

test("The live decoder receives the key unit's parameter sets before the picture", () => {
  const description = Buffer.from([1, 0, 0, 0, 255, 225, 0, 1, 103, 1, 0, 1, 104])
  const data = Buffer.from([0, 0, 0, 1, 101])
  assert.deepEqual(annexB([{ kind: "key", description, data }]), Buffer.from([0, 0, 0, 1, 103, 0, 0, 0, 1, 104, 0, 0, 0, 1, 101]))
  assert.throws(() => annexB([{ kind: "delta", data: data.subarray(0, 4) }]), /NAL/)
})
