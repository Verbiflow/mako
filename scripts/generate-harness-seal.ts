/**
 * Writes `scripts/lib/harness-seal.json`: what the launch guard's seal reads to keep a test off the person's accounts
 * (`scripts/lib/harness-seal.mjs`), from each harness's own declarations (`runsAs.folders`, `noAccount` and
 * `accountVariables`) and the host's runtime variables. Generated, so the seal works before the host is built and a
 * test needs no build; `--check` fails when it's stale, as `generate-host-inputs.mjs --check` does for its files.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { MAKO_RUNTIME_ENV } from "@mako/host/base/child-environment"
import { HARNESSES } from "@mako/host/harnesses/harness-list"
import type { HarnessFolder, NoAccountEntry } from "@mako/host/harnesses/sealed-launch"

export const SEAL_FILE = join(import.meta.dirname, "lib", "harness-seal.json")

/** Each entry once by its variable: two harnesses that declare one must declare it alike. */
function byVariable<Entry extends { variable: string }>(entries: readonly Entry[], what: string): Entry[] {
  const seen = new Map<string, Entry>()
  for (const entry of entries) {
    const earlier = seen.get(entry.variable)
    if (earlier && JSON.stringify(earlier) !== JSON.stringify(entry)) throw new Error(`Two harnesses declare ${what} ${entry.variable} differently: ${JSON.stringify(earlier)} and ${JSON.stringify(entry)}`)
    seen.set(entry.variable, entry)
  }
  return [...seen.values()].sort((a, b) => a.variable.localeCompare(b.variable))
}

export function sealDeclarations() {
  const folders: HarnessFolder[] = byVariable(HARNESSES.flatMap(({ runsAs }) => runsAs.folders), "the folder")
  const noAccount: NoAccountEntry[] = byVariable(HARNESSES.flatMap(({ runsAs }) => runsAs.noAccount ?? []), "the entry")
  const both = folders.map(({ variable }) => variable).filter((variable) => noAccount.some((entry) => entry.variable === variable))
  if (both.length) throw new Error(`${both.join(", ")} is declared both as a folder and as a noAccount entry`)
  return {
    generated: "npm run generate:host-inputs (scripts/generate-harness-seal.ts) writes this from each harness's runs-as.ts",
    folders,
    noAccount,
    accountVariables: HARNESSES.map(({ provider, runsAs }) => ({ harness: provider, source: runsAs.accountVariables.source, flags: runsAs.accountVariables.flags })),
    runtimeVariables: [...MAKO_RUNTIME_ENV],
  }
}

if (import.meta.main) {
  const text = `${JSON.stringify(sealDeclarations(), null, 2)}\n`
  if (process.argv.includes("--check")) {
    let written = ""
    try { written = readFileSync(SEAL_FILE, "utf8") } catch { /* missing is stale */ }
    if (written !== text) throw new Error("scripts/lib/harness-seal.json is stale. Run npm run generate:host-inputs.")
    console.log("The seal's declarations verified")
  } else {
    writeFileSync(SEAL_FILE, text)
    console.log("The seal's declarations generated")
  }
}
