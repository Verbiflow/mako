import assert from "node:assert/strict"
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SessionCatalog, type SessionProvider } from "@mako/sessions"

/**
 * A harness on Windows can report a local drive's folder in the extended spelling (`\\?\C:\…`, Codex does). The host
 * refuses to open a device path as written, so what it lists carries the plain spelling (`C:\…`) and no window ever
 * sees the other one. A name Win32 reads differently keeps its prefix.
 */

const root = mkdtempSync(join(tmpdir(), "mako-folder-spelling-"))
try {
  const reported = new Map([
    ["plain.jsonl", { cwd: "\\\\?\\C:\\Users\\someone\\app", currentCwd: "\\\\?\\C:\\Users\\someone\\app\\web" }],
    ["dotted.jsonl", { cwd: "\\\\?\\C:\\Users\\someone\\app.", currentCwd: undefined }],
  ])
  for (const name of reported.keys()) writeFileSync(join(root, name), "{}\n")
  const ref = (path: string) => {
    const folders = reported.get(path.slice(root.length + 1))
    return { harness: "fixture", nativeId: path, path, cwd: folders?.cwd, ...folders?.currentCwd && { currentCwd: folders.currentCwd } }
  }
  const fixture: SessionProvider = {
    harness: "fixture",
    displayName: "Fixture",
    roots: () => [root],
    discover: async () => [...reported.keys()].map((name) => ({ path: join(root, name), bytes: statSync(join(root, name)).size, mtimeMs: statSync(join(root, name)).mtimeMs })),
    peek: async (file) => ref(file.path),
    read: async (path) => ({ ref: ref(path), entries: [] }),
    records: async () => null,
  }
  const catalog = new SessionCatalog([fixture])
  const listed = new Map((await catalog.scan()).map((each) => [each.path.slice(root.length + 1), each]))
  const plain = listed.get("plain.jsonl")
  assert.equal(plain?.cwd, "C:\\Users\\someone\\app", "a drive's folder is listed in its plain spelling")
  assert.equal(plain?.currentCwd, "C:\\Users\\someone\\app\\web", "and so is the folder its latest turn ran in")
  assert.ok(!plain?.workspace?.startsWith("\\\\?\\"), "its workspace is found from the plain one")
  assert.equal(listed.get("dotted.jsonl")?.cwd, "\\\\?\\C:\\Users\\someone\\app.", "a name Win32 reads differently keeps its prefix")
  await catalog.stop()
  console.log("harness folder spelling: listed in the plain spelling, a different name kept as it is")
} finally {
  rmSync(root, { recursive: true, force: true })
}
