import type { Stats } from "node:fs"
import { lstat, mkdir, readFile, readdir, rename, rm } from "node:fs/promises"
import { createHash, randomUUID } from "node:crypto"
import { basename, dirname, extname, join, relative, sep } from "node:path"
import { sensitivePath } from "@mako/git"
import { evidenceStat, snapshot } from "./evidence-file.js"
import { fileSha256 } from "../base/file-hash.js"
import { PAGE_ASSET_DEPTH, pageAsset } from "../base/page-assets.js"

/** At most this many files beside it, and this many bytes in all, go with one page. */
const MAX_ASSETS = 200
const MAX_BYTES = 50 * 1024 * 1024
/** A file larger than this is copied, never read for links. */
const MAX_READ = 2 * 1024 * 1024

const ATTRIBUTE = /\b(?:src|href|poster|data)\s*=\s*["']([^"']+)["']/gi
const SRCSET = /\bsrcset\s*=\s*["']([^"']+)["']/gi
const CSS_URL = /url\(\s*["']?([^"')]+)["']?\s*\)|@import\s+["']([^"']+)["']/gi
/** A quoted name with an extension, as a script, module, glTF model or JSON file names what it loads. */
const QUOTED_NAME = /["'`]([^"'`\s<>{}()]+\.[a-z0-9]{1,6})(?:[?#][^"'`\s]*)?["'`]/gi
/** The files that name what else a page loads. */
const READ_FOR_LINKS = new Set([".html", ".htm", ".css", ".js", ".mjs", ".json", ".gltf"])

/** What a file of this extension names beside it, as written there. */
function links(text: string, ext: string): string[] {
  const all = (pattern: RegExp) => [...text.matchAll(pattern)].map((match) => match[1] ?? match[2] ?? "")
  if (ext === ".css") return all(CSS_URL)
  if (ext === ".html" || ext === ".htm")
    return [...all(ATTRIBUTE), ...all(SRCSET).flatMap((set) => set.split(",").map((candidate) => candidate.trim().split(/\s+/, 1)[0]!)), ...all(CSS_URL), ...all(QUOTED_NAME)]
  return all(QUOTED_NAME)
}

/** A link as a path under `folder`, or undefined for one elsewhere (absolute, another site, data, above the folder, hidden, not a page's type). */
function local(link: string, base: string, folder: string): string | undefined {
  const bare = link.trim().split(/[?#]/, 1)[0]!
  if (!bare || /^[a-z][a-z0-9+.-]*:/i.test(bare) || bare.startsWith("/") || bare.startsWith("\\")) return undefined
  let decoded: string
  try {
    decoded = decodeURIComponent(bare)
  } catch {
    return undefined
  }
  if (/^[\\/]|[:\\]/.test(decoded)) return undefined
  const path = relative(folder, join(base, decoded))
  const parts = path.split(sep)
  if (path.length > 500 || parts.length > PAGE_ASSET_DEPTH || !parts.every(portable) || !pageAsset(path)) return undefined
  return sensitivePath(parts.join("/").toLowerCase()) ? undefined : path
}

/** A component has to mean the same file on another device, including Windows. */
function portable(name: string): boolean {
  return !!name && !name.startsWith(".") && !/[. ]$|[<>:"/\\|?*]|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name)
    && !Array.from(name).some((ch) => ch.charCodeAt(0) < 32)
}

function entryName(page: string): string {
  const name = basename(page).normalize()
  return portable(name) ? name : "index.html"
}

export const PAGES_FOLDER = "pages"

type Member = [path: string, digest: string, bytes: number]

function identity(entry: string, files: Member[]): string {
  files.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return createHash("sha256").update(JSON.stringify([entry, files])).digest("hex")
}

/** Read links from the bytes already captured, one file at a time. Scripts can import from
 * their own folder or fetch relative to the page. A missing file contributes no bytes. */
async function capture(page: string, staging: string, entry: string, size: number): Promise<Member[]> {
  const folder = dirname(page)
  const files: Member[] = []
  const missing = new Set<string>()
  const seen = new Set([basename(page).normalize().toLowerCase(), entry.toLowerCase()])
  const queue: string[] = []
  let bytes = 0
  const take = async (source: string, name: string, info: Stats) => {
    const target = join(staging, name)
    const hash = createHash("sha256")
    await snapshot(source, info, target, hash)
    const linksHere = info.size <= MAX_READ && READ_FOR_LINKS.has(extname(name).toLowerCase())
    if (linksHere) queue.push(name)
    files.push([name.split(sep).join("/"), hash.digest("hex"), info.size])
  }
  const info = await evidenceStat(page)
  if (!info?.isFile() || info.size !== size) throw new Error("The page changed before collection.")
  await take(page, entry, info)
  for (const name of queue) {
    const ext = extname(name).toLowerCase()
    const base = dirname(join(folder, name))
    const bases = ext === ".js" || ext === ".mjs" ? [base, folder] : [base]
    for (const link of links(await readFile(join(staging, name), "utf8"), ext))
      for (const from of bases) {
        if (files.length > MAX_ASSETS) return files
        const path = local(link, from, folder)
        if (!path || missing.has(path) || seen.has(path.normalize().toLowerCase())) continue
        const source = join(folder, path)
        const asset = await evidenceStat(source)
        if (!asset?.isFile() || asset.nlink !== 1 || bytes + asset.size > MAX_BYTES) {
          missing.add(path)
          continue
        }
        seen.add(path.normalize().toLowerCase())
        bytes += asset.size
        await take(source, path.normalize(), asset)
      }
  }
  return files
}

/** Check the complete published tree, including unexpected files the page could load later. */
export async function intactPage(file: string, digest: string, pageDigest: string): Promise<boolean> {
  return !!await pageManifest(file, digest, pageDigest)
}

/** Reconstruct the sorted manifest from the kept copy. An export hashes the very bytes staged for upload. */
export async function pageManifest(file: string, digest: string, pageDigest: string, staging?: string): Promise<Member[] | undefined> {
  const root = dirname(file)
  const files: Member[] = []
  let remaining = MAX_BYTES
  const folders = [""]
  for (const folder of folders) {
    for (const name of await readdir(join(root, folder))) {
      const path = join(folder, name)
      const source = join(root, path)
      const info = await lstat(source)
      if (!portable(name) || path.split(sep).length > PAGE_ASSET_DEPTH) return undefined
      if (info.isDirectory()) {
        if (folders.length > MAX_ASSETS * PAGE_ASSET_DEPTH) return undefined
        folders.push(path)
        continue
      }
      if (!info.isFile() || info.nlink !== 1 || files.length > MAX_ASSETS) return undefined
      const relativeName = path.split(sep).join("/").normalize()
      if (relativeName !== basename(file)) remaining -= info.size
      if (remaining < 0) return undefined
      if (staging) {
        const hash = createHash("sha256")
        await snapshot(source, info, join(staging, relativeName), hash)
        files.push([relativeName, hash.digest("hex"), info.size])
      } else files.push([relativeName, await fileSha256(source), info.size])
    }
  }
  const entry = basename(file)
  return files.some(([path, hash]) => path === entry && hash === digest) && identity(entry, files) === pageDigest ? files : undefined
}

/** Publish only the exact tree the call saw. Concurrent writers can reuse an intact winner. */
export async function keepPage(page: string, size: number, root: string, expected?: string) {
  const entry = entryName(page)
  const staging = join(root, PAGES_FOLDER, `${randomUUID()}.tmp`)
  try {
    await mkdir(staging, { recursive: true, mode: 0o700 })
    const files = await capture(page, staging, entry, size)
    const digest = files[0]![1]
    const pageDigest = identity(entry, files)
    if (expected && expected !== pageDigest) throw new Error("The page or its assets changed.")
    const folder = join(root, PAGES_FOLDER, pageDigest)
    const file = join(folder, entry)
    await rename(staging, folder).catch(async (error: NodeJS.ErrnoException) => {
      if (!["ENOTEMPTY", "EEXIST", "EPERM", "EACCES"].includes(error.code ?? "") ||
          !(await evidenceStat(file))?.isFile() || !await intactPage(file, digest, pageDigest)) throw error
    })
    return { file, digest, pageDigest }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

/** Older builds named the folder by HTML bytes and the original absolute path. */
export function keptPage(page: string, digest: string, root: string, pageDigest?: string): string {
  if (pageDigest) return join(root, PAGES_FOLDER, pageDigest, entryName(page))
  const legacy = digest + "-" + createHash("sha256").update(page).digest("hex").slice(0, 12)
  return join(root, PAGES_FOLDER, legacy, basename(page))
}
