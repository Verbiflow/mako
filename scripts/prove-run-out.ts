import "./lib/scratch-git.mjs"
// When a plan runs out, Mako does what the person's setting says, on the real Claude Code CLI: Mako's live driver runs
// it in a sealed home against the scripted model, which refuses every request as Claude's API refuses one past its
// weekly limit (429, the wire's own error shape, Claude Code's own words). Everything else is the engine's own world
// (`agents-world.ts`): the Apex and the next harness, Codex, are scripted. Nothing leaves this machine and no account is
// used. Three cases, each on a fresh host:
//
//   continue  the Fin moves to Codex by itself; the Apex's transcript says it in one line; nothing asks the person.
//   wait      the Fin stays on Claude Code; one quiet notice says its reset and offers Codex; that press moves it, and
//             nothing more is asked.
//   apex      under ask, the Apex (itself below full access) moves its held Fin with agents_move: no approval, at once.
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-run-out.ts [--case continue|wait|apex]
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs } from "node:util"
import { z } from "zod"
import { installClaude } from "@mako/host/harnesses/claude/index"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import type { RunOut } from "@mako/host/contracts/fin-tuning"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed } from "./harness-sandbox.ts"
import { AgentsWorld } from "./lib/agents-world.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel } from "./scripted-model.ts"

const { values } = parseArgs({ options: { case: { type: "string", multiple: true } } })
const Case = z.enum(["continue", "wait", "apex"])
const CASES = z.array(Case).parse(values.case?.length ? values.case : Case.options)
/** Claude Code's own words on 2026-11-30, as its Fins stopped on them. */
const WEEKLY = "You've hit your weekly limit · resets Dec 1 at 1pm (America/Los_Angeles)"
const CATALOGS = Object.fromEntries(["claude", "codex"].map((harness) => [harness, [{ id: harness === "claude" ? "claude-opus-5-5" : "codex-model", label: `${harness} model`, options: [] }]]))

async function waitFor(what: string, done: () => boolean | Promise<boolean>, timeoutMs = 120_000): Promise<void> {
  for (const deadline = Date.now() + timeoutMs; !(await done()); await delay(100)) if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
}

await sandboxed("mako-run-out", "claude", async (sandbox) => {
  let refused = 0
  const model = await scriptedModel({
    reply: () => {
      refused += 1
      return { fail: { status: 429, message: WEEKLY } }
    },
    answers: SCRIPTED_GETS,
  })
  const env = { ...sandbox.env }
  await pointAt("claude", sandbox, model.url, env, "run-out-proof")
  // One refusal is the limit: Claude Code's own retries would only ask the stand-in again.
  Object.assign(env, { CLAUDE_CONFIG_DIR: join(sandbox.home, ".claude"), ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "run-out-proof", CLAUDE_CODE_MAX_RETRIES: "0" })
  for (const key of ["HOME", "CLAUDE_CONFIG_DIR"] as const)
    if (!env[key]?.startsWith(sandbox.home)) throw new Error(`Claude's ${key} is outside its sealed home; nothing was started`)
  const raw = sealedDrivers([installClaude]).get("claude")
  assert.ok(raw, "Claude Code's driver")
  // Whatever account admission hands it, Claude Code launches on the sealed home's settings and the stand-in alone.
  const claude: ProviderLiveDriver = { ...raw, start: (cwd, options) => raw.start(cwd, { ...options, accountLaunch: { ...options.accountLaunch, env: { ...env } } }) }
  const results: string[] = []
  try {
    for (const which of CASES) {
      const runOut: RunOut = which === "continue" ? "continue" : which === "wait" ? "wait" : "ask"
      const world = new AgentsWorld({
        root: join(sandbox.root, which),
        real: { claude },
        runOut: () => runOut,
        accounts: { claude: [{ name: "default" }], codex: [{ name: "default" }] },
        selected: { claude: "default", codex: "default" },
        order: ["claude", "codex"],
        catalogs: CATALOGS,
        script: () => "Done.",
      })
      try {
        const apex = await world.apex("codex", which === "apex" ? "ask" : "auto")
        const started = await world.agents.start(apex.caller, { brief: { objective: "Label the snippets in notes.md" }, name: "labels", harness: "claude", clientKey: "labels", cwd: world.root })
        assert.ok(!("refused" in started) && started.conversation, JSON.stringify(started))
        const fin = started.conversation
        const harnessOf = () => world.live.session(fin)?.harness
        const notice = () => world.agents.roster(apex.conversation).find((agent) => agent.child?.limitNotice)?.child?.limitNotice
        const lines = () => (world.live.snapshot(apex.conversation)?.blocks ?? []).flatMap((block) => (block.type === "event" ? [`${block.label}${block.detail ? ` · ${block.detail}` : ""}`] : []))
        const held = () => world.live.snapshot(fin)?.requests.find((request) => request.status === "held" && request.retry?.cause === "rate-limited")
        const stand = () => JSON.stringify({ refused, session: world.live.session(fin), requests: world.live.snapshot(fin)?.requests.map((request) => ({ status: request.status, error: request.error?.slice(0, 300), retry: request.retry })), events: (world.live.snapshot(fin)?.blocks ?? []).flatMap((block) => (block.type === "event" ? [block.label] : [])), apex: lines() })
        const until = (what: string, done: () => boolean, timeoutMs?: number) => waitFor(what, done, timeoutMs).catch((error: Error) => { throw new Error(`${error.message}: ${stand()}`) })
        if (which === "continue") {
          await until("the Fin to go on on Codex by itself", () => harnessOf() === "codex")
          await until("its tree's line", () => lines().some((line) => line.includes("ran out")), 15_000)
          await delay(3_500)
          assert.equal(lines().filter((line) => line.includes("ran out")).length, 1, `one line: ${JSON.stringify(lines())}`)
          assert.equal(world.agents.personAsk(apex.conversation), undefined, "nothing asks the person")
          assert.equal(notice(), undefined, "no notice card")
          assert.equal(world.live.snapshot(apex.conversation)?.permissions?.length ?? 0, 0, "no approval card")
          results.push(`continue: Claude Code refused ${refused}× with its weekly limit; the Fin went on on Codex by itself; the Apex's transcript: ${JSON.stringify(lines().filter((line) => /ran out|moved/i.test(line)))}; nothing asked`)
        } else {
          await until("the Fin held for its reset", () => held() !== undefined)
          await until("the tree's notice", () => notice()?.waiting?.count === 1, 15_000)
          const wait = held()!
          assert.equal(harnessOf(), "claude", "it waits where it was")
          assert.equal(notice()!.waiting!.at, wait.retry!.until, "the notice names the reset its wait has")
          assert.equal(notice()!.waiting!.resets, true)
          assert.equal(world.agents.personAsk(apex.conversation), undefined, "a notice asks nothing")
          const said = `notice "${notice()!.line}", resets ${new Date(notice()!.waiting!.at).toISOString()}`
          if (which === "wait") {
            const next = await world.agents.limitMoves.nextPlace(apex.conversation, notice()!.id)
            assert.equal(next?.label, "Codex", "with the next place")
            assert.equal(await world.agents.limitMoves.continueNext(apex.conversation, randomUUID(), next!.choice), true, "the press is the answer")
            await until("the Fin to go on on Codex", () => harnessOf() === "codex")
            await until("the notice to go", () => notice() === undefined, 15_000)
            assert.equal(world.agents.personAsk(apex.conversation), undefined, "and nothing more is asked")
            results.push(`wait: Claude Code refused with its weekly limit; the Fin waited on Claude Code with ${said}; one press of Continue on Codex moved it; nothing else asked`)
          } else {
            const moved = await world.agents.move(apex.caller, { child: "labels", harness: "codex", clientKey: "labels-codex" })
            assert.ok(!("refused" in moved) && moved.moved[0], JSON.stringify(moved))
            await until("the Fin to go on on Codex", () => harnessOf() === "codex")
            await until("the notice to go", () => notice() === undefined, 15_000)
            assert.equal(world.agents.personAsk(apex.conversation), undefined, "nothing asked the person")
            assert.equal(world.live.snapshot(apex.conversation)?.permissions?.length ?? 0, 0, "no approval card")
            results.push(`apex: under ask, ${said}; the Apex at "ask" access moved it with agents_move (${moved.moved[0].state}), with no approval and nothing asked`)
          }
        }
        console.log(`PASS ${which}`)
      } finally {
        await world.close()
      }
    }
  } finally {
    await model.close()
    await claude.stop?.()
  }
  for (const result of results) console.log(result)
})
