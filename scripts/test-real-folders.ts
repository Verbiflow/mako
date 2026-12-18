import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, parse } from "node:path"
import { realPath, sameFolder, withinFolder } from "@mako/host/base/real-folders"

/*
 * One folder, however it's spelled (`base/real-folders.ts`): through a symlink, as macOS's /tmp is /private/tmp; with
 * another case on a case-insensitive volume; with a trailing separator; and before the folder exists, so a path a
 * journal names before its harness makes the folder names the same folder once it does.
 */
const root = mkdtempSync(join(tmpdir(), "mako-real-folders-"))
try {
  const real = join(root, "work")
  mkdirSync(join(real, "site"), { recursive: true })
  const link = join(root, "link")
  symlinkSync(real, link, process.platform === "win32" ? "junction" : "dir")
  const resolved = realpathSync.native(join(real, "site"))

  assert.equal(realPath(join(link, "site")), resolved, "through a symlink")
  assert.equal(realPath(`${join(link, "site")}/`), resolved, "a trailing separator")
  assert.ok(sameFolder(join(link, "site"), join(real, "site")))
  assert.ok(withinFolder(join(link, "site", "src"), join(real, "site")), "inside it, spelled the other way")
  assert.ok(!withinFolder(join(real, "site-two"), join(real, "site")), "a sibling sharing its prefix isn't inside it")
  assert.ok(!sameFolder(join(real, "site"), join(real, "other")))
  const volume = parse(resolved).root
  assert.equal(realPath(volume), realpathSync.native(volume), "a drive root must stay absolute")
  if (process.platform !== "win32") {
    const sibling = real + "\\"
    mkdirSync(sibling)
    assert.equal(realPath(sibling), realpathSync.native(sibling))
    assert.ok(!withinFolder(join(sibling, "site"), real), "a backslash in a Unix name is not a separator")
  }

  // Not made yet: the part that exists is resolved, the rest kept, so it matches once it's made.
  const later = join(link, "2026", "11", "30", "session.jsonl")
  const before = realPath(later)
  mkdirSync(join(real, "2026", "11", "30"), { recursive: true })
  assert.equal(before, realPath(later), "the same before and after its folder is made")
  assert.equal(before, join(realpathSync.native(real), "2026", "11", "30", "session.jsonl"))

  // A case-insensitive volume (a Mac's default) names a folder in its stored case.
  let insensitive = false
  try {
    insensitive = realpathSync.native(join(root, "WORK")) === realpathSync.native(real)
  } catch {
    insensitive = false
  }
  if (insensitive) assert.ok(sameFolder(join(root, "WORK", "Site"), join(real, "site")), "another case on a case-insensitive volume")

  assert.ok(sameFolder("/no/such/place", "/no/such/place/"), "a path that doesn't exist at all, spelled alike")
  assert.ok(!sameFolder(undefined, "/a"))
  console.log(`real folders: one folder however it's spelled${insensitive ? ", case included" : ""}: ok`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
