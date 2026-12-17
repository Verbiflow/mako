import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordCapture } from "../dist/record-capture.js"
import { carriedFiles, carriedFolders, noteCarried, withCarried } from "../dist/record-carried.js"
import { RecordStore } from "../dist/record-store.js"

/**
 * The transcript a session was given is the session's own: noted once the
 * session has its native id, captured with its records under a root of its
 * own, counted in its stamp, and written back where its first turn names it
 * when the session is restored into another home.
 */

const root = await mkdtemp(join(tmpdir(), "mako-record-carried-"))
try {
  const home = join(root, "home")
  const records = join(root, "records")
  const session = join(home, "sessions", "s1.jsonl")
  await mkdir(join(home, "sessions"), { recursive: true })
  await writeFile(session, `{"n":1}\n`)
  const context = join(home, "Library", "Application Support", "mako", "conversations", "context")
  const folder = join(context, "4f2a")
  await mkdir(join(folder, "payloads"), { recursive: true })
  await writeFile(join(folder, "transcript.md"), "# Transcript\n\nTurn 1: remember LANTERN\n")
  await writeFile(join(folder, "payloads", "turn-1-call-1.txt"), "x".repeat(5000))
  const own = { roots: [{ name: "synthetic", path: home }], files: [session], databases: [] }

  assert.deepEqual(await carriedFolders(records, "synthetic", "s1"), [], "a session given nothing has nothing noted")
  await noteCarried(records, "synthetic", "s1", folder)
  await noteCarried(records, "synthetic", "s1", folder)
  assert.deepEqual(await carriedFolders(records, "synthetic", "s1"), [folder], "noting a folder twice notes it once")
  const carried = await carriedFiles(records, "synthetic", "s1")
  assert.deepEqual(carried.flatMap(({ files }) => files.map(({ path }) => relative(folder, path))), ["payloads/turn-1-call-1.txt", "transcript.md"])
  const withTranscript = withCarried(own, carried)
  assert.equal(withTranscript.roots.length, 2, "the folder's parent is a root of its own")
  assert.match(withTranscript.roots[1].name, /^mako-carried@[0-9a-f]{8}$/)

  // Captured with the session through the capture the catalog runs, and counted in its stamp.
  const store = new RecordStore(join(records, "store"), new NativeStores(false))
  const capture = new RecordCapture(store, async () => own, { home, carried: records, stampOf: () => "native" })
  const before = await capture.stamp({ harness: "synthetic", nativeId: "s1", path: session })
  const taken = await capture.backfill({ harness: "synthetic", nativeId: "s1", path: session })
  assert.equal(taken.kind, "captured", JSON.stringify(taken, (key, value) => value instanceof Error ? value.message : value))
  const units = store.units("synthetic", "s1").map((unit) => unit.key).sort()
  assert.ok(units.some((key) => key.endsWith(":4f2a/transcript.md")) && units.some((key) => key.endsWith(":4f2a/payloads/turn-1-call-1.txt")),
    `the transcript and its payload are units of the session: ${units.join(", ")}`)
  await writeFile(join(folder, "payloads", "turn-2-call-1.txt"), "more")
  assert.notEqual(await capture.stamp({ harness: "synthetic", nativeId: "s1", path: session }), before, "a file added to the folder moves the session's stamp")

  // Restored into another home: the transcript is where the session's first turn names it, relative to that home.
  const elsewhere = join(root, "elsewhere")
  const restored = await store.restore({ harness: "synthetic", nativeId: "s1", home: elsewhere })
  assert.ok(restored.written && !restored.diverged.length, JSON.stringify(restored.diverged))
  const back = join(elsewhere, relative(home, folder))
  assert.equal(await readFile(join(back, "transcript.md"), "utf8"), "# Transcript\n\nTurn 1: remember LANTERN\n")
  assert.equal((await readFile(join(back, "payloads", "turn-1-call-1.txt"), "utf8")).length, 5000)
  const identity = { harness: "synthetic", nativeId: "s1" }
  const bundle = store.exportSession(identity.harness, identity.nativeId)
  const name = withTranscript.roots[1].name
  const unit = bundle.units.find(u => u.key.endsWith("/transcript.md"))
  const native = bundle.units.find(u => u.key.startsWith("synthetic:"))
  const take = (to, contents) => to.importSession(contents, async function* (hashes) {
    for (const hash of hashes) yield { hash, chunk: await store.readChunk(hash) }
  })
  const fresh = label => new RecordStore(join(root, label), new NativeStores(false))
  const first = { ...bundle, units: [native], layout: { home, roots: { synthetic: home }, paths: {} } }
  const merged = fresh("merged")
  try {
    await take(merged, first)
    const remote = "C:\\Users\\someone"
    const paths = { "synthetic:db": { messages: ["file"] } }
    await take(merged, { ...bundle, layout: { home: remote, roots: { synthetic: remote + "\\different", [name]: remote + "\\conversations\\context" }, paths } })
    const saved = () => merged.exportSession(identity.harness, identity.nativeId)
    const layout = saved().layout
    assert.deepEqual(layout, { home, roots: { synthetic: home, [name]: join(home, "conversations", "context") }, paths })
    const target = join(root, "other")
    assert.ok((await merged.restore({ ...identity, home: target })).written)
    assert.equal(await readFile(join(target, "conversations", "context", "4f2a", "transcript.md"), "utf8"), "# Transcript\n\nTurn 1: remember LANTERN\n")
    await merged.capture({ ...identity, home: target, records: { ...own, roots: [{ name: "synthetic", path: target }], files: [join(target, "sessions", "s1.jsonl")] } })
    assert.equal(saved().layout.roots[name], join(target, "conversations", "context"))
    assert.deepEqual(saved().layout.paths, paths)
    assert.deepEqual(saved().units.find(u => u.key === unit.key).versions, unit.versions)
    assert.deepEqual(await merged.verify(), [])
  } finally {
    await merged.close()
  }

  // An older receiver could save a delete when only the provider's
  // records were present. Read the preceding bytes without rewriting history.
  const legacy = fresh("legacy")
  const last = unit.versions.at(-1)
  const deletion = { ...last, seq: last.seq + 1, at: last.at + 1, kind: "delete", chunks: "", size: 0, digest: null, tail: null, detail: JSON.stringify({ path: unit.path }) }
  const historical = { ...unit, versions: [...unit.versions, deletion] }
  const isolated = join(root, "private")
  const at = join(root, "machine")
  const provider = join(root, "external-provider")
  const destination = { roots: [{ name: "synthetic", path: provider }], files: [], databases: [] }
  const input = { ...identity, home: at, destination, recordsPath: isolated, roots: [{ name: "mako-streams", path: join(isolated, "streams") }] }
  try {
    await take(legacy, { ...first, units: [native, historical] })
    const target = join(isolated, "carried-files", name, "4f2a", "transcript.md")
    const outside = join(root, "outside")
    await mkdir(outside)
    await mkdir(isolated)
    await symlink(outside, join(isolated, "carried-files"), "junction")
    await assert.rejects(legacy.restore(input), /link would redirect/)
    assert.equal(existsSync(provider), false)
    assert.equal(existsSync(join(outside, name)), false)
    await rm(join(isolated, "carried-files"))
    await symlink(outside, join(isolated, "carried"), "junction")
    await assert.rejects(legacy.restore(input), /link would redirect/)
    assert.equal(existsSync(provider), false)
    assert.equal(existsSync(join(outside, identity.harness)), false)
    await rm(join(isolated, "carried"))
    await legacy.restore({ ...input, dryRun: true })
    await legacy.restore({ ...input, held: () => true })
    assert.deepEqual(await carriedFolders(isolated, identity.harness, identity.nativeId), [])
    assert.equal(existsSync(target), false)
    assert.ok((await legacy.restore(input)).written)
    assert.deepEqual(await carriedFolders(isolated, identity.harness, identity.nativeId), [join(isolated, "carried-files", name, "4f2a")])
    assert.equal(await readFile(join(provider, "sessions", "s1.jsonl"), "utf8"), '{"n":1}\n')
    assert.equal(await readFile(target, "utf8"), "# Transcript\n\nTurn 1: remember LANTERN\n")
    assert.ok((await legacy.restore(input)).actions.every(action => action.action === "skip"))
    const past = join(root, "past")
    assert.ok((await legacy.restoreAsOf({ ...identity, home: past, asOf: Date.now() })).written)
    assert.equal(await readFile(join(past, ".mako", "records", "carried-files", name, "4f2a", "transcript.md"), "utf8"), await readFile(target, "utf8"))
    assert.deepEqual(legacy.exportSession(identity.harness, identity.nativeId).units.find(u => u.key === unit.key).versions, historical.versions)
    assert.deepEqual(await legacy.verify(), [])
  } finally {
    await legacy.close()
  }

  const incomplete = fresh("incomplete")
  try {
    await take(incomplete, { ...first, units: [native, { ...unit, versions: [{ ...deletion, seq: 0 }] }] })
    const target = join(root, "no-content")
    await assert.rejects(incomplete.restore({ ...identity, home: target }), /No saved content/)
    await assert.rejects(incomplete.restoreAsOf({ ...identity, home: target, asOf: Date.now() }), /No saved content/)
    assert.equal(existsSync(target), false)
  } finally {
    await incomplete.close()
  }

  for (const [i, [key, path, refusal]] of [
    ["unknown:turn/file", "unknown:turn/file", /No folder is known/],
    ["mako-carried:turn/file", "mako-carried:turn/file", /Invalid Mako record root/],
    [name + ":../escape", name + ":../escape", /inside a record root/],
    [name + ":dir/..\\escape", name + ":dir/..\\escape", /Invalid Mako|inside a record root/],
    [unit.key, "synthetic:other", /Invalid Mako/],
    ["mako-streams:other", "mako-streams:other", /Invalid Mako/],
  ].entries()) {
    const invalid = fresh("bad-" + i)
    const target = join(root, "bad-home-" + i)
    try {
      await take(invalid, { ...first, units: [native, { ...unit, key, path }] })
      await assert.rejects(invalid.restore({ ...identity, home: target }), refusal)
      await assert.rejects(invalid.restoreAsOf({ ...identity, home: target, asOf: Date.now() }), refusal)
      assert.equal(existsSync(target), false)
    } finally {
      await invalid.close()
    }
  }

  await rm(folder, { recursive: true })
  await store.capture({ ...identity, home, records: own })
  assert.deepEqual(store.exportSession(identity.harness, identity.nativeId).units.find(u => u.key === unit.key).versions, unit.versions)
  await capture.stop()
  console.log("PASS: a session's transcript is its own: noted once, captured with it, counted in its stamp, restored where its first turn names it")
} finally {
  await rm(root, { recursive: true, force: true })
}
