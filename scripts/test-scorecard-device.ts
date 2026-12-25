import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { createServer } from "node:net"
import { join } from "node:path"
import { z } from "zod"
import { askStop, connected, peer, spawned, type Peer } from "./lib/scorecard-peer.ts"

// A device of scripts/scorecard-sync.ts, stopped as its driver stops it (`askStop`), before it started a host: its stop
// (`stopDevice`) removes its folder once nothing names it, and says so in its answer when something still does. Its
// folders are under one of the temp folder's `scorecard-device-*`, removed as it ends; a test killed outright leaves it.
const base = mkdtempSync(join(tmpdir(), "scorecard-device-"))
/** What a listening server's address carries that this reads. */
const AddressSchema = z.object({ port: z.number() })
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref())
/** What this test started besides its devices' own stops, ended however it goes. */
const children: ReturnType<typeof spawn>[] = []

async function start(more: string[] = []): Promise<{ it: Peer; folder: string }> {
  const it = await peer("device", spawned(process.execPath, ["--import", "tsx", "scripts/scorecard-sync.ts", "--role", "device", "--root", base, ...more], { ...process.env, TSX_TSCONFIG_PATH: "tsconfig.scripts.json" }))
  // It says its folder on stderr just before it's ready, which may be read just after.
  for (const deadline = Date.now() + 5_000; !it.folders.size && Date.now() < deadline; ) await sleep(50)
  const [folder] = [...it.folders]
  assert.ok(folder && existsSync(folder), `a device says its folder, which it made: ${folder}`)
  return { it, folder }
}

/**
 * A device as a remote computer's runs (`--listen`, `--run`), there in a folder named as its task, which its own command
 * line names: its stop must look past itself to remove it.
 */
async function startRemote(): Promise<{ it: Peer; folder: string }> {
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
  for (const deadline = Date.now() + 30_000; ; await sleep(200)) {
    const channel = await connected(port, run).catch((error: Error) => (Date.now() < deadline ? undefined : Promise.reject(error)))
    if (channel) return { it: await peer("remote device", channel), folder }
  }
}

const ended = (it: Peer) => Promise.race([it.gone.then(() => true), sleep(10_000).then(() => false)])
try {
  {
    const { it, folder } = await start()
    assert.deepEqual(await askStop(() => it.ask("stop"), sleep), { left: [] }, "a device asked to stop answers that nothing stayed")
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
    assert.deepEqual(answer, { left: [`its folder ${folder} stays: node ${child.pid} outlived its host and still name it`] }, "one whose folder something still names says so, once")
    assert.ok(existsSync(join(folder, "data")), "and keeps it")
    assert.ok(Date.now() - startedAt < 20_000, `having given it its time, and no second look: ${Date.now() - startedAt} ms`)
    assert.ok(await ended(it), "and it ends")
  }
  {
    const { it, folder } = await startRemote()
    assert.ok(existsSync(folder), "a remote device's folder is the one it was named")
    assert.deepEqual(await askStop(() => it.ask("stop"), sleep), { left: [] }, "a remote device, whose own command line names its folder, answers that nothing stayed")
    assert.equal(existsSync(folder), false, "having removed it")
    assert.ok(await ended(it), "and it ends")
  }
  {
    // A stop that comes while an owner's start waits for its stand-in model: that start goes no further, so no host is
    // started after its folders were taken. Its host is a stand-in that only says it ran, never a real one.
    const host = join(base, "host")
    const ran = join(base, "host-ran")
    mkdirSync(join(host, "dist-electron"), { recursive: true })
    writeFileSync(join(host, "dist-electron", "entry.js"), `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "ran")\n`)
    const { it, folder } = await start(["--host-folder", host])
    const starting = it.ask("start", { name: "owner", cloud: "http://127.0.0.1:9", owner: true }).then(() => "started", (error: Error) => error.message)
    assert.deepEqual(await askStop(() => it.ask("stop"), sleep), { left: [] }, "a device stopped as its owner's start waits answers that nothing stayed")
    assert.match(await starting, /this device is stopping, so its host isn't started/, "and its start goes no further")
    assert.ok(await ended(it), "and it ends")
    assert.equal(existsSync(ran), false, "no host was started")
    assert.equal(existsSync(folder), false, "and its folder, with the owner's home made in it, is gone")
  }
} finally {
  for (const child of children) child.kill("SIGKILL")
  rmSync(base, { recursive: true, force: true })
}
process.stdout.write("scorecard device: stopped as its driver stops it, a device removes its folder, or says what still names it\n")
