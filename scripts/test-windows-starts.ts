// What looking at the harnesses' open sessions starts on Windows (`npm run test:windows-starts`): one `mako-windows
// machine`, however many sessions are open and however often they're looked at. Each look asks when each session's
// process started, and a PowerShell for each was 20 a minute on a host nobody was using, with three sessions open.
// The looks run in a child of this test, whose every start is written down as it happens.
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { z } from "zod"
import { HostStopping } from "@mako/host/base/host-stopping"
import { onWindows } from "@mako/host/base/platform"
import { processStartedAt } from "@mako/host/base/process-liveness"
import { WindowsMachine } from "@mako/host/base/windows-machine"
import { claudeProcessProbeFor } from "@mako/host/harnesses/claude/process-probe"
import { createDevinProcessProbe } from "@mako/host/harnesses/devin/process-probe"
import { recordProcessStarts, startsFile } from "./lib/process-starts.mjs"

const LOOKS = 4
/** The sessions this test starts, and the compiler `tsx` runs it through. */
const NOT_THE_LOOKS = /^(?:node|esbuild)\.exe /

/** Past the second one list of processes answers for, so each look takes its own. */
const APART_MS = 1_100

const home = process.env.MAKO_TEST_LOOKS_HOME
if (!onWindows()) console.log("SKIP: Windows' own process readings are only there on Windows")
else if (home) await looks(home)
else {
  const folder = await mkdtemp(join(tmpdir(), "mako-windows-starts-"))
  const file = startsFile(folder)
  try {
    const args = [...process.execArgv, fileURLToPath(import.meta.url)]
    console.log(execFileSync(process.execPath, args, { env: { ...process.env, ...recordProcessStarts(file), MAKO_TEST_LOOKS_HOME: folder }, encoding: "utf8", timeout: 60_000 }).trim())
    const Start = z.object({ file: z.string(), args: z.array(z.string()) })
    const starts = (await readFile(file, "utf8")).split("\n").filter(Boolean).map((line) => Start.parse(JSON.parse(line)))
      .map((start) => [basename(start.file), ...start.args.slice(0, 1)].join(" ")).filter((start) => !NOT_THE_LOOKS.test(start))
    assert.deepEqual(starts, ["mako-windows.exe machine"], `${LOOKS} looks start the reader once and nothing else`)
    console.log("PASS: looking at open sessions starts one reader on Windows, and no PowerShell")
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}

async function looks(folder: string) {
  const sessions = join(folder, ".claude", "sessions")
  await mkdir(sessions, { recursive: true })
  const record = (sessionId: string, pid: number, startedAt: number) => writeFile(join(sessions, `${sessionId}.json`), JSON.stringify({ sessionId, pid, startedAt, status: "busy" }))
  const open = [1, 2, 3].map(() => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", env: { ...process.env, NODE_OPTIONS: "" } }))
  const ended = spawn(process.execPath, ["-e", "0"], { stdio: "ignore", env: { ...process.env, NODE_OPTIONS: "" } })
  await new Promise((resolve) => ended.once("exit", resolve))
  const host = new HostStopping()
  host.machine = new WindowsMachine()
  try {
    await Promise.all(open.map((child, index) => record(`open-${index}`, child.pid!, Date.now())))
    await record("ended", ended.pid!, Date.now())
    // Its process ended and another has its pid now, which started long after the record says.
    await record("recycled", process.pid, Date.now() - 24 * 3_600_000)
    await host.run(async () => {
      const claude = claudeProcessProbeFor(folder)
      const devin = createDevinProcessProbe()
      for (let look = 0; look < LOOKS; look++) {
        const [found, devins] = await Promise.all([claude.probe(AbortSignal.timeout(10_000)), devin.probe(AbortSignal.timeout(10_000))])
        assert.ok(found.kind === "available", JSON.stringify(found))
        assert.deepEqual(found.sessions.map((session) => session.nativeId).sort(), ["open-0", "open-1", "open-2"], "the sessions whose own process runs")
        assert.notEqual(devins.kind === "unavailable" && devins.reason, "failed", "Devin's processes are read too")
        await delay(APART_MS)
      }
      const signal = AbortSignal.timeout(10_000)
      const started = await processStartedAt(process.pid, signal)
      assert.ok(Math.abs(started - (Date.now() - process.uptime() * 1_000)) < 3_000, "a start is the process's own")
      assert.equal(await processStartedAt(process.pid, signal, true), started, "and reads the same each time, to the millisecond")
      await assert.rejects(processStartedAt(ended.pid!, signal), /unreadable/, "one that ended has none")
    })
    console.log(`${LOOKS} looks at three open sessions, one ended and one whose pid is another's now`)
  } finally {
    host.machine.close()
    for (const child of open) child.kill()
  }
}
