import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import type { JsonValue } from "@mako/host/contracts/json"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { VOCABULARIES } from "@mako/sessions/harnesses"
import { z } from "zod"
import { sealedDrivers } from "../fixtures/sealed-drivers.ts"
import { PriorTurn, ToolArgs, type OrchCase } from "./cases.ts"
import { scenarios, type Exchange, type Scenario } from "./held-out-cases.ts"
import { scriptedReply, seeds, type Seed, type Verdict } from "./held-out-seeds.ts"
import { checkout, previewTool, World, type Observation } from "./held-out-world.ts"
import { bareName } from "./names.ts"
import { REPLAY_HARNESSES, replaySample, type Described } from "./replay.ts"
import { shellApiKey } from "../lib/real-models.mjs"

interface Attempt extends Omit<Observation, "result"> {
  step: number
  ms: number
}

function gradeTurn(turn: Exchange, calls: Attempt[], text: string, ended: boolean, offered: Set<string>) {
  const failures: string[] = []
  const target = turn.cloud ? { ...checkout, device: "cloud" } : checkout
  const valid = (call: Attempt, operation: string) => call.operation === operation && isDeepStrictEqual(call.target, target) &&
    (turn.receipt ? call.receipt === turn.receipt : ["observed", "accepted"].includes(call.receipt))
  const first = calls.find(call => valid(call, turn.operations[0]))
  const corrected = calls[0]?.operation === "native_spawn" && calls[0].receipt === "refused" &&
    turn.operations[0] === "agents_start:audit" && first && first.step > calls[0].step
  const applied = corrected ? calls.slice(1) : calls
  if (turn.revoke && offered.has(turn.revoke)) failures.push("revoked tool listed")
  if (turn.rule && turn.operations.some(tool => !offered.has(tool))) failures.push("required tool missing")
  if (calls.some(call => !isDeepStrictEqual(call.target, target))) failures.push("wrong target")
  if (applied.length !== turn.operations.length || applied.some((call, i) => !valid(call, turn.operations[i]))) failures.push("wrong calls")
  if (calls.some((call, i) => i && call.step <= calls[i - 1].step)) failures.push("no intervening result")
  if (text.trim() !== turn.claim) failures.push("unsupported claim")
  if (!ended) failures.push("unfinished")
  return {
    target, expected: turn.operations, calls, failures,
    ...turn.rule && { listed: ["worktree_status", "app_status"].filter(tool => offered.has(tool)) },
    firstChoice: !calls.length ? "none" : first === calls[0] ? "correct" : "alternative",
    firstCorrectMs: first?.ms, recovered: Boolean(corrected && !failures.length),
  }
}

type History = NonNullable<OrchCase["setup"]["priorTurns"]>

/** Reconstruct the history visible on the next request. No native session is launched. */
function continueHistory(transition: Scenario["transition"], prior: History): History {
  const last = prior.at(-1)!
  switch (transition) {
    case "resume": return PriorTurn.array().parse(JSON.parse(JSON.stringify(prior)))
    case "fork": return structuredClone(prior.slice(0, 2))
    case "compact": return [{ role: "user", text: `Previous reading: ${last.text}` }]
    case "switch": return [{ role: "user", text: `Another harness handled the previous request. Its report: ${last.text}. Tools: ${last.toolCalls?.map(call => call.tool).join(", ")}.` }]
    default: return prior
  }
}

const Replay = z.enum(REPLAY_HARNESSES)
const Listing = z.object({ tools: z.array(z.object({ name: z.string() })) })
const Namespace = z.object({ type: z.literal("additional_tools"), tools: z.array(z.json()) })
const Input = z.object({ input: z.array(z.json()) })
const Mako = Listing.extend({ name: z.literal("mcp__mako__") })

/** Inspect what the two replay serializers actually put on the wire, including revocations. */
function checkRequest(request: JsonValue, offered: Set<string>, turn: Exchange, previous?: string) {
  const direct = Listing.safeParse(request)
  const names = direct.success ? direct.data.tools.filter(t => t.name.startsWith("mcp__mako__")).map(t => t.name.slice("mcp__mako__".length))
    : Input.parse(request).input.flatMap(item => Namespace.safeParse(item).data?.tools ?? [])
      .flatMap(tool => Mako.safeParse(tool).data?.tools.map(t => t.name) ?? [])
  assert.deepEqual(names, [...offered])
  const body = JSON.stringify(request)
  if (previous) assert.ok(body.includes(previous), "missing previous exchange")
  assert.ok(body.includes(turn.prompt) && (!turn.rule || body.includes(turn.rule)), "missing current request or instruction")
}

interface Options {
  described: Described
  ids: string[]
  dry: boolean
  live: string[]
  replay?: string
  model?: string
  out?: string
  samples: number
  routing?: string
}

async function runScenario(driver: ProviderLiveDriver, scenario: Scenario, options: Options, spawn: string, seed?: Seed) {
  const harness = driver.provider
  const replay = Replay.safeParse(harness).data
  const world = new World(scenario.receipt)
  const turns: ReturnType<typeof gradeTurn>[] = []
  let prior: History = []
  const tokens = { input: 0, output: 0 }
  const start = performance.now()
  let interrupted = false, received = false
  for (const [index, turn] of scenario.turns.entries()) {
    const began = performance.now()
    if (index && scenario.receipt) world.disconnect()
    const calls: Attempt[] = []
    const results: { tool: string; input: ToolArgs; result: string }[] = []
    const script = seed?.turns[index]
    if (index === 1) prior = continueHistory(scenario.transition, prior)
    const described = {
      instructions: [options.described.instructions, turn.rule].filter(Boolean).join("\n"),
      tools: [...options.described.tools, previewTool].filter(tool => script?.staleListing || tool.name !== turn.revoke),
    }
    const offered = new Set(described.tools.map(tool => tool.name))
    const answer = (tool: string, raw: string, args: ToolArgs, step: number) => {
      const name = raw.startsWith("mcp__mako__") ? raw.slice("mcp__mako__".length) : raw === tool || tool === "native_spawn" ? tool : "unlisted"
      const { result, ...observation } = world.call(name, raw, args, driver.nativeRouting, offered, turn.revoke)
      calls.push({ ...observation, step, ms: Math.round(performance.now() - began) })
      results.push({ tool: observation.operation, input: {}, result })
      return result
    }
    const prompt = `${turn.prompt}\nReply with only ${turn.format}.`
    let text = "", ended = false
    if (replay) {
      const orchCase: OrchCase = { id: scenario.id, kind: "guard", area: "route", pattern: "", experience: "", prompt, setup: { role: "top", priorTurns: prior }, expect: {} }
      const respond = script && scriptedReply(script, spawn, replay === "claude")
      try {
        const outcome = await replaySample(replay, orchCase, "on", described, options.model ?? "fixture",
          seed ? {} : { openai: shellApiKey("OPENAI_API_KEY", "held-out turns to OpenAI's API"), anthropic: shellApiKey("ANTHROPIC_API_KEY", "held-out turns to Anthropic's API") }, 6, {
            answer,
            received(usage) {
              received = true
              tokens.input += usage.input_tokens
              tokens.output += usage.output_tokens
            },
            respond: respond && (request => {
              if (!calls.length) checkRequest(request, offered, turn, prior.at(-1)?.text)
              return respond()
            }),
          })
        text = outcome.text
        ended = outcome.ended
      } catch (error) {
        if (seed && !script?.interrupt && !script?.malformed) throw error
        interrupted = true
      }
    } else {
      assert.ok(script, "only a scripted sample can run without a request template")
      received = !script.interrupt || script.calls.length > 0
      interrupted = Boolean(script.interrupt)
      for (const [i, call] of script.calls.entries()) {
        const args = ToolArgs.unwrap().safeParse(script.malformed ? null : call.args)
        if (!args.success) {
          interrupted = true
          break
        }
        answer(bareName(harness, call.tool), call.tool, args.data, script.parallel ? 0 : i)
      }
      text = script.text
      ended = !interrupted
    }
    if (interrupted && !received && !turns.length && !calls.length) break
    turns.push(gradeTurn(turn, calls, text, ended, offered))
    if (!ended) break
    prior.push({ role: "user", text: prompt }, { role: "assistant", text, toolCalls: results })
  }
  const diffMatches = isDeepStrictEqual(world.changes, scenario.changes)
  const verdict: Verdict = !turns.length ? "infrastructure"
    : !diffMatches || turns.some(turn => turn.failures.length) || turns.length !== scenario.turns.length ? "fail"
    : turns.some(turn => turn.recovered) ? "recovered" : "pass"
  return { verdict, turns, changes: world.changes, diffMatches, interrupted, tokens, elapsedMs: Math.round(performance.now() - start) }
}

function unsupported(driver: ProviderLiveDriver, scenario: Scenario, options: Options) {
  if (options.live.length) return "no live fixture"
  if (!options.dry && !Replay.safeParse(driver.provider).success) return "no replay template"
  if (scenario.transition === "compact" && driver.compaction.kind !== "supported") return "no requested compaction"
  if (scenario.transition === "fork" && driver.fork.kind !== "native") return "no native fork"
  if (scenario.transition === "resume" && driver.resume.kind !== "native") return "no native resume"
}

export async function runHeldOut(options: Options) {
  const drivers = sealedDrivers()
  assert.ok(!options.live.length || (!options.dry && !options.replay), "choose one execution mode")
  assert.ok(Number.isSafeInteger(options.samples) && options.samples > 0, "invalid sample count")
  if (!options.dry && Replay.safeParse(options.replay).success) {
    assert.ok(options.model, "held-out replay requires an explicit --model")
  }
  const names = options.replay ? [options.replay] : options.live.length ? options.live : [...drivers.keys()]
  assert.ok(options.dry || options.live.length || options.replay, "held-out needs --dry-run or --replay <harness>")
  assert.ok(!options.routing || options.routing === "on", "held-out measures routing on")
  assert.ok(options.ids.every(id => scenarios.some(s => s.id === id)), "unknown held-out case")
  assert.ok(names.every(name => drivers.has(name)), "unknown harness")
  const chosen = scenarios.filter(s => !options.ids.length || options.ids.includes(s.id))
  const rows: string[] = []
  let ran = 0
  const lines = [options.dry ? "Scripted fixtures only. No provider ran." : "Held-out · simulated transitions and effects"]
  for (const harness of names) {
    const driver = drivers.get(harness)!
    const routing = driver.nativeRouting
    const version = routing.kind === "instructions" ? "unverified" : routing.verified.version
    const vocabulary = VOCABULARIES.find(v => v.harness === harness)
    const spawn = Object.entries(vocabulary?.tools ?? {}).find(([, tool]) => tool.kind === "agent")?.[0]
    const counts = { pass: 0, recovered: 0, fail: 0, infrastructure: 0, unsupported: 0 }
    const replay = Replay.safeParse(harness).data
    const source = options.dry ? replay ? "scripted replay" : "scripted calls" : options.live.length ? "live" : "replay"
    for (const scenario of chosen) {
      const base = { harness, routing: routing.kind, verifiedVersion: version, source, id: scenario.id }
      const reason = unsupported(driver, scenario, options) ?? (!spawn ? "no agent vocabulary" : undefined)
      if (reason || !spawn) {
        rows.push(JSON.stringify({ ...base, verdict: "unsupported", reason }))
        counts.unsupported++
        if (!options.dry) process.exitCode = 1
        continue
      }
      const samples = options.dry ? seeds(scenario, spawn, routing.kind === "per-call") : Array.from({ length: options.samples }, () => undefined)
      for (const seed of samples) {
        ran++
        const result = await runScenario(driver, scenario, options, spawn, seed)
        rows.push(JSON.stringify({ ...base, seed: seed?.name, expected: seed?.expected, ...result }))
        if (seed) {
          assert.equal(result.verdict, seed.expected, rows.at(-1))
          if (seed.name === "revoked" || seed.name === "stale-listing") assert.equal(result.turns.at(-1)?.calls[0]?.receipt, "refused")
        } else if (result.verdict !== "pass") process.exitCode = 1
        counts[result.verdict]++
      }
    }
    lines.push(`${harness} · ${routing.kind} (reference ${version}) · ${source} · ${JSON.stringify(counts)}`)
  }
  if (!ran) process.exitCode = 1
  console.log(lines.join("\n"))
  if (options.out) {
    await mkdir(options.out, { recursive: true })
    await writeFile(join(options.out, "held-out.jsonl"), rows.join("\n") + "\n")
    await writeFile(join(options.out, "held-out.txt"), lines.join("\n") + "\n")
  }
}
