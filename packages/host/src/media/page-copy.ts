import { mkdir, readFile, realpath, rename, rm, stat } from "node:fs/promises"
import { createHash, randomUUID } from "node:crypto"
import { basename, dirname, extname, join, relative, sep } from "node:path"
import { cloneFile } from "@mako/lazy/clone-file"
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
  const path = relative(folder, join(base, decoded))
  if (!path || path.startsWith("..") || path.split(sep).some((part) => part.startsWith("."))) return undefined
  return path.split(sep).length <= PAGE_ASSET_DEPTH && pageAsset(path) ? path : undefined
}

/**
 * The files beside `page` that it loads, relative to its folder, each a file
 * of the page's own folder however it is reached: what the page links, and
 * what those files name in turn (a stylesheet's pictures, a script's data and
 * modules, a model's buffers and textures). A script fetches a name from the
 * page's folder and imports one from its own, so a name in a script is looked
 * for under both. Only names that are there count, within the page's bounds.
 */
async function pageAssets(page: string, copy: string): Promise<Map<string, string>> {
  const folder = dirname(page)
  const real = await realpath(folder)
  const found = new Map<string, string>()
  let bytes = 0
  const queue: { file: string; text: string }[] = []
  const read = async (file: string, from = file) => {
    const info = await stat(from).catch(() => undefined)
    if (info?.isFile() && info.size <= MAX_READ) queue.push({ file, text: await readFile(from, "utf8") })
  }
  // The page's links are its kept bytes', whatever its file holds now.
  found.set(basename(page), copy)
  await read(page, copy)
  for (let next = queue.shift(); next && found.size <= MAX_ASSETS; next = queue.shift()) {
    const ext = extname(next.file).toLowerCase()
    const bases = ext === ".js" || ext === ".mjs" ? [dirname(next.file), folder] : [dirname(next.file)]
    for (const link of links(next.text, ext))
      for (const base of bases) {
        const path = local(link, base, folder)
        if (!path || found.has(path) || found.size > MAX_ASSETS) continue
        const source = await realpath(join(folder, path)).catch(() => undefined)
        if (!source?.startsWith(real + sep)) continue
        const info = await stat(source).catch(() => undefined)
        if (!info?.isFile() || bytes + info.size > MAX_BYTES) continue
        bytes += info.size
        found.set(path, source)
        if (READ_FOR_LINKS.has(extname(path).toLowerCase())) await read(join(folder, path), source)
      }
  }
  found.delete(basename(page))
  return found
}

/**
 * A copy of the page at `page`, whose bytes are `copy` (named `digest`),
 * in a folder of its own under `root` with the files beside it that it
 * links: drawn from there, it loads its own styles and pictures, as it did
 * when the turn made it, whatever has happened beside the original since.
 * The folder is published whole, so a page is never half kept.
 */
export async function keepPage(page: string, copy: string, digest: string, root: string): Promise<string> {
  const folder = pageFolder(page, digest, root)
  const kept = join(folder, basename(page))
  if (await stat(kept).then((info) => info.isFile(), () => false)) return kept
  const staging = `${folder}.${randomUUID()}.tmp`
  try {
    await mkdir(staging, { recursive: true })
    await cloneFile(copy, join(staging, basename(page)))
    for (const [asset, source] of await pageAssets(page, copy)) {
      await mkdir(dirname(join(staging, asset)), { recursive: true })
      await cloneFile(source, join(staging, asset))
    }
    await rename(staging, folder).catch(async (error: NodeJS.ErrnoException) => {
      // Another check kept the same page first: its folder stands.
      if (error.code !== "ENOTEMPTY" && error.code !== "EEXIST") throw error
    })
    return kept
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

/** The folder in the media's root that holds each page's own folder. */
export const PAGES_FOLDER = "pages"

/** One folder per page and content: the same bytes written in two places may link different files. */
function pageFolder(page: string, digest: string, root: string): string {
  return join(root, PAGES_FOLDER, `${digest}-${createHash("sha256").update(page).digest("hex").slice(0, 12)}`)
}

/** The page kept as `digest`, when it is still here. */
export async function keptPage(page: string, digest: string, root: string): Promise<string | undefined> {
  const kept = join(pageFolder(page, digest, root), basename(page))
  return (await stat(kept).then((info) => info.isFile(), () => false)) ? kept : undefined
}
