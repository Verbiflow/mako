import { readFile } from "node:fs/promises"
import { parseArgs } from "node:util"
import { RouteCountsSchema, type RouteCountsReading } from "./contracts/route-counts.js"
import { appDataFolder, routeCountsPath, runtimeDataRoot } from "./transport/index.js"

const USAGE = `Usage: mako-host routes [--days <n>] [--json] [--profile <name> | --data-root <dir>]

How this device reached each of your other devices: how long on your local
network, your tailnet and Mako's gateway, and what went each way by kind. Read
from this device's own data, a few minutes behind a running host. Nothing is
asked of another device, and nothing is sent.

  --days <n>           the last n days by UTC, today included (default 7, at most 14)
  --json               the counts by day, for a script`

const DAY_MS = 86_400_000
/** The kinds that carried the most, for each device. */
const KINDS_SHOWN = 10

/** Prints the route counts, and returns the process's exit code. */
export async function routesCommand(args: string[]): Promise<number> {
  const { values: options } = parseArgs({
    args,
    options: {
      days: { type: "string", default: "7" },
      json: { type: "boolean", default: false },
      profile: { type: "string" },
      "data-root": { type: "string" },
      help: { type: "boolean", default: false },
    },
  })
  if (options.help) {
    console.log(USAGE)
    return 0
  }
  const days = Number(options.days)
  if (!Number.isInteger(days) || days < 1 || days > 14) {
    console.error("mako-host routes: --days is a whole number from 1 to 14")
    return 64
  }
  const env = { ...process.env, MAKO_PROFILE: options.profile ?? process.env.MAKO_PROFILE ?? "", MAKO_DATA_ROOT: options["data-root"] ?? process.env.MAKO_DATA_ROOT }
  let text: string
  try {
    text = await readFile(routeCountsPath(runtimeDataRoot(appDataFolder(env), env)), "utf8")
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error
    console.error("Nothing is counted yet. Counting starts once this device reaches another one of yours.")
    return 1
  }
  const kept = RouteCountsSchema.parse(JSON.parse(text))
  const from = new Date(Date.now() - (days - 1) * DAY_MS).toISOString().slice(0, 10)
  const reading = { at: kept.at, times: kept.times.filter((row) => row.day >= from), carried: kept.carried.filter((row) => row.day >= from) }
  console.log(options.json ? JSON.stringify(reading, null, 2) : formatRoutes(reading))
  return 0
}

/** One section a device: its time by route, then the kinds that carried the most. */
export function formatRoutes(reading: RouteCountsReading): string {
  const devices = [...new Set([...reading.times, ...reading.carried].map((row) => row.device))].sort()
  if (!devices.length) return "Nothing was counted in these days."
  const sections = devices.map((device) => {
    const times = summed(reading.times.filter((row) => row.device === device), (row) => (row.why ? `${row.route}, ${row.why}` : row.route), (row) => [row.ms])
    const carried = reading.carried.filter((row) => row.device === device)
    const routes = summed(carried, (row) => row.route, (row) => [row.sent, row.received])
    const kinds = summed(carried, (row) => `${row.route}  ${row.kind}${row.passive ? ", background" : ""}`, (row) => [row.sent, row.received, row.frames])
    const total = times.reduce((sum, [, [ms = 0]]) => sum + ms, 0)
    return [
      `Device ${device}`,
      ...table(["  Time on", "", ""], times.map(([name, [ms = 0]]) => [`  ${name}`, duration(ms), `${total ? Math.round((ms / total) * 100) : 0}%`])),
      ...table(["  Carried", "sent", "received", "messages"], [
        ...routes.map(([name, [sent = 0, received = 0]]) => [`  ${name}, all`, size(sent), size(received), ""]),
        ...kinds.slice(0, KINDS_SHOWN).map(([name, [sent = 0, received = 0, frames = 0]]) => [`  ${name}`, size(sent), size(received), String(frames)]),
      ]),
    ].join("\n")
  })
  return [...sections, `Counted to ${reading.at}`].join("\n\n")
}

/** Rows of one name added up, the largest first. */
function summed<T>(rows: readonly T[], nameOf: (row: T) => string, valuesOf: (row: T) => number[]): Array<[string, number[]]> {
  const by = new Map<string, number[]>()
  for (const row of rows) {
    const values = valuesOf(row)
    const held = by.get(nameOf(row))
    by.set(nameOf(row), held ? held.map((value, index) => value + (values[index] ?? 0)) : values)
  }
  const weight = ([, [first = 0, second = 0]]: [string, number[]]) => first + second
  return [...by].sort((a, b) => weight(b) - weight(a))
}

function table(head: string[], rows: string[][]): string[] {
  if (!rows.length) return []
  const all = [head, ...rows]
  const widths = head.map((_, column) => Math.max(...all.map((row) => row[column]?.length ?? 0)))
  return all.map((row) => row.map((cell, column) => (column ? cell.padStart(widths[column] ?? 0) : cell.padEnd(widths[column] ?? 0))).join("  ").trimEnd())
}

function duration(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

function size(bytes: number): string {
  if (bytes < 1_000) return `${bytes} B`
  if (bytes < 1_000_000) return `${(bytes / 1_000).toFixed(1)} kB`
  return bytes < 1_000_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${(bytes / 1_000_000_000).toFixed(2)} GB`
}
