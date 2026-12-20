// How long one `keep` pass of this device's checkout broker takes over a device's worth of placements: the pass a
// host runs hourly and after every start. It builds a broker folder with `--placements` live leases spread over
// `--checkouts` worktrees (a few of them deleted, as a device collects), then times a background `keep`.
// It asserts nothing and runs locally only.
//
//   npx tsx scripts/bench-checkout-borrowing.ts [--placements 3000] [--checkouts 300] [--missing 24]
import { Git } from "@mako/git"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { LEASE_TTL_MS, needKey, type Borrower, type BrokerState, type Lease } from "@mako/protocol/borrow"
import { CHECKOUT_GRANTS, CheckoutBorrowing, LOCAL_ACCOUNT, LOCAL_DEVICE } from "@mako/host/workspaces/checkout-borrowing"

const { values } = parseArgs({ options: { placements: { type: "string", default: "3000" }, checkouts: { type: "string", default: "300" }, missing: { type: "string", default: "24" } } })
const placements = Number(values.placements)
const checkouts = Number(values.checkouts)
const missing = Number(values.missing)

const root = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "bench-checkout-borrowing-"))
try {
  const main = join(root, "main")
  mkdirSync(main)
  writeFileSync(join(main, ".env"), "KEY=fixture\n")
  const folder = join(root, "borrowing")
  const seeded = CheckoutBorrowing.open(new Git(), folder)
  await seeded.seed()

  // SAFETY: the broker just wrote this snapshot whole, by rename, as `{ state, waiting, unanswered }`.
  const saved = JSON.parse(readFileSync(join(folder, "state.json"), "utf8")) as { state: BrokerState }
  const now = Date.now()
  const placed: object[] = []
  for (let index = 0; index < placements; index++) {
    const checkout = join(root, "worktrees", `w${index % checkouts}`)
    if (index % checkouts >= missing) mkdirSync(checkout, { recursive: true })
    const thread = `thread-${index % checkouts}`
    const borrower: Borrower = { account: LOCAL_ACCOUNT, repository: main, thread, place: { kind: "device", device: LOCAL_DEVICE } }
    const id = `lease-${index}`
    const correlation = `c${index.toString(16).padStart(31, "0")}`
    const lease: Lease = {
      id, grant: CHECKOUT_GRANTS.copy, grantVersion: 1, borrower, resource: { kind: "file", ref: `entry-${index}/.env` },
      source: { kind: "device", device: LOCAL_DEVICE }, mode: "copy", access: "read", version: "a".repeat(64),
      issuedAt: now - 60_000, expiresAt: now + LEASE_TTL_MS.copy, delivery: { transfer: "inline", secret: false, size: 12 },
    }
    saved.state.leases[id] = { lease, correlation }
    saved.state.answers[needKey(borrower, correlation)] = { lease }
    placed.push({ lease: id, checkout, root: main, entry: `entry-${index}/.env`, link: false, thread, generation: 0 })
  }
  writeFileSync(join(folder, "state.json"), JSON.stringify(saved))
  writeFileSync(join(folder, "placed.json"), JSON.stringify(placed))
  await seeded.borrowing.close()
  const stateBytes = statSync(join(folder, "state.json")).size

  const borrowing = CheckoutBorrowing.open(new Git(), folder)
  await borrowing.borrowing.leases()
  const cpu = process.cpuUsage()
  const started = performance.now()
  await borrowing.keep()
  const wall = performance.now() - started
  const used = process.cpuUsage(cpu)
  // The next pass, with nothing left to let go: what every hourly pass costs from then on.
  const cpuAgain = process.cpuUsage()
  const startedAgain = performance.now()
  await borrowing.keep()
  const wallAgain = performance.now() - startedAgain
  const usedAgain = process.cpuUsage(cpuAgain)
  // SAFETY: the broker writes this index whole, by rename, as a list.
  const kept = (JSON.parse(readFileSync(join(folder, "placed.json"), "utf8")) as unknown[]).length
  const live = (await borrowing.borrowing.leases()).length
  console.log(JSON.stringify({
    placements, checkouts, missing, stateMB: +(stateBytes / 1e6).toFixed(2),
    keepWallMs: Math.round(wall), keepCpuMs: Math.round((used.user + used.system) / 1000),
    nextKeepWallMs: Math.round(wallAgain), nextKeepCpuMs: Math.round((usedAgain.user + usedAgain.system) / 1000), placedAfter: kept, liveLeasesAfter: live,
  }))
  await borrowing.borrowing.close()
} finally {
  rmSync(root, { recursive: true, force: true })
}
