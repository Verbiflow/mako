import { buildMacPublication } from "./build-mac-publication.mjs"
import { ownedScratch } from "./lib/owned-scratch.mjs"
import assert from "node:assert/strict"
import { z } from "zod"
import { execFileSync, spawnSync } from "node:child_process"
import { constants, createReadStream, existsSync } from "node:fs"
import { createHash } from "node:crypto"
import {
  cp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { build, Platform, Arch } from "electron-builder"
import { extractFile, listPackage } from "@electron/asar"
import { auditPackage } from "./audit-package.mjs"
import { assertPackagedImports } from "./test-packaged-imports.mjs"
import { assertCursorSdkPatched } from "./patch-cursor-sdk.mjs"
import { localMacConfig, resolveLocalIdentity, verifyLocalSignature } from "./mac-local-signing.mjs"
import { releaseSigning } from "./release-signing.mjs"
import { macReleaseConfig } from "./mac-release-signing.mjs"
import { pruneReleaseBuilds } from "./lib/prune-release.mjs"

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const PRODUCTION_CLOUD = "https://api.runmako.co"
const args = process.argv.slice(2)
assert.ok(
  args.every((arg) => arg === "--dir" || arg === "--local" || arg === "--defer-runtime-checks" || arg === "--require-device-key" || arg.startsWith("--output=")),
  "Use --dir, --local, --output=<directory>, --defer-runtime-checks, and/or --require-device-key"
)
assert.ok(!args.includes("--local") || args.includes("--dir"), "Local signing produces an app directory, not public release archives")
assert.ok(!args.includes("--local") || !process.env.MAKO_REQUIRE_SIGNING, "Local builds cannot satisfy required release signing")
const signing = args.includes("--local") ? null : releaseSigning("mac", process.env)
const localIdentity = args.includes("--local")
  ? await resolveLocalIdentity(process.env.MAKO_LOCAL_SIGNING_IDENTITY)
  : null
const output = resolve(
  args.find((arg) => arg.startsWith("--output="))?.slice(9) ??
    join(project, "release", localIdentity ? "local" : ".")
)
const requireDeviceKey = args.includes("--require-device-key")
const stageOwner = ownedScratch("mako-package-inputs-")
const stage = stageOwner.path
// The helpers that ship beside the executable in Contents/MacOS, each built to build/<name>: staged, copied and signed
// from this one list. The device key helper joins it once it's built (below).
const helpers = ["mako-notification-status", "mako-sleep-watch", "mako-file-events", "mako-publish", "mako-video"]
/** `DEVICE_KEY_HELPER` in packages/host/src/control/device-key.ts: where the host looks for it. */
const DEVICE_KEY_HELPER = "mako-device-key"
/** `NATIVE_SCREENS_ADDON` in packages/host/src/base/screen-native.ts: where the host looks for it. */
const NATIVE_SCREENS_ADDON = "mako-screen.node"

/**
 * How the packaged device key helper answers `available`, as the host will run it: signed, from Contents/MacOS. A Mac
 * without a Secure Enclave (a CI runner) answers that it has none, which is the helper working too.
 */
function deviceKeyAnswer(helper) {
  const run = spawnSync(helper, ["available"], { encoding: "utf8", timeout: 15_000 })
  let answer = null
  try { answer = JSON.parse(run.stdout) } catch { /* reported below */ }
  if (run.status === 0 && answer?.available === "true") return "secure enclave"
  if (run.status === 2 && answer?.error === "no Secure Enclave") return "no secure enclave on this Mac"
  throw new Error(`The packaged ${DEVICE_KEY_HELPER} didn't answer: status ${run.status}, signal ${run.signal}, ${run.error?.message ?? ""} ${run.stdout}${run.stderr}`)
}
const inputs = [
  "dist",
  "dist-electron",
  "dist-browser-extension",
  "package.json",
  "LICENSE",
  "NOTICE",
  "packages/sessions/package.json",
  "packages/sessions/dist",
  "packages/lazy/package.json",
  "packages/lazy/dist",
  "packages/git/package.json",
  "packages/git/dist",
  "packages/protocol/package.json",
  "packages/protocol/dist",
  "packages/control/package.json",
  "packages/control/dist",
  "packages/control/LICENSE",
  "packages/control-runtime/package.json",
  "packages/control-runtime/dist",
  "packages/control-runtime/README.md",
  "packages/control-runtime/LICENSE",
  "packages/host/package.json",
  "packages/host/dist",
  "mako-icons/_masters/desktop-light.png",
  "mako-icons/_masters/desktop-dark.png",
  "build/Mako.icns",
  "build/entitlements.mac.plist",
]
async function digest(path) {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest("hex")
}
async function manifest(root) {
  const files = []
  async function visit(path) {
    const entries = await readdir(join(root, path), {
      withFileTypes: true,
    }).catch((error) => {
      if (error.code === "ENOTDIR") return null
      throw error
    })
    if (!entries) {
      files.push(path)
      return
    }
    for (const entry of entries) await visit(join(path, entry.name))
  }
  for (const path of inputs) await visit(path)
  const paths = files.sort()
  const result = Array.from({ length: paths.length })
  let next = 0
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      while (next < paths.length) {
        const index = next++
        result[index] = { path: paths[index], sha256: await digest(join(root, paths[index])) }
      }
    })
  )
  return result
}
let failed = false, primary, cleanupFailed = false, cleanupError
try {
  buildMacPublication({ required: true })
  // The notification authorization helper ships beside the executable; see
  // electron/notification-authorization.ts for why it must live there.
  execFileSync(process.execPath, [join(project, "scripts/build-notification-status.mjs"), "--require", "--if-fresh"], { cwd: project, stdio: "inherit" })
  // The sleep watch, which holds the Mac's sleep while agents at work are handed to the cloud, ships beside it.
  execFileSync(process.execPath, [join(project, "scripts/build-sleep-watch.mjs"), "--require", "--if-fresh"], { cwd: project, stdio: "inherit" })
  // The file events helper, which the watcher child hears a Mac's folders through, ships beside it.
  execFileSync(process.execPath, [join(project, "scripts/build-file-events.mjs"), "--require", "--if-fresh"], { cwd: project, stdio: "inherit" })
  // The device key helper, which holds this Mac's device signing key in the Secure Enclave, ships beside them when it
  // builds. A Mac that can't build it still packages a working app, whose host keeps a software device key instead
  // (packages/host/src/control/device-key.ts); CI and releases pass --require-device-key so theirs always has it.
  execFileSync(process.execPath, [join(project, "scripts/build-device-key.mjs"), "--if-fresh", ...(requireDeviceKey ? ["--require"] : [])], { cwd: project, stdio: "inherit" })
  if (existsSync(join(project, "build", DEVICE_KEY_HELPER))) helpers.push(DEVICE_KEY_HELPER)
  else console.warn(`[package] ${DEVICE_KEY_HELPER} isn't built; this app's host keeps a software device key`)
  // The video helper, which records and streams video with ScreenCaptureKit and VideoToolbox, ships beside them.
  execFileSync(process.execPath, [join(project, "scripts/build-video-helper.mjs"), "--require", "--if-fresh"], { cwd: project, stdio: "inherit" })
  // mako-screen's addon, which shows this Mac's screen to another device over UDP, ships beside them where Cargo can
  // build it; without it the host shows screens through the video helper (docs/screen-native.md).
  execFileSync(process.execPath, [join(project, "scripts/build-screen-native.mjs"), "--addon", "--if-fresh"], { cwd: project, stdio: "inherit" })
  if (existsSync(join(project, "build", NATIVE_SCREENS_ADDON))) helpers.push(NATIVE_SCREENS_ADDON)
  else console.warn(`[package] ${NATIVE_SCREENS_ADDON} isn't built; this app shows screens through the video helper`)
  inputs.push(...helpers.map((name) => `build/${name}`))
  const before = await manifest(project)
  const copied = await Promise.allSettled(inputs.map(async (path) => {
    await mkdir(dirname(join(stage, path)), { recursive: true })
    await cp(join(project, path), join(stage, path), {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
    })
  }))
  const failedCopies = copied.flatMap(result => result.status === "rejected" ? [result.reason] : [])
  if (failedCopies.length) throw new AggregateError(failedCopies, "Packaging input copies failed after all copy tasks settled.")
  assert.deepEqual(
    await manifest(stage),
    before,
    "Build output changed while being copied; finish compilation and retry packaging"
  )
  assert.deepEqual(
    await manifest(project),
    before,
    "Build output changed while being copied; finish compilation and retry packaging"
  )
  const pkg = JSON.parse(await readFile(join(stage, "package.json"), "utf8"))
  const revision = process.env.MAKO_BUILD_REVISION ?? execFileSync("git", ["rev-parse", "HEAD"], { cwd: project, encoding: "utf8" }).trim()
  assert.match(revision, /^[a-f0-9]{40}$/)
  // The uncommitted files the build takes, as the updater named them before building, so the installed app names
  // the same ones; packaged directly, the checkout's own, read now. The project's packages were just compiled.
  const { buildUncommitted, readUncommitted } = await import("@mako/host/application/local-update-source")
  const { Git } = await import("@mako/git")
  const git = new Git()
  const taken = await buildUncommitted(process.env, () => readUncommitted(git, project)).finally(() => git.close())
  // How the updater made it, when one did: from the upstream in its own clean copy or the checkout as it is, and
  // whether it built by itself (`local-auto-updates.ts`). Packaged by hand, neither is said.
  const from = ["upstream", "checkout"].includes(process.env.MAKO_BUILD_FROM ?? "") ? process.env.MAKO_BUILD_FROM : undefined
  const automatic = process.env.MAKO_BUILD_AUTOMATIC === "1"
  const makoBuild = { id: createHash("sha256").update(JSON.stringify(before)).digest("hex").slice(0, 16), builtAt: new Date().toISOString(), revision, ...taken, ...(from && { from }), ...(automatic && { automatic }) }
  // The Mako cloud a release signs in to and reports to; a build packaged without one offers neither. A local build
  // signs in to production's unless MAKO_CLOUD_URL names another.
  const cloudUrl = process.env.MAKO_CLOUD_URL || (localIdentity ? PRODUCTION_CLOUD : undefined)
  const makoCloud = cloudUrl ? new URL(cloudUrl).origin : undefined
  if (makoCloud) assert.match(makoCloud, /^https:\/\//, "MAKO_CLOUD_URL must be an https origin to bake into a package")
  else if (!args.includes("--dir")) console.warn("::warning::MAKO_CLOUD_URL is unset: this release can't sign in to the Mako cloud or send telemetry")
  // A locally signed Mac's computer-use driver ships alongside its app: the pinned version is put in place on this
  // Mac now (built and signed only when it isn't there yet), and the app selects it on its first launch
  // (`settleShippedDriver`). A Mac that can't build it still gets the update, with the driver it has.
  let makoControlDriver
  if (localIdentity) {
    const { prepareShippedDriver } = await import("./lib/mac-control-driver.mjs")
    // Settings' builder prepares it in a step of its own with a longer limit (`MAKO_CONTROL_DRIVER_PREPARED`), so
    // packaging only takes what that step put in place.
    const allowBuild = process.env.MAKO_CONTROL_DRIVER_PREPARED !== "1"
    makoControlDriver = await prepareShippedDriver({ project, identity: localIdentity, allowBuild }).catch((error) => {
      console.warn(`[package] The computer-use driver wasn't prepared, so this build keeps the selected one: ${error instanceof Error ? error.message : error}`)
      return undefined
    })
  }
  const configuration = { ...pkg.build, extraMetadata: { ...pkg.build.extraMetadata, makoBuild, ...(makoCloud && { makoCloud }), ...(makoControlDriver && { makoControlDriver }) } }
  let buildConfig = configuration
  if (localIdentity) buildConfig = localMacConfig(configuration, localIdentity)
  else if (signing.kind === "developer-id") buildConfig = macReleaseConfig(configuration, signing.team)
  else {
    assert.equal(buildConfig.extraMetadata.makoDistribution, "unsigned")
    // Actions supplies missing secrets as empty strings. The builder treats an empty link as a file.
    delete process.env.CSC_LINK
    process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false"
  }
  const workspaceFiles = buildConfig.files.flatMap((entry) => {
    const parsed = z.object({ from: z.string(), to: z.string(), filter: z.array(z.string()).optional() }).passthrough().safeParse(entry)
    return parsed.success && parsed.data.from.startsWith("packages/") ? [parsed.data] : []
  })
  const packagedMetadata = { ...pkg, ...buildConfig.extraMetadata }
  await writeFile(join(stage, "package.json"), JSON.stringify(packagedMetadata))
  const config = join(stage, "electron-builder.json")
  await writeFile(
    config,
    JSON.stringify({
      ...buildConfig,
      // Every native module we ship is a prebuilt platform package, so the
      // @electron/rebuild pass only walks the dependency graph for nothing.
      npmRebuild: false,
      nodeGypRebuild: false,
      buildDependenciesFromSource: false,
      directories: {
        ...buildConfig.directories,
        output,
        buildResources: join(stage, "build"),
      },
      files: [
        // A positive root pattern prevents electron-builder from adding **/*
        // when the root matcher otherwise contains only exclusions.
        "package.json",
        // Dependency collection ignores filters on external staging FileSets.
        // Root exclusions are required to keep dependency source maps out too.
        "!**/*.map",
        "!**/__pycache__/**",
        "!**/*.pyc",
        "!**/*.pyo",
        // Nothing at runtime reads a package's TypeScript (Node refuses to strip types under
        // node_modules) or its readme and changelog; effect alone shipped 22 MB of sources.
        "!**/node_modules/**/*.{ts,mts,cts,tsx}",
        "!**/node_modules/**/{README,Readme,readme,CHANGELOG,changelog,CHANGES,HISTORY}{,.md,.markdown,.txt}",
        // These packages come from the frozen FileSets below. Collecting them
        // again through workspace dependencies duplicates ASAR destinations
        // and can leave headers pointing into another file's bytes.
        ...workspaceFiles.map((entry) => `!${entry.to}{,/**/*}`),
        {
          from: stage,
          to: ".",
          filter: [
            "dist/**",
            "dist-electron/**",
            "dist-browser-extension/**",
            "mako-icons/_masters/*.png",
            "package.json",
            "!**/*.map",
          ],
        },
        // Use the release manifest's package filters on the frozen inputs too.
        // A second package list omitted control-runtime after its extraction.
        ...workspaceFiles
          .map((entry) => ({
            ...entry,
            from: join(stage, entry.from),
            filter: [...(entry.filter ?? []), "!**/*.map", "!**/*.d.ts"],
          })),
      ],
      extraResources: (buildConfig.extraResources ?? []).map((entry) => {
        const path = z.string().safeParse(entry)
        // Freeze these notices too. A relative LICENSE resource also
        // excludes LICENSE from every workspace FileSet in the builder.
        return path.success && ["LICENSE", "NOTICE"].includes(path.data)
          ? { from: join(stage, path.data), to: path.data }
          : entry
      }),
      extraFiles: [...(buildConfig.extraFiles ?? []), ...helpers.map((name) => ({ from: join(stage, "build", name), to: `MacOS/${name}` }))],
      mac: {
        ...buildConfig.mac,
        binaries: [
          ...(buildConfig.mac?.binaries ?? []),
          ...helpers.map((name) => `Contents/MacOS/${name}`),
        ],
        icon: join(stage, "build/Mako.icns"),
        entitlements: join(stage, "build/entitlements.mac.plist"),
        entitlementsInherit: join(stage, "build/entitlements.mac.plist"),
      },
    })
  )
  const key = join(stage, "AuthKey.p8")
  if (signing?.kind === "developer-id") {
    await writeFile(key, process.env.APPLE_API_KEY_P8, { mode: 0o600, flag: "wx" })
    delete process.env.APPLE_API_KEY_P8
    process.env.APPLE_API_KEY = key
  }
  try {
    await build({
      projectDir: project,
      targets: Platform.MAC.createTarget(
        args.includes("--dir") ? ["dir"] : ["dmg", "zip"],
        Arch.arm64
      ),
      publish: "never",
      config,
    })
  } finally {
    if (signing?.kind === "developer-id") {
      await rm(key)
      for (const name of ["CSC_LINK", "CSC_KEY_PASSWORD", "APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"]) delete process.env[name]
    }
  }
  const app = join(output, "mac-arm64", `${pkg.build.productName}.app`)
  const archive = join(app, "Contents/Resources/app.asar")
  const metadata = JSON.parse(extractFile(archive, "package.json").toString("utf8"))
  // The SDK's chunks inside the archive: each patch is found by content, in whichever chunk this release puts it.
  const sdkInArchive = listPackage(archive, { isPack: false }).map((entry) => entry.replaceAll("\\", "/"))
  assertCursorSdkPatched(
    (target) => extractFile(archive, `node_modules/@cursor/sdk/${target}`).toString("utf8"),
    (build) => sdkInArchive.filter((entry) => dirname(entry) === `/node_modules/@cursor/sdk/dist/${build}` && entry.endsWith(".js")).map((entry) => basename(entry)),
  )
  for (const [key, value] of Object.entries(buildConfig.extraMetadata ?? {}))
    assert.deepEqual(metadata[key], value, `Packaged metadata differs from the frozen configuration: ${key}`)
  const verified = []
  for (const file of before) {
    if (["LICENSE", "NOTICE"].includes(file.path)) {
      const target = join(app, "Contents/Resources", file.path)
      assert.equal(await digest(target), file.sha256, `Packaged notice differs: ${file.path}`)
      verified.push({ path: target, sha256: file.sha256 })
      continue
    }
    if (
      file.path === "package.json" ||
      file.path.startsWith("build/") ||
      file.path.endsWith(".map") ||
      (file.path.startsWith("packages/") && file.path.endsWith(".d.ts")) ||
      (/^packages\/(?:control|control-runtime|host)\//.test(file.path) && file.path.endsWith("README.md"))
    )
      continue
    const target = file.path.replace(
      /^packages\/(sessions|lazy|git|protocol|control|control-runtime|host)\//,
      "node_modules/@mako/$1/"
    )
    assert.equal(
      createHash("sha256").update(extractFile(archive, target)).digest("hex"),
      file.sha256,
      `Packaged bytes differ from the frozen build: ${target}`
    )
    verified.push({ path: target, sha256: file.sha256 })
  }
  await auditPackage(app, "darwin-arm64", join(output, "package-size.json"))
  const imports = assertPackagedImports(app)
  const signature = localIdentity ? await verifyLocalSignature(app, localIdentity) : null
  for (const name of helpers) assert.ok(existsSync(join(app, "Contents/MacOS", name)), `${name} is missing from the app's Contents/MacOS`)
  const deviceKey = helpers.includes(DEVICE_KEY_HELPER) ? deviceKeyAnswer(join(app, "Contents/MacOS", DEVICE_KEY_HELPER)) : "not built: a software device key"
  console.log(`[package] ${DEVICE_KEY_HELPER}: ${deviceKey}`)
  const deferredRuntimeChecks = args.includes("--defer-runtime-checks")
  if (!deferredRuntimeChecks) {
    execFileSync(process.execPath, [join(project, "scripts/test-packaged-control-cli.mjs"), app], { cwd: project, stdio: "inherit", timeout: 45_000 })
    execFileSync(process.execPath, [join(project, "scripts/test-packaged-startup.mjs"), app], { cwd: project, stdio: "inherit", timeout: 180_000 })
    execFileSync(process.execPath, [join(project, "scripts/test-packaged-startup.mjs"), app, "--launch-services"], { cwd: project, stdio: "inherit", timeout: 180_000 })
  }
  await writeFile(
    join(output, "package-inputs.json"),
    JSON.stringify({ app, imports, signature, helpers, deviceKey, runtimeChecks: deferredRuntimeChecks ? "pending external acceptance" : "passed", files: verified }, null, 2)
  )
  console.log(
    `Packaged ${verified.length} verified build files with ${imports} resolved host imports`
  )
  if (deferredRuntimeChecks) console.log("Runtime checks deferred: this package is not ready for installation until separate startup and integration acceptance passes")
} catch (error) { failed = true; primary = error } finally {
  try { await stageOwner.dispose() } catch (cleanup) { cleanupFailed = true; cleanupError = cleanup }
  // Every package used to stay in release/ for good; 72 of them filled 42 GB.
  const { unregisterOutsideHost } = await import("@mako/host/application/local-update-installer")
  await pruneReleaseBuilds({ project, output, unregister: unregisterOutsideHost }).catch((error) =>
    console.warn(`Could not remove older packaged builds from release/: ${error instanceof Error ? error.message : error}`)
  )
}

if (failed && cleanupFailed) throw new AggregateError([primary, cleanupError], "Packaging and scratch cleanup failed.")
if (failed) throw primary
if (cleanupFailed) throw cleanupError
