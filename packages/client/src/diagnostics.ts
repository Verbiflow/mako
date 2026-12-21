import { homedir } from "node:os"
import { parseArgs } from "node:util"
import { userRootFor } from "@mako/host/base/host-environment"
import { logsRoot } from "@mako/host/base/host-log"
import { readToolRefusals, refusalTallyText, tallyToolRefusals } from "@mako/host/base/tool-refusals"
import { appDataFolder, runtimeDataRoot } from "@mako/host/transport/service"
import { readCorrections, readFriction, type CorrectionsReading, type FrictionReading } from "@mako/host/workspaces/agent-friction"
import { looseEndsText, printedLooseEnds, readLooseEnds, type PrintedLooseEnds } from "@mako/host/workspaces/loose-ends"
import { ghLooseEndsGitHub } from "@mako/host/workspaces/loose-ends-github"
import { readMemoryTidy, type MemoryTidyReading } from "@mako/host/workspaces/memory-tidy"

export const DIAGNOSTICS_HELP = `  mako diagnostics refusals [--since <n>h|<n>d] [--json]
                    The mako tool calls agents had refused or failed (the mako server's and this command's), by tool
                    and why, with how many were made again straight after and how many of those then went. From the
                    host's tool-refusals.jsonl; no argument's value is kept. --since defaults to 24h.
  mako diagnostics loose-ends [--offline] [--json]
                    Work left behind on this device: quiet Threads with unsaved worktree changes, Fins that ended
                    failed or blocked, asks a day old, last turns that failed, pull requests with failing checks, and
                    merged worktrees still here; and, from GitHub through gh, the Threads' pull requests with review
                    comments waiting on an answer, changes requested or merge conflicts, within a day's budget and
                    conditionally, so an unchanged pull request costs nothing. --offline asks GitHub nothing. Exits 1
                    when there are none.
  mako diagnostics corrections [--since <n>h|<n>d] [--json]
                    The times the person corrected an agent: a steer in a turn's first minutes, or a message after a
                    turn starting no, don't, I said, again or wrong. --since defaults to 7d.
  mako diagnostics friction [--since <n>h|<n>d] [--json]
                    Refusals and corrections together; exits 1 below 5 refusals and 3 corrections. --since defaults
                    to 7d.
  mako diagnostics memories [--json]
                    The lessons agents kept for you on this device that look alike: groups that may say the same
                    thing, or where one may replace another. Read only; exits 1 when there are none.`

/** `--since`'s span in ms: `36h`, `2d`, or hours as a bare number. */
export function sinceSpan(said: string | undefined, fallback = 24 * 3_600_000): number {
  if (said === undefined) return fallback
  const match = /^(\d+(?:\.\d+)?)([hd]?)$/.exec(said.trim())
  if (!match) throw new Error(`--since takes hours or days, such as 24h or 3d, not ${said}`)
  return Number(match[1]) * (match[2] === "d" ? 24 : 1) * 3_600_000
}

const WEEK = 7 * 24 * 3_600_000

/** `mako diagnostics <read>`: what this computer's host kept, read from its files; the host needn't be running. */
export async function diagnosticsMain(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { since: { type: "string" }, json: { type: "boolean" }, offline: { type: "boolean" }, help: { type: "boolean", short: "h" } } })
  const [, read] = positionals
  if (values.help || read === undefined) return void process.stdout.write(`${DIAGNOSTICS_HELP}\n`)
  const until = Date.now()
  const appData = appDataFolder()
  const dataRoot = runtimeDataRoot(appData, process.env)
  const print = (json: ReturnType<typeof tallyToolRefusals> | PrintedLooseEnds | CorrectionsReading | FrictionReading | MemoryTidyReading, text: string): void => void process.stdout.write(`${values.json ? JSON.stringify(json) : text}\n`)
  switch (read) {
    case "refusals": {
      const since = until - sinceSpan(values.since)
      const tallies = tallyToolRefusals(await readToolRefusals(logsRoot(dataRoot), since), since, until)
      return print(tallies, refusalTallyText(tallies))
    }
    case "loose-ends": {
      const reading = await readLooseEnds({ userRoot: userRootFor({ dataRoot, appData, home: homedir() }), dataRoot, now: until, ...(!values.offline && { github: ghLooseEndsGitHub() }) })
      print(printedLooseEnds(reading), looseEndsText(reading))
      // A gate's exit 1: nothing to look at.
      if (!reading.items.length) process.exitCode = 1
      return
    }
    case "corrections": {
      const reading = await readCorrections(dataRoot, until - sinceSpan(values.since, WEEK), until)
      return print(reading, `${reading.count} correction${reading.count === 1 ? "" : "s"} since ${reading.since}${reading.threads.length ? `\n${reading.threads.map((each) => `${each.count}  ${each.conversation}`).join("\n")}` : ""}`)
    }
    case "friction": {
      const reading = await readFriction(dataRoot, until - sinceSpan(values.since, WEEK), until)
      print(reading, `${reading.refused} refused calls and ${reading.corrections} corrections since ${reading.since}: ${reading.enough ? "worth a look" : "below the bar"}`)
      if (!reading.enough) process.exitCode = 1
      return
    }
    case "memories": {
      const reading = await readMemoryTidy(userRootFor({ dataRoot, appData, home: homedir() }))
      print(reading, `${reading.kept} lesson${reading.kept === 1 ? "" : "s"} kept; ${reading.groups.length ? `${reading.groups.length} group${reading.groups.length === 1 ? "" : "s"} look alike:\n${reading.groups.map((group) => group.lessons.map((each) => `  ${each.topic}: ${each.lesson}`).join("\n")).join("\n\n")}` : "none look alike"}`)
      if (!reading.groups.length) process.exitCode = 1
      return
    }
    default:
      throw new Error(`no diagnostics ${read}; mako diagnostics --help lists them`)
  }
}
