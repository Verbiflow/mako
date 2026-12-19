/**
 * What a log would have been under today's budget (`docs/tracing.md`): replays each line of the files given, by its own
 * time, through `LogBudget` and the read classification, and prints the bytes written before and after, by logger.
 * Reads the files only.
 *
 *   npx tsx scripts/measure-log-volume.ts <host.log> [<host.log.1> …]
 */
import { readFile } from "node:fs/promises"
import { gzipSync } from "node:zlib"
import { z } from "zod"
import { formatLogLine, LOG_KEEP_BYTES, LOG_KEEP_DAYS, LOG_MAX_BYTES, type LogFields } from "@mako/sessions/process-log"
import { LogBudget } from "@mako/host/base/log-budget"
import { callChanges } from "@mako/host/transport/callers"

const files = process.argv.slice(2)
if (!files.length) {
  console.error("usage: measure-log-volume <host.log> [more logs, oldest first]")
  process.exit(2)
}
const LevelSchema = z.enum(["info", "warn", "error"])
const LINE = /^(\S+) (info|warn|error)\s+(\S+) (.*)$/
const FIELD = /\s([A-Za-z][\w.-]*)=("(?:[^"\\]|\\.)*"|\S*)/g

let clock = 0
let first = Number.NaN
const budget = new LogBudget({ now: () => clock })
const before = new Map<string, number>()
const after = new Map<string, number>()
let kept = ""
let total = 0
const add = (map: Map<string, number>, key: string, bytes: number) => map.set(key, (map.get(key) ?? 0) + bytes)

for (const file of files) {
  for (const text of (await readFile(file, "utf8")).split("\n")) {
    if (!text) continue
    const bytes = Buffer.byteLength(text) + 1
    total += bytes
    const found = LINE.exec(text)
    if (!found) {
      kept += `${text}\n`
      continue
    }
    const [, at = "", written = "", scope = "", rest = ""] = found
    const level = LevelSchema.parse(written)
    clock = Date.parse(at)
    if (Number.isNaN(first)) first = clock
    const start = rest.search(/\s[A-Za-z][\w.-]*=/)
    const message = start < 0 ? rest : rest.slice(0, start)
    const fields: LogFields = {}
    for (const [, key = "", value = ""] of (start < 0 ? "" : rest.slice(start)).matchAll(FIELD)) {
      const plain = value.startsWith("\"") ? z.string().parse(JSON.parse(value)) : value
      fields[key] = /^\d+(\.\d+)?$/.test(plain) ? Number(plain) : plain
    }
    const logger = `${level} ${scope} ${message.slice(0, 40)}`
    add(before, logger, bytes)
    if (scope === "calls" && message === "a call changed something" && fields.method !== undefined && !callChanges(String(fields.method))) continue
    const admitted = budget.admit({ level, scope, message, fields })
    if (admitted.before) {
      const summary = formatLogLine(new Date(clock), admitted.before.level, admitted.before.scope, admitted.before.message, admitted.before.fields)
      kept += summary
      add(after, `${admitted.before.level} ${admitted.before.scope} ${admitted.before.message.slice(0, 40)}`, Buffer.byteLength(summary))
    }
    if (!admitted.write) continue
    kept += `${text}\n`
    add(after, logger, bytes)
  }
}
for (const summary of budget.due(true)) kept += formatLogLine(new Date(clock), summary.level, summary.scope, summary.message, summary.fields)

const keptBytes = Buffer.byteLength(kept)
const mb = (bytes: number) => `${(bytes / 1_048_576).toFixed(2)} MB`
const compressed = gzipSync(kept).length
console.log(`before: ${mb(total)}; after: ${mb(keptBytes)} (${Math.round((1 - keptBytes / total) * 100)}% less); compressed as a rotation is: ${mb(compressed)}`)
// What the days kept would hold at this rate, for a whole day as busy as these hours: compressed rotations and the
// current file at its bound.
const hours = (clock - first) / 3_600_000
const daily = (compressed / hours) * 24
const kept14 = daily * LOG_KEEP_DAYS + LOG_MAX_BYTES
console.log(`over ${hours.toFixed(1)} h: ${mb(daily)} a day compressed; ${LOG_KEEP_DAYS} days ${mb(kept14)} of the ${mb(LOG_KEEP_BYTES)} cap (${kept14 <= LOG_KEEP_BYTES ? "fits" : "over: the oldest days go first"})`)
console.log("\nThe loggers that wrote the most before, and what they write now:")
console.table([...before].sort((left, right) => right[1] - left[1]).slice(0, 15).map(([logger, bytes]) => ({ logger, before: mb(bytes), after: mb(after.get(logger) ?? 0) })))
