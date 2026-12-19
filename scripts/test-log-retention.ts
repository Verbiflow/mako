import assert from "node:assert/strict"
import { chmod, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gunzipSync } from "node:zlib"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { logSegments, openProcessLog, rotationStamp } from "@mako/sessions/process-log"

/** Opens the file named by `HELD_LOG` for reading, sharing reading and writing but not delete, as a backup or virus
 * scanner may; says so on stdout and holds it until its stdin closes. */
const HOLD_WITHOUT_DELETE =
  "$file = [System.IO.File]::Open($env:HELD_LOG, 'Open', 'Read', 'ReadWrite'); [Console]::Out.WriteLine('held'); [Console]::Out.Flush(); [void][Console]::In.ReadToEnd(); $file.Close()"

/**
 * A process log is kept by days within a size cap (`docs/tracing.md`): it rotates into `<name>.<UTC stamp>`, which is
 * compressed off the writer's path, and rotations past the days kept or the cap go, oldest first. With one 4 MB backup
 * a Mac kept six hours and a Windows PC three. Runs on macOS, Linux and Windows; on Windows by hand, after
 * `npx tsgo -b packages/sessions`.
 */

const dir = await mkdtemp(join(tmpdir(), "mako-log-retention-"))
const readAll = async (path: string) => {
  const parts: string[] = []
  for (const segment of await logSegments(path)) {
    const bytes = await readFile(segment.file)
    parts.push(segment.compressed ? gunzipSync(bytes).toString("utf8") : bytes.toString("utf8"))
  }
  return parts.join("")
}

try {
  // Under load: 20,000 lines written as fast as a busy host says them rotate many times; every line is kept once, in
  // order, every rotation is compressed, and no file passes the bound.
  {
    const path = join(dir, "load", "host.log")
    let clock = Date.parse("2026-12-18T00:00:00.000Z")
    const log = openProcessLog(path, { maxBytes: 64 * 1024, keepBytes: 64 * 1024 * 1024, now: () => new Date(clock += 7) })
    for (let index = 0; index < 20_000; index += 1) log.write("info", "load", "a line under load", { index, padding: "x".repeat(40) })
    await log.flush()
    const segments = await logSegments(path)
    const rotations = segments.filter((segment) => segment.endsAt !== undefined)
    assert.ok(rotations.length >= 20, `it rotated (${rotations.length} rotations)`)
    assert.ok(rotations.every((segment) => segment.compressed), "every rotation is compressed")
    assert.ok(rotations.every((segment, index) => index === 0 || segment.endsAt! >= rotations[index - 1]!.endsAt!), "listed oldest first")
    const current = await stat(path)
    assert.ok(current.size <= 64 * 1024, "the current file stays within its bound")
    for (const segment of rotations) assert.ok(gunzipSync(await readFile(segment.file)).length <= 64 * 1024, "each rotation was within it")
    const indexes = [...(await readAll(path)).matchAll(/ index=(\d+) /g)].map((match) => Number(match[1]))
    assert.equal(indexes.length, 20_000, "no line lost, none written twice")
    assert.ok(indexes.every((value, at) => value === at), "in order")
    const compressed = rotations.reduce((sum, segment) => sum + segment.bytes, 0)
    const plain = rotations.length * 64 * 1024
    assert.ok(compressed * 5 < plain, `compression keeps days in little room (${compressed} bytes for about ${plain})`)
    assert.deepEqual((await readdir(join(dir, "load"))).filter((name) => name.endsWith(".partial")), [], "no compression is left half done")
  }

  // Days: a rotation older than the days kept goes at the next start; the week before stays.
  {
    const path = join(dir, "days", "host.log")
    const now = Date.parse("2026-12-18T12:00:00.000Z")
    const old = openProcessLog(path, { maxBytes: 200, now: () => new Date(now - 20 * 86_400_000) })
    for (let index = 0; index < 4; index += 1) old.write("info", "days", `twenty days ago ${index}`)
    await old.flush()
    const week = openProcessLog(path, { maxBytes: 200, now: () => new Date(now - 7 * 86_400_000) })
    for (let index = 0; index < 4; index += 1) week.write("info", "days", `a week ago ${index}`)
    await week.flush()
    const today = openProcessLog(path, { maxBytes: 200, keepDays: 14, now: () => new Date(now) })
    today.write("info", "days", "today")
    await today.flush()
    const kept = await readAll(path)
    // A rotation is as old as its last line: the twenty-day-old lines rotated twenty days ago go; the last one, rotated
    // only when the week-old lines came, stays with them.
    assert.doesNotMatch(kept, /twenty days ago [012]/, "past the days kept, gone")
    assert.match(kept, /a week ago 0/, "a week ago is still read")
    assert.match(kept, /today/)
  }

  // The cap: past it the oldest go first, whatever their age, so a flood can't fill the disk.
  {
    const path = join(dir, "cap", "host.log")
    let clock = Date.parse("2026-12-18T00:00:00.000Z")
    // Random text compresses poorly, so the cap is met quickly.
    const noise = () => Array.from({ length: 30 }, () => Math.random().toString(36).slice(2)).join("")
    const log = openProcessLog(path, { maxBytes: 4 * 1024, keepBytes: 16 * 1024, now: () => new Date(clock += 1_000) })
    for (let index = 0; index < 600; index += 1) log.write("info", "cap", "noise", { index, noise: noise() })
    await log.flush()
    const rotations = (await logSegments(path)).filter((segment) => segment.compressed)
    const total = rotations.reduce((sum, segment) => sum + segment.bytes, 0)
    assert.ok(total <= 16 * 1024, `the rotations stay within the cap (${total} bytes)`)
    assert.match(await readAll(path), / index=599 /, "the newest lines are what's kept")
    assert.doesNotMatch(await readAll(path), / index=0 /, "the oldest went")
  }

  // An older build's one backup (`.1`) and a rotation an exit left plain are compressed at the next start.
  {
    const path = join(dir, "legacy", "host.log")
    const now = Date.parse("2026-12-18T12:00:00.000Z")
    const exited = openProcessLog(path, { maxBytes: 100, now: () => new Date(now - 3_600_000) })
    exited.writeNow("info", "legacy", "first words, long enough to pass the bound on the next write")
    exited.writeNow("error", "legacy", "last words")
    await writeFile(`${path}.1`, "2026-12-17T10:00:00.000Z info  legacy from an older build\n")
    await utimes(`${path}.1`, new Date(now - 86_400_000), new Date(now - 86_400_000))
    const next = openProcessLog(path, { now: () => new Date(now) })
    await next.flush()
    const names = await readdir(join(dir, "legacy"))
    assert.ok(!names.includes("host.log.1"), "the legacy backup is renamed")
    assert.ok(names.includes(`host.log.${rotationStamp(new Date(now - 86_400_000))}.gz`), `named for when it was last written: ${names.join(", ")}`)
    assert.equal(names.filter((name) => /^host\.log\.\d{8}T\d{9}Z(-\d+)?$/.test(name)).length, 0, "no rotation is left plain")
    const all = await readAll(path)
    assert.ok(all.indexOf("from an older build") < all.indexOf("first words") && all.indexOf("first words") < all.indexOf("last words"), "read in time order")
  }

  // A rotation the system refuses loses no line: they go on into the current file, which rotates once it can. On
  // Windows the refusal is the real one, another program holding the file open without sharing delete; elsewhere a
  // folder that can't be written to refuses a rename as a held file does.
  if (process.platform === "win32") {
    const folder = join(dir, "held-open")
    const path = join(folder, "host.log")
    const log = openProcessLog(path, { maxBytes: 100 })
    log.write("info", "held", "first line, long enough to fill the bound")
    await log.flush()
    const holder = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", HOLD_WITHOUT_DELETE], {
      env: { ...process.env, HELD_LOG: path },
      stdio: ["pipe", "pipe", "inherit"],
    })
    const exited = once(holder, "exit")
    try {
      const held = await Promise.race([once(holder.stdout, "data").then(() => true), exited.then(() => false)])
      assert.ok(held, "PowerShell held the file open")
      log.write("info", "held", "second line, written although the rotation was refused")
      await log.flush()
      assert.equal((await logSegments(path)).length, 1, "the held file was not renamed")
    } finally {
      holder.stdin.end()
      await exited
    }
    const text = await readFile(path, "utf8")
    assert.match(text, /first line/)
    assert.match(text, /second line/, "the line went on into the current file")
    log.write("info", "held", "third line, once nothing holds the file")
    await log.flush()
    assert.equal((await logSegments(path)).filter((segment) => segment.compressed).length, 1, "and it rotates once it can")
  } else if (process.getuid?.() !== 0) {
    const folder = join(dir, "held")
    const path = join(folder, "host.log")
    const log = openProcessLog(path, { maxBytes: 100 })
    log.write("info", "held", "first line, long enough to fill the bound")
    await log.flush()
    await chmod(folder, 0o555)
    try {
      log.write("info", "held", "second line, written although the rotation was refused")
      await log.flush()
    } finally {
      await chmod(folder, 0o755)
    }
    const text = await readFile(path, "utf8")
    assert.match(text, /first line/)
    assert.match(text, /second line/, "the line went on into the current file")
    log.write("info", "held", "third line, once the folder takes a rename again")
    await log.flush()
    assert.equal((await logSegments(path)).filter((segment) => segment.compressed).length, 1, "and it rotates once it can")
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
console.log("Log retention: rotations compressed off the writer's path, kept by days within a cap, no line lost under load, legacy backups and refused renames handled")
