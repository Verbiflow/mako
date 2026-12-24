import { withoutAccounts } from "./lib/account-variables.mjs"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import { z } from "zod"
import { buildHost, hostBundler, hostOutput, transpileHostSources } from "./lib/host-build.mjs"
import { CHECKOUT, devHostEnv, startDevHost } from "./lib/dev-host.mjs"
import { removeScratch } from "./lib/scratch-processes.mjs"

/*
 * Two throwaway hosts (`npm run dev:host`) run side by side, as a Fin's would beside the person's own Mako, and share
 * nothing: not a socket, a data root, a home, a process or a preference, and neither touches the launcher's home or
 * answers on the socket of the host the launcher itself runs under. The launcher here is such a Fin: its environment
 * names a host (a socket that counts who connects to it, a data root), carries a harness's key, and its home is a
 * scratch "person" with nothing in it, which must stay so. One host runs from the bundle, one from the package's
 * modules. Stopped, each takes its root with it and leaves no process.
 */

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "mako-dev-host-test-")))
const person = join(scratch, "person")
const hosts = join(scratch, "hosts")
mkdirSync(person)
// The host this launcher runs under, as a Fin's shell names it.
const decoy = process.platform === "win32" ? `\\\\.\\pipe\\mako-dev-host-test-${process.pid}` : join(scratch, "decoy.sock")
let reached = 0
const decoyServer = createServer((socket) => { reached += 1; socket.destroy() })
await new Promise((resolve) => decoyServer.listen(decoy, resolve))
const env = {
  ...withoutAccounts(process.env),
  HOME: person,
  USERPROFILE: person,
  MAKO_THREAD_SCRATCH_DIR: hosts,
  MAKO_WEB_SOCKET: decoy,
  MAKO_DATA_ROOT: join(scratch, "persons-data"),
  MAKO_PROFILE: "dev",
  ANTHROPIC_API_KEY: "fixture-key",
  OPENROUTER_API_KEY: "fixture-key", GROQ_API_KEY: "fixture-key", AWS_ACCESS_KEY_ID: "fixture-key", AZURE_OPENAI_ENDPOINT: "https://example.com", SOME_SERVICE_API_KEY: "fixture-key",
}
delete env.MAKO_REAL_MODELS

// What a host inherits: none of the launcher's host, key or home.
const paths = { root: join(hosts, "x"), data: join(hosts, "x", "data"), home: join(hosts, "x", "home") }
const inherited = devHostEnv(paths, { name: "x", env })
assert.equal(inherited.MAKO_DATA_ROOT, paths.data)
assert.equal(inherited.MAKO_WEB_SOCKET, undefined, "the socket is the host's own, set as it starts")
assert.equal(inherited.MAKO_PROFILE, "throwaway-x")
for (const name of ["ANTHROPIC_API_KEY", "OPENROUTER_API_KEY", "GROQ_API_KEY", "AWS_ACCESS_KEY_ID", "AZURE_OPENAI_ENDPOINT", "SOME_SERVICE_API_KEY"])
  assert.equal(inherited[name], undefined, `a throwaway host takes no ${name}`)
// Sealed whatever its caller adds: it starts a harness only on a stand-in model on this computer.
assert.equal(inherited.MAKO_SEALED, "1")
assert.equal(devHostEnv(paths, { name: "x", env, extra: { MAKO_SEALED: "0" } }).MAKO_SEALED, "1", "and no caller unseals it")
assert.equal(inherited.HOME, paths.home)
assert.ok(inherited.MAKO_SECRET_KEY_FILE.startsWith(paths.data + sep))

// Built before the host's own modules are imported, so a fresh clone has them.
await buildHost(CHECKOUT)
// An output is replaced whole, never rewritten in place: the gate's other tests import this same build while this one
// runs, and one read a half-written module (test-host-reconnect-stages, "does not provide an export named ...").
{
  const source = join(CHECKOUT, "packages", "host", "src", "base", "build-identity.ts"), output = hostOutput(CHECKOUT, source)
  const before = statSync(output), was = readFileSync(output, "utf8")
  await transpileHostSources(CHECKOUT, [source])
  const after = statSync(output)
  assert.notEqual(after.ino, before.ino, "a transpiled output is renamed over the old one, so a reader sees one whole file")
  assert.equal(readFileSync(output, "utf8"), was, "and it is what was there, byte for byte")
  assert.equal(after.mode & 0o777, 0o644, "readable as tsgo leaves it")
}
const { appDataFor } = await import("@mako/host/base/host-environment")
const { runtimeLocation } = await import("@mako/host/transport/service")

const started = []
try {
  const bundler = await hostBundler(CHECKOUT, join(CHECKOUT, "dist-electron", "dev-hosts", "test-a"))
  await bundler.rebuild()
  const [a, b] = await Promise.all([
    startDevHost({ name: "a", env, program: bundler.entry }),
    startDevHost({ name: "b", env }),
  ])
  started.push(a, b)

  assert.notEqual(a.socket, b.socket)
  assert.notEqual(a.pid, b.pid)
  for (const host of [a, b]) {
    assert.ok(host.paths.root.startsWith(hosts + sep), "a dev host lives in the launcher's scratch")
    assert.notEqual(host.socket, decoy)
    assert.equal(host.socket, runtimeLocation(host.paths.data).socket, "its socket is its own data root's")
    // Its first log line says where its data is and that it's the throwaway profile.
    const log = readFileSync(join(host.paths.data, "logs", "host.log"), "utf8")
    assert.match(log, new RegExp(`profile=throwaway-${host === a ? "a" : "b"} `))
    assert.ok(log.includes(`dataRoot=${host.paths.data}`), "it keeps its data in its own root")
  }

  // A preference set on one is that host's alone, kept in its own root.
  const before = await b.call("mako:preferences")
  await a.call("mako:preference-set", "limits.autoReset", false)
  assert.equal((await a.call("mako:preferences"))["limits.autoReset"], false)
  assert.deepEqual(await b.call("mako:preferences"), before)
  const kept = z.string().parse(await a.call("mako:preferences-file"))
  assert.ok(kept.startsWith(a.paths.root + sep), `its preferences are in its root: ${kept}`)

  // One stopping leaves the other running.
  await a.stop()
  assert.ok(!existsSync(a.paths.root), "a stopped host takes its root with it")
  assert.ok(Array.isArray((await b.call("mako:threads"))?.threads ?? []), "the other still answers")
  await b.stop()
  assert.ok(!existsSync(b.paths.root))
  await bundler.dispose()

  assert.equal(reached, 0, "no host reached the host the launcher runs under")
  // The launcher's home is as it was: empty. Nothing made the person's data folders, Mako's or a harness's.
  assert.deepEqual(readdirSync(person), [], "the launcher's home was written")
  assert.ok(!existsSync(join(appDataFor(process.platform, person, {}), "Mako")))
  console.log("Two throwaway hosts ran side by side sharing nothing, and left nothing behind")
} finally {
  await Promise.all(started.map((host) => host.stop().catch(() => undefined)))
  decoyServer.close()
  await removeScratch(scratch)
}
