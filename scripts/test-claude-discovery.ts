import { withoutAccounts } from "./lib/account-variables.mjs"
import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { createClaudeProfileLoader } from "@mako/host/harnesses/claude/profile"
import { resolveHarnessTuning } from "@mako/host/harnesses/harness-models"
import { DiscoveryProcesses } from "@mako/host/harnesses/discovery-process"

const claudeProfileLoader = createClaudeProfileLoader(new DiscoveryProcesses())

const root = await mkdtemp(join(tmpdir(), "mako-claude-discovery-"))
const calls = join(root, "calls.jsonl")
const gate = join(root, "release")
const restartGate = join(root, "restart")
const executable = join(root, "claude")
await writeFile(calls, "")
await writeFile(
  executable,
  `#!${process.execPath}
import { appendFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
const args = process.argv.slice(2);
const config = args[args.indexOf('--mcp-config') + 1];
const strict = args.includes('--strict-mcp-config') && config === '{"mcpServers":{}}';
let model;
createInterface({input:process.stdin}).on('line', line => {
  const message = JSON.parse(line);
  const request = message.request.subtype;
  appendFileSync(${JSON.stringify(calls)}, JSON.stringify({request, strict, pid:process.pid, hookless: args[args.indexOf('--settings') + 1] === '{"disableAllHooks":true}'}) + '\\n');
  process.stdout.write(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:'stale',response:{applied:{effort:'stale'},effective:{}}}})+'\\n');
  const respond = response => process.stdout.write(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:message.request_id,response}}) + '\\n');
  if (request === 'list_models' && process.env.HOLD_CATALOG === '1' && !existsSync(${JSON.stringify(restartGate)})) return;
  if (request === 'list_models') respond({models:[
    {value:'default',resolvedModel:'fixture-model'},
    {value:'fixture-model',supportsEffort:true,supportedEffortLevels:['low','high'],supportsFastMode:true},
    {value:'other-model',supportsEffort:true,supportedEffortLevels:['low','high'],supportsFastMode:true}
  ]});
  else if (request === 'set_model') {
    if (process.env.KILLED_AT === message.request.model) process.exit(143);
    if (process.env.UNCONFIRMED_MODEL === message.request.model) {
      process.stdout.write(JSON.stringify({type:'control_response',response:{subtype:'error',request_id:message.request_id,error:'Couldn\\'t confirm model "' + message.request.model + '" with the API. Try again, or run /model to see available models.'}})+'\\n'); return;
    }
    if (process.env.REJECT_MODEL === message.request.model) {
      process.stdout.write(JSON.stringify({type:'control_response',response:{subtype:'error',request_id:message.request_id,error:'"' + message.request.model + '" isn\\'t described by this version\\'s model catalog; update Claude Code, or map it with behavesAs on a modelPicker row.'}})+'\\n'); return;
    }
    model=message.request.model; respond({});
  }
  else if (process.env.FAIL_SETTINGS === model) {
    process.stdout.write(JSON.stringify({type:'control_response',response:{subtype:'error',request_id:message.request_id}})+'\\n');
  }
  else {
    const timer = setInterval(() => {
      if (!existsSync(${JSON.stringify(gate)})) return;
      clearInterval(timer);
      respond({applied:{effort:model === 'fixture-model' ? 'high' : 'low'},effective:{fastMode:model === 'other-model',unrelated:'private-setting-fixture'}});
    }, 5);
  }
});
`,
  { mode: 0o700 }
)
const env = {
  ...withoutAccounts(process.env),
  CLAUDE_CODE_EXECUTABLE: executable,
  CLAUDE_CONFIG_DIR: root,
}
const row = z.object({
  request: z.enum(["list_models", "set_model", "get_settings"]),
  pid: z.number(),
  hookless: z.boolean(),
  strict: z.boolean(),
})
const requests = async () =>
  (await readFile(calls, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => row.parse(JSON.parse(line)))
const full = claudeProfileLoader.load(env, root)
const duplicate = claudeProfileLoader.load({ ...env }, root)
void full.catch(() => {})
try {
  const deadline = Date.now() + 5000
  while (
    !(await requests()).some((entry) => entry.request === "get_settings")
  ) {
    assert.ok(Date.now() < deadline, "Model defaults were not requested")
    await delay(10)
  }
  assert.ok(claudeProfileLoader.loadForSend)
  const quick = await Promise.race([
    claudeProfileLoader.loadForSend(env, root),
    delay(1000).then(() => {
      throw new Error("Launch waited for unrelated model defaults")
    }),
  ])
  assert.equal(quick.models.length, 2)
  assert.equal(
    quick.models[0].options.find((option) => option.id === "effort")?.current,
    undefined
  )
  assert.deepEqual(
    resolveHarnessTuning(quick, {
      model: "fixture-model",
      options: { effort: "low" },
    }),
    { model: "fixture-model", options: { effort: "low" } }
  )
  assert.throws(
    () =>
      resolveHarnessTuning(quick, {
        model: "fixture-model",
        options: { effort: "unsupported" },
      }),
    /not supported/
  )
  assert.equal(
    (await requests()).filter((entry) => entry.request === "list_models")
      .length,
    1
  )
  await writeFile(gate, "ready")
  const detailed = await full
  assert.deepEqual(await duplicate, detailed)
  assert.equal(
    new Set((await requests()).map((entry) => entry.pid)).size,
    1,
    "Catalog, all defaults, overlapping display and send must share one process"
  )
  assert.equal(
    detailed.models[1].options.find((option) => option.id === "effort")
      ?.current,
    "low"
  )
  assert.equal(
    detailed.models[1].options.find((option) => option.id === "fast")?.current,
    true
  )
  assert.ok((await requests()).every((entry) => entry.hookless))
  assert.notEqual(
    claudeProfileLoader.cacheKey(env),
    claudeProfileLoader.cacheKey({
      ...env,
      ANTHROPIC_AUTH_TOKEN: "other-account",
    })
  )
  // The key names the account and endpoint, not the binary that lists them: a runtime change reads the list again
  // itself (`runtimeStamp`), and the cache every host shares must not hold one list per executable path.
  assert.equal(
    claudeProfileLoader.cacheKey(env),
    claudeProfileLoader.cacheKey({
      ...env,
      CLAUDE_CODE_EXECUTABLE: "other-cli",
    })
  )
  assert.notEqual(
    claudeProfileLoader.cacheKey(env),
    claudeProfileLoader.cacheKey({ ...env, CLAUDE_CONFIG_DIR: join(root, "other-account") })
  )
  const isolated = await claudeProfileLoader.load(
    { ...env, ANTHROPIC_AUTH_TOKEN: "other-account" },
    root
  )
  assert.equal(isolated.models.length, 2)
  assert.equal(new Set((await requests()).map((entry) => entry.pid)).size, 2)
  const refreshed = await claudeProfileLoader.load(env, root)
  assert.equal(refreshed.models.length, 2)
  assert.equal(
    new Set((await requests()).map((entry) => entry.pid)).size,
    3,
    "A finished process must not survive as a stale cache"
  )
  assert.equal(
    detailed.models[0].options.find((option) => option.id === "effort")
      ?.current,
    "high"
  )
  assert.equal(
    quick.models[0].options.find((option) => option.id === "effort")?.current,
    undefined,
    "Background enrichment cannot mutate a launch catalogue"
  )
  assert.ok(
    (await requests()).every((entry) => entry.strict),
    "Read-only discovery must not start MCP servers"
  )
  assert.ok(!JSON.stringify(detailed).includes("private-setting-fixture"))
  const rejected = await claudeProfileLoader.load(
    { ...env, REJECT_MODEL: "other-model" },
    root
  )
  assert.equal(rejected.configurationError, undefined, "a model Claude Code refuses is that model's state, not a failed discovery")
  assert.equal(
    rejected.models[1].unavailable,
    "This version of Claude Code doesn't support it yet. Update Claude Code to use it."
  )
  assert.equal(rejected.models[0].unavailable, undefined)
  assert.equal(rejected.settings?.model, "fixture-model", "the defaults still read for the models Claude Code accepts")
  const unconfirmed = await claudeProfileLoader.load({ ...env, UNCONFIRMED_MODEL: "other-model" }, root)
  assert.equal(unconfirmed.models[1].unavailable, undefined, "a failed check with the API says nothing about the model")
  assert.equal(unconfirmed.configurationError, undefined)
  assert.equal(unconfirmed.models[1].options.find((option) => option.id === "effort")?.current, undefined, "its defaults stay unread")
  // A probe stopped mid-check (exit 143) refused nothing: the discovery fails, nothing is marked, and the next one reads it again.
  await assert.rejects(claudeProfileLoader.load({ ...env, KILLED_AT: "other-model" }, root), /exited with 143 before discovery completed/)
  const again = await claudeProfileLoader.load(env, root)
  assert.equal(again.models.find((model) => model.id === "other-model")?.unavailable, undefined, "a killed probe never marks a model it was checking")
  const unread = await claudeProfileLoader.load({ ...env, FAIL_SETTINGS: "other-model" }, root)
  assert.ok(unread.configurationError, "a model whose defaults can't be read leaves the catalog incomplete")
  assert.equal(unread.models[1].unavailable, undefined)
  assert.equal(
    rejected.models[1].options.find((option) => option.id === "effort")
      ?.current,
    undefined,
    "A rejected switch must not inherit the previous model's defaults"
  )
  // What Claude Code said of each model stands for its version and account: a discovery handed the last one's models
  // asks only for the list and the default model's settings, three round-trips where every model cost two more.
  const since = async (start: number) => (await requests()).slice(start).map((entry) => entry.request)
  const owned = () => ({ signal: new AbortController().signal })
  let start = (await requests()).length
  const whole = await claudeProfileLoader.load(env, root, owned())
  assert.deepEqual(await since(start), ["list_models", "set_model", "get_settings", "set_model", "get_settings"], "with nothing kept, every model is asked")
  start = (await requests()).length
  const carried = await claudeProfileLoader.load(env, root, { ...owned(), kept: whole.models })
  assert.deepEqual(await since(start), ["list_models", "set_model", "get_settings"], "with the last answers kept, only the default model is asked")
  assert.deepEqual(carried, whole, "and the profile is the one a whole read gives")
  start = (await requests()).length
  const refusedBefore = await claudeProfileLoader.load({ ...env, REJECT_MODEL: "other-model" }, root, { ...owned(), kept: rejected.models })
  assert.deepEqual(await since(start), ["list_models", "set_model", "get_settings"])
  assert.equal(refusedBefore.models[1].unavailable, rejected.models[1].unavailable, "a model it refused stays refused without asking")
  start = (await requests()).length
  await claudeProfileLoader.load(env, root, { ...owned(), kept: whole.models.slice(0, 1) })
  assert.deepEqual(await since(start), ["list_models", "set_model", "get_settings", "set_model", "get_settings"], "a model listed since is asked")
  start = (await requests()).length
  await claudeProfileLoader.load(env, root, { ...owned(), kept: unconfirmed.models })
  assert.deepEqual(await since(start), ["list_models", "set_model", "get_settings", "set_model", "get_settings"], "and one the last discovery couldn't confirm")
  // The kept answers are for one binary: an update is another stamp, and a whole read.
  assert.ok(claudeProfileLoader.runtimeStamp)
  const stamped = await claudeProfileLoader.runtimeStamp(env)
  assert.equal(await claudeProfileLoader.runtimeStamp(env), stamped)
  await writeFile(executable, `${await readFile(executable, "utf8")}\n// updated\n`, { mode: 0o700 })
  assert.notEqual(await claudeProfileLoader.runtimeStamp(env), stamped, "an updated binary is a new runtime")
  const beforeConcurrent = new Set((await requests()).map((entry) => entry.pid))
    .size
  await Promise.all([
    claudeProfileLoader.load(env, root),
    claudeProfileLoader.load(
      { ...env, ANTHROPIC_AUTH_TOKEN: "another-account" },
      root
    ),
    claudeProfileLoader.load(env, undefined),
  ])
  assert.equal(
    new Set((await requests()).map((entry) => entry.pid)).size,
    beforeConcurrent + 3
  )
  const owner = new AbortController()
  const heldEnv = { ...env, HOLD_CATALOG: "1" }
  const beforeCancel = (await requests()).length
  const cancelledDiscovery = claudeProfileLoader.load(heldEnv, root, { signal: owner.signal })
  const refused = assert.rejects(cancelledDiscovery, /cancelled fixture catalog/)
  const replacementOwner = new AbortController()
  try {
    const deadline = Date.now() + 5000
    while ((await requests()).length <= beforeCancel) {
      assert.ok(Date.now() < deadline, "Claude cancellation fixture did not reach discovery")
      await delay(10)
    }
    const oldPid = (await requests()).at(-1)!.pid
    owner.abort(new Error("cancelled fixture catalog"))
    await writeFile(restartGate, "ready")
    const replaced = claudeProfileLoader.load(heldEnv, root, { signal: replacementOwner.signal })
    await refused
    assert.throws(() => process.kill(oldPid, 0), { code: "ESRCH" })
    assert.equal((await replaced).models.length, 2, "a replacement cannot join the aborted native catalog")
    assert.notEqual((await requests()).at(-1)!.pid, oldPid)
  } finally {
    owner.abort(new Error("cancelled fixture catalog"))
    replacementOwner.abort(new Error("cancelled replacement fixture catalog"))
    await refused
  }
  console.log(
    "Claude discovery: launch validates the catalogue without waiting for defaults, background defaults remain exact, MCP startup is excluded, and private settings stay redacted"
  )
} finally {
  await writeFile(gate, "ready")
  await full.catch(() => {})
  await rm(root, { recursive: true, force: true })
}
