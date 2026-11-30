import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { installGitHubCli } from "@mako/host/git/github-cli-install"

/**
 * Installing the GitHub CLI for the person: Homebrew where it's there, else GitHub's release, checked against its
 * checksums and put in `~/.local/bin`; a download that doesn't match, or a gh already there, installs nothing. A
 * stand-in for GitHub's answers and a scratch home; no network.
 */
const root = await mkdtemp(join(tmpdir(), "mako-gh-install-"))
try {
  const ran: string[] = []
  const brewed = await installGitHubCli({ home: join(root, "brew-home"), brew: async () => "/opt/homebrew/bin/brew", run: async (file, args) => void ran.push([file, ...args].join(" ")), fetch: async () => assert.fail("no download with Homebrew") })
  assert.deepEqual(brewed, { via: "homebrew" })
  assert.deepEqual(ran, ["/opt/homebrew/bin/brew install gh"])
  console.log("ok  with Homebrew, gh is installed as the person would install it")

  // A release as GitHub publishes it: a tarball with gh_<v>_linux_amd64/bin/gh, and its checksum.
  const version = "2.90.0"
  const folder = `gh_${version}_linux_amd64`
  const build = join(root, "build")
  await mkdir(join(build, folder, "bin"), { recursive: true })
  await writeFile(join(build, folder, "bin", "gh"), "#!/bin/sh\necho gh version 2.90.0\n")
  execFileSync("tar", ["-czf", join(root, `${folder}.tar.gz`), "-C", build, folder])
  const archive = await readFile(join(root, `${folder}.tar.gz`))
  const sum = createHash("sha256").update(archive).digest("hex")
  const github = (checksum: string) => async (url: string) => {
    if (url.endsWith("/releases/latest")) return Response.json({ tag_name: `v${version}` })
    if (url.endsWith(`${folder}.tar.gz`)) return new Response(archive)
    if (url.endsWith("_checksums.txt")) return new Response(`${checksum}  ${folder}.tar.gz\nabc  gh_${version}_macOS_universal.zip\n`)
    return new Response("not found", { status: 404 })
  }
  const run = async (file: string, args: string[]) => void execFileSync(file, args)
  const home = join(root, "home")
  const installed = await installGitHubCli({ home, platform: "linux", arch: "x64", brew: async () => null, run, fetch: github(sum) })
  assert.deepEqual(installed, { via: "release", version, path: join(home, ".local", "bin", "gh") })
  assert.equal(((await stat(installed.via === "release" ? installed.path : "")).mode & 0o111) !== 0, true, "it runs")
  console.log("ok  without Homebrew, GitHub's release is checked against its checksum and put in ~/.local/bin")

  await assert.rejects(installGitHubCli({ home, platform: "linux", arch: "x64", brew: async () => null, run, fetch: github(sum) }), /there already/)
  const other = join(root, "other")
  await assert.rejects(installGitHubCli({ home: other, platform: "linux", arch: "x64", brew: async () => null, run, fetch: github("0".repeat(64)) }), /doesn't match its published checksum/)
  assert.equal(await stat(join(other, ".local", "bin", "gh")).catch(() => null), null, "nothing installed")
  await assert.rejects(installGitHubCli({ home: other, platform: "win32", arch: "x64", brew: async () => null, run, fetch: github(sum) }), /cli\.github\.com/)
  console.log("ok  a gh already there is left alone, a download that doesn't match installs nothing, and an unknown system says where to get it")
} finally {
  await rm(root, { recursive: true, force: true })
}
