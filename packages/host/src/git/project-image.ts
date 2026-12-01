import { open, readdir, stat } from "node:fs/promises"
import { isAbsolute, join } from "node:path"

/**
 * A repository's own picture, as a data URL: a logo or icon file it keeps where projects usually keep one, read from
 * the folder alone. Nothing leaves the Mac, and nothing is kept: a dozen directory reads at most, once per folder per
 * window (`repo-avatars.ts` asks).
 *
 * Where it looks, in order: `.github/`, the top, `assets/`, `public/`, `public/icons/`, `static/`, `app/` and
 * `src/app/` (Next.js), `docs/`, `build/`, `resources/`, `images/`, `img/` and `media/`. What it takes, best first: a
 * logo or icon (`logo.svg`, `icon.png`, `app-icon.png`, `mark.svg`), then an Apple touch icon, then a favicon. Of a
 * kind, the place earlier in that list wins, then SVG over PNG over WebP, JPEG and ICO, then the larger file. A file
 * past `MAX_BYTES`, or whose bytes aren't the picture its name says, is passed over; a folder with none answers
 * undefined, and the project wears its GitHub owner's avatar or a generated icon.
 */
export const IMAGE_PLACES = [".github", "", "assets", "public", "public/icons", "static", "app", "src/app", "docs", "build", "resources", "images", "img", "media"] as const

const MAX_BYTES = 300_000

const EXTENSIONS = { svg: "image/svg+xml", png: "image/png", webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg", ico: "image/x-icon" } as const
type Extension = keyof typeof EXTENSIONS
const EXTENSION_RANK: Record<Extension, number> = { svg: 5, png: 4, webp: 3, jpg: 2, jpeg: 2, ico: 1 }

/** How good a name is for a project's picture: 3 a logo or icon, 2 an Apple touch icon, 1 a favicon, 0 none. */
export function imageNameRank(name: string): number {
  const match = /^(.+)\.([a-z]+)$/i.exec(name)
  if (!match || !(match[2]!.toLowerCase() in EXTENSIONS)) return 0
  const base = match[1]!.toLowerCase()
  if (/^(?:logo|icon|app-?icon|mark|logomark)(?:[-_@.][\w.-]*)?$/.test(base)) return 3
  if (/^apple-touch-icon(?:[-_@.][\w.-]*)?$|^apple-touch(?:[-_@.][\w.-]*)?$/.test(base)) return 2
  if (/^favicon(?:[-_@.][\w.-]*)?$/.test(base)) return 1
  return 0
}

/** Whether `bytes` start as the picture `extension` names, so a renamed text file or a pointer file isn't drawn. */
export function looksLike(extension: Extension, bytes: Buffer): boolean {
  if (extension === "png") return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  if (extension === "jpg" || extension === "jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (extension === "webp") return bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP"
  if (extension === "ico") return bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0
  return /<svg[\s>]/i.test(bytes.subarray(0, 2048).toString("utf8"))
}

interface Candidate {
  path: string
  extension: Extension
  rank: number
  place: number
  size: number
}

function better(left: Candidate, right: Candidate): number {
  const over = (each: Candidate) => (each.size > MAX_BYTES ? 1 : 0)
  return right.rank - left.rank || over(left) - over(right) || left.place - right.place || EXTENSION_RANK[right.extension] - EXTENSION_RANK[left.extension] || right.size - left.size
}

async function candidatesIn(folder: string, place: string, index: number): Promise<Candidate[]> {
  try {
    const entries = await readdir(join(folder, place), { withFileTypes: true })
    const named = entries.flatMap((entry) => {
      if (!entry.isFile()) return []
      const rank = imageNameRank(entry.name)
      if (!rank) return []
      // SAFETY: `imageNameRank` is non-zero only for a name ending in one of `EXTENSIONS`.
      const extension = entry.name.split(".").at(-1)!.toLowerCase() as Extension
      return [{ path: join(folder, place, entry.name), extension, rank, place: index }]
    })
    return await Promise.all(named.map(async (each) => ({ ...each, size: (await stat(each.path).catch(() => undefined))?.size ?? 0 })))
  } catch {
    return []
  }
}

async function readSmall(path: string): Promise<Buffer | undefined> {
  const handle = await open(path, "r").catch(() => undefined)
  if (!handle) return undefined
  try {
    const { size } = await handle.stat()
    if (size === 0 || size > MAX_BYTES) return undefined
    const bytes = Buffer.alloc(size)
    await handle.read(bytes, 0, size, 0)
    return bytes
  } catch {
    return undefined
  } finally {
    await handle.close()
  }
}

export async function projectImage(folder: string): Promise<string | undefined> {
  if (typeof folder !== "string" || !isAbsolute(folder)) return undefined
  const found = (await Promise.all(IMAGE_PLACES.map((place, index) => candidatesIn(folder, place, index)))).flat()
  found.sort(better)
  // The best few by name, read in turn: the first whose bytes are a picture of a size worth drawing.
  for (const candidate of found.slice(0, 6)) {
    const bytes = await readSmall(candidate.path)
    if (bytes && looksLike(candidate.extension, bytes)) return `data:${EXTENSIONS[candidate.extension]};base64,${bytes.toString("base64")}`
  }
  return undefined
}
