import { agyExecutable } from "./executable.js"
import { homedir } from "node:os"
import { z } from "zod"
import { endChildInput } from "@mako/sessions/child-input"
import type { AccountUsage, UsageWindow } from "../../contracts/accounts.js"
import type { JsonValue } from "../../contracts/json.js"
import { hostExecFile } from "../../base/host-command.js"
import { isBoolean, isNumber, isString, objectValue } from "../../base/json-values.js"
import { parseUsageReset } from "../accounts-common.js"
import { assertSealedSpawn } from "../sealed-spawn.js"

/**
 * `agy usage --json`, as agy 1.5.22 writes it for a Google sign-in: the reply every `agy` command prints in JSON,
 * `{ conversation_id, status: "SUCCESS", response, command: { name: "usage", data } }`, whose `data` is the quota
 * summary (`printmode.quotaJSON`): `{ description?, groups }`, each group `{ name, description?, buckets }`, and each
 * bucket `{ id?, name, description?, window?, disabled?, remaining_fraction?, remaining_amount?, reset_time? }`, filled
 * from Cloud Code's `RetrieveUserQuotaSummary`. Recorded from a real run by T3 Code (`antigravityUsageLimits.test.ts`):
 * a group's buckets are its five-hour (`window: "5h"`) and weekly (`"weekly"`) limits, and a bucket nothing has drawn
 * on yet names no reset, written as the Unix epoch. What a bucket's `window` holds is the server's, so its length is
 * read from the words it, the bucket's name or its id use. The summary bare, the protobuf's camelCase and other
 * wrapping objects are taken too, so a later agy printing it another way still reads.
 */
const Json = z.json()
const Time = z.lazy(() => z.union([z.string(), z.number()]).optional())
const Fraction = z.lazy(() => z.union([z.number(), z.string().regex(/^\s*-?\d+(\.\d+)?\s*$/).transform(Number)]).optional())

const Bucket = z.lazy(() => z.object({
  id: z.string().optional(), bucket_id: z.string().optional(), bucketId: z.string().optional(),
  name: z.string().optional(), display_name: z.string().optional(), displayName: z.string().optional(),
  description: z.string().optional(),
  window: z.union([z.string(), z.number()]).optional(),
  disabled: z.boolean().optional(),
  remaining_fraction: Fraction, remainingFraction: Fraction,
  reset_time: Time, resetTime: Time,
}))
type Bucket = z.infer<typeof Bucket>

const Group = z.lazy(() => z.object({
  name: z.string().optional(), display_name: z.string().optional(), displayName: z.string().optional(),
  buckets: z.array(Bucket).default([]),
}))

const Summary = z.lazy(() => z.object({ groups: z.array(Group).optional(), buckets: z.array(Bucket).optional() })
  .refine((summary) => summary.groups !== undefined || summary.buckets !== undefined))

/** The summary inside the command reply agy 1.5.22 prints, bare, or inside an object a later agy might wrap it in. */
const Usage = z.lazy(() => z.union([
  z.object({ command: z.object({ data: Summary }) }).transform(({ command }) => command.data),
  Summary,
  z.object({ quota: Summary }).transform(({ quota }) => quota),
  z.object({ quota_summary: Summary }).transform(({ quota_summary }) => quota_summary),
  z.object({ quotaSummary: Summary }).transform(({ quotaSummary }) => quotaSummary),
]))

/** agy's words when it has no Google sign-in to read, which is also what a Gemini API key gets. */
const SIGNED_OUT = /sign in to view account usage/i
/** An agy from before `usage` (1.5.19 says `unexpected argument "usage"` and exits 2). */
const NO_USAGE_COMMAND = /unexpected argument "usage"/i

const WEEK = 7 * 24 * 60
/** Minutes in each unit a window's words may count in. */
const UNIT_MINUTES = new Map([
  ["s", 1 / 60], ["sec", 1 / 60], ["second", 1 / 60], ["m", 1], ["min", 1], ["minute", 1],
  ["h", 60], ["hr", 60], ["hour", 60], ["d", 24 * 60], ["day", 24 * 60], ["w", WEEK], ["wk", WEEK], ["week", WEEK],
])
const COUNTED = /(\d+(?:\.\d+)?)\s*-?\s*(s|sec|second|m|min|minute|h|hr|hour|d|day|w|wk|week)s?\b/

/** A window's length in minutes from words like "5h", "5-hour", "FIVE_HOUR", "weekly", "7d" or "18000s"; `0` when none says. */
function windowMinutes(...words: (string | number | undefined)[]): number {
  for (const word of words) {
    if (word === undefined) continue
    const text = String(word).toLowerCase()
    if (text.includes("week")) return WEEK
    if (/five[\s_-]*hours?/.test(text)) return 5 * 60
    if (/daily|\bday\b/.test(text)) return 24 * 60
    const [, count, unit] = COUNTED.exec(text) ?? []
    const minutes = UNIT_MINUTES.get(unit ?? "")
    if (count !== undefined && minutes !== undefined) return Math.round(Number(count) * minutes)
  }
  return 0
}

/** A bucket's reset, but none for the Unix epoch, which agy writes for a bucket nothing has drawn on yet. */
function resetAt(value: string | number | undefined): number | null {
  const at = parseUsageReset(value)
  return at !== null && at > 0 ? at : null
}

function bucketWindow(bucket: Bucket, group: string | undefined): UsageWindow | null {
  const remaining = bucket.remaining_fraction ?? bucket.remainingFraction
  // A disabled bucket has no limit to show, and one with only a count left has nothing to measure it against.
  if (bucket.disabled || remaining === undefined || !Number.isFinite(remaining)) return null
  const name = bucket.name ?? bucket.display_name ?? bucket.displayName
  const minutes = windowMinutes(bucket.window, name, bucket.id ?? bucket.bucket_id ?? bucket.bucketId, bucket.description)
  // With its length unknown, the bucket's own name is what tells a group's windows apart.
  const scope = [group, minutes ? undefined : name].filter(Boolean).join(" · ")
  return {
    // To a hundredth of a percent, so a fraction like 0.9 reads as 10% used rather than 9.999…
    usedPercent: Math.min(100, Math.max(0, Math.round((1 - remaining) * 10_000) / 100)),
    windowMinutes: minutes,
    resetsAt: resetAt(bucket.reset_time ?? bucket.resetTime),
    ...scope && { scope },
  }
}

function kind(value: JsonValue): string {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  if (isString(value)) return "string"
  if (isNumber(value)) return "number"
  if (isBoolean(value)) return "boolean"
  return "object"
}

/** Top-level keys and their kinds, never their values: what a log line may say about output Mako couldn't read. */
export function outline(value: JsonValue): string {
  const fields = objectValue(value)
  if (!fields) return kind(value)
  return `{${Object.entries(fields).map(([key, field]) => `${key}: ${kind(field)}`).join(", ")}}`
}

type AgyUsageReading =
  | { kind: "read"; usage: Extract<AccountUsage, { status: "ok" }> }
  /** agy printed something other than its quota: `seen` outlines what, for the log. */
  | { kind: "unread"; seen: string }

/** `agy usage --json`'s output as windows, shortest first, each scoped to its model group. */
export function parseAgyUsage(stdout: string): AgyUsageReading {
  let json: JsonValue
  try { json = Json.parse(JSON.parse(stdout)) }
  catch { return { kind: "unread", seen: stdout.trim() ? "not JSON" : "nothing" } }
  const parsed = Usage.safeParse(json)
  if (!parsed.success) return { kind: "unread", seen: outline(json) }
  const buckets = [
    ...(parsed.data.groups ?? []).flatMap((group) => group.buckets.map((bucket) => ({ bucket, group: group.name ?? group.display_name ?? group.displayName }))),
    ...(parsed.data.buckets ?? []).map((bucket) => ({ bucket, group: undefined })),
  ]
  const windows = buckets.map(({ bucket, group }) => bucketWindow(bucket, group)).filter((window) => window !== null)
  // Limits there but none with a fraction left is output Mako doesn't know, not an account without limits.
  if (!windows.length && buckets.some(({ bucket }) => !bucket.disabled))
    return { kind: "unread", seen: `${outline(json)}, its buckets without a remaining fraction` }
  const length = (window: UsageWindow) => window.windowMinutes || Number.MAX_SAFE_INTEGER
  return { kind: "read", usage: { status: "ok", windows: windows.sort((a, b) => length(a) - length(b)) } }
}

/** What running `agy usage --json` gave: what it printed, or the failure it ended on. */
type AgyUsageRun = { stdout: string } | { failed: string; stderr: string }

/** `agy usage --json` under the account's environment, with agy's own updater held back: Mako installs agy's updates. */
export async function runAgyUsage(executable: string, env: NodeJS.ProcessEnv, claim?: () => Promise<boolean>): Promise<AgyUsageRun> {
  // A sealed host reads no account's usage unless agy's model is a stand-in, outside the user's own home.
  try { assertSealedSpawn(executable, ["usage", "--json"], env, homedir()) } catch (refusal) {
    if (claim) throw refusal
    return { failed: refusal instanceof Error ? refusal.message : String(refusal), stderr: "" }
  }
  if (claim && !await claim()) return { failed: "The login changed", stderr: "" }
  return new Promise((resolve) => {
    const child = hostExecFile(executable, ["usage", "--json"], {
      env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" }, cwd: homedir(), timeout: 20_000,
    }, (error, stdout, stderr) => resolve(error ? { failed: error.message, stderr } : { stdout }))
    endChildInput(child)
  })
}

/**
 * A Google sign-in's quota, read through `agy usage --json`. A Gemini API key has none: agy refuses it as it refuses
 * no sign-in, so either reads as no limits. Output Mako can't read goes to `unread` for the log and reads as no
 * reading, since nothing the person could do would change it.
 */
export async function readAgyUsage(
  env: NodeJS.ProcessEnv,
  unread: (seen: string) => void,
  run: (executable: string, env: NodeJS.ProcessEnv) => Promise<AgyUsageRun> = runAgyUsage,
  googleLogin = false,
): Promise<AccountUsage> {
  if (env.GEMINI_API_KEY?.trim()) return { status: "unavailable", detail: "Usage is billed to your Gemini API key." }
  const executable = agyExecutable(env)
  if (!executable) return { status: "unavailable", detail: "Install Antigravity to see its usage" }
  const ran = await run(executable, env)
  if ("failed" in ran) {
    if (SIGNED_OUT.test(ran.stderr)) return googleLogin
      ? { status: "missing-credentials" }
      : { status: "unavailable", detail: "Antigravity shows quota for a Google sign-in." }
    if (NO_USAGE_COMMAND.test(ran.stderr)) return { status: "unavailable", detail: "Update Antigravity to see its usage." }
    return { status: "error", detail: ran.stderr.trim().split("\n").at(-1) || ran.failed }
  }
  const reading = parseAgyUsage(ran.stdout)
  if (reading.kind === "read") return reading.usage
  unread(reading.seen)
  return { status: "unavailable", detail: "Antigravity manages this account's limits." }
}
