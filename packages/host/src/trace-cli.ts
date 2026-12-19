import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { syncdLogPath } from "@mako/sessions/process-log"
import { errorMessage } from "./base/error-message.js"
import { formatTrace, mergeTraces, readTrace, traceRefusal } from "./base/log-trace.js"
import { TraceAnswerSchema, type TraceAnswer, type TraceDevice, type TraceLine, type TraceQuery } from "./contracts/log-trace.js"
import { appDataFolder, invokeRuntime, runtimeDataRoot, runtimeLocation } from "./transport/index.js"

const USAGE = `Usage: mako-host trace [<id>] [--area <area>] [--since <when>] [--until <when>] [--here] [--json]
                       [--profile <name> | --data-root <dir>] [--files] [--with <device>=<log file> …]

Every log line naming <id> (a correlation id, or a Thread, conversation, session or
device id), or one area's lines, from this device and the person's other paired
desktops that are online, in one timeline by each device's clock. Read-only.

  <id>                 what to follow; 8 characters at least
  --area <area>        only this area's lines (a line's scope: calls, gateway, sync…)
  --since, --until     a window: an ISO time, or a span back from now (90m, 6h, 3d);
                       an id's defaults to every day kept, an area's to the last hour
  --here               this device only
  --files              read this device's log files directly, without asking the host
  --with <d>=<file>    add another device's log as a file (one copied from a device
                       whose Mako is older than traces), named <d> in the timeline
  --json               the answer as JSON, for a script`

const UNIT_MS = new Map([["s", 1_000], ["m", 60_000], ["h", 3_600_000], ["d", 86_400_000]])

/** `90m`, `6h`, `3d` back from `now`, or an ISO time, in ms. */
export function traceTime(text: string | undefined, now: number): number | undefined {
  if (text === undefined) return undefined
  const span = /^(\d+(?:\.\d+)?)(s|m|h|d)$/.exec(text)
  if (span) return now - Number(span[1]) * (UNIT_MS.get(span[2] ?? "") ?? 0)
  const at = Date.parse(text)
  if (Number.isNaN(at)) throw new Error(`${text} is neither a time nor a span like 6h`)
  return at
}

/** Prints a trace, and returns the process's exit code. */
export async function traceCommand(args: string[]): Promise<number> {
  const { values: options, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      area: { type: "string" },
      since: { type: "string" },
      until: { type: "string" },
      here: { type: "boolean", default: false },
      files: { type: "boolean", default: false },
      with: { type: "string", multiple: true, default: [] },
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
  const now = Date.now()
  const since = traceTime(options.since, now)
  const until = traceTime(options.until, now)
  const query: TraceQuery = {
    ...positionals[0] !== undefined && { id: positionals[0] },
    ...options.area !== undefined && { area: options.area },
    ...since !== undefined && { since },
    ...until !== undefined && { until },
  }
  const refusal = traceRefusal(query)
  if (refusal) {
    console.error(`${refusal}\n\n${USAGE}`)
    return 2
  }
  const env = { ...process.env, MAKO_PROFILE: options.profile ?? process.env.MAKO_PROFILE ?? "", MAKO_DATA_ROOT: options["data-root"] ?? process.env.MAKO_DATA_ROOT }
  const dataRoot = runtimeDataRoot(appDataFolder(env), env)
  let answer: TraceAnswer | undefined
  let note: string | undefined
  if (!options.files) {
    try {
      answer = TraceAnswerSchema.parse(await invokeRuntime(runtimeLocation(dataRoot).socket, `trace:${randomUUID()}`, "mako:trace", [{ ...query, devices: options.here ? "here" : "all" }], 1, { timeoutMs: 60_000 }))
    } catch (error) {
      // No host running, or one from before traces: this device's files are read here, and nothing else is reached.
      note = `the host didn't answer (${errorMessage({ error }).slice(0, 120)}), so this device's log files were read directly`
    }
  }
  if (!answer) {
    const read = await readTrace([{ path: join(dataRoot, "logs", "host.log"), source: "host" }, { path: syncdLogPath(), source: "syncd" }], query, { now })
    answer = { lines: mergeTraces([{ device: "here", lines: read.lines }]), devices: [{ name: "here", outcome: "read", lines: read.lines.length }], truncated: read.truncated }
  }
  const added: { device: string; lines: TraceLine[] }[] = []
  for (const each of options.with) {
    const [device, file] = splitOnce(each)
    if (!device || !file) throw new Error(`--with takes <device>=<log file>, not ${each}`)
    const read = await readTrace([{ path: file, source: "host" }], query, { now })
    added.push({ device, lines: read.lines })
    answer.devices.push({ name: device, outcome: "read", reason: "from a file", lines: read.lines.length } satisfies TraceDevice)
  }
  const lines = added.length ? mergeTraces([...groupByDevice(answer.lines), ...added]) : answer.lines
  if (options.json) {
    console.log(JSON.stringify({ ...answer, lines }, null, 2))
    return 0
  }
  if (note) console.error(`# ${note}`)
  console.log(formatTrace(lines, answer.devices))
  const counts = answer.devices.map((device) => `${device.name} ${device.outcome === "read" ? `${device.lines ?? 0} lines` : device.outcome}`).join(", ")
  console.error(`# ${lines.length} lines${answer.truncated ? " (the newest; more matched)" : ""}: ${counts}`)
  return 0
}

function splitOnce(text: string): [string, string] | [] {
  const at = text.indexOf("=")
  return at > 0 ? [text.slice(0, at), text.slice(at + 1)] : []
}

function groupByDevice(lines: readonly TraceLine[]): { device: string; lines: TraceLine[] }[] {
  const by = new Map<string, TraceLine[]>()
  for (const line of lines) {
    const device = line.device ?? "here"
    by.set(device, [...(by.get(device) ?? []), line])
  }
  return [...by].map(([device, each]) => ({ device, lines: each }))
}
