import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { z } from "zod"
import { onDevice } from "@mako/host/control/device-exec"
import { TransferStore } from "@mako/host/control/device-transfer"
import { RemoteCallerSchema, RemoteControl, RemoteControlHost } from "@mako/host/control/remote-control"
import { chainFingerprint } from "@mako/host/harnesses/cloud-sign-in"
import { codexCloudSignIn } from "@mako/host/harnesses/codex/accounts"

// The device list and link are fixtures. There is no account, trust exchange or native desktop here.
const windows = process.platform === "win32"
const root = await mkdtemp(join(await realpath(tmpdir()), "mako device "))
// This standalone proof owns its home. The runner's profile and TEMP can be on different drives.
if (windows) process.env.USERPROFILE = root
const data = join(root, "here")
const work = join(root, "work folder")
const source = join(work, "a file.txt")
const pcPath = windows ? source : String.raw`C:\Users\someone\work folder\a file.txt`
const relative = String.raw`~\work folder\a file.txt`
const Command = z.record(z.string(), z.json())
const Pulled = z.object({ path: z.string(), sent: z.number() })
const pc = new RemoteControlHost({
  start: async () => {}, running: () => false, call: async () => assert.fail("no desktop call"), stop: async () => {},
}, () => "PC", { store: new TransferStore(join(root, "pc-store")) })
const client = new RemoteControl({
  caller: (thread) => ({ thread, label: "Test", tier: "full" }),
  dataDir: () => data,
  devices: async () => ({ current: "here", devices: [{ id: "pc", kind: "desktop", name: "PC", platform: "Windows 11", link: { up: true, quiet: false, at: new Date().toISOString() } }] }),
  call: async (_device, _channel, [caller, command], signal) => {
    const asked = Command.parse(command)
    if (!windows && asked.action === "xfer-manifest") {
      assert.ok(asked.path === pcPath || asked.path === relative)
      asked.path = source
    }
    return pc.run("device:here", RemoteCallerSchema.parse(caller), asked, signal)
  },
  store: new TransferStore(join(root, "local-store")),
})
try {
  await mkdir(work)
  await writeFile(source, "from the PC")
  const signal = AbortSignal.timeout(30_000)
  const pull = async (path = pcPath) => Pulled.parse(await client.call("test", "PC", { action: "pull", path }, signal))
  const first = await pull()
  assert.equal(first.path, join(data, "a file.txt"))
  assert.equal(await readFile(first.path, "utf8"), "from the PC")
  const again = await pull(relative)
  assert.equal(again.path, first.path)
  assert.equal(again.sent, 0)
  await assert.rejects(pull("C:\\"), /local destination/)
  const dest = join(work, "back again.txt")
  await client.call("test", "PC", { action: "push", local: "a file.txt", path: dest }, signal)
  assert.equal(await readFile(dest, "utf8"), "from the PC")
  assert.equal(onDevice("~/work folder"), join(homedir(), "work folder"))
  if (windows) assert.equal(onDevice(relative), source)

  // Keep spaces in the executable, script and working directory even when Node's installation has none.
  const bin = join(root, "program files")
  await symlink(dirname(process.execPath), bin, windows ? "junction" : "dir")
  const script = join(work, "echo args.mjs")
  await writeFile(script, `import { readFileSync } from "node:fs"
if (process.argv[2] === "hold") {
  process.stdout.write("ready")
  process.stdin.resume()
} else {
  process.stdout.write(JSON.stringify([...process.argv.slice(2), readFileSync("a file.txt", "utf8")]))
  process.exitCode = 7
}`)
  const program = `"${join(bin, basename(process.execPath))}" "${script}"`
  const read = z.object({ job: z.string(), next: z.number(), output: z.string(), running: z.boolean(), exitCode: z.number().nullable().optional() })
  const start = async (args: string) => read.parse(await client.call("test", "PC", { action: "exec", cmd: `${program} ${args}`, cwd: work, waitMs: 0 }, signal))
  const more = async (job: string, after: number) => read.parse(await client.call("test", "PC", { action: "exec-read", job, after }, signal))
  let result = await start('"one & two!" "a (b) | c" ""')
  assert.ok(result.running)
  let output = result.output
  while (result.running) {
    result = await more(result.job, result.next)
    output += result.output
  }
  assert.equal(result.exitCode, 7)
  assert.equal(output, JSON.stringify(["one & two!", "a (b) | c", "", "from the PC"]))

  const held = await start("hold")
  const ready = await more(held.job, held.next)
  assert.equal(ready.output, "ready")
  assert.ok(ready.running)
  const stop = { action: "exec-stop", job: held.job }
  await assert.rejects(client.call("another", "PC", stop, signal), /No such command/)
  assert.deepEqual(await client.call("test", "PC", stop, signal), { job: held.job, stopped: true })
  assert.equal((await more(held.job, ready.next)).running, false)
  console.log(`ok   ${process.platform} shell, quoted paths, streamed exit and owner-only stop, pull, unchanged pull and push`)

  // Use the CLI's file store in a new home. No real account, keychain or provider is involved.
  const env = { CODEX_HOME: join(root, "fresh profile", ".codex") }
  const mirror = codexCloudSignIn.mirror!
  const login = () => ({ label: null, payload: { auth: { tokens: { access_token: randomUUID(), refresh_token: randomUUID() } } } })
  const initial = login()
  assert.ok(await mirror.write(env, initial, null))
  const refreshed = login()
  assert.ok(await mirror.write(env, refreshed, chainFingerprint(initial.payload.auth.tokens.refresh_token)))
  const current = await codexCloudSignIn.chain!(env)
  assert.ok(current && mirror.token(current.payload) === refreshed.payload.auth.tokens.refresh_token)
  const local = JSON.stringify({ OPENAI_API_KEY: randomUUID() })
  const file = join(env.CODEX_HOME, "auth.json")
  await writeFile(file, local)
  assert.equal(await mirror.write(env, initial, null), false, "a local key added during sign-in stays local")
  assert.ok(await readFile(file, "utf8") === local)
  console.log("ok   first sign-in, refresh and concurrent local key")
} finally {
  client.close()
  pc.close()
  await rm(root, { recursive: true, force: true })
}
