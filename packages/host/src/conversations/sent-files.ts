import mimeTypes from "mime"
import { readFile, realpath, stat } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, isAbsolute, resolve, sep } from "node:path"
import { sensitivePath } from "@mako/git"
import type { AccessTier } from "../contracts/access.js"
import { FIN_WORD, type CarriedFile } from "../contracts/agents.js"
import { separatePromptFiles } from "../contracts/prompt-attachments.js"
import type { PromptAttachment } from "../contracts/providers-acp.js"
import { secretPath } from "../workspaces/index.js"

/** The most files one brief or message carries, and the most each weighs on this device. */
export const SENT_FILES = 10
const FILE_BYTES = 50 * 1024 * 1024
/** Above this no harness takes a picture as one. */
const IMAGE_BYTES = 20 * 1024 * 1024
/** The pictures every harness that reads pictures takes. Any other goes as a file, which the Fin opens by its path. */
const PICTURES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

/** Who sends files: where relative paths start, and the folders one below full access may read them from. */
export interface FileSender {
  cwd?: string
  tier: AccessTier
  folders: readonly (string | undefined)[]
}

type Refused = { refused: string }

/**
 * The files an agent names with a brief or a message, each held to what the sender may read: with full access any file,
 * else its own folder and its Threads' data, since Mako reads the file for it with no approval asked. A file of keys goes
 * from nobody: what's sent is copied, shown in the Fin's Thread and may cross to another device.
 */
export async function filesToSend(paths: readonly string[] | undefined, sender: FileSender): Promise<PromptAttachment[] | Refused> {
  if (!paths?.length) return []
  if (paths.length > SENT_FILES) return { refused: `files takes at most ${SENT_FILES} paths; this names ${paths.length}. Name a folder or a commit in the text instead.` }
  const roots = sender.tier === "full" ? undefined : (await Promise.all([sender.cwd, tmpdir(), ...sender.folders].map((folder) => folder ? realpath(folder).catch(() => undefined) : undefined))).filter((folder) => folder !== undefined)
  const files: PromptAttachment[] = []
  for (const path of new Set(paths)) {
    const named = path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : path
    if (!isAbsolute(named) && !sender.cwd) return { refused: `${path} is relative, and this Thread has no folder: name it by its absolute path.` }
    const real = await realpath(resolve(sender.cwd ?? sep, named)).catch(() => undefined)
    const found = real && await stat(real).catch(() => undefined)
    if (!real || !found) return { refused: `There's no file at ${path}.` }
    if (!found.isFile()) return { refused: `${path} isn't a file: name the files in it, or the folder in the text.` }
    if (secretPath(real) || sensitivePath(real)) return { refused: `${path} holds keys or passwords, which no message carries: name the variable or the sign-in instead.` }
    if (roots && !roots.some((root) => real.startsWith(root + sep))) return { refused: `${path} is outside this Thread's folder, and below full access that's all it sends files from: copy what's needed there, or put it in the text.` }
    const type = mimeTypes.getType(real) ?? "application/octet-stream"
    const picture = PICTURES.has(type)
    if (found.size > (picture ? IMAGE_BYTES : FILE_BYTES)) return { refused: `${path} is ${megabytes(found.size)}, over the ${megabytes(picture ? IMAGE_BYTES : FILE_BYTES)} ${picture ? "a picture" : "a file"} may weigh: name its path in the text${picture ? ", or send a smaller one" : ""}.` }
    files.push({ name: basename(real), mimeType: type.startsWith("image/") && !picture ? "application/octet-stream" : type, size: found.size, path: real, ...(picture && { inlineImage: true as const }) })
  }
  return files
}

/** Why `files` can't go with a call to another device, which carries them inside it: undefined when they can. */
export function tooMuchToCarry(files: readonly PromptAttachment[], where: string): string | undefined {
  return separatePromptFiles(files) ? `Files to a ${FIN_WORD} on ${where} go inside the message, which holds about 500 KB in all, and these are ${megabytes(files.reduce((sum, file) => sum + (file.size ?? 0), 0))}: commit and push them and name the commit, or control.device("${where}").d.push them there.` : undefined
}

/** `files` with their bytes, for a device that has none of these paths. */
export async function carriedFiles(files: readonly PromptAttachment[]): Promise<CarriedFile[]> {
  return Promise.all(files.map(async ({ name, mimeType, path, data }) => {
    const bytes = data === undefined ? await readFile(path!) : undefined
    return { name, mimeType, size: bytes?.length ?? Buffer.byteLength(data!, "base64"), data: data ?? bytes!.toString("base64") }
  }))
}

/** What another device sent, as attachments here: its bytes alone, and never a path of this device. */
export function arrivedFiles(files: readonly CarriedFile[] | undefined): PromptAttachment[] {
  return (files ?? []).slice(0, SENT_FILES).map(({ name, mimeType, size, data }) => ({ name: basename(name), mimeType, size, data }))
}

function megabytes(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
