// Starts N OpenCode servers at once through Mako's `startOpenCodeApi`, in a sealed home whose database doesn't exist
// yet, and checks every one of them reaches readiness. Without `OpenCodeFirstStarts`, 2 to 6 of 8 exited with code 1 in
// every run of a measurement on 2.5.1 ("table `account_state` already exists"), as OpenCode migrated the new database
// from each at once; without it here, 2 of 8 failed in one run of three.
//
//   npx tsx scripts/prove-opencode-first-starts-live.ts --opencode <opencode> [--count 8] [--runs 5]
import assert from "node:assert/strict"
import { parseArgs } from "node:util"
import { startOpenCodeApi } from "@mako/host/harnesses/opencode/native-api"
import { OpenCodeServers } from "@mako/host/harnesses/opencode/servers"
import { ProviderLaunchTrace } from "@mako/host/harnesses/provider-launch"
import { sandboxed } from "./harness-sandbox.ts"
import { pointAt } from "./scripted-harness-env.ts"

const { values } = parseArgs({ options: { opencode: { type: "string" }, count: { type: "string", default: "8" }, runs: { type: "string", default: "5" } } })
const command = values.opencode ?? process.env.OPENCODE_BIN_PATH
if (!command) {
  console.log("SKIP: name an OpenCode executable with --opencode")
  process.exit(0)
}
const count = Number(values.count)
for (let run = 1; run <= Number(values.runs); run++) {
  await sandboxed("opencode-first-starts", "opencode", async (sandbox) => {
    const env = { ...sandbox.env }
    // No model is asked: the servers only start.
    await pointAt("opencode", sandbox, "http://127.0.0.1:9", env, "first-starts")
    const servers = new OpenCodeServers()
    const began = performance.now()
    const started = await Promise.allSettled(Array.from({ length: count }, (_, index) => startOpenCodeApi({
      command, cwd: sandbox.project, env, conversationId: `start-${index}`, servers,
      trace: new ProviderLaunchTrace({ provider: "opencode", conversation: `start-${index}` }, { report() {} }),
    })))
    const ms = Math.round(performance.now() - began)
    await Promise.all(started.map((each) => each.status === "fulfilled" ? each.value.close() : undefined))
    const failed = started.flatMap((each) => each.status === "rejected" ? [String(each.reason).slice(0, 200)] : [])
    console.log(`run ${run}: ${count - failed.length} of ${count} started in ${ms} ms${failed.length ? `; ${failed.join(" | ")}` : ""}`)
    assert.equal(failed.length, 0, "every start against a new database reached readiness")
  })
}
console.log(`PASS: ${count} OpenCode servers started at once against a new database, ${values.runs} times`)
