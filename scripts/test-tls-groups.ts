// What key exchange a Mako process's TLS connections use (`@mako/host/base/tls-groups`), proven under the two runtimes
// Mako's processes run in: this Node, and Electron's Node (`ELECTRON_RUN_AS_NODE`), which runs the packaged host and the
// Cursor SDK child and is built on BoringSSL. Each runtime runs `tls-groups-probe.ts` against TLS servers on loopback,
// so nothing here reaches the network.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { POST_QUANTUM_TLS_GROUPS } from "@mako/host/base/tls-groups"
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

  assert.equal(result.outcome, "set", `${runtime.name}: the groups were refused`)
  assert.equal(result.defaultAfter, POST_QUANTUM_TLS_GROUPS)
  assert.equal(result.againOutcome, "set", `${runtime.name}: a second call keeps what the first set`)
  assert.equal(result.hybrid, "X25519MLKEM768", `${runtime.name}: a server that speaks ML-KEM is met with it`)
  assert.equal(result.classicalOnly, "X25519", `${runtime.name}: a server without ML-KEM still connects`)
  assert.equal(result.chosenElsewhere, "kept", `${runtime.name}: a default chosen on purpose is kept`)
  console.log(`PASS ${runtime.name} ${result.version}: before ${result.before}, after ${result.hybrid}, fallback ${result.classicalOnly}`)
}
console.log("PASS: every Mako runtime offers X25519MLKEM768 first and still reaches servers without it")
