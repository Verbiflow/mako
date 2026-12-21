import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { join } from "node:path"
import sqlite from "node:sqlite"
import { fileURLToPath } from "node:url"
import { threadId } from "node:worker_threads"

/*
 * Loaded into a process with `--import`, says which files its own code writes, how much, and which code asked: every
 * `fs` write by the bytes handed to it, and every SQLite statement by the pages it left in the write-ahead log or a
 * checkpoint moved from there into the database. Bytes an append, a rename's new file or a copy writes are counted
 * where they're written. `MAKO_DISK_WRITES_OUT` names a folder; each thread leaves `<pid>-<thread>.json` in it, again
 * every two seconds, since a host may be killed. What the process wrote in all is the system's to say
 * (`rusage-sample.c`): SQLite's temporary files and a rollback journal aren't seen here.
 */
const out = process.env.MAKO_DISK_WRITES_OUT
if (out) record(out)

/** @param {string} folder */
function record(folder) {
  /** @type {Map<string, { path: string, kind: string, site: string, bytes: number, count: number }>} */
  const writes = new Map()
  /** File names of descriptors opened here. @type {Map<number, string>} */
  const names = new Map()
  const real = { ...fs }
  const promised = { ...fs.promises }

  /** The nearest frames of the program's own code. */
  const site = () => {
    const limit = Error.stackTraceLimit
    Error.stackTraceLimit = 30
    const lines = (new Error().stack ?? "").split("\n").slice(1)
    Error.stackTraceLimit = limit
    const own = lines.filter((line) => !line.includes("node:") && !line.includes("disk-writes-recorder") && !line.includes("atomic-file"))
    return own.slice(0, 2).map((line) => line.trim().replace(/^at (async )?/, "").replace(/\(?(file:\/\/)?\/.*\/(dist|src|node_modules)\//, "(").replace(/:\d+\)?$/, ")")).join(" < ")
  }
  /** @param {string} path @param {string} kind @param {number} bytes @param {string} from */
  const note = (path, kind, bytes, from) => {
    if (!(bytes > 0)) return
    const key = `${path}\0${kind}\0${from}`
    const held = writes.get(key)
    if (held) { held.bytes += bytes; held.count += 1 }
    else writes.set(key, { path, kind, site: from, bytes, count: 1 })
  }
  /** @param {unknown} data */
  const sizeOf = (data) => ArrayBuffer.isView(data) ? data.byteLength : Buffer.byteLength(String(data))
  /** @param {unknown} target */
  const nameOf = (target) => Number.isInteger(target) ? names.get(target) ?? `fd ${target}` : target instanceof URL ? fileURLToPath(target) : String(target)
  /** @param {string} path */
  const fileSize = (path) => { try { return real.statSync(path).size } catch { return 0 } }

  // Whole writes, by path, by descriptor or by handle.
  for (const name of ["writeFileSync", "appendFileSync"])
    fs[name] = (target, data, ...rest) => { note(nameOf(target), "file", sizeOf(data), site()); return real[name](target, data, ...rest) }
  for (const name of ["writeFile", "appendFile"]) {
    fs[name] = (target, data, ...rest) => { note(nameOf(target), "file", sizeOf(data), site()); return real[name](target, data, ...rest) }
    fs.promises[name] = (target, data, ...rest) => {
      note(nameOf(target?.fd ?? target), "file", sizeOf(data), site())
      return promised[name](target, data, ...rest)
    }
  }
  fs.openSync = (path, ...rest) => { const fd = real.openSync(path, ...rest); names.set(fd, nameOf(path)); return fd }
  fs.open = (path, ...rest) => {
    const done = rest.at(-1)
    return real.open(path, ...rest.slice(0, -1), (error, fd) => { if (!error) names.set(fd, nameOf(path)); done(error, fd) })
  }
  // A write a descriptor takes says what it wrote.
  fs.writeSync = (fd, ...rest) => { const wrote = real.writeSync(fd, ...rest); note(nameOf(fd), "file", wrote, site()); return wrote }
  fs.write = (fd, ...rest) => { const from = site(); const done = rest.at(-1); return real.write(fd, ...rest.slice(0, -1), (error, wrote, data) => { note(nameOf(fd), "file", wrote ?? 0, from); done(error, wrote, data) }) }
  fs.writev = (fd, ...rest) => { const from = site(); const done = rest.at(-1); return real.writev(fd, ...rest.slice(0, -1), (error, wrote, data) => { note(nameOf(fd), "file", wrote ?? 0, from); done(error, wrote, data) }) }
  // A copy writes the whole file, `COPYFILE_FICLONE` too on macOS.
  fs.copyFileSync = (from, to, ...rest) => { real.copyFileSync(from, to, ...rest); note(nameOf(to), "copy", fileSize(nameOf(to)), site()) }
  fs.promises.copyFile = async (from, to, ...rest) => { const at = site(); await promised.copyFile(from, to, ...rest); note(nameOf(to), "copy", fileSize(nameOf(to)), at) }
  let handles = false
  fs.promises.open = async (path, ...rest) => {
    const handle = await promised.open(path, ...rest)
    names.set(handle.fd, nameOf(path))
    if (!handles) {
      handles = true
      const methods = Object.getPrototypeOf(handle)
      for (const name of ["write", "writev"]) {
        const plain = methods[name]
        methods[name] = async function (...args) { const from = site(); const path = nameOf(this.fd); const result = await plain.apply(this, args); note(path, "file", result.bytesWritten, from); return result }
      }
      for (const name of ["writeFile", "appendFile"]) {
        const plain = methods[name]
        methods[name] = function (data, ...args) { note(nameOf(this.fd), "file", sizeOf(data), site()); return plain.call(this, data, ...args) }
      }
    }
    return handle
  }

  // SQLite: the pages each statement left in the log, and those a checkpoint moved. On the prototypes, since Node keeps
  // the class a module already imported by name.
  const database = sqlite.DatabaseSync.prototype
  const plainPrepare = database.prepare
  const plainExec = database.exec
  const reading = /^\s*(SELECT|EXPLAIN|PRAGMA (?!wal_checkpoint|journal_mode))/i
  /** Each database's file, page size and its log's own statement. @type {WeakMap<sqlite.DatabaseSync, { path: string | null, page: number, noop: sqlite.StatementSync } | null>} */
  const known = new WeakMap()
  /** @param {sqlite.DatabaseSync} db */
  const logOf = (db) => {
    try {
      if (!db.isOpen) return null
      let held = known.get(db)
      if (held === undefined) {
        const path = db.location()
        held = path ? { path, page: Number(plainPrepare.call(db, "PRAGMA page_size").get()?.page_size ?? 4096), noop: plainPrepare.call(db, "PRAGMA wal_checkpoint(NOOP)") } : null
        known.set(db, held)
      }
      const row = held?.noop.get()
      return held && row && Number(row.log) >= 0 ? { ...held, log: Number(row.log), moved: Number(row.checkpointed) } : null
    } catch { return null }
  }
  /** The log as each open transaction found it: it can't be asked inside one. @type {WeakMap<sqlite.DatabaseSync, ReturnType<typeof logOf>>} */
  const began = new WeakMap()
  /** @param {sqlite.DatabaseSync} db @param {string} sql @param {() => unknown} work */
  const measured = (db, sql, work) => {
    if (reading.test(sql) || !db.isOpen) return work()
    const inside = db.isTransaction
    const before = inside ? began.get(db) ?? null : logOf(db)
    if (!inside) began.set(db, before)
    try { return work() } finally {
      const after = db.isOpen && !db.isTransaction ? logOf(db) : null
      if (after && before) {
        const from = `${site()} [${sql.trim().replace(/\s+/g, " ").slice(0, 60)}]`
        const restarted = after.log < before.log
        const start = restarted ? { log: 0, moved: 0 } : before
        // A log emptied was moved into the database first: at most every page still waiting in it.
        if (restarted) note(after.path, "checkpoint", (before.log - before.moved) * after.page, from)
        note(after.path, "log", (after.log - start.log) * (after.page + 24), from)
        note(after.path, "checkpoint", Math.max(0, after.moved - start.moved) * after.page, from)
      }
    }
  }
  /** What a statement was prepared from. @type {WeakMap<sqlite.StatementSync, { db: sqlite.DatabaseSync, sql: string }>} */
  const prepared = new WeakMap()
  database.exec = function (sql) { return measured(this, sql, () => plainExec.call(this, sql)) }
  database.prepare = function (sql, ...rest) {
    const statement = plainPrepare.call(this, sql, ...rest)
    if (!reading.test(sql)) prepared.set(statement, { db: this, sql })
    return statement
  }
  // The last connection to close moves what's left of the log, where it may write: the database's file says whether it did.
  const plainClose = database.close
  database.close = function () {
    const left = logOf(this)
    const stamp = () => { try { return real.statSync(left?.path ?? "").mtimeMs } catch { return 0 } }
    const was = left && left.log > left.moved ? stamp() : null
    plainClose.call(this)
    if (left && was !== null && stamp() !== was) note(left.path, "checkpoint", (left.log - left.moved) * left.page, `${site()} [close]`)
  }
  const statements = sqlite.StatementSync.prototype
  for (const name of ["run", "get", "all"]) {
    const plain = statements[name]
    statements[name] = function (...args) {
      const from = prepared.get(this)
      return from ? measured(from.db, from.sql, () => plain.apply(this, args)) : plain.apply(this, args)
    }
  }
  syncBuiltinESMExports()

  const save = () => { try { real.writeFileSync(join(folder, `${process.pid}-${threadId}.json`), JSON.stringify({ title: process.title, argv: process.argv.slice(1, 3), writes: [...writes.values()] })) } catch { /* The folder is gone: the run is over. */ } }
  setInterval(save, 2_000).unref()
  process.on("exit", save)
}
