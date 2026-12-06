import type { Stats } from "node:fs"
import { lstat, mkdir, readdir, readlink, rename, rmdir, symlink, unlink } from "node:fs/promises"
import { join } from "node:path"
import { AGY_CLI_DATA } from "@mako/sessions"
import { hostLog, hostWarn } from "../../base/host-log.js"
import { errorMessage } from "../../base/error-message.js"

/**
 * The entries of an agy app data dir that hold its conversations: each conversation's database, its artifacts and
 * subagent records (`brain`), its annotations and its implicit context. Every account Mako keeps apart from the
 * default (a saved key, a Google sign-in of its own) has an app data dir of its own, where agy keeps its sign-in
 * (`antigravity-oauth-token` with file storage) and its own state, and these link to the one store the default sign-in
 * uses (`antigravity-cli`), so a conversation one account started opens under another. Proven on agy 1.5.22 against a
 * scripted Gemini endpoint (`scripts/prove-antigravity-account-switch.ts`): a conversation started under key A was
 * opened with `session/load` under key B, whose request carried A's turn with B's key. `conversation_summaries.db`
 * stays each folder's own: agy rebuilds it from the conversations, a database file linked across folders would keep its
 * write-ahead log beside the link, and it's what agy resumes from as it starts, so no two live agy share one
 * (`claimAgyRunDirectory`).
 */
export const AGY_SHARED_ENTRIES = ["conversations", "brain", "annotations", "implicit"] as const

/**
 * Makes `directory` (an app data dir's name under `gemini`, the `.gemini` folder) an account's own folder whose
 * conversation entries are the shared store's. Run before every launch on it, so it holds whatever it found: a folder an
 * older Mako gave a key whole has its conversations moved into the shared store first (never over one already there;
 * a name both hold stays where it was, and is said in the log) and is linked once it's empty, so a conversation started
 * there before reads at its old path, through the link, and at the shared one. A link to anywhere else is replaced.
 */
export async function ensureAgyAccountDirectory(gemini: string, directory: string): Promise<void> {
  if (directory === AGY_CLI_DATA) return
  const shared = join(gemini, AGY_CLI_DATA)
  const own = join(gemini, directory)
  await mkdir(own, { recursive: true })
  for (const entry of AGY_SHARED_ENTRIES) {
    const target = join(shared, entry)
    const at = join(own, entry)
    await mkdir(target, { recursive: true })
    let found: Stats | null = null
    try {
      found = await lstat(at)
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error
    }
    if (found?.isSymbolicLink()) {
      if (await readlink(at) === target) continue
      await unlink(at)
    } else if (found?.isDirectory()) {
      const kept = await moveInto(at, target)
      if (kept.length) {
        hostWarn("antigravity", "an account's conversations weren't all moved into the shared store; they stay where they were", { directory, entry, kept: kept.length })
        continue
      }
      await rmdir(at)
      hostLog("antigravity", "an account's conversations joined the shared store", { directory, entry })
    } else if (found) {
      hostWarn("antigravity", "an account's folder holds a file where its conversations go; it is left as it is", { directory, entry })
      continue
    }
    try {
      await symlink(target, at)
    } catch (error) {
      // Another launch made it meanwhile: the same link.
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
    }
  }
}

/** Moves each of `from`'s entries into `to` where `to` has none of that name; the names it couldn't move. */
async function moveInto(from: string, to: string): Promise<string[]> {
  const kept: string[] = []
  for (const name of await readdir(from)) {
    const destination = join(to, name)
    if (await lstat(destination).then(() => true, () => false)) {
      kept.push(name)
      continue
    }
    try {
      await rename(join(from, name), destination)
    } catch (error) {
      hostWarn("antigravity", "a conversation file couldn't be moved into the shared store", { name, error: errorMessage({ error }) })
      kept.push(name)
    }
  }
  return kept
}
