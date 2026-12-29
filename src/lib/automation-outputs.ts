import type { AutomationOutput, AutomationRun } from "@mako/host/contracts/automations"

export interface FileVersion {
  output: AutomationOutput
  previous?: AutomationOutput
}

/** A kept receipt supersedes the run's queued copy. The account numbers all names in a series together. */
export function outputHistory(runs: readonly AutomationRun[], account: readonly AutomationOutput[]) {
  const unique = new Map<string, AutomationOutput>()
  for (const output of [...runs.flatMap(run => run.outputs ?? []), ...account]) {
    const key = JSON.stringify([output.series, output.occurrence, output.name])
    unique.set(key, output)
  }
  const byRun = new Map<string, FileVersion[]>()
  const latest = new Map<string, AutomationOutput>()
  for (const output of [...unique.values()].sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0))) {
    const key = JSON.stringify([output.series, output.name])
    const files = byRun.get(output.occurrence) ?? []
    files.push({ output, previous: latest.get(key) })
    byRun.set(output.occurrence, files)
    if (output.state === "kept" && output.revision) latest.set(key, output)
  }
  const known = new Set(runs.map(run => run.occurrence))
  const other = [...byRun].filter(([occurrence]) => !known.has(occurrence)).sort(([,a], [,b]) => b[0]!.output.at - a[0]!.output.at)
  return { byRun, other }
}

export const OUTPUT_PREVIEW_BYTES = 128 * 1024

/** Keep even active HTML as plain source. Bound both decoding work and the number of lines a diff can draw. */
export function outputSource(bytes: Uint8Array): string | undefined {
  if (bytes.length > OUTPUT_PREVIEW_BYTES) return undefined
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    if (!text.includes("\0") && text.split("\n", 1001).length <= 1000) return text
  } catch {
    return undefined
  }
  return undefined
}
