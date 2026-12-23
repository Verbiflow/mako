import assert from "node:assert/strict"
import { appendFile, writeFile } from "node:fs/promises"

// What every harness's mid-turn resume test checks: a decode continued from where an earlier one of a shorter record
// said it can start again (`Thread.resume`) holds, with that read's entries before the point, exactly what a whole
// decode of the longer record holds, at every cut and through a chain of continuations, as a view of a Session at
// work is kept (`ViewCache.continued`). Each harness's own test writes its records (`claude-resume.mjs`).

/** A seeded generator, so a failure names a cut that fails again. */
export const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let value = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
  return ((value ^ (value >>> 14)) >>> 0) / 4294967296
}

/** Entries as JSON, each: the first that differs is the failure, not the whole conversation. */
export function same(got, want, why) {
  const a = got.map((entry) => JSON.stringify(entry))
  const b = want.map((entry) => JSON.stringify(entry))
  const at = a.findIndex((entry, index) => entry !== b[index])
  if (at < 0 && a.length === b.length) return
  const index = at < 0 ? Math.min(a.length, b.length) : at
  assert.fail(`${why}: entry ${index} of ${b.length} differs (${a.length} continued)\n  continued: ${a[index]?.slice(0, 600)}\n  whole:     ${b[index]?.slice(0, 600)}`)
}

export const text = (rows) => rows.map((row) => (typeof row === "string" ? row : JSON.stringify(row)) + "\n").join("")

/**
 * Checks `provider` at every cut `cuts` names (byte offsets of the record `body`): a whole read of the record up to
 * the cut, then `readFrom` its resume point once the rest is written, against a whole read of the record. Returns how
 * many bytes each continued decode read, to show they read only what came after the point.
 */
export async function checkCuts(label, provider, path, body, cuts) {
  await writeFile(path, body)
  const whole = (await provider.read(path)).entries
  const reread = []
  let resets = 0
  for (const cut of cuts) {
    await writeFile(path, body.subarray(0, cut))
    const first = await provider.read(path)
    assert.ok(first, `${label}: the record cut at ${cut} reads`)
    await appendFile(path, body.subarray(cut))
    if (!first.resume) {
      resets++
      continue
    }
    const tail = await provider.readFrom(path, first.resume, first.entries[first.resume.entry - 1]?.id)
    if (!tail) {
      resets++
      continue
    }
    same([...first.entries.slice(0, first.resume.entry), ...tail.entries], whole, `${label}: continued from the record cut at byte ${cut} (resumed at byte ${first.resume.byte}, entry ${first.resume.entry})`)
    reread.push(cut - first.resume.byte)
  }
  return { reread, resets }
}

/**
 * A record grown `steps` at a time, kept as a view is: each decode continued from the last one's point. Every
 * continuation equals a whole read of the record so far. Returns the bytes each continuation read before the cut.
 */
export async function checkChain(label, provider, path, body, steps, every) {
  await writeFile(path, body.subarray(0, steps[0]))
  let { entries, resume } = await provider.read(path)
  const behind = []
  for (const [step, cut] of steps.slice(1).entries()) {
    await appendFile(path, body.subarray(steps[step], cut))
    const tail = resume && (await provider.readFrom(path, resume, entries[resume.entry - 1]?.id))
    // A whole read of each `every`th and the last, which a continuation holds the same as.
    const whole = !tail || step % every === 0 || step === steps.length - 2 ? await provider.read(path) : undefined
    if (tail) {
      entries = [...entries.slice(0, resume.entry), ...tail.entries]
      if (whole) same(entries, whole.entries, `${label}: continued from byte ${resume.byte} to byte ${cut}`)
      behind.push(cut - resume.byte)
      resume = tail.resume
    } else {
      behind.push(cut)
      ;({ entries, resume } = whole)
    }
  }
  return behind
}


/** Every line's end in `body`, `lines` of them at random if fewer, and some cuts inside lines, which a decode leaves for the next. */
export function cutsOf(body, seed, lines = Infinity, inside = 40) {
  let ends = []
  for (let index = body.indexOf(10); index >= 0; index = body.indexOf(10, index + 1)) ends.push(index + 1)
  const next = random(seed)
  if (ends.length > lines) ends = ends.filter(() => next() < lines / ends.length)
  const torn = Array.from({ length: inside }, () => Math.floor(next() * body.length))
  return [...new Set([...ends, ...torn])].filter((cut) => cut > 0 && cut < body.length).sort((a, b) => a - b)
}

/** The middle of `values`, for how far back continued decodes read. */
export const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0
