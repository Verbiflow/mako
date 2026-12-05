import { randomUUID } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { invokeRuntime } from "@mako/host/transport/connection"
import { runtimeLocation } from "@mako/host/transport/service"
import { ON_THE_DEVICE } from "@mako/host/tools/mcp-tool"
import { assertOwnHarnessStores, proofDataRoot } from "./lib/proof-host.ts"

/**
 * A cloud machine serves the servers on the person's account MCP list (`mcp.list`), on a deployed cloud (staging): the
 * proof's host puts two servers on the account's list, one that needs no value (DeepWiki's public server) and one that
 * needs a header (Linear's), then starts a cloud Thread on each harness that calls the first's tool and lists Mako's
 * servers. The first must answer from the machine; the second must say it waits, its value on the person's device.
 * The machine image must carry Mako with `McpList.followed` (#1795 or later).
 *
 *   npx tsx scripts/prove-mcp-list-cloud.ts --data-root <a scratch profile signed in to the cloud> [--harness claude …] [--report <file>]
 *
 * Only on a host of its own (`--data-root`, as `prove-cloud-threads.ts`), never this Mac's own Mako. It puts the
 * account's list back as it found it, closes each Thread, and prints no secret.
 */
const { values } = parseArgs({ options: { harness: { type: "string", multiple: true }, repository: { type: "string", default: "https://github.com/octocat/Hello-World" }, report: { type: "string" }, "data-root": { type: "string" } } })
const HARNESSES = values.harness?.length ? values.harness : ["claude", "codex", "grok", "opencode", "antigravity", "devin"]
const dataRoot = proofDataRoot(values["data-root"], "the cloud MCP list proof")
const { socket } = runtimeLocation(dataRoot)
const client = randomUUID()
const call = (channel: string, args: unknown[]) => invokeRuntime(socket, client, channel, args, 1, { timeoutMs: 300_000 })
await assertOwnHarnessStores(call, dataRoot)

const OPEN = { name: "deepwiki", enabled: true, secrets: [], transport: "http", url: "https://mcp.deepwiki.com/mcp" }
const KEYED = { name: "linear", enabled: true, secrets: ["Authorization"], transport: "http", url: "https://mcp.linear.app/mcp" }
const PreferencesSchema = z.object({ "mcp.list": z.record(z.string(), z.unknown()).optional() }).loose()
const BlockSchema = z.object({ type: z.string() }).loose()
const SnapshotSchema = z.object({ requests: z.array(z.object({ id: z.string(), status: z.string() }).loose()).default([]), blocks: z.array(BlockSchema).default([]) }).loose()
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

const before = PreferencesSchema.parse(await call("mako:preferences", []))["mcp.list"] ?? null
const at = Date.now()
await call("mako:preference-set", ["mcp.list", { ...(before ?? {}), [OPEN.name]: { server: OPEN, at }, [KEYED.name]: { server: KEYED, at } }])

interface Row { harness: string; called: boolean; waits: boolean; ok: boolean; error?: string }
const rows: Row[] = []
const cwd = await mkdtemp(join(tmpdir(), "mako-mcp-list-cloud-"))
try {
  for (const harness of HARNESSES) {
    const id = randomUUID()
    const row: Row = { harness, called: false, waits: false, ok: false }
    try {
      const first = randomUUID()
      await call("mako:live-start", [harness, cwd, {
        conversationId: id,
        cloud: { repository: { url: values.repository } },
        initialRequest: { id: first, text: "Use the deepwiki MCP server's read_wiki_structure tool on the repository octocat/Hello-World, then call Mako's mcp tool with action list. Reply with the first wiki topic, and say which of Mako's servers waits on a value.", attachments: [] },
      }])
      for (const deadline = Date.now() + 600_000; Date.now() < deadline; await pause(3_000)) {
        const shot = SnapshotSchema.parse(await call("mako:live-snapshot", [id]))
        const text = JSON.stringify(shot.blocks)
        row.called = /read_wiki_structure/.test(text) && !/deepwiki[^"]{0,80}(not available|unavailable|unknown tool)/i.test(text)
        row.waits = text.includes(ON_THE_DEVICE) || /linear[^"]{0,120}waiting/.test(text)
        if (shot.requests.some((request) => request.id === first && !["queued", "dispatching", "running"].includes(request.status))) break
      }
      row.ok = row.called && row.waits
    } catch (error) {
      row.error = error instanceof Error ? error.message : String(error)
    } finally {
      await call("mako:live-close", [id]).catch(() => undefined)
    }
    rows.push(row)
    console.log(`${row.ok ? "PASS" : "FAIL"} ${harness}: called deepwiki ${row.called}; linear waits on the person's device ${row.waits}${row.error ? ` error ${row.error}` : ""}`)
  }
} finally {
  // The account's list as it was.
  await call("mako:preference-set", ["mcp.list", before]).catch(() => undefined)
  await rm(cwd, { recursive: true, force: true })
}
if (values.report) await writeFile(values.report, `${JSON.stringify({ proof: "a cloud machine serves the account's MCP list", harnesses: rows }, null, 2)}\n`)
process.exit(rows.every((row) => row.ok) ? 0 : 1)
