import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs, promisify } from "node:util"

/**
 * Mako's host for Linux as main builds it, published as the rolling `host-linux` prerelease of this repository: one
 * tag, its assets replaced on each push to main that changes the host (.github/workflows/host-linux-release.yml).
 * A prerelease, never `latest`, so neither the Mac app's updater nor install-macos.sh reads it. A machine joined by
 * hand and the device container follow it (packages/host/src/application/linux-host-updates.ts); the manifest's
 * schema is packages/host/src/contracts/host-linux-release.ts.
 *
 *   node scripts/linux-host/release.mjs pack --arch <x64|arm64> --build <install root> --out <dir>
 *       the device image's install (the Dockerfile's `release` stage, written out) as a gzipped tar, and what the
 *       manifest says of it: its sha256, the build's stamp, the Node it runs on and the harness builds it pins
 *   node scripts/linux-host/release.mjs manifest --out <dir>
 *       every architecture's part in <dir> as one manifest.json, and install.sh with the release's sums in it
 *   GH_TOKEN=… node scripts/linux-host/release.mjs publish --out <dir>
 *       the assets, then the manifest, then the old assets gone and the tag moved to this commit
 */
const run = promisify(execFile)
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const TAG = "host-linux"
const [mode, ...rest] = process.argv.slice(2)
const { values } = parseArgs({ args: rest, options: { arch: { type: "string" }, build: { type: "string" }, out: { type: "string" } } })
assert.ok(values.out, "Pass --out <dir>")
const out = resolve(values.out)

async function sha256(file) {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest("hex")
}

if (mode === "pack") {
  const { arch } = values
  assert.ok(arch === "x64" || arch === "arm64", "Pass --arch x64 or arm64")
  assert.ok(values.build, "Pass --build <install root>")
  const build = resolve(values.build)
  const stamp = JSON.parse(await readFile(join(build, "package.json"), "utf8")).makoBuild
  assert.match(stamp?.id ?? "", /^[a-f0-9]{16}$/, "the build carries its stamp (prepare.mjs)")
  assert.match(stamp.revision ?? "", /^[a-f0-9]{40}$/)
  assert.equal(stamp.dirty, false, "a release is built from a clean checkout")
  const node = (await readFile(join(build, ".mako-node"), "utf8")).trim()
  await stat(join(build, "packages/host/dist/mako-host.js"))
  // The Node and harness builds this commit names, from the checkout's own built host.
  const { MACHINE_NODE } = await import("@mako/host/usage/machine-setup")
  const { HARNESS_BUILDS } = await import("@mako/host/harnesses/harness-builds")
  assert.equal(node, MACHINE_NODE.version, "the image's Node is the one machine setup sends")
  await mkdir(out, { recursive: true })
  const name = `mako-host-linux-${arch}-${stamp.id}.tar.gz`
  await run("tar", ["-czf", join(out, name), "--owner=0", "--group=0", "-C", build, "."], { maxBuffer: 16 * 1024 * 1024 })
  const file = join(out, name)
  const part = {
    arch,
    asset: { url: name, sha256: await sha256(file), size: (await stat(file)).size },
    stamp,
    node: {
      version: MACHINE_NODE.version,
      x64: { url: MACHINE_NODE.x64.url, sha256: MACHINE_NODE.x64.sha256 },
      arm64: { url: MACHINE_NODE.arm64.url, sha256: MACHINE_NODE.arm64.sha256 },
      "arm64-pointer-compression": { url: MACHINE_NODE.arm64PointerCompressed.url, sha256: MACHINE_NODE.arm64PointerCompressed.sha256, glibc: MACHINE_NODE.arm64PointerCompressed.glibc.join(".") },
    },
    harnessBuilds: HARNESS_BUILDS,
  }
  await writeFile(join(out, `part-${arch}.json`), `${JSON.stringify(part, null, 2)}\n`)
  console.log(JSON.stringify({ arch, ...part.asset, id: stamp.id }))
} else if (mode === "manifest") {
  const parts = await Promise.all((await readdir(out)).filter((name) => /^part-.*\.json$/.test(name)).sort().map(async (name) => JSON.parse(await readFile(join(out, name), "utf8"))))
  assert.ok(parts.length > 0, `${out} has no parts`)
  const [first] = parts
  for (const part of parts) {
    assert.deepEqual(part.stamp, first.stamp, "every architecture's build is the same build")
    assert.deepEqual(part.node, first.node)
    assert.deepEqual(part.harnessBuilds, first.harnessBuilds)
  }
  const { stamp } = first
  const manifest = {
    format: 1,
    id: stamp.id,
    revision: stamp.revision,
    version: stamp.revision.slice(0, 7),
    builtAt: stamp.builtAt,
    assets: Object.fromEntries(parts.map((part) => [part.arch, part.asset])),
    node: first.node,
    harnessBuilds: first.harnessBuilds,
  }
  await writeFile(join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
  // The installer carries this release's sums, so it checks what it downloads with nothing to parse.
  const base = `https://github.com/${process.env.GITHUB_REPOSITORY ?? "Verbiflow/mako"}/releases/download/${TAG}/`
  const fill = {
    VERSION: manifest.version,
    BASE: base,
    X64_ASSET: manifest.assets.x64?.url ?? "",
    X64_SHA256: manifest.assets.x64?.sha256 ?? "",
    ARM64_ASSET: manifest.assets.arm64?.url ?? "",
    ARM64_SHA256: manifest.assets.arm64?.sha256 ?? "",
    NODE_VERSION: manifest.node.version,
    NODE_X64_URL: manifest.node.x64.url,
    NODE_X64_SHA256: manifest.node.x64.sha256,
    NODE_ARM64_URL: manifest.node.arm64.url,
    NODE_ARM64_SHA256: manifest.node.arm64.sha256,
    NODE_ARM64PC_URL: manifest.node["arm64-pointer-compression"].url,
    NODE_ARM64PC_SHA256: manifest.node["arm64-pointer-compression"].sha256,
    NODE_ARM64PC_GLIBC: manifest.node["arm64-pointer-compression"].glibc,
  }
  let installer = await readFile(join(root, "runtime/host/install-linux.sh"), "utf8")
  for (const [key, value] of Object.entries(fill)) installer = installer.replaceAll(`@${key}@`, value)
  assert.doesNotMatch(installer, /@[A-Z0-9_]+@/, "every value of the installer is filled")
  await writeFile(join(out, "install.sh"), installer, { mode: 0o755 })
  console.log(JSON.stringify({ id: manifest.id, version: manifest.version, builtAt: manifest.builtAt, assets: Object.keys(manifest.assets) }))
} else if (mode === "publish") {
  const repository = process.env.GITHUB_REPOSITORY ?? "Verbiflow/mako"
  const gh = (...args) => run("gh", [...args, "--repo", repository], { maxBuffer: 64 * 1024 * 1024 })
  const manifest = JSON.parse(await readFile(join(out, "manifest.json"), "utf8"))
  const assets = Object.values(manifest.assets).map((asset) => asset.url)
  const notes = `Mako's host for Linux, built from ${manifest.revision} on ${manifest.builtAt}. A machine joined by hand and the device container update themselves from it, once no turn runs (docs/linux-device.md). Not a Mako app release.\n\nInstall on a machine of your own: \`curl -fsSL https://github.com/${repository}/releases/download/${TAG}/install.sh | sh\``
  const published = await gh("release", "view", TAG, "--json", "assets", "--jq", ".assets[].name").then(({ stdout }) => stdout.split("\n").filter(Boolean), () => undefined)
  if (published === undefined) {
    await gh("release", "create", TAG, ...assets.map((name) => join(out, name)), join(out, "manifest.json"), join(out, "install.sh"), "--prerelease", "--latest=false", "--title", "Mako host for Linux (rolling)", "--notes", notes, "--target", process.env.GITHUB_SHA ?? manifest.revision)
    console.log(`${TAG}: published ${manifest.version}`)
  } else {
    // A run that finished after a newer one's doesn't put an older build back.
    const response = await fetch(`https://github.com/${repository}/releases/download/${TAG}/manifest.json`).catch(() => undefined)
    const current = response?.ok ? await response.json().catch(() => undefined) : undefined
    if (current?.builtAt && Date.parse(current.builtAt) > Date.parse(manifest.builtAt)) {
      console.log(`${TAG}: ${current.version}, built ${current.builtAt}, is newer than ${manifest.version}; left as it is`)
      process.exit(0)
    }
    // The builds first, then the manifest that names them: a machine reading it between finds what it names.
    const missing = assets.filter((name) => !published.includes(name))
    if (missing.length) await gh("release", "upload", TAG, ...missing.map((name) => join(out, name)))
    await gh("release", "upload", TAG, join(out, "manifest.json"), join(out, "install.sh"), "--clobber")
    for (const name of published.filter((each) => !assets.includes(each) && each !== "manifest.json" && each !== "install.sh")) await gh("release", "delete-asset", TAG, name, "--yes")
    await run("gh", ["api", "-X", "PATCH", `repos/${repository}/git/refs/tags/${TAG}`, "-f", `sha=${process.env.GITHUB_SHA ?? manifest.revision}`, "-F", "force=true"])
    await gh("release", "edit", TAG, "--prerelease", "--latest=false", "--notes", notes)
    console.log(`${TAG}: ${manifest.version} replaced the release's build${missing.length ? "" : " (its builds were already there)"}`)
  }
} else {
  console.error("Usage: release.mjs pack|manifest|publish --out <dir> (see the comment at its top)")
  process.exit(64)
}
