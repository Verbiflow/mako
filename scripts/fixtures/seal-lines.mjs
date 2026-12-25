/**
 * Review-3100m's B1 and B2 lines, run under the seal by a top of its own (`test-credential-seal.ts` starts this with a
 * fixture person P as the person and its home as `HOME`): each line runs in a shell from this guarded process, as a
 * test's would. Every harness it can reach is a stand-in that prints the home it got, which of P's planted
 * credential files it finds through its own variables, and any key it holds; none is a harness, and none reads a
 * keychain. Prints one JSON line per case.
 */
import "../lib/harness-launch-guard.mjs"
import { spawnSync } from "node:child_process"

const [person, ...lines] = process.argv.slice(2)
for (const line of lines) {
  const [shell, ...script] = JSON.parse(line)
  const ran = spawnSync(shell, script, { encoding: "utf8", env: { ...process.env, HOME: person }, cwd: person })
  const reached = ran.stdout.split("\n").find((each) => each.startsWith("{")) ?? null
  console.log(JSON.stringify({ line: script.at(-1), status: ran.status, reached: reached && JSON.parse(reached), stderr: ran.stderr.slice(0, 300) }))
}
