import { randomBytes } from "node:crypto"
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { performance } from "node:perf_hooks"
import { parseArgs } from "node:util"
import { z } from "zod"
import { step, type BrokerState } from "@mako/protocol/borrow"
import { aesSealer, fileSecrets, type Secrets } from "@mako/host/base/secrets"
import { GrantedSecrets } from "@mako/host/base/secret-grants"
import { secretBorrowingFolder } from "@mako/host/base/host-secrets"

/**
 * What one launch's lend of a saved key costs (`GrantedSecrets.lend`), p50 wall and CPU over `--lends`, beside as many
 * other leases as `--others`: held by another broker over the device's shared borrowing folder, as the worktrees'
 * carried files are (`checkout-borrowing.ts`). `--own` adds as many saved-key leases held by the lending store itself.
 * It also prints the protocol's `step` alone for a borrow over the lending store's state, which the account's broker
 * runs as it is. Nothing waits on a clock; everything is in a temporary home, deleted after.
 *
 *   npx tsx scripts/bench-secret-lend.ts [-- --others 0,800,5000] [--own 0] [--lends 60]
 */
const { values: options } = parseArgs({ options: { others: { type: "string", default: "0,800,5000" }, own: { type: "string", default: "0" }, lends: { type: "string", default: "60" } } })
const Counts = z.array(z.coerce.number().int().nonnegative()).min(1)
const others = Counts.parse(options.others.split(","))
const own = Counts.parse([options.own])[0]!
const lends = Counts.parse([options.lends])[0]! || 1

const p50 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!

/**
 * The lending store as a host opens it, in the saved keys' own folder, and a broker beside it over the device's shared
 * folder, as an older build lends there.
 */
function opened(home: string, store: Secrets): { lending: GrantedSecrets; beside: GrantedSecrets } {
  return { lending: new GrantedSecrets(store, secretBorrowingFolder(home), {}, join(home, "borrowing")), beside: new GrantedSecrets(store, join(home, "borrowing")) }
}

for (const count of others) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "mako-bench-secret-lend-")))
  try {
    const key = randomBytes(32)
    const store = fileSecrets(join(home, "secrets"), aesSealer({ available: async () => true, key: async () => key }))
    const { lending, beside } = opened(home, store)
    await lending.write("saved-key", "timed", "bench-value")
    await lending.write("saved-key", "filler", "bench-filler")
    for (let index = 0; index < count; index++) await beside.lend("saved-key", "filler", { thread: "filler" }, "bench", `other-${index}`)
    for (let index = 0; index < own; index++) await lending.lend("saved-key", "filler", { thread: "filler" }, "bench", `own-${index}`)
    const wall: number[] = [], cpu: number[] = []
    for (let index = 0; index < lends; index++) {
      const used = process.cpuUsage(), started = performance.now()
      await lending.lend("saved-key", "timed", { thread: `timed-${index}` }, "bench", `timed-${index}`)
      wall.push(performance.now() - started)
      const spent = process.cpuUsage(used)
      cpu.push((spent.user + spent.system) / 1000)
    }
    // The protocol alone, as the account's broker steps: a borrow over the lending store's state as it now stands.
    const state = await stateOf(lending)
    const stepped: number[] = []
    for (let index = 0; index < lends; index++) {
      const started = performance.now()
      step(state, { type: "tick", at: Date.now() })
      stepped.push(performance.now() - started)
    }
    console.log(`${count} other leases, ${own} own: lend p50 ${p50(wall).toFixed(2)} ms wall, ${p50(cpu).toFixed(2)} ms CPU; step p50 ${p50(stepped).toFixed(3)} ms over ${Object.keys(state.leases).length} leases`)
    await Promise.all([lending.close(), beside.close()])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

/** The lending store's broker state, read as its broker reads it. */
async function stateOf(secrets: GrantedSecrets): Promise<BrokerState> {
  const folder = secrets.broker.folder
  if (!folder) throw new Error("The lending store keeps its state in memory")
  return z.looseObject({ state: z.custom<BrokerState>((value) => typeof value === "object" && value !== null) }).parse(JSON.parse(await readFile(join(folder, "state.json"), "utf8"))).state
}
