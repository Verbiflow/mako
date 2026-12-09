import { existsSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { FINGERPRINT_FILE, liveSurfaces, nextRecord, readRecorded, writeRecorded } from "./lib/protocol-fingerprint.ts"
import { STABLE_FILE, publicApiNames, readStable, stableVerdict, writeStable } from "./lib/public-api-names.ts"

/**
 * `npm run protocol:record`: writes each wire surface's fingerprint (`packages/protocol/protocol-fingerprint.json`)
 * after its version was raised, or with `--compatible "<why, and the test that proves it>"` for a change every build
 * out there still reads. `--promote` makes the public API's `experimental_` names that lost their prefix part of v1's
 * promise (`packages/protocol/stable-public-api.json`); a promised name is never taken away.
 */
const root = fileURLToPath(new URL("..", import.meta.url))
const { values } = parseArgs({ options: { compatible: { type: "string" }, promote: { type: "boolean" } } })

const recorded = existsSync(join(root, FINGERPRINT_FILE)) ? readRecorded(root) : {}
const { record, refused, notes } = nextRecord(recorded, await liveSurfaces(root), values.compatible)
writeRecorded(root, record)
for (const note of notes) console.log(note)
if (!notes.length) console.log("Every wire surface stands as recorded.")

const live = publicApiNames()
if (!existsSync(join(root, STABLE_FILE))) {
  writeStable(root, stableVerdict([], live).unmarked)
  console.log(`public API: recorded ${STABLE_FILE}`)
} else {
  const { unmarked, removed } = stableVerdict(readStable(root), live)
  if (removed.length) {
    console.error(`public API: v1 promised these and they're gone: ${removed.join(", ")}. Put them back; a promised name stays for v1.`)
    process.exitCode = 1
  } else if (values.promote && unmarked.length) {
    writeStable(root, [...readStable(root), ...unmarked])
    console.log(`public API: promoted ${unmarked.join(", ")}`)
  } else if (unmarked.length) {
    console.error(`public API: not promised and not experimental_: ${unmarked.join(", ")}. Name each experimental_<name>, or promote it with --promote.`)
    process.exitCode = 1
  }
}
if (refused.length) process.exitCode = 1
