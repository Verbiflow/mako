// Antigravity's account usage: what `agy usage --json` prints for a Google sign-in, read as a five-hour and a weekly
// window for each model group. Google documents no JSON for it, and no signed-in run has been seen, so the fixture is
// the shape agy 1.5.22's binary declares (its `printmode.quotaJSON`, `groupJSON` and `bucketJSON` structs and their
// JSON tags); the refusal is agy 1.5.22's own, captured signed out in a scratch home on 2026-12-02.
import assert from "node:assert/strict"
import { subscribe, unsubscribe } from "node:diagnostics_channel"
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { memorySecrets } from "@mako/host/base/secrets"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { antigravityAccounts } from "@mako/host/harnesses/antigravity/accounts"
import { outline, parseAgyUsage, readAgyUsage } from "@mako/host/harnesses/antigravity/usage"

const LogLine = z.object({ level: z.string(), scope: z.string(), message: z.string(), fields: z.record(z.string(), z.json()).optional() })

const FIVE_HOURS = "2026-12-02T15:00:00Z"
const NEXT_WEEK = "2026-12-08T00:00:00Z"

/** The shape agy 1.5.22 declares: `{ description?, groups: [{ name, description?, buckets: [bucketJSON] }] }`. */
const signedIn = {
  description: "Models in a group share a weekly limit and a five-hour limit.",
  groups: [
    {
      name: "Gemini Pro",
      buckets: [
        { id: "gemini-pro-weekly", name: "Weekly limit", window: "weekly", remaining_fraction: 0.75, reset_time: NEXT_WEEK },
        { id: "gemini-pro-5h", name: "5-hour limit", window: "5h", remaining_fraction: 0.4, remaining_amount: 12, reset_time: FIVE_HOURS },
      ],
    },
    {
      name: "Claude",
      description: "Claude models",
      buckets: [
        { id: "claude-5h", name: "5-hour limit", window: "5h", remaining_fraction: 1, reset_time: FIVE_HOURS },
        { id: "claude-weekly", name: "Weekly limit", window: "weekly", remaining_fraction: 0, reset_time: NEXT_WEEK },
      ],
    },
    { name: "GPT models", buckets: [{ id: "gpt-weekly", name: "Weekly limit", disabled: true }] },
  ],
}

const read = parseAgyUsage(JSON.stringify(signedIn))
assert.equal(read.kind, "read")
assert.deepEqual(read.kind === "read" && read.usage, {
  status: "ok",
  windows: [
    { usedPercent: 60, windowMinutes: 300, resetsAt: Date.parse(FIVE_HOURS), scope: "Gemini Pro" },
    { usedPercent: 0, windowMinutes: 300, resetsAt: Date.parse(FIVE_HOURS), scope: "Claude" },
    { usedPercent: 25, windowMinutes: 7 * 24 * 60, resetsAt: Date.parse(NEXT_WEEK), scope: "Gemini Pro" },
    { usedPercent: 100, windowMinutes: 7 * 24 * 60, resetsAt: Date.parse(NEXT_WEEK), scope: "Claude" },
  ],
})
console.log("PASS: each model group's five-hour and weekly buckets read as its windows, shortest first; a disabled one shows none")

// The protobuf's own spelling, as a later agy might print it: camelCase, wrapped, the window only in its name or id.
const protobuf = parseAgyUsage(JSON.stringify({
  quotaSummary: {
    groups: [{
      displayName: "Gemini Flash",
      buckets: [
        { bucketId: "FIVE_HOUR", displayName: "Five-hour", remainingFraction: "0.5", resetTime: FIVE_HOURS },
        { bucketId: "flash", displayName: "Weekly", remainingFraction: 0.9 },
        { bucketId: "flash-burst", displayName: "Burst", remainingFraction: 0.2 },
      ],
    }],
  },
}))
assert.deepEqual(protobuf.kind === "read" && protobuf.usage.windows, [
  { usedPercent: 50, windowMinutes: 300, resetsAt: Date.parse(FIVE_HOURS), scope: "Gemini Flash" },
  { usedPercent: 10, windowMinutes: 7 * 24 * 60, resetsAt: null, scope: "Gemini Flash" },
  { usedPercent: 80, windowMinutes: 0, resetsAt: null, scope: "Gemini Flash · Burst" },
])
assert.deepEqual(parseAgyUsage(JSON.stringify({ groups: [] })), { kind: "read", usage: { status: "ok", windows: [] } })
console.log("PASS: the protobuf's camelCase names, a wrapping object and a window named only by its bucket read too")

assert.deepEqual(parseAgyUsage("Models & Quota\n  Gemini Pro  60% left"), { kind: "unread", seen: "not JSON" })
assert.deepEqual(parseAgyUsage(""), { kind: "unread", seen: "nothing" })
assert.deepEqual(parseAgyUsage(JSON.stringify({ models: [{ id: "gemini" }], plan: "Pro", total: 3 })), { kind: "unread", seen: "{models: array, plan: string, total: number}" })
assert.deepEqual(parseAgyUsage(JSON.stringify({ groups: [{ name: "Gemini Pro", buckets: [{ name: "5h", remaining_amount: 3 }] }] })),
  { kind: "unread", seen: "{groups: array}, its buckets without a remaining fraction" })
assert.equal(outline([1]), "array")
assert.equal(outline(null), "null")
console.log("PASS: output that isn't the quota is named by its keys and kinds, never its values")

// The read itself, through the host's command runner, against a scripted `agy` on PATH.
const scratch = await mkdtemp(join(tmpdir(), "mako-agy-usage-"))
try {
  const bin = join(scratch, "bin")
  await writeFile(join(scratch, "signed-in.json"), JSON.stringify(signedIn))
  await writeFile(join(scratch, "other.json"), JSON.stringify({ models: [] }))
  await mkdir(bin)
  const calls = join(scratch, "calls")
  await writeFile(join(bin, "agy"), `#!/bin/sh
printf '%s|%s\\n' "$*" "$AGY_CLI_DISABLE_AUTO_UPDATE" >> "${calls}"
case "$AGY_FIXTURE" in
  signed-out) echo "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in." >&2; exit 1 ;;
  broken) echo "Error: something else went wrong" >&2; exit 3 ;;
  old) printf 'Error: unexpected argument "usage".\nPrompts are read only from -p/--print, -i/--prompt-interactive, or stdin, so this argument would have been ignored.\n' >&2; exit 2 ;;
  *) cat "${scratch}/$AGY_FIXTURE.json" ;;
esac
`)
  await chmod(join(bin, "agy"), 0o755)
  const env = (fixture: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ PATH: `${bin}:/usr/bin:/bin`, HOME: scratch, AGY_FIXTURE: fixture, ...extra })
  const seen: string[] = []
  const unread = (outlined: string) => seen.push(outlined)

  assert.deepEqual(await readAgyUsage(env("signed-in"), unread), read.kind === "read" && read.usage)
  assert.equal((await readFile(calls, "utf8")).trim(), "usage --json|true", "agy is asked for JSON, its updater held back")
  assert.deepEqual(await readAgyUsage(env("signed-out"), unread), { status: "unavailable", detail: "Antigravity shows quota for a Google sign-in." })
  assert.deepEqual(await readAgyUsage(env("broken"), unread), { status: "error", detail: "Error: something else went wrong" })
  assert.deepEqual(await readAgyUsage(env("other"), unread), { status: "unavailable", detail: "Antigravity manages this account's limits." })
  assert.deepEqual(seen, ["{models: array}"], "only output Mako can't read is handed to the log")
  const before = (await readFile(calls, "utf8")).split("\n").length
  assert.deepEqual(await readAgyUsage(env("signed-in", { GEMINI_API_KEY: "key" }), unread), { status: "unavailable", detail: "Usage is billed to your Gemini API key." })
  assert.equal((await readFile(calls, "utf8")).split("\n").length, before, "a Gemini API key starts no agy: it has no quota to read")
  // agy 1.5.19's words, captured in a scratch home on 2026-12-02: it has no `usage` and takes the word for a prompt.
  assert.deepEqual(await readAgyUsage(env("old"), unread), { status: "unavailable", detail: "Update Antigravity to see its usage." })
  console.log("PASS: `agy usage --json` runs through the host's runner; a refusal, an API key or an agy without it is no reading, quietly")

  // Wired: the terminal's sign-in reads through agy, and output Mako can't read is logged once, however often it's read.
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, AGY_FIXTURE: process.env.AGY_FIXTURE, GEMINI_API_KEY: process.env.GEMINI_API_KEY }
  const warnings: z.infer<typeof LogLine>[] = []
  const listen: Parameters<typeof subscribe>[1] = (message) => {
    const line = LogLine.parse(message)
    if (line.scope === "antigravity") warnings.push(line)
  }
  subscribe("mako:host-log", listen)
  try {
    Object.assign(process.env, env("signed-in"))
    delete process.env.GEMINI_API_KEY
    const accounts = antigravityAccounts(new AccountRoot(join(scratch, "accounts")), memorySecrets())
    assert.deepEqual(await accounts.accountUsage("default"), read.kind === "read" && read.usage)
    process.env.AGY_FIXTURE = "other"
    await accounts.accountUsage("default")
    await accounts.accountUsage("default")
    assert.equal(warnings.length, 1, "one log line for each outline, not one a read")
    assert.deepEqual(warnings[0], { level: "warn", scope: "antigravity", message: "`agy usage --json` printed output Mako doesn't read", fields: { seen: "{models: array}" } })
  } finally {
    unsubscribe("mako:host-log", listen)
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
  console.log("PASS: Antigravity's account reads its usage through agy and logs output it can't read once")
} finally {
  await rm(scratch, { recursive: true, force: true })
}
