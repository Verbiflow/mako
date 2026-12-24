import { extname } from "node:path"

/**
 * What a page may load from beside it, by extension: the one list both the page's signed folder grant
 * (`verifyFilePreview`) and the copy Mako keeps of a shown page (`keepPage`) go by. A page is drawn from that copy on
 * every device, so a type the grant allows but the copy leaves behind is a file the page asks for and never gets.
 */
const PAGE_ASSETS: ReadonlySet<string> = new Set([
  ".css", ".js", ".mjs", ".map", ".json", ".wasm",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg", ".ico", ".bmp",
  ".woff", ".woff2", ".ttf", ".otf",
  ".mp4", ".webm", ".mov", ".m4v", ".mp3", ".wav", ".ogg", ".m4a",
  ".html", ".htm",
  // What a 3-D or data page fetches: models, their buffers and textures, shaders, tables.
  ".glb", ".gltf", ".bin", ".obj", ".mtl", ".stl", ".ply", ".fbx", ".usdz", ".drc", ".splat", ".ksplat",
  ".hdr", ".exr", ".ktx2", ".basis", ".wgsl", ".glsl", ".vert", ".frag",
  ".csv", ".tsv", ".geojson", ".ndjson",
])

/** How deep below its page an asset may sit. */
export const PAGE_ASSET_DEPTH = 8

/** Whether `path` names a type a page may load from beside it. */
export const pageAsset = (path: string): boolean => PAGE_ASSETS.has(extname(path).toLowerCase())
