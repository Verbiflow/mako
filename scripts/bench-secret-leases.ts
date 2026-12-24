import { randomBytes } from "node:crypto"
import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { aesSealer, fileSecrets } from "@mako/host/base/secrets"
import { GrantedSecrets } from "@mako/host/base/secret-grants"

/**
 * What a day of launches leaves in the device's borrowing state (`state.json`) from the values servers on Mako's list
 * take: each launch's grant lends one lease per value (`McpProxy`), as many launches a day as `--launches`, each
 * `--minutes` long. Prints the state's size and its leases, live and ended, after one simulated day and after
 * `--days`, once with each grant's leases kept until they expire (24 hours) and once released as the grant closes
 * (`GrantedSecrets.releaseLent`). The clock is simulated; nothing waits.
 *
 *   npx tsx scripts/bench-secret-leases.ts [-- --launches 300] [--values 2] [--minutes 20] [--days 9]
 */
const { values: options } = parseArgs({ options: { launches: { type: "string", default: "300" }, values: { type: "string", default: "2" }, minutes: { type: "string", default: "20" }, days: { type: "string", default: "9" } } })
const Count = z.coerce.number().int().positive()
const count = (value: string | undefined) => Count.parse(value)
const launches = count(options.launches), perLaunch = count(options.values), minutes = count(options.minutes), days = count(options.days)
const DAY = 24 * 60 * 60_000
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-bench-secret-leases-")))

// The broker and the kept-lease cache read `Date.now`: the simulated day moves it.
let now = Date.UTC(2026, 0, 1)
Date.now = () => now

interface Reading { bytes: number; live: number; ended: number }

/** `state.json` as far as its leases, and whether each has ended. */
const StateLeases = z.looseObject({ state: z.looseObject({ leases: z.record(z.string(), z.looseObject({ ended: z.unknown().optional() })) }) })

async function reading(folder: string): Promise<Reading> {
  const path = join(folder, "state.json")
  const leases = Object.values(StateLeases.parse(JSON.parse(await readFile(path, "utf8"))).state.leases)
  return { bytes: (await stat(path)).size, live: leases.filter((held) => held.ended === undefined).length, ended: leases.filter((held) => held.ended !== undefined).length }
}

async function simulate(release: boolean): Promise<Reading[]> {
  const home = join(root, release ? "released" : "kept")
  const key = randomBytes(32)
  const secrets = new GrantedSecrets(fileSecrets(join(home, "secrets"), aesSealer({ available: async () => true, key: async () => key })), join(home, "borrowing"))
  for (let index = 0; index < perLaunch; index += 1) await secrets.write("mcp-secret", `bench.value-${index}`, `bench-${index}`)
  const readings: Reading[] = []
  const gap = DAY / launches
  for (let day = 0; day < days; day += 1) {
    for (let launch = 0; launch < launches; launch += 1) {
      const grant = `grant-${day}-${launch}`
      const thread = `thread-${launch % 40}`
      // As `McpProxy` correlates a grant's leases: one prefix a grant, then its server and value.
      const correlation = `mcp-proxy:${grant}:bench`
      for (let index = 0; index < perLaunch; index += 1) {
        const lent = await secrets.lend("mcp-secret", `bench.value-${index}`, { thread }, "bench", `${correlation}:value-${index}`)
        if (!("lease" in lent)) throw new Error(`not lent: ${JSON.stringify(lent.refusal)}`)
      }
      now += minutes * 60_000
      if (release) await secrets.releaseLent(thread, `mcp-proxy:${grant}:`)
      now += gap - minutes * 60_000
    }
    readings.push(await reading(join(home, "borrowing")))
  }
  await secrets.broker.close()
  return readings
}

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`
console.log(`${launches} launches a day, ${perLaunch} values each, each ${minutes} min, over ${days} days`)
const kept = await simulate(false)
const released = await simulate(true)
for (const [label, at] of days > 1 ? [["after one day", 0], [`after ${days} days`, days - 1]] as const : [["after one day", 0]] as const) {
  const before = kept[at]!, after = released[at]!
  console.log(`${label}: kept ${kb(before.bytes)} (${before.live} live, ${before.ended} ended); released ${kb(after.bytes)} (${after.live} live, ${after.ended} ended)`)
}
await rm(root, { recursive: true, force: true })
