/**
 * Whether a Cursor agent goes on under another of the person's Cursor accounts (`npx tsx
 * scripts/prove-cursor-account-switch.ts`, not in CI). Cursor's model runs only on Cursor's service, which a scripted
 * model can't stand in for, so this reads the bundled `@cursor/sdk`, the build Mako runs, for what a resumed run sends:
 *
 * - the agent store under `~/.mako/cursor-sdk` (`index.db`) keeps agents, runs and blobs with no account in any row;
 * - the API key and team are options of each `Agent.create` and `Agent.resume`, never written to the agent;
 * - `Agent.resume` of a local agent reads it from that store alone, and the blob key its conversation is sealed with is
 *   the agent's own metadata, a random key made with the agent, sent as `x-blob-encryption-key` on each run;
 * - a run's request (`agent.v1.AgentRunRequest`) carries the conversation as `conversation_state`, a structure of blob
 *   ids, and the service asks the client for each blob it lacks over the same stream (`KvServerMessage.get_blob_args`).
 *
 * So the conversation goes from the client under whichever key the run is sent with; nothing on the client ties an agent
 * to the account that started it. What Cursor's service does with an agent id it first saw under another key is not
 * observable here: the switch rule hands off with history if it ever refuses.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { z } from "zod"

const require = createRequire(import.meta.url)
// The package exports no `package.json`: its entry is `dist/esm/index.js`, three folders down.
const root = dirname(dirname(dirname(require.resolve("@cursor/sdk"))))
const version = z.object({ version: z.string() }).parse(JSON.parse(readFileSync(join(root, "package.json"), "utf8"))).version
const sdk = readFileSync(join(root, "dist", "esm", "index.js"), "utf8")
const chunks = ["144.js", "656.js", "856.js", "18.js"].map((file) => readFileSync(join(root, "dist", "esm", file), "utf8")).join("\n")
const types = readFileSync(join(root, "dist", "esm", "agent", "options.d.ts"), "utf8")

const facts: Record<string, string> = {}
const holds = (what: string, test: boolean, evidence: string) => {
  assert.ok(test, `@cursor/sdk ${version}: ${what}`)
  facts[what] = evidence
}

const agentsTable = /CREATE TABLE IF NOT EXISTS agents \(([^;]*?)\);/.exec(chunks)?.[1] ?? ""
holds("the local store keeps no account per agent", agentsTable.includes("agent_id TEXT PRIMARY KEY") && !/api_?key|account|user_id|team/i.test(agentsTable),
  `agents(${agentsTable.replace(/\\n\s*/g, " ").trim()})`)

holds("the key and team are per call, never persisted", /teamId\?: number;/.test(types) && /Not persisted and not read from the CLI config\. Pass it again on\s+\* `Agent\.resume`/.test(types) && /apiKey\?: string;/.test(types),
  "AgentOptions.apiKey and AgentOptions.teamId (\"Not persisted … Pass it again on Agent.resume\")")

const resume = /async resumeAgent\(t,r\)\{const e=await this\.store\.getAgent\(t\);.{0,2000}?blobEncryptionKey:Wr\(e\.metadata\)/.exec(sdk)?.[0] ?? ""
holds("a local resume reads the agent from the local store alone", resume.length > 0 && !/fetch|https?:\/\//.test(resume),
  "LocalPlatform.resumeAgent: store.getAgent(id), options from the call, blobEncryptionKey from the agent's metadata")

holds("the conversation's blob key is the agent's own, sent with each run", /const ID="x-blob-encryption-key"/.test(chunks) && /function Wr\(t\)\{const r=t\?\.\[Hr\];/.test(sdk) && /Hr="blobEncryptionKey"/.test(sdk),
  "metadata.blobEncryptionKey (random, made with the agent) as header x-blob-encryption-key")

holds("a run carries the conversation as blob ids", /AgentRunRequest\|1 conversation_state #0\|2 action #1/.test(sdk),
  "agent.v1.AgentRunRequest: 1 conversation_state, 2 action, … 5 conversation_id")

holds("the service reads the conversation's blobs from the client", /KvServerMessage\|1 id 13\|2 get_blob_args #0 message\|3 set_blob_args #1 message/.test(sdk),
  "KvServerMessage { get_blob_args, set_blob_args } on the run's stream, answered from the local blob store")

console.log(JSON.stringify({ harness: "cursor", sdk: version, facts }, null, 2))
console.log(`@cursor/sdk ${version}: an agent's conversation is the client's (local store, its own blob key, sent with each run under the run's key); nothing on the client binds an agent to the account that started it`)
