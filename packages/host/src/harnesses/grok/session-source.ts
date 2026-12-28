import { existsSync, readdirSync } from "node:fs"
import { mkdir, readFile, rename, rmdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import { z } from "zod"
import { publishFile } from "../../base/published-files.js"
import { movedFolder, movedJson } from "../moved-folder.js"

/**
 * Grok writes `<workspace>/<id>/updates.jsonl` (`chat_history.jsonl` before
 * 1.0) under Grok's home's `sessions`, one folder per URL-encoded launch directory;
 * the other folders are searched when the directory was spelled differently,
 * as a macOS temporary path is under /private.
 */
export const GROK_TRANSCRIPTS = ["updates.jsonl", "chat_history.jsonl"]

export function grokSessionSource(
  nativeId: string,
  cwd: string,
  root: string
): string | undefined {
  if (!/^[\w-]+$/.test(nativeId)) return undefined
  let workspaces: string[]
  try {
    workspaces = readdirSync(root)
  } catch {
    return undefined
  }
  const launched = encodeURIComponent(cwd)
  for (const workspace of [launched, ...workspaces.filter((name) => name !== launched)])
    for (const transcript of GROK_TRANSCRIPTS) {
      const path = join(root, workspace, nativeId, transcript)
      if (existsSync(path)) return path
    }
  return undefined
}

/**
 * Moves a session's folder under `to`'s workspace, where Grok's
 * `session/load` looks when launched there: Grok refuses a session saved
 * under another directory. Then points what Grok replays to the model at
 * `to` (`retargetGrokSession`). Returns its transcript's path there, or
 * nothing when no saved session has this ID.
 *
 * `to` may already have the session's folder, with no transcript in it: a
 * session that ran on another computer comes back under the folder it had
 * there, and the files it left here go as it does, but their folder stays.
 * Grok reads that one and answers "Path not found", so the session takes its
 * place. Whatever else was in it goes along, in a folder of its own.
 */
export async function relocateGrokSession(input: { nativeId: string; to: string; root: string }): Promise<string | undefined> {
  const current = grokSessionSource(input.nativeId, input.to, input.root)
  if (!current) return undefined
  const folder = dirname(current)
  const target = join(input.root, encodeURIComponent(input.to), input.nativeId)
  if (folder !== target) {
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    // Emptied first, as Windows renames nothing onto a folder that's there.
    if (existsSync(target)) await rmdir(target).catch(() => rename(target, join(folder, `set-aside-${Date.now()}`)))
    await rename(folder, target)
  }
  await retargetGrokSession(target, input.to)
  return join(target, current.slice(folder.length + 1))
}

const GrokSummary = z.lazy(() => z.object({ info: z.object({ cwd: z.string() }).loose() }).loose())

/**
 * Grok keeps the model's context beside the transcript, in
 * `chat_history.jsonl`, and replays it on `session/load`: its first user
 * message is a `<user_info>` naming "Workspace Path: <the folder it started
 * in>", and calls' results name paths under it, the text of files a tool
 * returned included, since all of it is what the model reads again. Loaded
 * in another folder (a Thread moved into its worktree), the model was told
 * the first folder still, and could read or write there. Every whole path
 * under the folder `summary.json` saved (`info.cwd`) becomes the same path
 * under `to` (`movedFolder`), in that context and in `summary.json`'s own
 * `cwd` and `git_root_dir`, which the catalog lists the session under. A
 * session Windows wrote goes on under `/`, and back, with its paths whole.
 * `updates.jsonl`, the transcript Mako draws, keeps what happened.
 *
 * A rerun after a crash changes nothing, and each file is published whole
 * (`publishFile`, in Grok's own folder), before Grok opens the session.
 */
export async function retargetGrokSession(folder: string, to: string): Promise<void> {
  const summaryFile = join(folder, "summary.json")
  const summary = GrokSummary.safeParse(JSON.parse(await readFile(summaryFile, "utf8").catch(() => "null"))).data
  const move = summary && movedFolder(summary.info.cwd, to)
  if (!move) return
  for (const name of ["chat_history.jsonl", "summary.json"]) {
    const file = join(folder, name)
    const text = await readFile(file, "utf8").catch(() => undefined)
    if (text === undefined) continue
    const moved = movedJson(text, move)
    if (moved === text) continue
    await publishFile(file, moved, { foreignFolder: true, mode: 0o600 })
  }
}
