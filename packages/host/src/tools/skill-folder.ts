import { createHash } from "node:crypto"
import { lstat, readdir, readFile } from "node:fs/promises"
import { join, relative, sep } from "node:path"
import type { AccountSkill } from "../contracts/account-skills.js"

/**
 * A skill as a folder (`SKILL.md` and its files), and what keeps one on its device: a secret in it (a credentials file, a
 * private key, a token's shape), a link, or more than the account keeps. The account follow (`SkillAccount`) and the
 * `skill` tool screen with the same rules.
 */

const SECRET_NAMES = new Set([".env", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", "credentials", "credentials.json", ".npmrc", ".netrc", ".pypirc"])
const SECRET_EXTENSIONS = [".pem", ".key", ".p12", ".pfx", ".keystore"]

/** Whether a file's name says it holds a secret: an env file, a private key, a credentials or registry file. */
function secretName(path: string): boolean {
  const name = (path.split("/").pop() ?? path).toLowerCase()
  return SECRET_NAMES.has(name) || name.startsWith(".env.") || SECRET_EXTENSIONS.some((extension) => name.endsWith(extension))
}
/** What a credential looks like inside a file: provider keys, tokens and private keys. */
export const CREDENTIAL_TEXT = /(-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-ant-[A-Za-z0-9_-]{20}|\bsk-(proj-)?[A-Za-z0-9_-]{32}|\bgh[pousr]_[A-Za-z0-9]{30}|\bgithub_pat_[A-Za-z0-9_]{30}|\bxai-[A-Za-z0-9]{30}|\bAKIA[0-9A-Z]{16}|\bAIza[0-9A-Za-z_-]{30}|\bmako_(dc|sc|dvc|bs|pt)_[A-Za-z0-9_-]{20}|\bxox[abp]-[A-Za-z0-9-]{20})/
const MAX_FILE_BYTES = 2 * 1024 * 1024
const MAX_FILES = 200

type Read = { skill: AccountSkill; contents: Map<string, Uint8Array> }

/** A skill's folder read whole, or why it stays here: a secret in it, a link, or more than the account keeps. */
export async function readSkillFolder(folder: string, name: string, description: string): Promise<Read | { stays: string }> {
  const contents = new Map<string, Uint8Array>()
  const walk = async (directory: string): Promise<string | undefined> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      const inside = relative(folder, path).split(sep).join("/")
      if (entry.isSymbolicLink()) return "contains a symbolic link"
      if (entry.isDirectory()) {
        const stopped = await walk(path)
        if (stopped) return stopped
        continue
      }
      if (!entry.isFile()) continue
      if (secretName(inside)) return `${inside} looks like it holds a secret`
      if ((await lstat(path)).size > MAX_FILE_BYTES) return `${inside} is larger than the account keeps`
      const bytes = new Uint8Array(await readFile(path))
      if (CREDENTIAL_TEXT.test(new TextDecoder().decode(bytes))) return `${inside} looks like it holds a secret`
      contents.set(inside, bytes)
      if (contents.size > MAX_FILES) return "has more files than the account keeps"
    }
    return undefined
  }
  const stays = await walk(folder)
  if (stays) return { stays }
  const files = [...contents].map(([path, bytes]) => ({ path, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length })).sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
  const hash = createHash("sha256").update(JSON.stringify(files.map((file) => [file.path, file.sha256]))).digest("hex")
  return { skill: { name, description, hash, files }, contents }
}
