import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import ts from "typescript"

/**
 * A file every package writes for a reader to open goes through `@mako/lazy/atomic-file` (`writeFileAtomically`,
 * `writeFileAtomicallySync`, `stageFile`), whose temporary name is its own write's. Hand-rolled, two saves in one process
 * shared `<file>.<pid>.tmp`, and the second's truncation was what the first renamed into place: an empty record a reader
 * failed to parse (test-app-capacity, 2026-12-05). This refuses any name built to end in `.tmp` in `packages/*\/src`
 * and `electron/` outside the helper, but where `ALLOWED` says why the helper can't do that write.
 *
 *   node scripts/check-atomic-writes.mjs
 */
const ALLOWED = {
  "packages/lazy/src/atomic-file.ts": "the helper itself",
  "packages/sessions/src/attachment-storage.ts": "a copy of the person's file (copyFile, clone where it can), hashed before it's named",
  "packages/sessions/src/child-sidecars.ts": "a whole folder staged and renamed into place",
  "packages/sessions/src/transcript-builder.ts": "a whole folder staged and renamed into place",
  "packages/sessions/src/record-repack.ts": "a pack built by appends, and a pack moved aside to be removed",
  "packages/sessions/src/view-cache.ts": "a SQLite database built (or cloned and extended) in place, then renamed",
  "packages/sessions/src/reading-copies.ts": "a copy streamed in slices (writeCopy), then placed",
  "packages/host/src/base/published-files.ts": "its own publisher, whose leftover sweep reads the name it stages under",
  "packages/host/src/media/page-copy.ts": "a whole folder staged and renamed into place",
  "packages/host/src/tools/skill-sync.ts": "a whole folder copied, then swapped in with a backup",
  "packages/host/src/tools/authoring-files.ts": "the person's own file in their project, staged under a hidden name and checked again before the rename",
  "packages/host/src/tools/retired-mcp.ts": "a harness's config in the person's project, staged under a hidden name and read again before the rename",
  "packages/host/src/conversations/live-assets.ts": "a cloned copy, and bytes decoded into a file named by their digest once written",
  "packages/host/src/control/mac-driver-install.ts": "a symbolic link made beside the driver's launcher and renamed over it; the helper writes file contents",
}

const roots = ["packages", "electron"]
const source = /\.(?:ts|tsx|mts|mjs|js)$/

function files(folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name === "dist" ? [] : files(path)
    return source.test(entry.name) && !entry.name.endsWith(".d.ts") ? [path] : []
  })
}

/** Every literal in `file` that builds a name ending in `.tmp`: a whole name or a template's last part, not a bare `.tmp`. */
function temporaryNames(file) {
  const text = readFileSync(file, "utf8")
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const found = []
  const visit = (node) => {
    const ending =
      ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? (node.text !== ".tmp" ? node.text : "")
      : ts.isTemplateExpression(node) ? (node.templateSpans.at(-1)?.literal.text ?? node.head.text)
      : ""
    if (ending.endsWith(".tmp")) found.push(tree.getLineAndCharacterOfPosition(node.getStart()).line + 1)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return found
}

const scanned = roots.flatMap((root) => (root === "packages" ? readdirSync(root).map((name) => join(root, name, "src")) : [root]))
  .flatMap((folder) => { try { return files(folder) } catch { return [] } })
const refused = []
const used = new Set()
for (const path of scanned) {
  const file = relative(process.cwd(), path)
  const lines = temporaryNames(path)
  if (!lines.length) continue
  if (ALLOWED[file]) used.add(file)
  else refused.push(...lines.map((line) => `${file}:${line}`))
}
const stale = Object.keys(ALLOWED).filter((file) => !used.has(file))
if (refused.length || stale.length) {
  if (refused.length) console.error(`A temporary file built by hand, where @mako/lazy/atomic-file's writeFileAtomically (or its Sync, or stageFile) writes it under a name of its own:\n${refused.map((at) => `  ${at}`).join("\n")}`)
  if (stale.length) console.error(`check-atomic-writes.mjs allows files that no longer build a temporary name; take them out of ALLOWED:\n${stale.map((file) => `  ${file}`).join("\n")}`)
  process.exit(1)
}
console.log(`atomic writes: ${scanned.length} files build no temporary name by hand but the ${used.size} allowed for a write the helper can't make`)
