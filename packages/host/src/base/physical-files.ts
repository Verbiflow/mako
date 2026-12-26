import * as fs from "node:fs"
import type * as files from "node:fs/promises"

/**
 * The file system as it is on disk. Under Electron's Node (the host's runtime), `node:fs` reads into `.asar` archives
 * as if they were folders: one `lstat` of an archive opens it, and Electron keeps that handle for the life of the
 * process, worker threads included. Every installed Electron (`node_modules/electron`) and every packaged app holds
 * one, so a walk or a measure of a folder Mako doesn't own reads through `disk`, or it holds the person's checkouts
 * open itself and copies, sizes or removes an archive as a folder. `original-fs` is that runtime's unpatched module;
 * anywhere else (plain Node, tests) it is `node:fs` itself.
 */
export const disk: typeof fs = original() ?? fs

function original(): typeof fs | undefined {
  // SAFETY: Electron's `original-fs` is its own copy of `node:fs`, with the same API and without the archive patch.
  return process.getBuiltinModule("original-fs") as typeof fs | undefined
}

/** `disk`'s promises, for the same readers. */
export const diskFiles: typeof files = disk.promises

/**
 * Deletes a tree as it lies on disk. Under Electron's Node, `node:fs`'s `rm` takes an `.asar` file for a folder and
 * stops with ENOTEMPTY (every install of Electron and every packaged app holds one), so a retirement of node_modules or
 * of scratch with an app bundle in it would stop half done. Links inside are removed as links, never followed.
 */
export async function removeTree(path: string, options: { force?: boolean; maxRetries?: number } = {}): Promise<void> {
  await diskFiles.rm(path, { recursive: true, force: options.force ?? false, ...(options.maxRetries !== undefined && { maxRetries: options.maxRetries }) })
}
