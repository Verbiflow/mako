import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { createServer } from "node:net"
import { join } from "node:path"
import { z } from "zod"
import { askStop, connected, peer, spawned, type Channel, type Peer } from "./lib/scorecard-peer.ts"

// A device of scripts/scorecard-sync.ts, stopped as its driver stops it (`askStop`), before it started a host: its stop
// (`stopDevice`) removes its folder once nothing names it, and says so in its answer when something still does. Its
// folders are under one of the temp folder's `scorecard-device-*`, removed as it ends; a test killed outright leaves it.
const base = mkdtempSync(join(tmpdir(), "scorecard-device-"))
/** What a listening server's address carries that this reads. */
const AddressSchema = z.object({ port: z.number() })
/** A bound raced against what holds the process anyway (a child, a connection): it doesn't hold it itself. */
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref())
/** A wait between looks, which holds the process: once a device has gone nothing else may, and the test must still fail, and clean up. */
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
/** What this test started besides its devices' own stops, ended however it goes. */
const children: ReturnType<typeof spawn>[] = []

async function start(more: string[] = [], { pingMs }: { pingMs?: number } = {}): Promise<{ it: Peer; folder: string; channel: Channel; said: () => string; saidAll: Promise<string> }> {
  const channel = spawned(process.execPath, ["--import", "tsx", "scripts/scorecard-sync.ts", "--role", "device", "--root", base, ...more], { ...process.env, TSX_TSCONFIG_PATH: "tsconfig.scripts.json" })
  let log = ""
  channel.log?.on("data", (chunk: Buffer) => void (log += chunk.toString()))
  /** All it said on stderr, once that has closed: it has ended. */
  const saidAll = new Promise<string>((resolve) => void (channel.log ? channel.log.once("close", () => resolve(log)) : resolve(log)))
  const it = await peer("device", channel, { pingMs })
  // It says its folder on stderr just before it's ready, which may be read just after.
  for (const deadline = Date.now() + 5_000; !it.folders.size && Date.now() < deadline; ) await pause(50)
  const [folder] = [...it.folders]
  assert.ok(folder && existsSync(folder), `a device says its folder, which it made: ${folder}`)
  return { it, folder, channel, said: () => log, saidAll }
}

/**
 * A device as a remote computer's runs (`--listen`, `--run`), there in a folder named as its task, which its own command
 * line names: its stop must look past itself to remove it.
 */
async function startRemote(): Promise<{ it: Peer; folder: string; child: ReturnType<typeof spawn> }> {
  const server = createServer().listen(0, "127.0.0.1")
  await once(server, "listening")
  const { port } = AddressSchema.parse(server.address())
  server.close()
  // Its own, as a run's is: anything else naming the same folder (another run of this test) would keep it, and another
  // run's driver that drew the same port would be taken for its own.
  const run = randomUUID().slice(0, 8)
  const folder = join(base, `MakoScorecard-${run}-owner`)
  const child = spawn(process.execPath, ["--import", "tsx", "scripts/scorecard-sync.ts", "--role", "device", "--listen", String(port), "--run", run, "--root", folder], { stdio: "ignore", env: { ...process.env, TSX_TSCONFIG_PATH: "tsconfig.scripts.json" } })
  children.push(child)
  for (const deadline = Date.now() + 30_000; ; await pause(200)) {
    const channel = await connected(port, run).catch((error: Error) => (Date.now() < deadline ? undefined : Promise.reject(error)))
    if (channel) return { it: await peer("remote device", channel), folder, child }
  }
}

const ended = (it: Peer) => Promise.race([it.gone.then(() => true), sleep(10_000).then(() => false)])
try {
  // A test's options, refused wherever a run reaches another computer, before it makes anything. Its remote is one that
  // never resolves (RFC 6761), so a refusal that broke reaches no computer.
  for (const [args, refused] of [
    [["--host-folder", base, "--remote", "pc.invalid"], /--host-folder is a test's/],
    [["--host-folder", base, "--owner", "remote"], /--host-folder is a test's/],
    [["--host-folder", base, "--owner", "local", "--remote", "pc.invalid"], /--host-folder is a test's/],
    [["--role", "device", "--host-folder", base, "--listen", "1", "--run", "0a1b2c3d"], /--host-folder is a test's/],
    [["--hold-start"], /--hold-start is a test's/],
    [["--role", "device", "--hold-start", "--listen", "1", "--run", "0a1b2c3d"], /--hold-start is a test's/],
    [["--driver-silence", "1000"], /--driver-silence is a test's/],
    [["--fail-stop", "--remote", "pc.invalid"], /--fail-stop is a test's/],
    [["--fail-stop", "--owner", "remote"], /--fail-stop is a test's/],
    [["--role", "device", "--fail-stop", "--listen", "1", "--run", "0a1b2c3d"], /--fail-stop is a test's/],
    [["--role", "device", "--driver-silence", "1000", "--listen", "1", "--run", "0a1b2c3d"], /--driver-silence is a test's/],
    [["--role", "device", "--driver-silence", "2m"], /--driver-silence is milliseconds, not "2m"/],
    [["--role", "device", "--driver-silence", "0"], /--driver-silence is milliseconds, not "0"/],
    [["--role", "device", "--driver-silence", "Infinity"], /--driver-silence is milliseconds, not "Infinity"/],
    [["--role", "device", "--driver-silence", "1e300"], /--driver-silence is milliseconds, not "1e300"/],
    [["--role", "device", "--driver-silence", "120001"], /--driver-silence is milliseconds, not "120001"/],
  ] as const) {
    const refusal = spawnSync(process.execPath, ["--import", "tsx", "scripts/scorecard-sync.ts", ...args], { encoding: "utf8", timeout: 60_000, env: { ...process.env, TSX_TSCONFIG_PATH: "tsconfig.scripts.json" } })
    assert.ok(refusal.status !== 0 && refused.test(refusal.stderr), `refused: ${args.join(" ")}: ${refusal.status} ${refusal.stderr.slice(-300)}`)
  }
  {
    const { it, folder } = await start()
    assert.deepEqual(await askStop(() => it.ask("stop"), sleep), { left: [], done: true }, "a device asked to stop answers that nothing stayed")
    assert.equal(existsSync(folder), false, "having removed its folder")
    assert.ok(await ended(it), "and it ends")
  }
  {
    const { it, folder } = await start()
    // A process its host might have started, still working in the device's folder when the device stops.
    mkdirSync(join(folder, "data"))
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)", join(folder, "data")], { stdio: "ignore" })
    children.push(child)
    const startedAt = Date.now()
    const answer = await askStop(() => it.ask("stop"), sleep)
    assert.deepEqual(answer, { left: [`its folder ${folder} stays: node ${child.pid} outlived its host and still name it`], done: true }, "one whose folder something still names says so, once")
    assert.ok(existsSync(join(folder, "data")), "and keeps it")
    assert.ok(Date.now() - startedAt < 20_000, `having given it its time, and no second look: ${Date.now() - startedAt} ms`)
    assert.ok(await ended(it), "and it ends")
  }
  {
    // A stop that fails, reached both by a signal and by its driver's ask, as Ctrl-C and the run's cleanup both reach a
    // device: one stop, said once, and not done.
    const { it, folder, channel } = await start(["--fail-stop"])
    const asked = askStop(() => it.ask("stop"), sleep)
    channel.process?.kill("SIGTERM")
    const failed = { left: ["its stop failed: it was told to fail (--fail-stop)"], done: false }
    assert.deepEqual(await asked, failed, "a device whose stop failed says so once, and that it wasn't done")
    assert.deepEqual(await Promise.race([it.ownStop, sleep(30_000).then(() => "nothing in 30 s")]), failed, "the same as it ends")
    assert.ok(await ended(it), "and it ends")
    assert.ok(existsSync(folder), "its folder left, its stop having failed before it")
  }
  // A device that ends without its driver asking (its driver silent, an error nothing caught, a signal) says what its
  // stop left as it ends, over a pipe or a connection that may still be writing it: its driver counts that.
  const ownStop = (it: Peer) => Promise.race([it.ownStop, sleep(30_000).then(() => "nothing in 30 s")])
  {
    const { it, folder, channel } = await start(["--driver-silence", "1500"], { pingMs: 3_600_000 })
    assert.deepEqual(await ownStop(it), { left: [], done: true }, "a device whose driver fell silent says what its stop left")
    assert.equal(await it.gone, "exited 3", "and ends as one whose driver went")
    assert.equal(existsSync(folder), false, "having removed its folder")
    channel.close()
  }
  {
    const { it, folder, channel } = await start()
    // A line that isn't JSON fails the device's read of its driver, which nothing catches.
    channel.output.write("not a command\n")
    assert.deepEqual(await ownStop(it), { left: [], done: true }, "a device an uncaught error ended says what its stop left")
    assert.equal(await it.gone, "exited 1", "and ends as failed")
    assert.equal(existsSync(folder), false, "having removed its folder")
  }
  {
    // A driver busy elsewhere: answers it hasn't read fill the pipe between them, so the device's last line waits behind
    // them until its driver reads again, which it does only once the device has said it's telling it. The device ends
    // once that line has gone, not as it's written.
    const { it, folder, channel, said } = await start()
    channel.input.pause()
    for (let ask = 0; ask < 4_000; ask++) void it.ask("clock").catch(() => undefined)
    channel.process?.kill("SIGTERM")
    for (const deadline = Date.now() + 30_000; !said().includes("its stop is over: telling its driver what it left"); await pause(20)) assert.ok(Date.now() < deadline, "a device ended by a signal says it's telling its driver")
    channel.input.resume()
    assert.deepEqual(await ownStop(it), { left: [], done: true }, "and its driver hears it, behind what it hadn't read")
    assert.equal(existsSync(folder), false, "having removed its folder")
  }
  {
    const { it, folder, child } = await startRemote()
    child.kill("SIGTERM")
    assert.deepEqual(await ownStop(it), { left: [], done: true }, "a remote device a signal ended says what its stop left, over its connection")
    assert.ok(await ended(it), "and it ends")
    assert.equal(existsSync(folder), false, "having removed its folder")
  }
  {
    const { it, folder } = await startRemote()
    assert.ok(existsSync(folder), "a remote device's folder is the one it was named")
    assert.deepEqual(await askStop(() => it.ask("stop"), sleep), { left: [], done: true }, "a remote device, whose own command line names its folder, answers that nothing stayed")
    assert.equal(existsSync(folder), false, "having removed it")
    assert.ok(await ended(it), "and it ends")
  }
  // A stop that comes while an owner's start waits on its stand-in model, however the stop came (asked, a signal, its
  // driver gone): that start goes no further, so no host is started after its folders were taken. The start is held
  // there until the stop begins (`--hold-start`), and its host is a stand-in that only says it ran, never a real one.
  const host = join(base, "host")
  const ran = join(base, "host-ran")
  mkdirSync(join(host, "dist-electron"), { recursive: true })
  writeFileSync(join(host, "dist-electron", "entry.js"), `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "ran")\n`)
  for (const how of ["asked", "SIGTERM", "its driver gone"] as const) {
    const { it, folder, channel, said, saidAll } = await start(["--host-folder", host, "--hold-start"])
    const starting = it.ask("start", { name: "owner", cloud: "http://127.0.0.1:9", owner: true }).then(() => "started", (error: Error) => error.message)
    for (const deadline = Date.now() + 30_000; !said().includes("its start is held until its stop begins"); await pause(50)) assert.ok(Date.now() < deadline, `its start is held (${how})`)
    if (how === "asked") {
      assert.deepEqual(await askStop(() => it.ask("stop"), sleep), { left: [], done: true }, "a device stopped as its owner's start waits answers that nothing stayed")
      assert.match(await starting, /this device is stopping, so its host isn't started/, "and its start goes no further")
    } else if (how === "SIGTERM") channel.process?.kill("SIGTERM")
    else channel.close()
    assert.ok(await ended(it), `it ends (${how})`)
    // A device says its host as it starts it, before anything else of that start (`its host is …`).
    assert.doesNotMatch(await saidAll, /^its host is /m, `no host was started (${how})`)
    assert.equal(existsSync(ran), false, `nor did a host run (${how})`)
    assert.equal(existsSync(folder), false, `and its folder, with the owner's home made in it, is gone (${how})`)
  }
} finally {
  for (const child of children) child.kill("SIGKILL")
  rmSync(base, { recursive: true, force: true })
}
process.stdout.write("scorecard device: stopped as its driver stops it, a device removes its folder, or says what still names it\n")
