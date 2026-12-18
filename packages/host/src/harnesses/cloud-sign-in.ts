import { onWindows } from "../base/platform.js"
import { exclusiveFileLock } from "@mako/sessions/private-pipe"
import { hostSpawn } from "../base/host-command.js"
import { createHash } from "node:crypto"
import { lstat, mkdir, readFile, readlink, rm, stat, symlink, utimes } from "node:fs/promises"
import { dirname, isAbsolute, join, normalize, sep } from "node:path"
import { z } from "zod"
import type { CloudSignIn, CloudSignInChain } from "../contracts/cloud-sign-ins.js"
import type { JsonValue } from "../contracts/json.js"
import { publishFile } from "../base/published-files.js"
import { endChildInput } from "@mako/sessions/child-input"

/** A harness's sign-in as its adapter reads it for the cloud: everything but which harness it is. */
export type CloudSignInExport = Omit<CloudSignIn, "harness">
export type CloudSignInPayload = CloudSignIn["payload"]

/** Where a machine's adapter writes a sign-in. */
export interface CloudSignInPlace {
  /** The machine user's home, where each harness looks. */
  home: string
  /** A folder in memory that only the host can read; secret files are kept here and linked from `home`. */
  secrets: string
}

/**
 * The sign-in half of an account capability: `export` on the Mac, `install`
 * on a cloud machine, so one adapter owns its harness's store both ways.
 */
export interface CloudSignInCapability {
  /**
   * The sign-in the store `env` points at, refresh token withheld, or null
   * when it's signed out. Reads without prompting and without a network call.
   */
  export(env: NodeJS.ProcessEnv): Promise<CloudSignInExport | null>
  /**
   * The whole sign-in the store `env` points at, refresh token included, for Mako Cloud to refresh for this Mac (see
   * `mirror`), or null when it's signed out. Only a harness whose sign-in rotates has one.
   */
  chain?(env: NodeJS.ProcessEnv): Promise<CloudSignInChain | null>
  /** This Mac's own store read whole and written back, for a sign-in that rotates and that Mako Cloud refreshes for it. */
  mirror?: CloudSignInMirror
  /**
   * The key a Mako-kept key account (`key.<uuid>`, `withApiKeyAccounts`) runs on, for the cloud, or null for any other
   * account. A key doesn't rotate, so it goes as it is; every key-taking harness shares this one path.
   */
  keySignIn?(name: string): Promise<CloudSignInExport | null>
  /**
   * What Settings says in place of "not signed in" when `export` finds nothing it can send: a sign-in of the harness's
   * that stays on this Mac, and what does go to the cloud instead.
   */
  unshared?: string
  /**
   * On a Mac with no sign-in of this harness, writes a key the account holds (its own shape, a key that doesn't rotate)
   * where the harness reads it under `env`, and true once it's there; false, writing nothing, when a sign-in is
   * there already or the payload isn't this harness's.
   */
  adopt?(payload: CloudSignInPayload, env: NodeJS.ProcessEnv): Promise<boolean>
  /** Writes `payload` where the harness reads it, replacing what an earlier install wrote. */
  install(payload: CloudSignInPayload, place: CloudSignInPlace): Promise<void>
  /** Takes back what `install` wrote, signing the harness out; true when there was something to take. */
  remove(place: CloudSignInPlace): Promise<boolean>
}

/**
 * A rotating sign-in shared with Mako Cloud, which refreshes it for both: each refresh is written back here, before
 * the harness would refresh by itself. Every harness re-reads its store before it refreshes and runs on a newer pair
 * it finds there, as it does for another of its own processes, so it never presents a token the cloud moved past.
 */
export interface CloudSignInMirror {
  /** The refresh token in a `chain` payload of this harness's shape; null for none (cleared, signed out, a key). */
  token(payload: CloudSignInPayload): string | null
  /** Who the payload signs in as, by the provider's account id; null when it doesn't say. */
  principal(payload: CloudSignInPayload): string | null
  /**
   * Writes `chain` where the harness reads it under `env`, only if the refresh token there still has fingerprint
   * `expected` (null: none). False when the store moved on meanwhile, or the harness is mid-refresh; the next check
   * reads it again. `held`: the caller holds the harness's refresh lock (`hold`), so the write doesn't take it again.
   */
  write(env: NodeJS.ProcessEnv, chain: CloudSignInChain, expected: string | null, held?: boolean): Promise<boolean>
  /**
   * Runs `work` holding the lock the harness itself refreshes under, as another of its own processes would: none of
   * its processes refreshes meanwhile, and each reads its store again once it has the lock, so it runs on the pair
   * `work` wrote. Undefined when the harness keeps the lock past `waitMs` (it's refreshing now). A harness that
   * refreshes under no lock has no `hold`.
   */
  hold?<T>(env: NodeJS.ProcessEnv, work: () => Promise<T>, waitMs: number): Promise<T | undefined>
}

/** A refresh token by the first 8 characters of its SHA-256, as Mako Cloud names it: compared and logged, never the value. */
export function chainFingerprint(token: string): string {
  return createHash("sha256").update(token).digest("base64url").slice(0, 8)
}

/**
 * Runs `work` holding the lock a harness takes with proper-lockfile: a folder made atomically at `path`, stale once
 * unchanged for `staleMs`, as that package judges it, and kept fresh while held as that package keeps its own.
 * Undefined when it stays held for `waitMs`: the harness is in the middle of its own write, and the caller tries
 * again later.
 */
export async function withFolderLock<T>(path: string, staleMs: number, work: () => Promise<T>, waitMs = 2_000): Promise<T | undefined> {
  const until = Date.now() + waitMs
  for (;;) {
    try {
      await mkdir(path)
      break
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
      const held = await stat(path).catch(() => null)
      if (held && Date.now() - held.mtimeMs > staleMs) {
        await rm(path, { recursive: true, force: true })
        continue
      }
      if (Date.now() >= until) return undefined
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  const fresh = setInterval(() => {
    const now = new Date()
    void utimes(path, now, now).catch(() => undefined)
  }, Math.max(1_000, Math.floor(staleMs / 4)))
  fresh.unref()
  try {
    return await work()
  } finally {
    clearInterval(fresh)
    await rm(path, { recursive: true, force: true })
  }
}

/**
 * Takes an exclusive `flock` on `path` as `perl`, since Node has none, writes the holder there as `pid:seconds` (as
 * Grok does, which reads it to tell a live holder from a dead one), and holds it while `work` runs. A host that dies
 * meanwhile closes the holder's input, and the lock goes with it. Undefined when it stays held for `waitMs`.
 */
const FLOCK_HOLDER = String.raw`
use Fcntl qw(:flock);
use IO::Handle;
use Time::HiRes qw(time sleep);
open(my $lock, "+>>", $ARGV[0]) or exit 2;
my $until = time + $ARGV[1];
until (flock($lock, LOCK_EX | LOCK_NB)) { exit 3 if time > $until; sleep 0.05; }
truncate($lock, 0);
print $lock "$$:" . int(time);
$lock->flush;
STDOUT->autoflush(1);
print "held
";
<STDIN>;
`

export async function withFlock<T>(path: string, work: () => Promise<T>, waitMs = 2_000): Promise<T | undefined> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  // Windows: a file this process opens with no sharing is the lock (`exclusiveFileLock`), held until the work ends.
  if (onWindows()) return withWindowsLock(path, work, waitMs)
  const holder = hostSpawn("/usr/bin/perl", ["-e", FLOCK_HOLDER, path, String(waitMs / 1000)], { stdio: ["pipe", "pipe", "ignore"] })
  const held = await new Promise<boolean>((resolve) => {
    holder.stdout.once("data", (chunk: Buffer) => resolve(chunk.toString().startsWith("held")))
    holder.once("exit", () => resolve(false))
    holder.once("error", () => resolve(false))
  })
  const released = new Promise<void>((resolve) => {
    if (holder.exitCode !== null || holder.signalCode !== null) resolve()
    else holder.once("exit", () => resolve())
  })
  try {
    if (!held) return undefined
    return await work()
  } finally {
    endChildInput(holder)
    await released
  }
}

/** Replaces `path` with `text` in one rename, so a harness reading it sees the old file or the new, never half. */
export async function replaceFile(path: string, text: string): Promise<void> {
  await publishFile(path, text, { mode: 0o600, dirMode: 0o700, foreignFolder: true })
}

/** The refresh token's place in a payload: kept empty, so a harness that insists on the field still parses. */
export const WITHHELD = ""

/**
 * A mirror's `write` found no store to write to: the harness makes it the first time it runs, and a check after that
 * writes the sign-in there. The sign-in waits for it; nothing the person does is needed, so it isn't a failure.
 */
export class SignInStoreNotMade extends Error {}

/** A JSON object as a harness wrote it, every field kept. */
export const JsonObjectSchema = z.lazy(() => z.record(z.string(), z.json()))

const JwtExpirySchema = z.lazy(() => z.object({ exp: z.number() }))
const InstantSchema = z.lazy(() => z.union([z.number(), z.string().transform((text) => Date.parse(text))]))

function inside(root: string, relative: string): string {
  const clean = normalize(relative)
  if (isAbsolute(clean) || clean === ".." || clean.startsWith(`..${sep}`)) throw new Error(`${relative} isn't inside the home folder`)
  return join(root, clean)
}

/**
 * A secret file: kept in `place.secrets`, and linked from where the harness
 * reads it in `place.home`. A file or older link already there is replaced.
 */
export async function placeSecret(place: CloudSignInPlace, relative: string, text: string): Promise<void> {
  const kept = inside(place.secrets, relative)
  const read = inside(place.home, relative)
  // The same sign-in installed again leaves the file as it is: the machine hands sign-ins over again on every hello,
  // and a harness or a launch reading it mid-turn must not see a rewrite as a new one.
  if ((await readFile(kept, "utf8").catch(() => null)) !== text) await publishFile(kept, text, { mode: 0o600, dirMode: 0o700 })
  await mkdir(dirname(read), { recursive: true, mode: 0o700 })
  if ((await readlink(read).catch(() => null)) === kept) return
  await rm(read, { force: true })
  await symlink(kept, read)
}

/** Takes back what `placeSecret` placed: the file in memory and the link to it. True when there was one. */
export async function removeSecret(place: CloudSignInPlace, relative: string): Promise<boolean> {
  const kept = inside(place.secrets, relative)
  const read = inside(place.home, relative)
  if ((await readlink(read).catch(() => null)) === kept) await rm(read, { force: true })
  const had = (await lstat(kept).catch(() => null)) !== null
  await rm(kept, { force: true })
  return had
}

/**
 * A harness's own settings file in `place.home`, not a secret: `change` gets
 * what's there (null when there's none, or it isn't a JSON object) and
 * returns what to write, written only when it differs. The harness keeps
 * writing to it as it runs.
 */
export async function changeJsonFile(
  place: CloudSignInPlace,
  relative: string,
  change: (current: Record<string, JsonValue> | null) => Record<string, JsonValue>,
): Promise<void> {
  const path = inside(place.home, relative)
  let current: Record<string, JsonValue> | null = null
  let raw: string | null = null
  if ((await lstat(path).catch(() => null))?.isFile()) {
    try {
      raw = await readFile(path, "utf8")
      const parsed = JsonObjectSchema.safeParse(JSON.parse(raw))
      if (parsed.success) current = parsed.data
    } catch {
      // Unreadable settings are replaced rather than kept half-understood.
    }
  }
  const next = `${JSON.stringify(change(current), null, 2)}\n`
  if (next !== raw) await publishFile(path, next, { mode: 0o600, dirMode: 0o700, foreignFolder: true })
}

/** The ISO time of a JWT's `exp`, or null when it has none. */
export function jwtExpiry(token: string | undefined): string | null {
  if (!token) return null
  try {
    const claims = JwtExpirySchema.safeParse(JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")))
    return claims.success ? new Date(claims.data.exp * 1000).toISOString() : null
  } catch {
    return null
  }
}

/** A millisecond or ISO instant as ISO, or null when it isn't one. */
export function instant(value: JsonValue | undefined): string | null {
  const ms = InstantSchema.safeParse(value)
  return ms.success && Number.isFinite(ms.data) && ms.data > 0 ? new Date(ms.data).toISOString() : null
}

export function objectValue(value: JsonValue | undefined): Record<string, JsonValue> | null {
  const parsed = JsonObjectSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

/** The record without the fields that must not leave this Mac. */
export function without(record: Record<string, JsonValue>, ...fields: string[]): Record<string, JsonValue> {
  return Object.fromEntries(Object.entries(record).filter(([field]) => !fields.includes(field)))
}

async function withWindowsLock<T>(path: string, work: () => Promise<T>, waitMs: number): Promise<T | undefined> {
  const until = Date.now() + waitMs
  let lock = exclusiveFileLock(path)
  while (!lock && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    lock = exclusiveFileLock(path)
  }
  if (!lock) return undefined
  try {
    return await work()
  } finally {
    lock.release()
  }
}
