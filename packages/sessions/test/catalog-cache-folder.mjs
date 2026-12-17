import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import { SessionCatalog } from "../dist/catalog.js"
import { ClaudeProvider } from "../dist/providers/claude.js"
import { CodexRollouts } from "../dist/providers/codex-rollouts.js"
import { CATALOG_CACHE_VERSION } from "../dist/catalog-cache.js"

// A catalog makes its cache's folder as it starts, and a save never makes it again: a reader whose data was deleted
// under it (a host's data root, removed while the shared reader still runs) writes nothing back there, so the folder
// stays gone and the reader leaves on its own. Once, a debounced save put `~/.mako/catalogs/<id>` back into the root a
// proof was deleting, and the delete failed with ENOTEMPTY (#634, host-x64).
const root = await mkdtemp(join(tmpdir(), "mako-catalog-cache-folder-"))
try {
  const projects = join(root, ".claude", "projects")
  const folderName = join(projects, "-repo")
  const file = join(folderName, "session.jsonl")
  await mkdir(folderName, { recursive: true })
  await writeFile(file, JSON.stringify({ type: "user", sessionId: "session", cwd: root,
    timestamp: "2026-09-11T07:50:38Z", message: { role: "user", content: "Test message" } }) + "\n")
  const provider = new ClaudeProvider(root)
  assert.deepEqual((await provider.discover()).map(row => row.path), [file])
  const old = projects + "/-repo/session.jsonl"
  const cachePath = join(root, "old-cache.json")
  const ref = { path: old, harness: "claude", nativeId: "session", title: "Old entry" }
  await writeFile(cachePath, JSON.stringify({ version: CATALOG_CACHE_VERSION, entries: {
    [old]: { ref, bytes: 1, mtimeMs: 1 },
  } }))
  const restored = new SessionCatalog([provider], { cachePath })
  try {
    assert.deepEqual((await restored.scan()).map(row => row.path), [file])
    const stamp = restored.stampOf(file)
    assert.ok(stamp, "reading copies can find the stamp at the native path")
    assert.equal(restored.stampOf(old), stamp, "an older saved path still reaches the same file")
    assert.equal(restored.stampOf(join(projects, "other", "session.jsonl")), null)
    if (sep === "\\") assert.notEqual(old, file)
  } finally {
    await restored.stop()
  }
  const sessions = join(root, ".codex", "sessions")
  const day = join(sessions, "2026", "09", "11")
  await mkdir(day, { recursive: true })
  const compressed = join(day, "rollout.jsonl.zst")
  await writeFile(compressed, "")
  assert.deepEqual(await new CodexRollouts([sessions]).list(), [compressed])

  const folder = join(root, "catalogs", "reader")
  const catalog = new SessionCatalog([], { cachePath: join(folder, "metadata.json") })
  await catalog.prepare()
  assert.ok(existsSync(folder), "the catalog makes its cache's folder as it starts")
  await rm(join(root, "catalogs"), { recursive: true, force: true })
  // SAFETY: the test drives the debounced save directly, as its timer would.
  await catalog["saveCache"]()
  assert.equal(existsSync(join(root, "catalogs")), false, "a save after the folder was deleted doesn't put it back")
  catalog.stop?.()
} finally {
  await rm(root, { recursive: true, force: true })
}
console.log("catalog cache folder: made as the catalog starts, never again by a save, so a deleted reader's folder stays gone")
