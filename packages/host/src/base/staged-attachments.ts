import { z } from "zod"
import { constants } from "node:fs"
import { lstat, open } from "node:fs/promises"
import { basename, join, sep } from "node:path"
import { AdmissionRefusedError } from "../contracts/host-connection.js"
import { GATEWAY_CLIENT, hostClient } from "./host-client.js"

const StagedPath = z.string()

export const REATTACH = "This attachment is unavailable or changed. Attach the file again before sending."

/** A pending message still shows the sender's copy, even in a window browsing another computer's folder. */
export function localStageRead(root: string, channel: string, args: readonly unknown[]): string | undefined {
  if (channel !== "mako:read-file" && channel !== "mako:read-live-file") return
  const path = StagedPath.parse(args[channel === "mako:read-file" ? 0 : 1])
  if (path.startsWith(root + sep) && !hostClient().startsWith(GATEWAY_CLIENT)) return path
}

export const safeStagedName = (name: string) => name.replace(/[/\\:<>"|?*]/g, "_").slice(0, 120).replace(/[. ]+$/, "") || "attachment"

// Older Windows pastes wrote the minutes into an NTFS stream. Only that exact timestamp form can name one.
export function stagedName(name: string): string | undefined {
  return /^[0-9a-z]{1,12}-[0-9a-z]{1,8}-([^/\\:]+|Pasted image \d{1,2}:\d{2}(?:[ \u202f](?:AM|PM))?\.[a-zA-Z0-9+-]+)$/.exec(name)?.[1]
}

/** Only a file the local composer staged, opened once. No gateway caller can turn a path into a read here. */
export async function openStaged(root: string, path: string) {
  const name = basename(path)
  if (hostClient().startsWith(GATEWAY_CLIENT) || !stagedName(name) || path !== join(root, name))
    throw new AdmissionRefusedError(REATTACH)
  if (!(await lstat(root)).isDirectory()) throw new AdmissionRefusedError(REATTACH)
  const named = await lstat(path)
  if (!named.isFile() || named.nlink !== 1) throw new AdmissionRefusedError(REATTACH)
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.nlink !== 1 || info.dev !== named.dev || info.ino !== named.ino || !(await lstat(root)).isDirectory())
      throw new AdmissionRefusedError(REATTACH)
    return file
  } catch (error) {
    await file.close()
    throw error
  }
}
