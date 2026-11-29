import assert from "node:assert/strict"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { awaitApplicationClosed } from "@mako/host/application/local-update-installer"
import { acquireHostLock } from "@mako/host/base/host-lock"

/**
 * A host that quit for an update and never finished exiting blocked the next install for good (2026-11-29): the person
 * pressed Install and got "Mako processes are still running (pid 62756, 62768, 62823). Quit Mako and close its MCP
 * clients", naming a host whose app had gone (its parent launchd), that held no data root's lock, its exit parked on a
 * debugger left attached, and its zombie child. Nothing the person could do would end it.
 *
 * Here a stand-in for that host runs from a fixture bundle as `Mako Helper`: it takes a data root's lock and lets go,
 * starts a child it never reaps, ignores SIGTERM and parks its main thread, adopted by launchd. The installer must end
 * it itself and go on, and must leave alone, and name, a helper that's in use: one an agent (this test) started.
 *
 * Only this test's own processes are ever listed to the installer or signalled: the person's Mako runs on this Mac too.
 *
 *   tsx scripts/test-orphaned-host-install.ts
 */
const self = fileURLToPath(import.meta.url)
const execute = promisify(execFile)

if (process.argv[2] === "orphan") await orphan(process.argv[3]!)
else if (process.argv[2] === "launch") launch()
else if (process.platform !== "darwin") console.log("Orphaned host install: macOS only, skipped")
else await check()

/** The stuck host: let go of its data root, a child it never reaps, SIGTERM ignored, its main thread parked. */
async function orphan(dataRoot: string) {
  const lock = await acquireHostLock(dataRoot)
  assert.equal(lock.kind, "held")
  await lock.release()
  // It ends once the main thread is parked, so nothing reaps it.
  spawn("/bin/sleep", ["3"], { stdio: "ignore" })
  process.on("SIGTERM", () => undefined)
  await new Promise((done) => setTimeout(done, 300))
  console.log(`ready ${process.pid}`)
  for (;;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
}

/** Starts the orphan detached and leaves, so launchd adopts it as it adopted the person's. */
function launch() {
  const [helper, dataRoot] = process.argv.slice(3)
  const child = spawn(helper!, [...process.execArgv, self, "orphan", dataRoot!], { detached: true, stdio: ["ignore", "pipe", "ignore"] })
  child.stdout!.on("data", (chunk: Buffer) => {
    process.stdout.write(chunk)
    process.exit(0)
  })
}

async function check() {
  const root = await mkdtemp(join(tmpdir(), "mako-orphaned-host-"))
  const bundle = join(root, "Mako.app")
  const helperDirectory = join(bundle, "Contents/Frameworks/Mako Helper.app/Contents/MacOS")
  const helper = join(helperDirectory, "Mako Helper")
  const dataRoot = join(root, "data")
  const ours = new Set<number>()
  const inUse: ChildProcess[] = []
  let orphanPid: number | undefined
  try {
    await mkdir(helperDirectory, { recursive: true })
    await copyFile(process.execPath, helper)
    const launched = spawn(helper, [...process.execArgv, self, "launch", helper, dataRoot], { stdio: ["ignore", "pipe", "inherit"] })
    const [line] = await once(launched.stdout!, "data")
    orphanPid = Number(/ready (\d+)/.exec(String(line))?.[1])
    assert.ok(orphanPid > 0, "the stand-in said its pid")
    ours.add(orphanPid)
    await once(launched, "exit")
    const zombies = async () => {
      const { stdout } = await execute("ps", ["-axo", "pid=,ppid=,stat="])
      return stdout.split("\n").flatMap((text) => {
        const [pid, ppid, stat] = text.trim().split(/\s+/)
        return Number(ppid) === orphanPid && stat?.startsWith("Z") ? [Number(pid)] : []
      })
    }
    for (const deadline = Date.now() + 20_000; ; await new Promise((done) => setTimeout(done, 50))) {
      const { stdout } = await execute("ps", ["-o", "ppid=", "-p", String(orphanPid)])
      if (Number(stdout.trim()) === 1 && (await zombies()).length) break
      assert.ok(Date.now() < deadline, "the stand-in is adopted by launchd, with a zombie child")
    }
    for (const pid of await zombies()) ours.add(pid)
    // Started before the install, as the person's had been the day before.
    await new Promise((done) => setTimeout(done, 2_100))

    // The listing the installer reads, cut to this test's processes; the person's own are never shown to it.
    const run = async (command: string, args: string[]) => {
      const result = await execute(command, args, { maxBuffer: 16 * 1024 * 1024 }).catch((error: { stdout?: string; stderr?: string }) => {
        if (command === "ps" && args.includes("-p")) return { stdout: error.stdout ?? "", stderr: error.stderr ?? "" }
        throw error
      })
      if (command !== "ps" || !args.includes("-axo")) return result
      return { ...result, stdout: result.stdout.split("\n").filter((text) => ours.has(Number(text.trim().split(/\s+/)[0]))).join("\n") }
    }
    const signals: Array<[number, string]> = []
    const signal = (pid: number, name: "SIGTERM" | "SIGKILL") => {
      assert.ok(ours.has(pid), `only this test's processes are signalled, not pid ${pid}`)
      signals.push([pid, name])
      process.kill(pid, name)
    }
    const started = Date.now()
    await awaitApplicationClosed(bundle, orphanPid, { run, signal, waitMs: 20_000, graceMs: 1_500 })
    assert.ok(Date.now() - started < 15_000, "the install went on once the stuck host was ended, without waiting out its limit")
    assert.throws(() => process.kill(orphanPid!, 0), "the stuck host is gone")
    assert.deepEqual(signals, [[orphanPid, "SIGTERM"], [orphanPid, "SIGKILL"]], "TERM first, then KILL once its grace passed, to the stuck host alone")
    assert.deepEqual(await zombies(), [], "its zombie went with it")

    // A helper an agent started, and still uses, is never ended: the person is told which, and what ends it.
    const used = spawn(helper, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } })
    inUse.push(used)
    ours.add(used.pid!)
    await new Promise((done) => setTimeout(done, 1_100))
    const failure = await awaitApplicationClosed(bundle, orphanPid, { run, signal, waitMs: 1_000, graceMs: 500 }).then(() => null, (error: Error) => error.message)
    assert.ok(failure, "a helper in use keeps the install from going on")
    assert.equal(used.exitCode, null, "and is left running")
    const parent = (await execute("ps", ["-o", "ucomm=", "-p", String(process.pid)])).stdout.trim()
    assert.equal(
      failure,
      `The update wasn't installed: ${parent} (pid ${process.pid}) is using Mako's tools (pid ${used.pid}). Close ${parent}, or end its session, then update again.`,
      "the message names the session using it and the one thing that ends it"
    )
    assert.equal(signals.filter(([pid]) => pid === used.pid).length, 0, "nothing was sent to it")
    assert.equal((await readFile(join(dataRoot, "host.lock"), "utf8")).trim(), String(orphanPid), "the fixture's data root is the stand-in's own")
    console.log("Orphaned host install: a stuck host left from before the install, adopted by launchd and holding no data root, is ended (TERM, then KILL) with its zombie, and the install goes on; a helper in use is left running and named with what ends it")
  } finally {
    for (const child of inUse) child.kill("SIGKILL")
    if (orphanPid) try { process.kill(orphanPid, "SIGKILL") } catch { /* gone */ }
    await rm(root, { recursive: true, force: true })
  }
}
