import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { link } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { TransferTree, type Entry } from "@mako/host/control/device-transfer-manifest"
import { writeTransfer } from "@mako/host/control/device-transfer-write"

const bytes = Buffer.from("replacement")
const hash = createHash("sha256").update(bytes).digest("hex")
const file = (path: string): Entry => ({ kind: "file", path, pieces: [[hash, bytes.length]], size: bytes.length, mode: 0o600, mtime: 123 })
const dir = (path: string): Entry => ({ kind: "dir", path, mode: 0o755 })

function fixture(hardLink?: (from: string, to: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "device-publication-"))
  const dest = join(root, "dest")
  const a = join(dest, "a")
  const b = join(dest, "b")
  mkdirSync(dest)
  const seed = () => {
    writeFileSync(a, "first")
    writeFileSync(b, "last")
  }
  const write = (entries: Entry[], check: () => void | Promise<void>, path = dest) => {
    const tree = new TransferTree()
    tree.add(entries, false)
    tree.validate()
    return writeTransfer(tree, path, false, {
      check: async () => check(),
      same: async () => false,
      read: async () => bytes,
    }, hardLink)
  }
  return { root, dest, a, b, seed, write, [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }) }
}

function revoke(): never {
  throw new Error("access revoked")
}

test("revocation while moving the final original aside restores both originals", async () => {
  using f = fixture()
  f.seed()
  await assert.rejects(f.write([file("a"), file("b")], () => {
    if (!existsSync(f.b)) {
      assert.equal(readFileSync(f.a, "utf8"), "replacement")
      revoke()
    }
  }), /access revoked/)
  assert.deepEqual(readdirSync(f.dest).sort(), ["a", "b"])
  assert.equal(readFileSync(f.a, "utf8"), "first")
  assert.equal(readFileSync(f.b, "utf8"), "last")
})

test("revocation between sibling directory creations removes only the first", async () => {
  using f = fixture()
  writeFileSync(join(f.dest, "keep"), "mine")
  await assert.rejects(f.write([dir("a"), dir("b")], () => {
    if (existsSync(f.a) && !existsSync(f.b)) revoke()
  }), /access revoked/)
  assert.deepEqual(readdirSync(f.dest), ["keep"])
})

test("the directory mode pass still holds the original file backup", async () => {
  using f = fixture()
  f.seed()
  const child = join(f.dest, "top", "child")
  await assert.rejects(f.write([file("a"), dir("top"), dir("top/child")], () => {
    if (existsSync(child) && existsSync(f.a) && readFileSync(f.a, "utf8") === "replacement") revoke()
  }), /access revoked/)
  assert.deepEqual(readdirSync(f.dest).sort(), ["a", "b"])
  assert.equal(readFileSync(f.a, "utf8"), "first")
})

test("a writer claiming the backup gap keeps its file and the displaced original remains recoverable", async () => {
  using f = fixture()
  f.seed()
  await assert.rejects(f.write([file("a"), file("b")], () => {
    if (!existsSync(f.b)) writeFileSync(f.b, "mine", { flag: "wx" })
  }), /rollback incomplete/)
  assert.equal(readFileSync(f.a, "utf8"), "first")
  assert.equal(readFileSync(f.b, "utf8"), "mine")
  const stage = readdirSync(f.dest).find((name) => name.startsWith(".mako-transfer-"))
  assert.ok(stage)
  assert.equal(readFileSync(join(f.dest, stage, "old-1"), "utf8"), "last")
})

test("rollback leaves a concurrent edit in place", async () => {
  using f = fixture()
  f.seed()
  await assert.rejects(f.write([file("a"), file("b")], () => {
    if (existsSync(f.a) && readFileSync(f.a, "utf8") === "replacement") {
      writeFileSync(f.a, "keep this edit")
      revoke()
    }
  }), /rollback incomplete/)
  assert.equal(readFileSync(f.a, "utf8"), "keep this edit")
  assert.equal(readFileSync(f.b, "utf8"), "last")
})

test("rollback does not remove a directory another writer substituted", async () => {
  using f = fixture()
  await assert.rejects(f.write([dir("a"), dir("b")], () => {
    if (existsSync(f.a)) {
      renameSync(f.a, join(f.root, "moved"))
      mkdirSync(f.a)
      revoke()
    }
  }), /rollback incomplete/)
  assert.ok(lstatSync(f.a).isDirectory())
  assert.ok(!existsSync(f.b))
})

test("a new sibling tree stays private until the final check", async () => {
  using f = fixture()
  const fresh = join(f.root, "fresh")
  await assert.rejects(f.write([dir("nested"), file("nested/data")], () => {
    const stage = readdirSync(f.root).find((name) => name.startsWith(".mako-transfer-"))
    if (stage && existsSync(join(f.root, stage, "nested", "data"))) {
      assert.ok(!existsSync(fresh))
      revoke()
    }
  }, fresh), /access revoked/)
  assert.deepEqual(readdirSync(f.root), ["dest"])
})

test("revocation while creating missing parents leaves no sibling scaffolding", async () => {
  using f = fixture()
  const parent = join(f.root, "missing")
  await assert.rejects(f.write([dir("x")], () => {
    if (existsSync(parent)) revoke()
  }, join(parent, "nested", "target")), /access revoked/)
  assert.deepEqual(readdirSync(f.root), ["dest"])
})

test("a concurrent destination is never replaced by a fresh sibling tree", async () => {
  using f = fixture()
  const fresh = join(f.root, "fresh")
  await assert.rejects(f.write([file("a")], () => {
    if (readdirSync(f.root).some((name) => name.startsWith(".mako-transfer-"))) mkdirSync(fresh)
  }, fresh), /Destination changed/)
  assert.deepEqual(readdirSync(fresh), [])
})

test("revocation during the last chmod rolls back a read-only subtree", { skip: process.platform === "win32" }, async () => {
  using f = fixture()
  await assert.rejects(f.write([{ kind: "dir", path: "a", mode: 0o500 }, dir("a/child")], () => {
    if (existsSync(f.a) && (lstatSync(f.a).mode & 0o777) === 0o500) revoke()
  }), /access revoked/)
  assert.deepEqual(readdirSync(f.dest), [])
})

function unsupported() {
  return Promise.reject(Object.assign(new Error("unsupported"), { code: "ENOTSUP" }))
}

test("a drive without hard links rejects a mixed update before any original moves or new folder appears", async () => {
  let inspected = false
  using f = fixture(async () => {
    inspected = true
    assert.equal(readFileSync(f.a, "utf8"), "first")
    assert.equal(readFileSync(f.b, "utf8"), "last")
    assert.ok(!existsSync(join(f.dest, "added")))
    return unsupported()
  })
  f.seed()
  const original = lstatSync(f.a)
  await assert.rejects(f.write([dir("added"), file("a"), file("b")], () => {}), /fresh directory/)
  assert.ok(inspected)
  assert.equal(lstatSync(f.a).ctimeMs, original.ctimeMs)
  assert.deepEqual(readdirSync(f.dest).sort(), ["a", "b"])
})

test("a drive without hard links still accepts a fresh tree and a lone existing replacement", async () => {
  using f = fixture(unsupported)
  f.seed()
  await f.write([file("a")], () => {})
  assert.equal(readFileSync(f.a, "utf8"), "replacement")
  const fresh = join(f.root, "fresh")
  await f.write([dir("inner"), file("inner/a"), file("b")], () => {}, fresh)
  assert.equal(readFileSync(join(fresh, "inner", "a"), "utf8"), "replacement")
  assert.equal(readFileSync(join(fresh, "b"), "utf8"), "replacement")
})

test("an unsupported exclusive add leaves the destination untouched", async () => {
  using f = fixture(unsupported)
  await assert.rejects(f.write([file("a")], () => {}), /fresh directory/)
  assert.deepEqual(readdirSync(f.dest), [])
  const absent = join(f.root, "missing", "output")
  await assert.rejects(f.write([file("")], () => {}, absent), /fresh directory/)
  assert.deepEqual(readdirSync(f.root), ["dest"])
})

for (const present of [true, false]) {
  test(`a writer during the final access check keeps its ${present ? "replacement" : "addition"}`, async () => {
    using f = fixture()
    if (present) f.seed()
    let collided = false
    await assert.rejects(f.write([file("a")], async () => {
      if (!readdirSync(f.dest).some((name) => name.startsWith(".mako-transfer-"))) return
      await Promise.resolve()
      collided = true
      writeFileSync(f.a, "concurrent")
    }), /Destination changed|EEXIST/)
    assert.ok(collided)
    assert.equal(readFileSync(f.a, "utf8"), "concurrent")
    assert.ok(!readdirSync(f.dest).some((name) => name.startsWith(".mako-transfer-")))
  })
}

test("loss of hard-link support midway restores both files without a copying fallback", async () => {
  let published = false
  using f = fixture(async (from, to) => {
    if (to === f.b) {
      published = readFileSync(f.a, "utf8") === "replacement"
      return unsupported()
    }
    await link(from, to)
  })
  f.seed()
  await assert.rejects(f.write([file("a"), file("b")], () => {}), /fresh directory/)
  assert.ok(published)
  assert.equal(readFileSync(f.a, "utf8"), "first")
  assert.equal(readFileSync(f.b, "utf8"), "last")
  assert.deepEqual(readdirSync(f.dest).sort(), ["a", "b"])
})

test("a writer winning the name at the exclusive add cannot be overwritten", async () => {
  using f = fixture(async (from, to) => {
    if (to === f.a) writeFileSync(to, "other writer", { flag: "wx" })
    await link(from, to)
  })
  await assert.rejects(f.write([file("a")], () => {}), /Destination changed/)
  assert.equal(readFileSync(f.a, "utf8"), "other writer")
  assert.deepEqual(readdirSync(f.dest), ["a"])
})

test("a directory substituted during authorization cannot receive a new file", async () => {
  using f = fixture()
  mkdirSync(f.a)
  await assert.rejects(f.write([dir("a"), file("a/child")], () => {
    if (!readdirSync(f.dest).some((name) => name.startsWith(".mako-transfer-"))) return
    renameSync(f.a, f.b)
    mkdirSync(f.a)
  }), /Directory changed/)
  assert.deepEqual(readdirSync(f.a), [])
  assert.deepEqual(readdirSync(f.b), [])
})

test("a concurrent edit before link completion survives a later failure", async () => {
  using f = fixture(async (from, to) => {
    if (to === f.b) return unsupported()
    await link(from, to)
    if (to === f.a) writeFileSync(to, "my new edit")
  })
  f.seed()
  await assert.rejects(f.write([file("a"), file("b")], () => {}), /rollback incomplete/)
  assert.equal(readFileSync(f.a, "utf8"), "my new edit")
  assert.equal(readFileSync(f.b, "utf8"), "last")
  const stage = readdirSync(f.dest).find((name) => name.startsWith(".mako-transfer-"))
  assert.ok(stage)
  assert.equal(readFileSync(join(f.dest, stage, "old-0"), "utf8"), "first")
})

test("an ancestor link cannot redirect an inspected directory during the last check", async () => {
  using f = fixture()
  mkdirSync(join(f.a, "inner"), { recursive: true })
  await assert.rejects(f.write([dir("a"), dir("a/inner"), file("a/inner/child")], () => {
    if (!readdirSync(f.dest).some((name) => name.startsWith(".mako-transfer-"))) return
    renameSync(f.a, f.b)
    symlinkSync(f.b, f.a, "junction")
  }), /Expected a directory/)
  assert.deepEqual(readdirSync(join(f.b, "inner")), [])
})
