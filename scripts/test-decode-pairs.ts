import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { comparePair, PAIRS_FOLDER, type Compared, type Known, type Uncited } from "./decode-compare.ts"
import { rpcPeer, stop } from "./harness-sandbox.ts"
import { FIXTURE_ROOT } from "./native-decoding.ts"
import { PairCoverage } from "./pair-coverage.ts"
import { pairChildProblems } from "./pair-children.ts"

/**
 * Every kept capture/store pair: the live wire through the live decoder and
 * each store through its reader must draw the same, apart from the
 * differences the pair lists with a reason. A capture that resumes also
 * checks the history the harness replayed against the live turns before it.
 * Pairs are recorded from real harness CLIs by
 * `npm run harness:decode-pairs -- <harness> --write`.
 */

// A recheck of the same build must actually exercise its current flows.
{
  assert.throws(() => new PairCoverage("sample", "2.0", ["read"], "missing journal writer"), /cannot verify 2.0: missing journal writer/)
  const proof = new PairCoverage("sample", "2.0", ["read", "resume", "read@1.0"])
  assert.throws(() => proof.check(), /no session flows/)
  assert.throws(() => proof.record("read", "1.0"), /expected 2.0/)
  proof.record("resume", "2.0")
  assert.throws(() => proof.check(), /did not record current flows for 2.0: read/)
  proof.record("read", "2.0")
  proof.check()
}

// One read can hold the end of a prompt's output, its reply and the first output of a turn the harness started.
{
  const update = { method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk" } } }
  const wire = [update, { id: 1, result: { stopReason: "end_turn" } }, update, { id: 2, result: {} }]
  const batch = wire.map((line) => JSON.stringify({ jsonrpc: "2.0", ...line }) + "\n").join("")
  const child = spawn(process.execPath, ["-e", "process.stdin.once('end', () => process.stdout.write(process.argv[1])).resume()", batch])
  const duringPrompt: boolean[] = []
  const peer = rpcPeer(child, {
    jsonrpc: true, timeoutMs: 5000, refusal: "unexpected request",
    received: () => duringPrompt.push(peer.pending("session/prompt")),
  })
  try {
    const replies = [peer.call("session/prompt", {}), peer.call("session/list", {})]
    child.stdin.end()
    await Promise.all(replies)
    assert.deepEqual(duringPrompt, [true, false], "only the update before the prompt reply belongs to the prompt, even with another request pending")
  } finally {
    peer.close()
    await stop(child)
  }
}

const failures: string[] = []
let checked = 0
let stores = 0
let resumes = 0
let replays = 0
let cited = 0
/** Child agents pairs list as kept partial or missing, with why. */
let children = 0

function problems(result: Compared, known: Known, uncited: Uncited = []): string[] {
  return [
    ...result.cited.conflicts,
    ...result.cited.oneSided,
    ...uncited.filter((listed) => !listed.reason).map((listed) => `listed as uncited without a reason: ${listed.marker}`),
    ...result.citedNow.map((listed) => `listed as uncited, but the store now cites it the same as live; drop it: ${listed.marker}`),
    ...result.unexplained.map((difference) => `${difference.side} ${difference.line}`),
    ...known.filter((difference) => !difference.reason).map((difference) => `listed without a reason: ${difference.side} ${difference.line}`),
    ...result.settled.map((difference) => `listed, but both sides now agree; drop it: ${difference.side} ${difference.line}`),
  ]
}

for (const harness of await readdir(FIXTURE_ROOT)) {
  const root = join(FIXTURE_ROOT, harness, PAIRS_FOLDER)
  const names = await readdir(root).catch(() => [])
  for (const name of names) {
    const where = `${harness}/${PAIRS_FOLDER}/${name}`
    const { pair, stores: compared, resumes: resumed, replay } = await comparePair(join(root, name))
    checked++
    resumes += resumed
    const found: string[] = []
    for (const [index, store] of compared.entries()) {
      stores++
      cited += store.cited.agreed
      found.push(...problems(store, pair.stores[index]!.known, pair.stores[index]!.uncited).map((problem) => `${store.reader} ${problem}`))
      // A declared kind the reader doesn't draw yet shows as a listed difference; anything else it couldn't read is a reader to fix.
      for (const record of store.unread.filter((record) => record.reason !== "undrawn"))
        found.push(`${store.reader} store holds ${record.count} ${record.reason} ${record.kind} record${record.count === 1 ? "" : "s"}`)
    }
    if (replay) {
      replays++
      cited += replay.cited.agreed
      found.push(...problems(replay, pair.replay?.known ?? []).map((problem) => `replay ${problem}`))
    } else if (pair.replay) found.push(resumed ? "lists replay differences, but its resume replays nothing" : "lists replay differences, but its capture never resumes")
    const childProblems = await pairChildProblems(join(root, name), pair)
    children += pair.stores.reduce((count, store) => count + (store.children?.length ?? 0), 0)
    found.push(...childProblems)
    if (found.length) failures.push(`✗ ${where} (${pair.harness} ${pair.native.version})\n${found.map((problem) => `    ${problem}`).join("\n")}`)
  }
}

if (failures.length) {
  console.error(`\n${failures.join("\n\n")}\n`)
  console.error("- only the live wire draws it (or, for a replay, only the live turns before it), + only the store or the replay does. Fix the side that is wrong, or list the difference in pair.json with why it stays.")
  process.exit(1)
}
console.log(`PASS: ${checked} captures draw the same as their ${stores} stores${resumes ? `, ${resumes} resumes drawing ${replays} replays the same as the live turns before them` : ""}, ${cited} markers cite the same native record on both sides, and every child agent a store names reads${children ? ` (${children} listed as kept partial or missing)` : ""}`)
