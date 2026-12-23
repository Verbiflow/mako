import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import type { KeptListing } from "@mako/host/tools/mcp-cli-cache"
import { mcpListingsPath, mcpListingStore, type CliListing } from "@mako/host/tools/mcp-listing-store"

// The listings file holds at most 64 entries whoever wrote them. An older build's entries (no `declared`, which this
// build can't use) once rode along outside that bound on every save, so they never left the file.
const Written = z.object({ listings: z.record(z.string(), z.looseObject({ stamp: z.string(), listedAt: z.number(), declared: z.unknown().optional() })) })
const root = await mkdtemp(join(tmpdir(), "mako-mcp-listings-bounded-"))
try {
  const path = mcpListingsPath(root)
  const older: Record<string, { stamp: string; listing: string; listedAt: number }> = {}
  // 80 entries an older build wrote, listed at 1..80.
  for (let at = 1; at <= 80; at += 1) older[`codex\0local\0/work/old-${at}\0/bin/codex`] = { stamp: `s${at}`, listing: "[]", listedAt: at }
  await writeFile(path, JSON.stringify({ version: 1, listings: older }))

  const store = mcpListingStore(path)
  const kept = new Map<string, KeptListing<CliListing>>()
  // 10 listings of this build, newer than every older one.
  for (let at = 1; at <= 10; at += 1)
    kept.set(`codex\0local\0/work/new-${at}\0/bin/codex`, { stamp: `n${at}`, listedAt: 1_000 + at, listing: { listing: "[]", user: [], workspace: [] } })
  await store.save(kept)

  const file = Written.parse(JSON.parse(await readFile(path, "utf8")))
  const keys = Object.keys(file.listings)
  assert.equal(keys.length, 64, "the file keeps 64 entries, an older build's included")
  for (let at = 1; at <= 10; at += 1) assert.ok(keys.includes(`codex\0local\0/work/new-${at}\0/bin/codex`), "every listing this build read stays")
  const oldKept = keys.filter((key) => key.includes("/old-")).map((key) => file.listings[key]!.listedAt).sort((left, right) => left - right)
  assert.equal(oldKept.length, 54)
  assert.equal(oldKept[0], 27, "the older build's newest entries are the ones that stay")
  assert.deepEqual(Object.keys(file.listings[keys.find((key) => key.includes("/old-80"))!]!).sort(), ["listedAt", "listing", "stamp"], "written back as found")

  // A listing this build reads again replaces the older build's entry for the same key.
  const again = new Map(kept)
  again.set(`codex\0local\0/work/old-80\0/bin/codex`, { stamp: "fresh", listedAt: 2_000, listing: { listing: "[1]", user: ["a"], workspace: [] } })
  await store.save(again)
  const replaced = Written.parse(JSON.parse(await readFile(path, "utf8"))).listings[`codex\0local\0/work/old-80\0/bin/codex`]
  assert.equal(replaced?.stamp, "fresh")
  assert.ok(replaced?.declared, "this build's entry, with what it declares")
  assert.equal((await store.load()).size, 11)
  console.log("MCP listings file: bounded at 64 entries counting an older build's, the newest of either kind kept")
} finally {
  await rm(root, { recursive: true, force: true })
}
