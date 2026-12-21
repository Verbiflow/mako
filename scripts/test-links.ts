import assert from "node:assert/strict"
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { linkDirectory, linkEntry, pointsTo } from "@mako/host/base/links"
import { shareEntries } from "@mako/host/harnesses/accounts-common"
import { prepareDevinMcp } from "@mako/host/harnesses/devin/session-mcp"

/**
 * The links Mako makes work on an ordinary Windows account, where a symbolic link is refused with `EPERM`
 * (`base/links.ts`), and as symbolic links elsewhere. Run it on Windows without administrator rights or Developer Mode.
 *
 *   npx tsx scripts/test-links.ts
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-links-")))
try {
  const folder = async (path: string, file: string) => { await mkdir(path, { recursive: true }); await writeFile(join(path, file), file) }
  const one = join(root, "one")
  const two = join(root, "two")
  await folder(one, "a.txt")
  await folder(two, "b.txt")

  const at = join(root, "link")
  await linkDirectory(one, at)
  assert.deepEqual(await readdir(at), ["a.txt"])
  const made = await lstat(at, { bigint: true })
  await linkDirectory(one, at)
  assert.equal((await lstat(at, { bigint: true })).ino, made.ino, "a link that already leads there is kept")
  await linkDirectory(two, at)
  assert.deepEqual(await readdir(at), ["b.txt"], "one that leads elsewhere is replaced")
  assert.equal(await pointsTo(at, two), true)
  assert.equal(await pointsTo(at, one), false)
  assert.equal(await pointsTo(at, join(root, "missing")), false)
  await rm(at, { recursive: true, force: true })
  assert.deepEqual([await readdir(one), await readdir(two)], [["a.txt"], ["b.txt"]], "removing a link leaves what it led to")

  await linkEntry(join(one, "a.txt"), join(root, "a-link"))
  assert.equal(await readFile(join(root, "a-link"), "utf8"), "a.txt", "a file is linked too")

  // An account's shared folders: made, and corrected when they lead elsewhere.
  const account = join(root, "account")
  await mkdir(account)
  await shareEntries(root, account, [{ name: "one" }])
  assert.equal(await pointsTo(join(account, "one"), one), true, "an account's folder leads to the home's")
  await rm(join(account, "one"), { recursive: true, force: true })
  await linkDirectory(two, join(account, "one"))
  await shareEntries(root, account, [{ name: "one" }])
  assert.equal(await pointsTo(join(account, "one"), one), true, "one that led elsewhere is linked again")
  await folder(join(account, "two"), "own.txt")
  await shareEntries(root, account, [{ name: "two" }])
  assert.equal(await pointsTo(join(account, "two"), two), true, "a folder the account made itself joins the home's")
  assert.deepEqual((await readdir(two)).sort(), ["b.txt", "own.txt"])

  // Devin's launch folder: other programs' folders and files beside its own config.
  const config = join(root, "config")
  await folder(join(config, "other"), "settings.json")
  await writeFile(join(config, "plain.toml"), "x")
  await folder(join(config, "devin", "skills"), "s.md")
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: config }
  const dispose = await prepareDevinMcp([], env)
  const launch = env.XDG_CONFIG_HOME!
  assert.notEqual(launch, config)
  assert.deepEqual([await readdir(join(launch, "other")), await readFile(join(launch, "plain.toml"), "utf8"), await readdir(join(launch, "devin", "skills"))], [["settings.json"], "x", ["s.md"]])
  await dispose()
  assert.deepEqual([await readdir(join(config, "other")), await readFile(join(config, "plain.toml"), "utf8"), await readdir(join(config, "devin", "skills"))], [["settings.json"], "x", ["s.md"]], "ending the launch leaves the person's config whole")
  console.log("Links: folders and files are linked, corrected and removed without the right to make symbolic links, for skills, accounts and Devin's launch folder")
} finally {
  await rm(root, { recursive: true, force: true })
}
