import { readdir, readFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { builtinModules } from "node:module"
import { join } from "node:path"
import ts from "typescript"
import { z } from "zod"

/**
 * Each package under packages/ installs on its own, where the app's dependencies aren't there to borrow: every package
 * a file of its src/ imports, type-only and bare imports included, is one of its dependencies or peers. That also makes
 * its manifest a true account of which @mako packages it reaches, which `ci-changes.mjs --check-ui-scope` and the
 * gate's path filters stand on. `original-fs` is Electron's Node's own module, which only the host's
 * base/physical-files.ts names (scripts/check-host-electron.mjs).
 */
const RUNTIME = new Set([...builtinModules, "original-fs"])
const packageOf = (specifier) => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/")

let checked = 0
let failed = false
for (const folder of (await readdir("packages")).sort()) {
  const root = join("packages", folder)
  if (!existsSync(join(root, "package.json")) || !existsSync(join(root, "src"))) continue
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"))
  const declared = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})])
  const files = (await readdir(join(root, "src"), { recursive: true }))
    .filter((name) => /\.(tsx?|mts|mjs|js)$/.test(name) && !name.endsWith(".d.ts"))
    .map((name) => join(root, "src", name))
  const undeclared = new Map()
  for (const file of files) {
    for (const { fileName } of ts.preProcessFile(await readFile(file, "utf8"), true, true).importedFiles) {
      if (fileName.startsWith(".") || fileName.startsWith("node:") || RUNTIME.has(fileName)) continue
      const name = packageOf(fileName)
      if (name !== manifest.name && !declared.has(name)) undeclared.set(name, [...(undeclared.get(name) ?? []), file])
    }
  }
  for (const [name, importers] of undeclared)
    console.error(`${importers[0]}${importers.length > 1 ? ` and ${importers.length - 1} more` : ""} import ${name}, which ${root}/package.json doesn't list. Add it to the package's dependencies at the version the app uses.`)
  failed ||= undeclared.size > 0
  checked += files.length
}
/**
 * The packaged app ships the packages above by copying their builds in (`build.files`), and electron-builder collects
 * node_modules from the app's own `dependencies` only: what a copied package depends on ships when the app lists it,
 * when another copied package is it, or when the copied package is itself one of the app's dependencies, which
 * electron-builder walks. Anything else is missing from the installed app and its import fails at runtime: @mako/sessions'
 * `@bufbuild/protobuf` shipped only as the Cursor SDK's own dependency until SDK 1.5 dropped it.
 */
const app = JSON.parse(await readFile("package.json", "utf8"))
/** A `build.files` entry that copies a folder in; the others are glob strings. */
const CopiedFolder = z.object({ from: z.string(), to: z.string() })
const shipped = new Map()
for (const entry of app.build.files) {
  const copied = CopiedFolder.safeParse(entry)
  if (copied.success && copied.data.from.startsWith("packages/"))
    shipped.set(JSON.parse(await readFile(join(copied.data.from, "package.json"), "utf8")).name, copied.data.from)
}
for (const [name, root] of shipped) {
  if (app.dependencies[name]) continue
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"))
  const optional = manifest.peerDependenciesMeta ?? {}
  const needed = [
    ...Object.entries(manifest.dependencies ?? {}),
    ...Object.entries(manifest.peerDependencies ?? {}).filter(([dependency]) => !optional[dependency]?.optional),
  ]
  for (const [dependency, version] of needed) {
    if (shipped.has(dependency)) continue
    if (!app.dependencies[dependency]) {
      console.error(`${root}/package.json depends on ${dependency}, which the app's package.json doesn't list: the packaged app copies ${name} in without it. Add it to the app's dependencies at ${version}.`)
      failed = true
    } else if (manifest.dependencies?.[dependency] === version && app.dependencies[dependency] !== version) {
      console.error(`${root}/package.json depends on ${dependency} ${version}, but the app's package.json ships ${app.dependencies[dependency]}.`)
      failed = true
    }
  }
}
if (failed) process.exit(1)
console.log(`package dependencies: every package the ${checked} files of packages/*/src import is declared by its own package, and every dependency of the ${shipped.size} packages the app copies in ships with it`)
