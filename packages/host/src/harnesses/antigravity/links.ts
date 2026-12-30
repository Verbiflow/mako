import type { BigIntStats } from "node:fs"
import { lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { AGY_CLI_DATA, AGY_RUNS } from "@mako/sessions"
import { onWindows } from "../../base/platform.js"
import { entryAt, linkFile } from "../../base/links.js"
import { withQueuedFileLock } from "../../base/file-lock.js"

import { SIGN_IN_FILE } from "./sign-in-file.js"
export { SIGN_IN_FILE }

// The run and account folders hold credentials. Only their individual entries may point elsewhere.
export async function privateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 })
  if (!(await lstat(path)).isDirectory()) throw new Error("Antigravity's account or launch folder points elsewhere.")
}

export async function accountRuns(gemini: string, account: string): Promise<string> {
  const parent = join(gemini, AGY_RUNS)
  await privateDirectory(parent)
  const slots = join(parent, account)
  await privateDirectory(slots)
  return slots
}

// Two hosts or simultaneous model discoveries can prepare the same idle folder. Serialize the
// Windows file comparisons and replacements, but never hold this lock while agy runs.
export async function preparing<T>(gemini: string, account: string, work: () => Promise<T>): Promise<T> {
  if (!onWindows()) return work()
  return withQueuedFileLock(join(await accountRuns(gemini, account), ".prepare"), work)
}

// A hard link shares writes, but replacing either name by rename separates them. Record the
// identity of the original file, never its contents. A new login or sign-out wins over a late refresh.
export function versionOf(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.mtimeNs}:${info.size}`
}

async function fileVersion(path: string): Promise<string | undefined> {
  const info = await entryAt(path)
  return info?.isFile() ? versionOf(info) : undefined
}

export async function keepRefresh(own: string, placed: string, before: string | undefined): Promise<void> {
  const result = await entryAt(placed)
  if (!before || !result?.isFile() || result.nlink !== 1n) return
  if (await fileVersion(own) === before) await rename(placed, own)
}

/** Usage only reads the default folder. Give each read its own home on the account's volume,
 * so a Windows hard link works even when Mako's data lives on another drive. */
export async function withAgyUsageHome<T>(gemini: string, account: string, read: (home: string) => Promise<T>): Promise<T> {
  if (!(await entryAt(join(gemini, account)))?.isDirectory()) throw new Error("Antigravity's account folder is missing.")
  const own = join(gemini, account, SIGN_IN_FILE)
  const before = await fileVersion(own)
  if (!before) throw new Error("Antigravity's sign-in file is missing.")
  const home = await mkdtemp(join(await accountRuns(gemini, account), ".usage-"))
  const placed = join(home, ".gemini", AGY_CLI_DATA, SIGN_IN_FILE)
  try {
    await mkdir(dirname(placed), { recursive: true, mode: 0o700 })
    await linkFile(own, placed)
    try { return await read(home) }
    finally {
      if ((await entryAt(placed))?.isFile()) await preparing(gemini, account, () => keepRefresh(own, placed, before))
    }
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}
