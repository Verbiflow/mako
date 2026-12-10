import { parseArgs } from "node:util"
import { logsRoot } from "@mako/host/base/host-log"
import { readToolRefusals, refusalTallyText, tallyToolRefusals } from "@mako/host/base/tool-refusals"
import { appDataFolder, runtimeDataRoot } from "@mako/host/transport/service"

export const DIAGNOSTICS_HELP = `  mako diagnostics refusals [--since <n>h|<n>d] [--json]
                    The mako tool calls agents had refused or failed (the mako server's and this command's), by tool
                    and why, with how many were made again straight after and how many of those then went. From the
                    host's tool-refusals.jsonl; no argument's value is kept. --since defaults to 24h.`

/** `--since`'s span in ms: `36h`, `2d`, or hours as a bare number. */
export function sinceSpan(said: string | undefined): number {
  if (said === undefined) return 24 * 3_600_000
  const match = /^(\d+(?:\.\d+)?)([hd]?)$/.exec(said.trim())
  if (!match) throw new Error(`--since takes hours or days, such as 24h or 3d, not ${said}`)
  return Number(match[1]) * (match[2] === "d" ? 24 : 1) * 3_600_000
}

/** `mako diagnostics <read>`: what this computer's host kept, read from its files; the host needn't be running. */
export async function diagnosticsMain(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { since: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" } } })
  const [, read] = positionals
  if (values.help || read === undefined) return void process.stdout.write(`${DIAGNOSTICS_HELP}\n`)
  if (read !== "refusals") throw new Error(`no diagnostics ${read}; mako diagnostics --help lists them`)
  const until = Date.now()
  const since = until - sinceSpan(values.since)
  const logs = logsRoot(runtimeDataRoot(appDataFolder(), process.env))
  const tallies = tallyToolRefusals(await readToolRefusals(logs, since), since, until)
  process.stdout.write(`${values.json ? JSON.stringify(tallies) : refusalTallyText(tallies)}\n`)
}
