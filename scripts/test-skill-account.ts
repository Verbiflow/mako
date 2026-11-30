import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SkillAccount, type SkillAccountStore } from "@mako/host/tools/skill-account"
import type { AccountSkill, AccountSkillList } from "@mako/host/contracts/account-skills"
import type { SkillRecord, SkillRegistrySnapshot, SkillSyncTarget } from "@mako/host/contracts/mcp-skills-integrations"

/**
 * The skills that follow the account: a user skill goes up with its files kept once by their SHA-256, a device that
 * lacks it writes it into ~/.agents/skills and copies it to each harness that doesn't read that folder; one with a
 * secret stays on its device; one removed on a device leaves the list and isn't put back. Scratch folders, a stand-in
 * for the account and for Settings' sync.
 */
const root = await mkdtemp(join(tmpdir(), "mako-skill-account-"))
try {
  let list: AccountSkillList = { skills: [], revision: 0 }
  const files = new Map<string, Uint8Array>()
  const store: SkillAccountStore = {
    list: async () => list,
    write: async (skills: AccountSkill[], expected: number) => {
      if (expected !== list.revision) return false
      list = { skills, revision: list.revision + 1 }
      return true
    },
    put: async (sha256, bytes) => void files.set(sha256, bytes),
    get: async (sha256) => files.get(sha256)!,
  }
  const skillAt = async (base: string, name: string, extra: Record<string, string> = {}) => {
    const folder = join(base, name)
    await mkdir(join(folder, "scripts"), { recursive: true })
    await writeFile(join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} for tests\n---\nDo it.\n`)
    await writeFile(join(folder, "scripts", "run.sh"), "echo run\n")
    for (const [path, text] of Object.entries(extra)) await writeFile(join(folder, path), text)
    return folder
  }
  const record = (name: string, folder: string, scope: "user" | "workspace" = "user"): SkillRecord => ({
    id: `claude:${name}`, name, description: `${name} for tests`, hash: "h", bytes: 1, files: 2, portable: true,
    origins: [{ provider: "claude", account: "default", scope, provenance: join(folder, "SKILL.md"), hash: "h" }],
  })
  const snapshot = (skills: SkillRecord[]): SkillRegistrySnapshot => ({
    cwd: root, generatedAt: 0, skills,
    providers: [
      { id: "claude", label: "Claude Code", account: "default", available: true, readsUniversalRoot: false, readsWorkspace: true },
      { id: "codex", label: "Codex", account: "default", available: true, readsUniversalRoot: true, readsWorkspace: true },
    ],
  })
  const copied: string[] = []
  const device = (name: string, discovered: () => SkillRegistrySnapshot) =>
    new SkillAccount({
      store,
      sync: {
        preview: async (_snapshot, skillId, target: SkillSyncTarget) => ({ skillId, target, action: "add" as const, summary: "" }),
        apply: async (_snapshot, skillId, target: SkillSyncTarget) => void copied.push(`${target.provider}:${skillId}`),
      },
      discover: async () => discovered(),
      agentsRoot: join(root, name, ".agents", "skills"),
      file: join(root, name, "skill-account.json"),
    })

  // The first Mac: release-notes goes up; one with a key in it, and a project's own, stay.
  const mine = join(root, "first", ".claude", "skills")
  const notes = await skillAt(mine, "release-notes")
  const deploy = await skillAt(mine, "deploy-prod", { "config.txt": "token = ghp_" + "a".repeat(36) + "\n" })
  const project = await skillAt(join(root, "project", ".claude", "skills"), "project-only")
  const keyed = await skillAt(mine, "signer", { "deploy.pem": "not a real key\n" })
  const first = device("first", () => snapshot([]))
  await first.follow(snapshot([record("release-notes", notes), record("deploy-prod", deploy), record("project-only", project, "workspace"), record("signer", keyed)]))
  assert.deepEqual(list.skills.map((skill) => skill.name), ["release-notes"], "a skill with a secret, and a project's, stay")
  assert.deepEqual(list.skills[0]!.files.map((file) => file.path), ["SKILL.md", "scripts/run.sh"])
  assert.equal(files.size, 2, "each file kept once by its SHA-256")
  console.log("ok  a user skill goes up with its files; one that holds a secret, and a project's own, stay")

  // A second Mac with none: written into ~/.agents/skills, then copied to the harness that doesn't read that folder.
  const written = join(root, "second", ".agents", "skills", "release-notes")
  const second = device("second", () => snapshot([{ ...record("release-notes", written), id: "agents:release-notes" }]))
  assert.deepEqual(await second.follow(snapshot([])), ["release-notes"])
  assert.equal(await readFile(join(written, "scripts", "run.sh"), "utf8"), "echo run\n")
  assert.deepEqual(copied, ["claude:agents:release-notes"], "Codex reads ~/.agents/skills by itself")
  console.log("ok  a second Mac writes the account's skill into ~/.agents/skills and copies it where it isn't read")

  // Removed on the second Mac: it leaves the list, and the first Mac, which still has it, doesn't put it back.
  await second.follow(snapshot([record("release-notes", written)]))
  await second.follow(snapshot([]))
  assert.deepEqual(list.skills, [])
  await first.follow(snapshot([record("release-notes", notes)]))
  assert.deepEqual(list.skills, [], "a removal stands")
  console.log("ok  a skill removed on a device leaves the account's list, and isn't put back")
} finally {
  await rm(root, { recursive: true, force: true })
}
