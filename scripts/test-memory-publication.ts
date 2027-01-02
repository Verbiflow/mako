import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { mock } from "node:test"
import { MemoryFiles, memoryPath, recoverMemoryWrite } from "@mako/host/base/memory-files"

const home = { scope: "you" } as const
const original = { ...home, id: "first", topic: "Reports", lesson: "Before", savedAt: 1, confirmedAt: 1, quote: "Before" }
const changed = { ...original, lesson: "After", quote: "After" }
const editor = "## Reports\n\nEditor\n"
const proposed = "## Reports\n\nAfter\n"
const read = (path: string) => fs.readFileSync(path, "utf8")
const { renameSync, linkSync } = fs
// Exercise the actual crash window. Throwing here would still run the writer's finally block.
if (process.argv[2] === "--interrupt-link") {
  const root = process.argv[3]!
  const index = join(root, "rule-layers.json")
  const before = read(index)
  const writer = new MemoryFiles(root, before)
  const imported = writer.read(JSON.parse(before))
  mock.method(fs, "renameSync", (source: string, destination: string) => {
    if (destination === index) throw new Error("Interrupt commit to force rollback")
    renameSync(source, destination)
  })
  mock.method(fs, "linkSync", (source: string, destination: string) => {
    linkSync(source, destination)
    if (source.endsWith(process.argv[4]!)) process.kill(process.pid, "SIGKILL")
  })
  syncBuiltinESMExports()
  writer.write({ memories: process.argv[5] === "import" ? imported : [changed] })
  assert.fail("Missed interrupt")
}

// Interrupt the first import at the link, then race two readers of that same v1 index.
{
  const root = fs.mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "memory-import-"))
  try {
    const index = join(root, "rule-layers.json")
    const before = JSON.stringify({ version: 1, folders: {}, memories: [original] })
    fs.writeFileSync(index, before)
    const crash = spawnSync(process.execPath, [...process.execArgv, process.argv[1]!, "--interrupt-link", root, ".next", "import"])
    if (crash.error) throw crash.error
    const target = memoryPath(root, home)
    assert.equal(fs.statSync(target).nlink, 2)
    recoverMemoryWrite(root)
    assert.equal(read(index), before)
    assert.equal(fs.existsSync(target), false)
    const stale = new MemoryFiles(root, before)
    const fresh = new MemoryFiles(root, before)
    stale.read(JSON.parse(before))
    fresh.write({ memories: fresh.read(JSON.parse(before)) })
    assert.throws(() => stale.write({ memories: [changed] }), /Saved rules changed/)
    assert.equal(JSON.parse(read(index)).version, 2)
    assert.equal(read(target), "## Reports\n\nBefore\n")
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

for (const suffix of [".next", ".restore"]) {
  const root = fs.mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "memory-interrupt-"))
  try {
    new MemoryFiles(root, undefined).write({ memories: [original] })
    const target = memoryPath(root, home)
    const index = join(root, "rule-layers.json")
    const before = read(index)
    const crash = spawnSync(process.execPath, [...process.execArgv, process.argv[1]!, "--interrupt-link", root, suffix])
    if (crash.error) throw crash.error
    assert.notEqual(crash.status, 0)
    assert.equal(fs.statSync(target).nlink, 2, suffix)
    assert.equal(read(target), suffix === ".next" ? proposed : "## Reports\n\nBefore\n")
    recoverMemoryWrite(root)
    assert.equal(fs.statSync(target).nlink, 1)
    assert.equal(read(index), before)
    assert.deepEqual(new MemoryFiles(root, before).read(JSON.parse(before)), [original])
    linkSync(target, join(root, "unrelated"))
    assert.throws(() => new MemoryFiles(root, before).read(JSON.parse(before)), /regular private file/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

for (const race of ["retire", "restore", "replace", "first", "aborted"]) {
  const root = fs.mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "memory-descriptor-"))
  const target = memoryPath(root, home)
  const index = join(root, "rule-layers.json")
  let fd: number | undefined
  try {
    new MemoryFiles(root, undefined).write({ memories: race === "first" ? [] : [original] })
    const before = read(index)
    const writer = new MemoryFiles(root, before)
    writer.read(JSON.parse(before))
    if (race !== "first" && race !== "aborted") fd = fs.openSync(target, "r+")
    let inode: number | undefined
    mock.method(fs, "renameSync", (source: string, destination: string) => {
      if (destination === index && (race === "restore" || race === "replace" || race === "aborted")) throw new Error("Rollback")
      if (destination.endsWith(".rollback") && race === "replace") {
        fs.writeFileSync(target + ".editor", proposed)
        renameSync(target + ".editor", target)
        inode = fs.statSync(target).ino
      }
      renameSync(source, destination)
    })
    mock.method(fs, "linkSync", (source: string, destination: string) => {
      if (destination === target && race === "first") fs.writeFileSync(target, editor)
      if (race === "aborted" && source.endsWith(".restore")) {
        fs.ftruncateSync(fd!)
        fs.writeSync(fd!, editor)
        fs.fsyncSync(fd!)
      }
      linkSync(source, destination)
      if (race === "aborted" && source.endsWith(".next")) fd = fs.openSync(target, "r+")
    })
    syncBuiltinESMExports()
    const save = () => writer.write({ memories: [changed] })
    if (race === "retire") save()
    else assert.throws(save)
    mock.restoreAll()
    syncBuiltinESMExports()
    if (race === "first") {
      assert.equal(read(target), editor)
      assert.match(read(join(root, "memory-pending.json")), /After/)
    } else if (race === "aborted") {
      assert.ok(fs.fstatSync(fd!).nlink > 0)
      assert.ok(fs.readdirSync(dirname(target)).some(name => read(join(dirname(target), name)) === editor))
      assert.ok(fs.existsSync(join(root, "memory-pending.json")))
    } else if (race === "replace") {
      assert.equal(fs.statSync(target).ino, inode)
    } else {
      fs.ftruncateSync(fd!)
      fs.writeSync(fd!, editor)
      fs.fsyncSync(fd!)
      assert.equal(fs.fstatSync(fd!).nlink, 1)
      if (race === "restore") assert.equal(read(target), editor)
      else {
        const next = new MemoryFiles(root, read(index))
        next.read(JSON.parse(read(index)))
        assert.throws(() => next.write({ memories: [original] }))
        assert.ok(fs.readdirSync(dirname(target)).some(name => read(join(dirname(target), name)) === editor))
      }
    }
  } finally {
    mock.restoreAll()
    syncBuiltinESMExports()
    if (fd !== undefined) fs.closeSync(fd)
    fs.rmSync(root, { recursive: true, force: true })
  }
}

const scenarios = ["capture", "placement", "identical", "delete", "rollback", "restore", "commit", "partial", "open handle"] as const

for (const scenario of scenarios) {
  const root = fs.mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "memory-publication-"))
  const target = memoryPath(root, home)
  const index = join(root, "rule-layers.json")
  const pending = join(root, "memory-pending.json")
  const project = { ...original, scope: "folder" as const, folder: "example", id: "second" }
  const other = memoryPath(root, project)
  try {
    new MemoryFiles(root, undefined).write({ memories: [original, project] })
    const before = read(index)
    const previous = read(target)
    const writer = new MemoryFiles(root, before)
    writer.read(JSON.parse(before))
    let injected = false
    const replace = (text: string) => {
      const temp = join(dirname(target), "editor")
      fs.writeFileSync(temp, text)
      renameSync(temp, target)
      injected = true
    }
    mock.method(fs, "renameSync", (source: string, destination: string) => {
      if (source === target && scenario === "capture") replace(editor)
      if (source === target && scenario === "delete") {
        fs.unlinkSync(target)
        injected = true
      }
      if (destination === index) {
        if (scenario === "rollback" || scenario === "restore" || scenario === "partial") throw new Error("Interrupted index")
        if (scenario === "commit") replace(editor)
      }
      if (destination.endsWith(".rollback") && scenario === "rollback") replace(editor)
      renameSync(source, destination)
      if (source === target && scenario === "open handle" && !destination.endsWith(".rollback")) {
        fs.writeFileSync(destination, editor)
        injected = true
      }
    })
    mock.method(fs, "linkSync", (source: string, destination: string) => {
      if (destination === target && scenario === "placement") replace(editor)
      if (destination === target && scenario === "identical") replace(proposed)
      if (source.endsWith(".restore") && destination === target && scenario === "partial") {
        injected = true
        throw new Error("Interrupted rollback")
      }
      linkSync(source, destination)
      if (source.endsWith(".restore") && scenario === "restore") {
        injected = true
        throw new Error("Interrupted restore cleanup")
      }
    })
    syncBuiltinESMExports()
    assert.throws(() => writer.write({ memories: [changed, { ...project, lesson: "New" }] }), scenario)
    mock.restoreAll()
    syncBuiltinESMExports()
    assert.ok(injected, scenario)
    if (scenario === "commit" || scenario === "delete") {
      assert.throws(() => recoverMemoryWrite(root))
      assert.match(read(pending), /After/)
      if (scenario === "delete") assert.equal(fs.existsSync(target), false)
      else assert.equal(read(target), editor)
      continue
    }
    assert.equal(read(other), previous, scenario)
    recoverMemoryWrite(root)
    recoverMemoryWrite(root)
    assert.equal(read(index), before)
    assert.equal(fs.existsSync(pending), false)
    assert.equal(fs.statSync(target).nlink, 1)
    const [edited] = new MemoryFiles(root, before).read(JSON.parse(before))
    assert.equal(edited?.id, original.id)
    if (scenario === "partial" || scenario === "restore") {
      assert.equal(read(target), previous)
      assert.equal(edited?.quote, original.quote)
    } else {
      assert.equal(read(target), scenario === "identical" ? proposed : editor)
      assert.equal(edited?.quote, undefined)
      assert.match(read(join(root, "memory-conflict.json")), /After/)
    }
    assert.deepEqual(fs.readdirSync(dirname(target)).filter(name => name.startsWith("MEMORY.md.")), [])
  } finally {
    mock.restoreAll()
    syncBuiltinESMExports()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

// A matching index alone does not establish who wrote leftover transaction files.
for (const suffix of [".restore", ".rollback"]) {
  const root = fs.mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "memory-stale-"))
  try {
    const digest = (text: string) => createHash("sha256").update(text).digest("hex")
    const committed = suffix === ".rollback"
    new MemoryFiles(root, undefined).write({ memories: [committed ? changed : original] })
    const index = digest(read(join(root, "rule-layers.json")))
    const transaction = randomUUID()
    const pending = join(root, "memory-pending.json")
    const leftover = memoryPath(root, home) + "." + transaction + suffix
    fs.writeFileSync(leftover, editor)
    fs.writeFileSync(pending, JSON.stringify({
      transaction, before: committed ? digest("old") : index, after: committed ? index : digest("new"),
      changes: [{ ...home, previous: "## Reports\n\nBefore\n", next: proposed, digest: digest(proposed) }],
    }))
    assert.throws(() => recoverMemoryWrite(root), suffix)
    assert.equal(read(leftover), editor)
    assert.ok(fs.existsSync(pending))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

for (const action of ["rotate", "forget", "partial", "divergent", "aborted rotation", "unlink error"]) {
  const root = fs.mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "memory-retire-"))
  const target = memoryPath(root, home)
  const index = join(root, "rule-layers.json")
  const { rmSync } = fs
  try {
    new MemoryFiles(root, undefined).write({ memories: [original] })
    const update = (memories: typeof original[]) => {
      const raw = read(index)
      const writer = new MemoryFiles(root, raw)
      writer.read(JSON.parse(raw))
      writer.write({ memories })
    }
    const retained = { ...original, id: "retained", topic: "Palette", lesson: "Amber", quote: "Amber" }
    const others = action === "partial" ? [retained] : []
    update([changed, ...others])
    const copies = () => fs.readdirSync(dirname(target)).filter(name => name.startsWith(".memory-"))
    assert.equal(copies().length, 1)
    const abort = () => {
      mock.method(fs, "renameSync", (source: string, destination: string) => {
        if (destination === index) throw new Error("Interrupt before commit")
        renameSync(source, destination)
      })
      syncBuiltinESMExports()
      assert.throws(() => update([original, ...others]))
      mock.restoreAll()
      syncBuiltinESMExports()
    }
    abort()
    assert.equal(copies().length, 2)
    const aborted = copies().find(name => name.startsWith(".memory-aborted-"))!
    if (action === "forget" || action === "partial") {
      if (action === "partial") {
        mock.method(fs, "rmSync", (path: string, options: fs.RmOptions) => {
          if (path.endsWith(aborted)) throw new Error("Interrupt cleanup")
          rmSync(path, options)
        })
        syncBuiltinESMExports()
        assert.throws(() => update(others))
        mock.restoreAll()
        syncBuiltinESMExports()
        recoverMemoryWrite(root)
      } else update(others)
      assert.deepEqual(copies(), [])
      const raw = read(index)
      assert.deepEqual(new MemoryFiles(root, raw).read(JSON.parse(raw)), others)
      const project = { ...retained, id: "other", folder: "example", scope: "folder" as const }
      const writer = new MemoryFiles(root, raw)
      writer.read(JSON.parse(raw))
      writer.write({ memories: [...others, project] })
      assert.doesNotMatch(read(index), /Reports/)
      assert.deepEqual(fs.readdirSync(dirname(target)), ["MEMORY.md"])
      assert.doesNotMatch(read(target), /Reports/)
    } else {
      const old = join(dirname(target), action === "rotate" ? copies().find(name => name !== aborted)! : aborted)
      mock.method(fs, "rmSync", (path: string, options: fs.RmOptions) => {
        if (path === old) fs.writeFileSync(old, editor)
        rmSync(path, options)
        if (path === old && action === "unlink error") throw new Error("After unlink")
      })
      syncBuiltinESMExports()
      if (action === "aborted rotation") abort()
      else assert.throws(() => update(action === "rotate" ? [original] : []))
      assert.equal(read(old), editor)
      assert.ok(fs.existsSync(join(root, "memory-pending.json")))
      assert.doesNotMatch(read(target), /Editor/)
      mock.restoreAll()
      syncBuiltinESMExports()
      renameSync(old, join(root, "reviewed"))
      fs.writeFileSync(old + ".mako-place-lock", "")
      recoverMemoryWrite(root)
      assert.equal(fs.existsSync(join(root, "memory-pending.json")), false)
      assert.equal(read(join(root, "reviewed")), editor)
    }
  } finally {
    mock.restoreAll()
    syncBuiltinESMExports()
    rmSync(root, { recursive: true, force: true })
  }
}
