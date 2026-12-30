import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { z } from "zod"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { JsonValue } from "@mako/control"
import { ControlFault } from "@mako/control/control"
import { ControlProgramError, ControlProgramRuntime, programErrorText } from "@mako/control/program"
import { controlAgent, JS_REPORT_META } from "@mako/control-runtime/mcp"
import { scrubRun } from "@mako/host/base/diagnostic-output"
import { HostStopping } from "@mako/host/base/host-stopping"
import { cleanOutput, presentOutput } from "@mako/host/workspaces/run-output"
import { RETAINED, retainText } from "@mako/host/base/retained-output"
import { retainedAnswer, startConversationMcp } from "@mako/host/tools/conversation-mcp"

/** A call's content, read for its texts. */
const Content = z.array(z.looseObject({ text: z.string().optional() }))
const contentOf = (content: Awaited<ReturnType<Client["callTool"]>>["content"]) => Content.parse(content)

const LogLine = z.object({ line: z.number(), text: z.string() })
const KeyPress = z.object({ key: z.string() })
const BatchFailure = z.object({ effects: z.array(z.json()), error: z.object({ code: z.string(), recovery: z.json() }) })

const root = await mkdtemp(join(tmpdir(), "mako-retained-"))
try {
  const scratch = join(root, "scratch")

  // A text that fits is the reply as it is, and nothing is written.
  assert.equal(await retainText("short", scratch, "tool"), "short")
  await assert.rejects(readdir(scratch), "nothing written for a reply that fits")

  // Past 32,000 characters: kept whole in the scratch folder, the reply its first lines and the file's path.
  const long = Array.from({ length: 4_000 }, (_, index) => `row ${index} ${"x".repeat(20)}`).join("\n")
  const reply = await retainText(long, scratch, "thread_history")
  const [head, ...shown] = reply.split("\n")
  const file = /All of it is in (\S+): read the part you need from there\.$/.exec(head!)?.[1]
  assert.ok(file, head)
  assert.match(head!, /^4000 lines, \d+ characters; shown are its first \d+ lines\./)
  assert.equal(await readFile(file, "utf8"), long, "the file holds the whole text")
  assert.ok(file.startsWith(join(scratch, "tool-output", "thread_history-")))
  assert.ok(reply.length <= RETAINED.chars / 4 + 300, `${reply.length} characters`)
  assert.equal(shown[0], "row 0 xxxxxxxxxxxxxxxxxxxx")

  // The same answer again is the same file: a retried call leaves no litter.
  assert.equal(await retainText(long, scratch, "thread_history"), reply)
  assert.deepEqual(await readdir(join(scratch, "tool-output")), [basename(file)])

  // One long line (an agent tool's JSON) shows its first characters.
  const json = JSON.stringify({ rows: Array.from({ length: 3_000 }, (_, index) => ({ index, title: "a Fin's row" })) })
  const cut = await retainText(json, scratch, "agents_list")
  assert.match(cut.split("\n")[0]!, /^1 lines, \d+ characters; shown are its first 8000 characters\./)
  assert.equal(cut.split("\n")[1], json.slice(0, 8_000))

  // No scratch folder (a conversation without a Thread): the reply says the rest wasn't kept, and why.
  assert.match(await retainText(long, undefined, "tool"), /^4000 lines, \d+ characters; shown are its first \d+ lines\. The rest wasn't kept: this conversation has no scratch folder\.\n/)

  // The same output passes through terminal cleanup, a check reply and MCP retention. A syntax
  // marker survives each pass without giving a credential on the same line a free pass.
  const host = new HostStopping()
  host.masked = (text) => text.replaceAll("held fixture", "…")
  for (const marker of ["SyntaxError: Unexpected token: '}' at 27:1", 'ParseError: unexpected token: "," at offset 31']) {
    const raw = "Authorization: Bearer " + "y".repeat(180) + " " + "🧪".repeat(9_000) + " " + marker + " token='held fixture' held fixture API_TOKEN=Bearer " + "x".repeat(512) + "\n" + "y".repeat(20_000)
    const clean = host.run(() => cleanOutput(raw))
    const expected = marker + " token=… … API_TOKEN=…"
    assert.equal(cleanOutput(clean), clean)
    assert.ok(presentOutput(clean, "/tmp/log").includes(expected))
    const result = await retainedAnswer({ content: [{ type: "text", text: clean }] }, scratch, "app_logs")
    const text = z.object({ content: Content }).parse(result).content[0]!.text!
    assert.ok(text.includes(expected) && !text.includes("xxx") && !text.includes("held fixture"))
    assert.equal(await readFile(text.match(/All of it is in (.+): read the part/)![1]!, "utf8"), clean)
  }
  // Through the conversation's servers: the mako server over HTTP and in-process, and the computer server's call.
  const hugeLog = "start\n" + "pass\n".repeat(5_000) + "Error middle\n" + "pass\n".repeat(5_000) + "exit 1"
  const logs = { content: [{ type: "text", text: "PASSWORD=" + "x".repeat(12_000) + "\n" + hugeLog }] }
  for (const path of [undefined, join(root, "logs")]) {
    const log = z.object({ content: Content }).parse(await retainedAnswer(logs, path, "app_logs")).content[0]!.text!
    assert.ok(log.includes("PASSWORD=…\nstart") && log.includes("Error middle") && log.endsWith("exit 1"))
    assert.ok(!log.includes("xxx") && log.length < 12_000)
    if (!path) assert.match(log, /no scratch folder/)
    else assert.equal(await readFile(log.match(/All of it is in (.+): read the part/)![1]!, "utf8"), "PASSWORD=…\n" + hugeLog)
  }

  // Log previews and their full copies can pass through masking more than once.
  const marker = "x".repeat(48)
  const syntax = "SyntaxError: Unexpected token: '}' at 27:1"
  const header = [
    syntax + " X-Api-Key: Basic " + marker + " --api-key " + marker + " TOKEN=" + marker,
    "X-Api-Key: Bearer " + marker, "API_TOKEN=Basic " + marker, "Authorization: bearer " + marker,
    "run --token " + marker, JSON.stringify({ password: marker, error: "Keep this diagnostic" }),
  ].join("\n")
  const masked = syntax + " X-Api-Key: … --api-key … TOKEN=…\n"
    + 'X-Api-Key: …\nAPI_TOKEN=…\nAuthorization: …\nrun --token …\n{"password":…,"error":"Keep this diagnostic"}'
  assert.equal(scrubRun(header), masked)
  assert.equal(scrubRun(masked), masked)
  const replyFolder = join(root, "masked")
  for (const tool of ["app_logs", "app_start", "app_check", "recipe_publish"]) {
    const answer = { content: [{ type: "text", text: header + "\n" + hugeLog }] }
    const output = z.object({ content: Content }).parse(await retainedAnswer(answer, replyFolder, tool)).content[0]!.text!
    assert.ok(output.includes(masked) && !output.includes(marker) && output.includes("Error middle") && output.endsWith("exit 1"))
    assert.equal(await readFile(output.match(/All of it is in (.+): read the part/)![1]!, "utf8"), masked + "\n" + hugeLog)
  }

  const folders = new Map([["http", join(root, "http")], ["sdk", join(root, "sdk")]])
  // A real first cell with documentation and a large print. The fixture loses one reply.
  let calls = 0
  const sent: string[] = []
  const worker = new ControlProgramRuntime({
    namespace: "control",
    actions: [],
    artifacts: root,
    replDocumentation: "Fixture documentation",
    call: async (command): Promise<JsonValue> => {
      if (command.action === "dispatch") {
        sent.push(KeyPress.parse(command.operation).key)
        return { status: "dispatched", actionId: String(sent.length), route: "accessibility", delivery: "background", verification: "not-requested", guard: { status: "settled" } }
      }
      if (command.action === "observe") return {
        target: { kind: "window", pid: 41, window_id: 7 }, observation: "o1", nodes: [], lines: [],
        coverage: { complete: true, omitted: null, textComplete: true },
      }
      calls++
      throw new ControlFault("timed-out", "Lost the reply.", "unknown")
    },
    effect: (command) => command.action === "dispatch" || command.action === "observe" ? undefined : "open fixture tab",
    image: () => [{ type: "image", mimeType: "image/png", data: "AA==" }],
    fault: (data) => new ControlFault(data.code, data.message, data.outcome),
  })
  const agent = controlAgent({
    execute: (input, signal, execution) => worker.run(input.source!, signal, execution),
    resetProgram: (signal) => worker.reset(signal),
  })
  let revoked = false
  const server = await startConversationMcp(
    { authorizeAgent() { if (revoked) throw new Error("Grant ended") } },
    (_, operation, signal) => agent(operation, signal),
    [(mcp) => {
      mcp.registerTool("app_logs", { inputSchema: { jsonl: z.boolean(), short: z.boolean().optional() } }, async ({ short }) =>
        ({ content: [{ type: "text", text: short ? "small" : header + "\n" + hugeLog }] }))
      mcp.registerTool("thread_search", { inputSchema: {} }, async () => ({
        isError: true, content: [{ type: "text", text: "Lookup failed\n" + long + "\nPASSWORD=" + marker + "\nUse a smaller page." }],
      }))
      mcp.registerTool("thread_read", { inputSchema: {} }, async () => {
        revoked = true
        return { content: [{ type: "text", text: long }] }
      })
      mcp.registerTool("big_fixture", { description: "Answer a long text", inputSchema: {} }, async () => ({ content: [{ type: "text", text: long }, { type: "text", text: "and a short one" }] }))
    }],
    undefined,
    undefined,
    (conversation) => folders.get(conversation),
  )
  try {
    const http = server.mint("binding-http", "http")
    const sdk = server.mint("binding-sdk", "sdk")
    const overHttp = new Client({ name: "http-agent", version: "1" })
    await overHttp.connect(new StreamableHTTPClientTransport(new URL(http.makoUrl!), { requestInit: { headers: { Authorization: `Bearer ${http.token}` } } }))
    const inProcess = new Client({ name: "sdk-agent", version: "1" })
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await (await sdk.makoServer!()).connect(serverSide)
    await inProcess.connect(clientSide)
    const computer = new Client({ name: "computer-agent", version: "1" })
    await computer.connect(new StreamableHTTPClientTransport(new URL(http.computerUrl), { requestInit: { headers: { Authorization: `Bearer ${http.token}` } } }))
    const texts = (result: Awaited<ReturnType<Client["callTool"]>>) => contentOf(result.content).map((item) => item.text)
    for (const [client, conversation] of [[overHttp, "http"], [inProcess, "sdk"]] as const) {
      const logsCall = async (short = false) => texts(await client.callTool({ name: "app_logs", arguments: { jsonl: true, short } }))[0]!
      assert.equal(await logsCall(true), "small")
      const [a, b] = await Promise.all([logsCall(), logsCall()])
      assert.equal(a, b)
      const receipt = z.object({ file: z.string(), format: z.literal("jsonl"), sha256: z.string(), bytes: z.number() }).parse(JSON.parse(a))
      const bytes = await readFile(receipt.file)
      assert.equal(receipt.bytes, bytes.length)
      assert.equal(createHash("sha256").update(bytes).digest("hex"), receipt.sha256)
      const rows = bytes.toString().trimEnd().split("\n").map((line, index) => {
        const row = LogLine.parse(JSON.parse(line))
        assert.equal(row.line, index + 1)
        return row.text
      })
      assert.equal(rows.join("\n"), masked + "\n" + hugeLog)
      await rm(receipt.file)
      await assert.rejects(readFile(receipt.file))
      const [first, second] = texts(await client.callTool({ name: "big_fixture", arguments: {} }))
      assert.ok(first!.includes(`All of it is in ${join(folders.get(conversation)!, "tool-output", "big_fixture-")}`), `${conversation}: ${first!.slice(0, 200)}`)
      assert.equal(second, "and a short one", "a text that fits is left as it is")
    }
    const result = await computer.callTool({ name: "js", arguments: {
      code: 'console.log("x".repeat(35000)); await control.openTab({url:"https://example.com/"})',
    } })
    assert.equal(result.isError, true)
    assert.equal(calls, 1)
    const [notice, js] = texts(result)
    assert.ok(notice && notice.length < 256)
    assert.match(notice, /outcome unknown.*0 completed, 1 unknown.*Do not rerun.*Check the exact target/)
    const saved = /All of it is in (.+): read/.exec(js!)?.[1]
    assert.ok(saved?.startsWith(join(folders.get("http")!, "tool-output", "js-")))
    const full = await readFile(saved!, "utf8")
    assert.match(full, /^Fixture documentation/)
    assert.ok(full.includes("x".repeat(35000)))
    assert.match(full, /Error timed-out.*Lost the reply.*\nBefore failing.*open fixture tab/)
    assert.deepEqual(result._meta?.[JS_REPORT_META], {
      status: "failed",
      error: { code: "timed-out", message: "Lost the reply.", outcome: "unknown", recovery: { dispatch: "unknown", next: "observe" } },
      effects: [{ call: "open fixture tab", outcome: "unknown" }],
    })
    // This driver records no effects for window input. Step one still ran, even when step two wasn't sent.
    for (const [second, code, dispatch, keys] of [
      [{ do: "click", at: { role: "button", name: "Missing" } }, "target-not-found", "not-sent", ["Escape"]],
      [{ do: "pressKey", key: "Tab", expect: { role: "dialog" }, timeoutMs: 0 }, "step-unmet", "sent", ["Escape", "Tab"]],
    ] as const) {
      const steps = [{ do: "pressKey", key: "Escape" }, second, { do: "pressKey", key: "ArrowDown" }]
      const batch = await computer.callTool({ name: "js", arguments: {
        code: `console.log("x".repeat(35000)); await control.window({pid:41,window_id:7}).steps(${JSON.stringify(steps)})`,
      } })
      assert.deepEqual(sent.splice(0), keys)
      const report = BatchFailure.parse(batch._meta?.[JS_REPORT_META])
      assert.deepEqual(report, { effects: [], error: { code, recovery: { dispatch, next: "observe" } } })
      const [warning, earlier] = texts(batch)
      assert.ok(warning!.includes(dispatch === "sent" ? "The failing step was sent." : "The failing step was not sent."))
      assert.match(warning!, /Do not rerun the cell.*Check the exact target/)
      assert.doesNotMatch(warning!, /Cell effects/)
      assert.match(earlier!, /All of it is in/)
      assert.doesNotMatch(earlier!, /Step 2 of 3/)
    }
    const [success] = texts(await computer.callTool({ name: "js", arguments: { code: "'x'.repeat(35000)" } }))
    assert.ok(success!.includes(`All of it is in ${join(folders.get("http")!, "tool-output", "js-")}`))
    // Adjacent prints join upstream. A picture between them leaves two separate text blocks.
    const prints = async (middle: string) => computer.callTool({ name: "js", arguments: {
      code: `console.log("a".repeat(28993)+"end one"); ${middle} console.log("b".repeat(28993)+"end two")`,
    } })
    const joined = texts(await prints(""))
    assert.equal(joined.length, 1)
    assert.match(joined[0]!, /All of it is in/)
    const output = join(folders.get("http")!, "tool-output")
    const before = await readdir(output)
    const split = await prints('emitImage("fixture");')
    const [left, picture, right] = contentOf(split.content)
    assert.deepEqual(picture, { type: "image", mimeType: "image/png", data: "AA==" })
    assert.equal(z.object({ status: z.literal("completed") }).parse(split._meta?.[JS_REPORT_META]).status, "completed")
    const path = /JSON array index 0 in (.+)/.exec(left!.text!)?.[1]
    assert.ok(path && left!.text!.endsWith("end one") && right!.text!.endsWith("end two"))
    assert.ok(right!.text!.includes("index 1 in " + path))
    assert.ok(left!.text!.length + right!.text!.length < 4_000)
    assert.deepEqual((await readdir(output)).filter(name => !before.includes(name)), [basename(path)])
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), ["a".repeat(28993) + "end one", "b".repeat(28993) + "end two"])

    const oversized = await computer.callTool({ name: "js", arguments: {
      code: 'console.log("x".repeat(33000)); emitImage("fixture"); console.log("y".repeat(25000))',
    } })
    const [large, , other] = texts(oversized)
    const bundle = /JSON array index 0 in (.+)/.exec(large!)![1]!
    assert.ok(other!.includes("index 1 in " + bundle))
    assert.deepEqual(JSON.parse(await readFile(bundle, "utf8")), ["x".repeat(33_000), "y".repeat(25_000)])

    const repeated = { type: "text", text: "界🧪".repeat(6_000) }
    const mixed = { content: [repeated, { type: "text", text: "notice" }, repeated], structuredContent: { ok: true } }
    for (const unavailable of [undefined, path]) assert.deepEqual(await retainedAnswer(mixed, unavailable, "js"), mixed)
    const compact = z.object({ content: Content, structuredContent: z.json() }).parse(await retainedAnswer(mixed, scratch, "js"))
    assert.deepEqual(compact.structuredContent, mixed.structuredContent)
    assert.deepEqual(compact.content[1], mixed.content[1])
    assert.deepEqual(compact.content[0], compact.content[2])
    const copy = /JSON array index 0 in (.+)/.exec(compact.content[0]!.text!)![1]!
    assert.deepEqual(JSON.parse(await readFile(copy, "utf8")), [repeated.text])
    const boundary = { content: [repeated, { type: "text", text: "x".repeat(14_000) }] }
    assert.equal(await retainedAnswer(boundary, scratch, "js"), boundary)

    for (const client of [inProcess, overHttp]) {
      const failure = await client.callTool({ name: "thread_search", arguments: {} })
      assert.equal(failure.isError, true)
      const [message] = texts(failure)
      assert.ok(message!.includes("Lookup failed") && message!.endsWith("Use a smaller page."))
      assert.ok(message!.includes("PASSWORD=…") && !message!.includes(marker) && message!.length < 2_500)
      assert.match(message!, /no scratch folder/)
    }
    await assert.rejects(inProcess.callTool({ name: "thread_read", arguments: {} }), /Grant ended/)
    await assert.rejects(inProcess.callTool({ name: "thread_read", arguments: {} }), /Grant ended/)
    assert.ok(!(await readdir(join(folders.get("sdk")!, "tool-output"))).some(file => file.startsWith("thread_read")))
    await Promise.all([overHttp.close(), inProcess.close(), computer.close()])
  } finally {
    server.close()
    await worker.close()
  }

  const first = { type: "image", mimeType: "image/png", data: "AA==" } as const
  const second = { ...first, data: "AQ==" }
  const printed = { type: "text", text: long } as const
  const effects = [{ call: "fixture argument", outcome: "completed" }, { call: "lost", outcome: "unknown" }] as const
  const failure = async (error: Error) => {
    const fail = controlAgent({ execute: async () => { throw error }, resetProgram: async () => {} })
    return fail({ method: "js", code: "fixture" }, new AbortController().signal)
  }
  for (const [code, outcome, action] of [
    ["person-stopped", "not-dispatched", /not sent.*Stop here. Do not rerun/],
    ["person-paused", "unknown", /Dispatch unknown.*Stop here. Do not rerun/],
    ["step-interrupted", "rejected", /rejected.*step was sent.*Check the exact target/],
    ["fixture", "rejected", /rejected.*Dispatch unknown.*Check the exact target/],
    ["window-changed", "not-dispatched", /not sent.*fresh screenshot/],
    ["destructive-step", "not-dispatched", /not sent.*Ask the person/],
    ["invalid-request", "not-dispatched", /not sent.*Correct the request/],
    ["page-input-required", "not-dispatched", /not sent.*different tool/],
  ] as const) {
    const error = new ControlProgramError([first, printed, second], new ControlFault(code, "fixture message", outcome), effects)
    const raw = await failure(error)
    const { content } = z.object({ content: Content }).parse(await retainedAnswer(raw, undefined, "js"))
    const [head, image, excerpt, last, detail] = content
    assert.match(head!.text!, action)
    assert.match(head!.text!, /1 completed, 1 unknown.*Do not rerun/)
    assert.doesNotMatch(head!.text!, /fixture/)
    if (code.startsWith("person-")) assert.doesNotMatch(head!.text!, /Check|Observe/)
    assert.deepEqual([image, last], [first, second])
    assert.match(excerpt!.text!, /no scratch folder/)
    assert.equal(detail!.text, programErrorText(error))
  }
  // Keep a small standalone diagnostic as it is. Even a huge fault code or message cannot crowd out the advice.
  const short = new ControlFault("invalid-request", "Bad input.", "not-dispatched")
  assert.deepEqual(z.object({ content: Content }).parse(await failure(short)).content, [{ type: "text", text: programErrorText(short) }])
  const noisy = new ControlFault("fixture".repeat(100), "fixture message", "unknown")
  const warning = z.object({ content: Content }).parse(await failure(noisy)).content[0]!.text!
  assert.ok(warning.length < 256)
  assert.match(warning, /outcome unknown.*Do not repeat.*Check the exact target/)
  assert.doesNotMatch(warning, /fixture/)
  const huge = new ControlProgramError([], new Error(long), effects)
  const { content } = z.object({ content: Content }).parse(await retainedAnswer(await failure(huge), undefined, "js"))
  assert.match(content[0]!.text!, /1 completed, 1 unknown.*Do not rerun.*Check the exact target/)
  assert.match(content[1]!.text!, /no scratch folder/)
} finally {
  await rm(root, { recursive: true, force: true })
}


console.log("Retained output: a long answer is kept in the Thread's scratch folder once per text, the reply its start and path, on the mako server over HTTP and in-process and the computer server")
