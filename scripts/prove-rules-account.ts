// The person's rules and lessons following the account through a live account service, as two Macs' hosts follow it
// (`RulesAccount`, `tools/rules-account.ts`): each Mac's own rule file, its clone of one project at its own path, and
// the account's route. Mac A saves its layers and a lesson; Mac B, whose clone is elsewhere, takes them; Mac B edits a
// layer and forgets the lesson; Mac A takes both; and the account's record reads back exactly what both say.
//
// Two enrolled desktops of one test account, by environment, read in this process and never printed:
//   MAKO_RULES_GATEWAY, MAKO_RULES_ACCOUNT, MAKO_RULES_TOKEN_A, MAKO_RULES_TOKEN_B
//
//   npx tsx scripts/prove-rules-account.ts
// Prints one JSON line per check and exits 1 if any failed.
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { accountRulesPath, AccountRulesAnswerSchema, rulesForProject, type AccountRules, type AccountRulesAnswer } from "@mako/protocol/account-rules"
import { MemorySchema } from "@mako/host/contracts/memory"
import { RulesAccount, type PersonRules } from "@mako/host/tools/rules-account"

const need = (name: string): string => process.env[name] || (() => { throw new Error(`${name} isn't set`) })()
const gateway = need("MAKO_RULES_GATEWAY")
const account = need("MAKO_RULES_ACCOUNT")
const PROJECT = "github.com/acme/rules-proof"

async function call(token: string, method: "GET" | "PATCH", body?: { rules: AccountRules }): Promise<AccountRulesAnswer> {
  const response = await fetch(new URL(accountRulesPath(account), gateway), { method, headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body && { "content-type": "application/json" }) }, ...(body && { body: JSON.stringify(body) }) })
  if (!response.ok) throw new Error(`${method} rules: ${response.status}`)
  return AccountRulesAnswerSchema.parse(await response.json())
}

let failed = false
/** One check, with what it saw as JSON text. */
function check(name: string, ok: boolean, evidence: string) {
  failed ||= !ok
  console.log(`{"check":${JSON.stringify(name)},"ok":${ok},"evidence":${evidence}}`)
}

const root = await mkdtemp(join(tmpdir(), "mako-rules-proof-"))
try {
  const mac = (name: string, token: string, folder: string) => {
    const file: PersonRules = { folders: {}, memories: [] }
    const follow = new RulesAccount({
      store: { read: () => call(token, "GET"), write: (rules) => call(token, "PATCH", { rules }) },
      rules: { read: () => structuredClone(file), change: (change) => void change(file), folders: () => [folder] },
      projectOf: async (each) => (each === folder ? PROJECT : undefined),
      file: join(root, name, "rules-account.json"),
    })
    return { file, follow }
  }
  const a = mac("a", need("MAKO_RULES_TOKEN_A"), "/Users/someone/code/rules-proof")
  const b = mac("b", need("MAKO_RULES_TOKEN_B"), "/Volumes/work/rules-proof")
  const now = Date.now()
  a.file.you = "Answer briefly."
  a.file.youAt = now
  a.file.folders["/Users/someone/code/rules-proof"] = { you: "Prefer small PRs here.", youAt: now, shared: "Run npm test before a PR.", sharedAt: now }
  a.file.memories.push({ id: "rules-proof-lesson", scope: "folder", folder: "/Users/someone/code/rules-proof", topic: "Releases", lesson: "Tag before publishing.", savedAt: now, confirmedAt: now })
  await a.follow.follow()
  const sent = rulesForProject((await call(need("MAKO_RULES_TOKEN_B"), "GET")).rules, PROJECT)
  check("Mac A's layers and lesson are in the account, under the project's repository", sent.you === "Answer briefly." && sent.youInProject === "Prefer small PRs here." && sent.shared === "Run npm test before a PR." && sent.memories.length === 1, JSON.stringify(sent))

  const taken = await b.follow.follow()
  const bFolder = b.file.folders["/Volumes/work/rules-proof"]
  check("Mac B takes them into its own clone's folder", taken === 4 && b.file.you === "Answer briefly." && bFolder?.you === "Prefer small PRs here." && bFolder.shared === "Run npm test before a PR." && b.file.memories.map((raw) => MemorySchema.parse(raw).folder).join() === "/Volumes/work/rules-proof", JSON.stringify({ taken, b: b.file }))

  b.file.you = "Answer in full."
  b.file.youAt = Date.now() + 1
  b.file.removedMemories = ["rules-proof-lesson"]
  b.file.memories.splice(0)
  await b.follow.follow()
  await a.follow.follow()
  check("Mac B's later edit and its Forget reach Mac A", a.file.you === "Answer in full." && a.file.memories.length === 0, JSON.stringify({ a: a.file }))

  const final = await call(need("MAKO_RULES_TOKEN_A"), "GET")
  const read = rulesForProject(final.rules, PROJECT)
  check("the account reads back exactly what both Macs say", JSON.stringify(read) === JSON.stringify({ you: "Answer in full.", youInProject: "Prefer small PRs here.", shared: "Run npm test before a PR.", memories: [] }) && final.rules["memory:rules-proof-lesson"]?.value === null, JSON.stringify({ read, revision: final.revision }))

  const again = await a.follow.follow()
  check("a look with nothing new changes nothing", again === 0 && (await call(need("MAKO_RULES_TOKEN_A"), "GET")).revision === final.revision, JSON.stringify({ again }))
} finally {
  await rm(root, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
