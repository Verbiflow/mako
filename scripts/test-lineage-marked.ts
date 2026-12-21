import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { lineageMarked, markedOrOwned, markedProcesses } from "@mako/host/base/marked-processes"
import { processTable } from "@mako/host/base/process-lineage"

/*
 * Runs an agent's shell started, found by lineage from the harness process the host started (`lineageMarked`), with
 * real processes: on macOS 26 `ps -E` hides the environment of Apple's own programs (`/bin/sh`, `/bin/sleep`), so the
 * `MAKO_SESSION_ID` marker alone misses a run whose processes are theirs and `AgentRuns` never saw it. A "harness"
 * leads its own group and starts an "agent CLI" child and an orphan its shell left behind that keeps
 * the group; each is marked with the harness's Session, and a process outside it isn't.
 */

const SESSION = "5e55a7e0-0000-4000-8000-000000000001"
const signal = AbortSignal.timeout(30_000)
// The harness: its own group, as the host starts one. Its shell leaves an orphan in the group, then waits on a CLI.
const harness = spawn("/bin/sh", ["-c", "(sleep 61 &) ; sh -c 'sleep 62' & wait"], { detached: true, stdio: "ignore", env: { ...process.env, MAKO_SESSION_ID: SESSION } })
const outside = spawn("/bin/sleep", ["63"], { stdio: "ignore" })
try {
  const pid = harness.pid!
  // Its tree as `ps` lists it once the shells have started their sleeps.
  let tree: number[] = []
  for (let tries = 0; tries < 50; tries += 1) {
    const table = await processTable(signal)
    tree = [...table.entries()].filter(([each, row]) => each !== pid && row.pgid === pid).map(([each]) => each)
    if (tree.length >= 2) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.ok(tree.length >= 2, `the harness's group holds its CLI and the orphan: ${tree.join(" ")}`)
  const table = await processTable(signal)
  const orphan = tree.find((each) => table.get(each)?.ppid !== pid && !tree.includes(table.get(each)!.ppid))
  assert.ok(orphan, "one of them has left its parent behind and stays only by its group")

  const found = await lineageMarked([{ pid, session: SESSION }], signal)
  const marked = new Map(found.map((each) => [each.pid, each.value]))
  assert.equal(marked.get(pid), SESSION, "the harness itself, as its own marker says")
  for (const each of tree) assert.equal(marked.get(each), SESSION, `${each}, under the harness or in its group`)
  assert.equal(marked.get(orphan), SESSION, "the orphan, by its group")
  assert.equal(marked.has(outside.pid!), false, "a process outside it is no one's")
  assert.equal(marked.has(process.pid), false, "nor the host's own")
  assert.deepEqual(await lineageMarked([], signal), [], "no harness, nothing marked")

  // Both ways together: what the environment reads keeps its word, the rest come by lineage.
  const both = await markedOrOwned("MAKO_SESSION_ID", [{ pid, session: SESSION }], signal)
  for (const each of [pid, ...tree]) assert.equal(both.find((entry) => entry.pid === each)?.value, SESSION)
  const byEnvironment = await markedProcesses("MAKO_SESSION_ID", signal)
  console.log(`lineage marked: ${found.length} processes under the harness; the environment read ${byEnvironment.filter((each) => each.value === SESSION).length} of them on this system`)
} finally {
  for (const each of [harness, outside]) each.kill("SIGKILL")
  try { process.kill(-harness.pid!, "SIGKILL") } catch { /* the group is gone */ }
}
console.log("lineage marked: ok")
