import { open } from "node:fs/promises"
import { extname } from "node:path"
import mimeTypes from "mime"
import { FOLDER_MIME, type ArtifactKind } from "@mako/protocol/run-artifacts"

/** How much of a file's start its type is read from. */
const HEAD_BYTES = 4096

/**
 * A file's type, read from its first bytes and its name, never from what an agent called it: its `mime` and its
 * broad `kind`. A known signature names a binary type, the name refining it within that family (a zip that's a .docx);
 * text is the name's text type, or plain text; a name that promises a binary type the bytes don't show is bytes alone.
 */
export async function fileType(path: string): Promise<{ mime: string; kind: ArtifactKind }> {
  const handle = await open(path, "r")
  try {
    const head = Buffer.alloc(HEAD_BYTES)
    const { bytesRead } = await handle.read(head, 0, HEAD_BYTES, 0)
    const mime = sniffMime(head.subarray(0, bytesRead), path)
    return { mime, kind: kindOfMime(mime, path) }
  } finally {
    await handle.close()
  }
}

const at = (head: Buffer, offset: number, text: string) => head.length >= offset + text.length && head.toString("latin1", offset, offset + text.length) === text
const bytesAt = (head: Buffer, offset: number, bytes: readonly number[]) => head.length >= offset + bytes.length && bytes.every((byte, index) => head[offset + index] === byte)

/** Names whose bytes are a zip: the name says which. */
const ZIPPED = new Map([
  [".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  [".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  [".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  [".odt", "application/vnd.oasis.opendocument.text"],
  [".ods", "application/vnd.oasis.opendocument.spreadsheet"],
  [".epub", "application/epub+zip"],
  [".jar", "application/java-archive"],
  [".usdz", "model/vnd.usdz+zip"],
  [".whl", "application/zip"],
  [".ipa", "application/zip"],
  [".apk", "application/vnd.android.package-archive"],
])

/** Text names Mako gives a type the `mime` table doesn't, or gives a binary one. */
const TEXT_NAMES = new Map([
  [".ipynb", "application/x-ipynb+json"],
  [".usda", "model/vnd.usda"],
  [".gltf", "model/gltf+json"],
  [".obj", "model/obj"],
  [".ts", "text/x-typescript"],
  [".tsx", "text/x-typescript"],
  [".diff", "text/x-diff"],
  [".patch", "text/x-diff"],
  [".log", "text/plain"],
  [".ndjson", "application/x-ndjson"],
  [".jsonl", "application/x-ndjson"],
  [".tsv", "text/tab-separated-values"],
  [".py", "text/x-python"],
  [".rs", "text/x-rust"],
  [".go", "text/x-go"],
  [".java", "text/x-java"],
  [".kt", "text/x-kotlin"],
  [".swift", "text/x-swift"],
  [".rb", "text/x-ruby"],
  [".c", "text/x-c"],
  [".h", "text/x-c"],
  [".cc", "text/x-c++"],
  [".cpp", "text/x-c++"],
  [".hpp", "text/x-c++"],
  [".sql", "text/x-sql"],
  [".sh", "text/x-sh"],
  [".r", "text/x-r"],
  [".md", "text/markdown"],
])

/** Binary names with no signature of their own, taken from the name when the bytes are binary. */
const UNSIGNED_BINARY = new Map([
  [".usdc", "model/vnd.usd"],
  [".usd", "model/vnd.usd"],
  [".stl", "model/stl"],
  [".fbx", "application/octet-stream"],
  [".ply", "application/octet-stream"],
  [".bin", "application/octet-stream"],
  [".npz", "application/zip"],
  [".pt", "application/octet-stream"],
  [".onnx", "application/octet-stream"],
  [".safetensors", "application/octet-stream"],
  [".arrow", "application/vnd.apache.arrow.file"],
  [".feather", "application/vnd.apache.arrow.file"],
  [".mp3", "audio/mpeg"],
])

/** The type a file's first bytes and its name say, as described on `fileType`. */
export function sniffMime(head: Buffer, path: string): string {
  const extension = extname(path).toLowerCase()
  const named = (mimeTypes.getType(path) ?? undefined)
  const binary = signed(head)
  if (binary === "application/zip") return ZIPPED.get(extension) ?? (named === "application/zip" ? named : binary)
  if (binary === "video/mp4" && named && /^(video|audio)\//.test(named) && named !== "video/webm") return named
  if (binary) return binary
  if (isText(head)) {
    const text = TEXT_NAMES.get(extension)
    if (text) return text
    if (named && (named.startsWith("text/") || /[+/](json|xml)$|javascript|ecmascript|x-sh|x-python|yaml|toml|csv|svg|x-tex|rtf/.test(named))) return named
    const start = head.toString("utf8", 0, Math.min(head.length, 512)).trimStart().toLowerCase()
    if (start.startsWith("<!doctype html") || start.startsWith("<html")) return "text/html"
    if (start.startsWith("<svg") || (start.startsWith("<?xml") && start.includes("<svg"))) return "image/svg+xml"
    if (start.startsWith("<?xml")) return "application/xml"
    if (start.startsWith("{") || start.startsWith("[")) return "application/json"
    if (start.startsWith("#usda")) return "model/vnd.usda"
    return "text/plain"
  }
  return UNSIGNED_BINARY.get(extension) ?? "application/octet-stream"
}

/** A binary type its signature names, or none. */
function signed(head: Buffer): string | undefined {
  if (bytesAt(head, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png"
  if (bytesAt(head, 0, [0xff, 0xd8, 0xff])) return "image/jpeg"
  if (at(head, 0, "GIF87a") || at(head, 0, "GIF89a")) return "image/gif"
  if (at(head, 0, "RIFF") && at(head, 8, "WEBP")) return "image/webp"
  if (at(head, 0, "RIFF") && at(head, 8, "WAVE")) return "audio/wav"
  if (at(head, 0, "RIFF") && at(head, 8, "AVI ")) return "video/x-msvideo"
  if (at(head, 0, "BM") && head.length > 14) return "image/bmp"
  if (bytesAt(head, 0, [0x49, 0x49, 0x2a, 0x00]) || bytesAt(head, 0, [0x4d, 0x4d, 0x00, 0x2a])) return "image/tiff"
  if (at(head, 0, "%PDF-")) return "application/pdf"
  if (at(head, 4, "ftyp")) {
    const brand = head.toString("latin1", 8, 12)
    if (/^(avif|avis)$/.test(brand)) return "image/avif"
    if (/^(heic|heix|mif1|msf1)$/.test(brand)) return "image/heic"
    if (brand === "qt  ") return "video/quicktime"
    if (brand.startsWith("M4A ")) return "audio/mp4"
    return "video/mp4"
  }
  if (bytesAt(head, 0, [0x1a, 0x45, 0xdf, 0xa3])) return head.includes("webm") ? "video/webm" : "video/x-matroska"
  if (at(head, 0, "OggS")) return "audio/ogg"
  if (at(head, 0, "fLaC")) return "audio/flac"
  if (at(head, 0, "ID3") || bytesAt(head, 0, [0xff, 0xfb]) || bytesAt(head, 0, [0xff, 0xf3])) return "audio/mpeg"
  if (bytesAt(head, 0, [0x50, 0x4b, 0x03, 0x04]) || bytesAt(head, 0, [0x50, 0x4b, 0x05, 0x06])) return "application/zip"
  if (bytesAt(head, 0, [0x1f, 0x8b])) return "application/gzip"
  if (at(head, 257, "ustar")) return "application/x-tar"
  if (bytesAt(head, 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return "application/x-7z-compressed"
  if (at(head, 0, "Rar!")) return "application/vnd.rar"
  if (at(head, 0, "BZh")) return "application/x-bzip2"
  if (bytesAt(head, 0, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) return "application/x-xz"
  if (bytesAt(head, 0, [0x28, 0xb5, 0x2f, 0xfd])) return "application/zstd"
  if (at(head, 0, "glTF")) return "model/gltf-binary"
  if (at(head, 0, "PXR-USDC")) return "model/vnd.usd"
  if (at(head, 0, "PAR1")) return "application/vnd.apache.parquet"
  if (at(head, 0, "ARROW1")) return "application/vnd.apache.arrow.file"
  if (at(head, 0, "SQLite format 3\0")) return "application/vnd.sqlite3"
  if (bytesAt(head, 0, [0x93]) && at(head, 1, "NUMPY")) return "application/x-npy"
  if (bytesAt(head, 0, [0x89]) && at(head, 1, "HDF")) return "application/x-hdf5"
  if (bytesAt(head, 0, [0x00, 0x61, 0x73, 0x6d])) return "application/wasm"
  if (bytesAt(head, 0, [0x7f, 0x45, 0x4c, 0x46])) return "application/x-elf"
  if (bytesAt(head, 0, [0xcf, 0xfa, 0xed, 0xfe]) || bytesAt(head, 0, [0xca, 0xfe, 0xba, 0xbe])) return "application/x-mach-binary"
  if (at(head, 0, "MZ")) return "application/vnd.microsoft.portable-executable"
  return undefined
}

/** Whether a file's start is text: UTF-8 with no NUL and few control characters. */
function isText(head: Buffer): boolean {
  if (!head.length) return true
  if (head.includes(0)) return false
  // A multi-byte character cut at the end of what was read isn't a fault.
  const text = new TextDecoder("utf-8", { fatal: false }).decode(head)
  const replaced = text.split("\uFFFD").length - 1
  // Control bytes other than tab, newlines, form feed and escape.
  let controls = 0
  for (const byte of head) if ((byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0b && byte !== 0x0c && byte !== 0x0d && byte !== 0x1b) || byte === 0x7f) controls++
  return replaced <= 1 && controls <= head.length / 100
}

const DOCUMENTS = /^(application\/(pdf|msword|rtf|epub\+zip|vnd\.openxmlformats-officedocument\.(wordprocessingml|presentationml)\..*|vnd\.oasis\.opendocument\.(text|presentation)|vnd\.ms-powerpoint|xhtml\+xml)|text\/(html|markdown|plain|rtf|x-tex))$/
const ARCHIVES = /^application\/(zip|gzip|x-tar|x-7z-compressed|vnd\.rar|x-bzip2|x-xz|zstd|java-archive|vnd\.android\.package-archive)$/
const DATA = /^(text\/(csv|tab-separated-values)|application\/(json|x-ndjson|xml|vnd\.apache\.(parquet|arrow\.file)|vnd\.sqlite3|x-npy|x-hdf5|vnd\.openxmlformats-officedocument\.spreadsheetml\..*|vnd\.oasis\.opendocument\.spreadsheet|vnd\.ms-excel|yaml|x-yaml|toml))$/
const CODE = /^(text\/(x-[\w+-]+|javascript|css)|application\/(javascript|x-sh|x-python|x-ipynb\+json|wasm|typescript))$/

/** The broad kind of a file of `mime`: what a reader shows it as. */
export function kindOfMime(mime: string, path = ""): ArtifactKind {
  if (mime === FOLDER_MIME) return "other"
  if (mime.startsWith("image/")) return "image"
  if (mime.startsWith("video/")) return "video"
  if (mime.startsWith("audio/")) return "audio"
  if (mime.startsWith("model/")) return "model"
  if (ARCHIVES.test(mime)) return "archive"
  if (DATA.test(mime)) return "data"
  if (CODE.test(mime)) return "code"
  if (DOCUMENTS.test(mime)) {
    // Plain text named as source is code.
    if (mime === "text/plain" && /\.(php|lua|scala|zig|m|cs)$/i.test(path)) return "code"
    return "document"
  }
  return "other"
}
