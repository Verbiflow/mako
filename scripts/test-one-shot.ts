import assert from "node:assert/strict"
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { SessionModel } from "@mako/sessions/settings"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import type { TokenCounts } from "@mako/host/contracts/providers-acp"
import { claudeOneShot } from "@mako/host/harnesses/claude/one-shot"
import { codexOneShot } from "@mako/host/harnesses/codex/one-shot"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { OneShotError, runOneShot, type OneShotCapability } from "@mako/host/harnesses/one-shot"
import { OneShotRoutes, type HelperModel, type OneShotRoutesDeps } from "@mako/host/harnesses/one-shot-routes"

/**
 * One-shot calls, which title Threads and suggest next prompts on the person's own sign-in: claude's and codex's
 * command (the material on standard input, never the command line; no tool, no session kept, none of the person's
 * settings) and how each reads its CLI's output; running one against a stand-in CLI (its folder, its environment,
 * its input, stopping it); the order of routes (the Thread's own harness and account, each other signed-in harness in
 * the person's order, their API key last), a failed route handing on, and each call's spend; and the contract's word
 * on each harness.
 */

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-one-shot-")))
const REQUEST = { instructions: "Name the thread in a few words.", prompt: "Fix the webhook's retries; it \"never\" stops." }
const model = (id: string): SessionModel => ({ id, label: id, options: [] })

try {
  // Claude: `claude -p` on Haiku with nothing of the person's, Mako's instructions as the whole system prompt.
  {
    const { args, stdin } = claudeOneShot.command(REQUEST, claudeOneShot.model([]))
    assert.equal(stdin, REQUEST.prompt, "the material goes on standard input")
    assert.ok(!args.some((arg) => arg.includes("webhook")), "and never on the command line")
    for (const flag of ["-p", "--no-session-persistence", "--strict-mcp-config", "--disable-slash-commands"]) assert.ok(args.includes(flag), flag)
    assert.equal(args[args.indexOf("--tools") + 1], "", "no tool")
    assert.equal(args[args.indexOf("--setting-sources") + 1], "", "none of the person's settings")
    assert.equal(args[args.indexOf("--model") + 1], "haiku")
    assert.equal(args[args.indexOf("--system-prompt") + 1], REQUEST.instructions)
    assert.equal(args[args.indexOf("--output-format") + 1], "json")

    const result = { type: "result", result: "Cap webhook retries", usage: { input_tokens: 12, cache_read_input_tokens: 300, cache_creation_input_tokens: 40, output_tokens: 6 }, modelUsage: { "claude-haiku-5-5": {} } }
    assert.deepEqual(claudeOneShot.read(`${JSON.stringify(result)}\n`, "haiku"), { text: "Cap webhook retries", model: "claude-haiku-5-5", tokens: { input: 12, cacheRead: 300, cacheWrite: 40, output: 6 } }, "its reply, the model that answered and its tokens")
    assert.deepEqual(claudeOneShot.read(JSON.stringify({ type: "result", result: "Cap retries" }), "haiku"), { text: "Cap retries", model: "haiku" }, "no usage, no tokens")
    assert.throws(() => claudeOneShot.read(JSON.stringify({ ...result, is_error: true }), "haiku"), { name: "OneShotError", reason: "refused" })
    assert.throws(() => claudeOneShot.read("Not logged in", "haiku"), { name: "OneShotError", reason: "unreadable", message: "The one-shot call gave an answer Mako couldn't read." }, "an error never quotes the output")
  }

  // Codex: `codex exec` without the person's config or rules, read-only and kept nowhere, on the account's smallest model.
  {
    assert.equal(codexOneShot.model([model("gpt-6-sol"), model("gpt-6-luna")]), "gpt-6-luna", "the catalog's small model")
    assert.equal(codexOneShot.model([model("gpt-6-sol")]), "gpt-6-sol", "else its first")
    assert.equal(codexOneShot.model([]), "gpt-6-luna", "a name Codex knows when no catalog is held")
    const { command, args, stdin } = codexOneShot.command(REQUEST, "gpt-6-luna")
    assert.equal(command, "codex")
    assert.equal(stdin, REQUEST.prompt)
    assert.ok(!args.some((arg) => arg.includes("webhook")), "the material never on the command line")
    for (const flag of ["exec", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--json"]) assert.ok(args.includes(flag), flag)
    assert.equal(args[args.indexOf("--sandbox") + 1], "read-only")
    assert.equal(args.at(-1), "-", "the prompt is read from standard input")
    assert.ok(args.includes(`instructions=${JSON.stringify(REQUEST.instructions)}`), "Mako's instructions, as a TOML string, in place of Codex's")
    for (const off of ["include_environment_context=false", "features.shell_tool=false", "features.unified_exec=false"]) assert.equal(args[args.indexOf(off) - 1], "-c", `${off}: no context or tool a one-shot doesn't need`)

    const events = [
      { type: "thread.started", thread_id: "t" },
      { type: "turn.started" },
      { type: "item.completed", item: { id: "i", type: "reasoning", text: "thinking" } },
      { type: "item.completed", item: { id: "j", type: "agent_message", text: "Cap webhook retries" } },
      { type: "turn.completed", usage: { input_tokens: 900, cached_input_tokens: 600, output_tokens: 8 } },
    ].map((event) => JSON.stringify(event)).join("\n")
    assert.deepEqual(codexOneShot.read(`${events}\nnot json\n`, "gpt-6-luna"), { text: "Cap webhook retries", model: "gpt-6-luna", tokens: { input: 300, cacheRead: 600, cacheWrite: 0, output: 8 } }, "the reply, and the turn's tokens with what the cache read taken out of the input")
    assert.throws(() => codexOneShot.read(JSON.stringify({ type: "turn.failed", error: { message: "usage limit" } }), "gpt-6-luna"), { name: "OneShotError", reason: "refused" })
    assert.throws(() => codexOneShot.read("", "gpt-6-luna"), { name: "OneShotError", reason: "unreadable" })
  }

  // Running one: a stand-in CLI answers with its folder, an environment value and what it read from standard input.
  {
    const cli = join(root, "stand-in-cli")
    writeFileSync(cli, [
      "#!/bin/sh",
      "input=$(cat)",
      "case \"$1\" in",
      "  sleep) exec sleep 30 ;;",
      "  fail) echo 'whatever the CLI said' >&2; exit 3 ;;",
      "  refuse) echo '{\"error\":\"limit\"}'; exit 1 ;;",
      "esac",
      "printf '%s\\n%s\\n%s' \"$(pwd -P)\" \"$ONE_SHOT_MARK\" \"$input\"",
    ].join("\n"))
    chmodSync(cli, 0o755)
    const standIn = (mode = "answer"): OneShotCapability => ({
      provider: "stand-in",
      via: "a test's stand-in",
      model: (catalog) => catalog[0]?.id ?? "small",
      command: (request) => ({ command: cli, args: [mode], stdin: request.prompt }),
      read: (stdout, chosen) => ({ text: stdout, model: chosen }),
    })
    const launch = { env: { ...process.env, ONE_SHOT_MARK: "the account's environment" }, catalog: [model("tiny")] }
    const answer = await runOneShot(standIn(), REQUEST, launch, new AbortController().signal)
    assert.deepEqual(answer.text.split("\n"), [realpathSync(tmpdir()), "the account's environment", REQUEST.prompt], "runs in the temporary folder, on the account's environment, with the material on standard input")
    assert.equal(answer.model, "tiny")
    await assert.rejects(runOneShot(standIn("fail"), REQUEST, launch, new AbortController().signal), { name: "OneShotError", reason: "exited", message: "The one-shot call exited without an answer." }, "nothing of what the CLI said")
    await assert.rejects(runOneShot(standIn("refuse"), REQUEST, launch, new AbortController().signal), { name: "OneShotError", reason: "refused" })
    await assert.rejects(runOneShot({ ...standIn(), command: () => ({ command: join(root, "absent-cli"), args: [], stdin: "" }) }, REQUEST, launch, new AbortController().signal), { name: "OneShotError", reason: "missing" })
    const stop = new AbortController()
    const started = Date.now()
    const stopped = runOneShot(standIn("sleep"), REQUEST, launch, stop.signal)
    setTimeout(() => stop.abort(new Error("stale")), 100)
    await assert.rejects(stopped, /stale/, "aborting ends the call")
    assert.ok(Date.now() - started < 10_000, "and its process")
  }

  // Routes: the Thread's own harness on its account first, then each signed-in harness in the person's order, the API key last.
  {
    const asked: { harness: string; account?: string; model: string }[] = []
    const released: string[] = []
    const failing = new Set<string>()
    const shot = (provider: string): OneShotCapability => ({ provider, via: "test", model: () => `${provider}-small`, command: () => ({ command: provider, args: [], stdin: "" }), read: () => ({ text: "", model: "" }) })
    const oneShots = new Map([["claude", shot("claude")], ["codex", shot("codex")], ["grok", shot("grok")]])
    let connected = true
    let launchedAccount: string | undefined
    const connection: HelperModel = { id: "openai/gpt-mini", complete: async () => "From the API key" }
    const usage: (TokenCounts | undefined)[] = []
    const count = (tokens: TokenCounts | undefined) => void usage.push(tokens)
    const deps: OneShotRoutesDeps = {
      oneShots: { get: (harness) => oneShots.get(harness) },
      order: () => ["cursor", "codex", "grok", "claude"],
      signedIn: (harness) => harness !== "grok",
      catalog: () => [],
      launch: async (harness, account) => {
        launchedAccount = account
        return { env: {}, hold: { provider: harness, name: account ?? "default", release: () => void released.push(harness) } }
      },
      connection: async () => connected ? connection : undefined,
      run: async (capability, _request, launch, signal) => {
        signal.throwIfAborted()
        asked.push({ harness: capability.provider, ...(launchedAccount !== undefined && { account: launchedAccount }), model: capability.model(launch.catalog) })
        if (failing.has(capability.provider)) throw new OneShotError("exited")
        return { text: `From ${capability.provider}`, model: `${capability.provider}-answered`, tokens: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 } }
      },
    }
    const routes = new OneShotRoutes(deps)
    const names = (origin?: Parameters<OneShotRoutes["routes"]>[0]) => routes.routes(origin).map((route) => `${route.harness}${route.account ? `@${route.account}` : ""}`)
    assert.deepEqual(names({ harness: "claude", account: "work" }), ["claude@work", "codex"], "its own on its account, then the person's order; never one not signed in (grok)")
    assert.deepEqual(names({ harness: "cursor" }), ["codex", "claude"], "a harness without a one-shot borrows the others'")
    assert.deepEqual(names(), ["codex", "claude"])

    const request = { ...REQUEST, maxOutputTokens: 24, reasoning: "low" as const }
    const own = await routes.model(count, { harness: "claude", account: "work" })
    assert.equal(own?.id, "claude/claude-small", "named for the first route before it answers")
    assert.equal(await own!.complete(request, new AbortController().signal), "From claude")
    assert.equal(own!.id, "claude/claude-answered", "and for the model that answered after")
    assert.deepEqual(asked, [{ harness: "claude", account: "work", model: "claude-small" }])
    assert.deepEqual(released, ["claude"], "the account is held only for the call")
    assert.deepEqual(usage, [{ input: 10, output: 2, cacheRead: 0, cacheWrite: 0 }])

    failing.add("claude")
    const handed = await routes.model(count, { harness: "claude" })
    assert.equal(await handed!.complete(request, new AbortController().signal), "From codex", "a failed route hands the call on")
    assert.equal(handed!.id, "codex/codex-answered")
    assert.deepEqual(usage.slice(1), [undefined, { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 }], "each attempt is a call")

    failing.add("codex")
    const last = await routes.model(() => {}, { harness: "claude" })
    assert.equal(await last!.complete(request, new AbortController().signal), "From the API key", "the API key answers last")
    assert.equal(last!.id, "openai/gpt-mini")

    connected = false
    const none = await routes.model(() => {}, { harness: "claude" })
    await assert.rejects(none!.complete(request, new AbortController().signal), OneShotError, "with no API key, the last failure")
    oneShots.clear()
    assert.equal(await routes.model(() => {}, { harness: "claude" }), undefined, "nothing to ask: no model")

    const stopped = new AbortController()
    stopped.abort(new Error("stale"))
    oneShots.set("claude", shot("claude"))
    const aborted = await routes.model(() => {}, { harness: "claude" })
    await assert.rejects(aborted!.complete(request, stopped.signal), /stale/, "a stale call asks nothing")
  }

  // The contract: claude and codex have a one-shot; every other harness says why not. Codex names its own sessions.
  {
    const providerHost = createHarnessHost(detachedHarnessContext(new NativeStores(false)))
    const harnesses = providerHost.harnesses.list()
    for (const { provider, contract } of harnesses) {
      const has = providerHost.oneShots.get(provider) !== undefined
      assert.equal(contract.oneShot.state === "implemented", has, `${provider}'s contract reads its one-shot`)
      assert.equal(has, provider === "claude" || provider === "codex", `${provider}: only claude and codex have a one-shot call`)
      assert.equal(contract.sessionTitle.state === "implemented", provider === "codex", `${provider}: only codex names its session for Mako`)
    }
    assert.ok(harnesses.length >= 7)
  }

  console.log("one-shot: claude's and codex's commands and readings, a run against a stand-in CLI, routes in the privacy rule's order with hand-on and spend, and each harness's word on it")
} finally {
  rmSync(root, { recursive: true, force: true })
}
