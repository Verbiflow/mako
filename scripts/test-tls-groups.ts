// What key exchange a Mako process's TLS connections use (`@mako/host/base/tls-groups`), proven under the two runtimes
// Mako's processes run in: this Node, and Electron's Node (`ELECTRON_RUN_AS_NODE`), which runs the packaged host and the
// Cursor SDK child and is built on BoringSSL. Each runtime runs `tls-groups-probe.ts` against TLS servers on loopback,
// so nothing here reaches the network. The probe reads each ClientHello: a hybrid group offered and agreed, a classical
// key share in the first flight so a server without ML-KEM answers without a retry, and no group dropped.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { defaultOffersPostQuantumTls, POST_QUANTUM_TLS_GROUPS } from "@mako/host/base/tls-groups"
import { z } from "zod"
import { testScratch } from "./lib/test-scratch.mjs"
import { ProbeResultSchema } from "./lib/tls-groups-result.ts"

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const scratch = testScratch("mako-tls-groups-")

// A throwaway certificate for the loopback servers; RSA only because LibreSSL and BoringSSL both read it as written.
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
  "-keyout", join(scratch, "key.pem"), "-out", join(scratch, "cert.pem")], { stdio: "ignore" })

// The `electron` package's main is the binary's path once its install step has run, and an object before.
const electron = z.string({ error: "Electron's binary isn't installed: run `node node_modules/electron/install.js`" }).parse(require("electron"))
// OpenSSL offers the hybrid group by default from 3.5; BoringSSL, which reports OpenSSL 0.0.0, doesn't.
for (const [version, offers] of [["3.5.0", true], ["3.5.7", true], ["3.6.1", true], ["3.10.0", true], ["4.1.0", true], ["3.4.1", false], ["3.0.15", false], ["0.0.0", false]] as const) {
  assert.equal(defaultOffersPostQuantumTls(version), offers, `OpenSSL ${version}`)
}

const runtimes = [
  { name: "node", command: process.execPath, env: {} },
  { name: "electron", command: electron, env: { ELECTRON_RUN_AS_NODE: "1" } },
]

for (const runtime of runtimes) {
  const run = spawnSync(runtime.command, ["--import", "tsx", join(here, "lib", "tls-groups-probe.ts"), scratch], {
    env: { ...process.env, ...runtime.env, NODE_NO_WARNINGS: "1" },
    encoding: "utf8",
    timeout: 60_000,
  })
  assert.equal(run.status, 0, `${runtime.name} probe failed:\n${run.stderr}`)
  const result = ProbeResultSchema.parse(JSON.parse(run.stdout.trim().split("\n").at(-1) ?? ""))

  const label = runtime.name
  // A runtime whose default already offers X25519MLKEM768 is left alone; one that doesn't is given the groups.
  const leftAlone = runtime.name === "node" && defaultOffersPostQuantumTls(process.versions.openssl)
  assert.equal(result.outcome, leftAlone ? "default" : "set", `${label}: ${result.outcome}`)
  assert.equal(result.againOutcome, result.outcome, `${label}: a second call keeps what the first did`)
  assert.equal(result.defaultAfter, leftAlone ? "auto" : POST_QUANTUM_TLS_GROUPS)
  assert.equal(result.chosenElsewhere, "kept", `${label}: a default chosen on purpose is kept`)
  const servers: ReadonlyArray<keyof typeof result.after> = ["hybrid", "classicalOnly"]
  for (const server of servers) {
    const handshake = result.after[server]
    assert.equal(handshake.clientHellos, 1, `${label}, ${server} server: no HelloRetryRequest (${JSON.stringify(handshake)})`)
    assert.ok(handshake.keyShares.includes("X25519MLKEM768"), `${label}, ${server} server: the first flight carries a hybrid key share`)
    assert.ok(handshake.keyShares.includes("X25519"), `${label}, ${server} server: the first flight carries a classical key share`)
    assert.equal(handshake.supportedGroups[0], "X25519MLKEM768", `${label}, ${server} server: the hybrid group is preferred`)
    const dropped = result.before[server].supportedGroups.filter((group) => !handshake.supportedGroups.includes(group))
    assert.deepEqual(dropped, [], `${label}, ${server} server: no group the runtime offered by default is dropped`)
  }
  assert.equal(result.after.hybrid.group, "X25519MLKEM768", `${label}: a server that speaks ML-KEM is met with it`)
  assert.equal(result.after.classicalOnly.group, "X25519", `${label}: a server without ML-KEM still connects`)
  console.log(`PASS ${label} ${result.version}: ${result.outcome}; before ${result.before.hybrid.group} [${result.before.hybrid.supportedGroups.join(" ")}], after ${result.after.hybrid.group} [${result.after.hybrid.supportedGroups.join(" ")}] shares [${result.after.hybrid.keyShares.join(" ")}], X25519-only server in ${result.after.classicalOnly.clientHellos} ClientHello`)
}
console.log("PASS: every Mako runtime offers X25519MLKEM768 first and reaches servers without it in one round trip")
