import { createHash } from "node:crypto"
import { existsSync, readFileSync, realpathSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, relative, resolve } from "node:path"
import { bundledOutputs } from "../build-preload.mjs"
import { realModelsAllowed } from "./real-models.mjs"
import { machineCaptureBuildOptions } from "../build-machine-capture.mjs"

// The launcher exits with this code only when an isolated build needs replacing.
export const rebuild = 75

// A named profile alone still shares the person's catalog, logins and harness homes.
// Pass only what this launch needs, even when started from a running desk's shell.
export function previewEnvironment(folder, port, automation) {
  if (automation !== undefined && Number(automation) === Number(port)) throw new Error("Choose a distinct automation port")
  if (!/^desk-[a-zA-Z0-9]{6}$/.test(basename(folder))) throw new Error("Expected a new desk scratch folder")
  for (const value of [port, automation].filter(value => value !== undefined))
    if (!/^\d+$/.test(value) || Number(value) < 1024 || Number(value) > 65535) throw new Error("Expected a local port")
  const home = join(folder, "home")
  return {
    HOME: home, TMPDIR: tmpdir(), CFFIXED_USER_HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    MAKO_DISABLE_MACOS_LOGIN_SHELL: "1", MAKO_HARNESS_BUILDS: "none", MAKO_TELEMETRY: "off",
    MAKO_PROFILE: basename(folder), MAKO_DATA_ROOT: join(folder, "data"),
    PORT: port, ...(automation && { MAKO_AUTOMATION: automation }),
    // The desk it starts runs a host, which starts harnesses only on a stand-in (`docs/development.md`, "The sealed host").
    ...!realModelsAllowed() && { MAKO_SEALED: "1" },
  }
}

export function checkPreview(env, profile, dataRoot) {
  const folder = dirname(env.HOME)
  const expected = previewEnvironment(folder, env.PORT)
  if (profile !== expected.MAKO_PROFILE || dataRoot !== expected.MAKO_DATA_ROOT ||
      env.HOME !== expected.HOME || env.CFFIXED_USER_HOME !== env.HOME || env.MAKO_WEB_SOCKET)
    throw new Error("Refusing to attach outside this preview")
}

// A packaged host advertises its version and protocol methods. A development
// host also identifies every executable it loaded, including workspace builds.
export function verifyPreviewBuild(info, version, expected, missing) {
  if (info.version !== version || info.devBuild !== expected || missing.length)
    throw new Error("Preview host does not match this checkout. The host was left unchanged.")
}

export function hostInput(path) {
  return /^(?:electron\/|packages\/[^/]+\/(?:src\/|tsconfig\.json$|package\.json$)|native\/|src\/(?:live-video|agent-drive|agent-pointer|permission-card)\/|scripts\/build-[^/]+\.mjs$|(?:package(?:-lock)?|tsconfig\.electron)\.json$)/.test(path)
}

// A warm compiler can report success with a missing output. Invalidate only the
// project that lost a file. Check again before launching, including esbuild's pages.
export function inspectBuild(root, prepare = false) {
  const digest = createHash("sha256")
  const read = path => {
    const bytes = readFileSync(join(root, path))
    digest.update(path).update("\0").update(String(bytes.length)).update("\0").update(bytes)
    return bytes
  }
  read("package.json")
  read("package-lock.json")
  const projects = JSON.parse(read("tsconfig.json")).references
    .map(ref => ref.path).filter(path => path.startsWith("./packages/"))
  for (const project of ["tsconfig.electron.json", ...projects.map(path => join(path, "tsconfig.json"))]) {
    const { rootDir, outDir } = JSON.parse(read(project)).compilerOptions
    const base = resolve(root, dirname(project))
    if (base !== root && realpathSync(join(root, "node_modules/@mako", basename(base))) !== realpathSync(base))
      throw new Error(`Workspace link points outside this checkout: ${base}`)
    if (base !== root) read(relative(root, join(base, "package.json")))
    const source = join(base, rootDir)
    const files = readdirSync(source, { recursive: true }).filter(path => path.endsWith(".ts")).sort()
    let missing
    for (const file of files) {
      read(relative(root, join(source, file)))
      if (file.endsWith(".d.ts")) continue
      const output = join(base, outDir, file.replace(/\.ts$/, ".js"))
      if (!existsSync(output)) missing = output
      const declaration = output.replace(/\.js$/, ".d.ts")
      if (base !== root && !existsSync(declaration)) missing = declaration
    }
    if (missing) {
      if (!prepare) throw new Error(`Missing compiler output: ${missing}`)
      rmSync(join(root, project.replace(/\.json$/, ".tsbuildinfo")), { force: true })
    }
  }
  if (!prepare) {
    const capture = relative(resolve(import.meta.dirname, "../.."), machineCaptureBuildOptions.outfile)
    for (const path of [...bundledOutputs(root), join(root, capture)])
      if (!existsSync(path)) throw new Error(`Missing bundle: ${path}`)
  }
  return digest.digest("hex")
}
