import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SyncAreas } from "@mako/host/base/sync-areas"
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
const areas = new SyncAreas()
const keeping = areas.follow()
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
  /** A skill in ~/.agents/skills, as the registry lists it. */
  const universalRecord = (name: string, folder: string, also: SkillRecord["origins"] = []): SkillRecord => ({
    ...record(name, folder), id: `agents:${name}`,
    origins: [{ provider: "agents", account: "default", scope: "user", provenance: join(folder, "SKILL.md"), hash: "h" }, ...also],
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
  const linked = join(mine, "work-only")
  await symlink(await skillAt(join(root, "work-repository"), "work-only"), linked)
  const first = device("first", () => snapshot([]))
  await first.follow(snapshot([record("release-notes", notes), record("deploy-prod", deploy), record("project-only", project, "workspace"), record("signer", keyed), record("work-only", linked)]))
  assert.deepEqual(list.skills.map((skill) => skill.name), ["release-notes"], "a skill with a secret, a project's, and one linked in from a repository, stay")
  assert.deepEqual(list.skills[0]!.files.map((file) => file.path), ["SKILL.md", "scripts/run.sh"])
  assert.equal(files.size, 2, "each file kept once by its SHA-256")
  console.log("ok  a user skill goes up with its files; one that holds a secret, and a project's own, stay")

  // What an installer keeps in ~/.agents/skills and links into a harness's own folder goes up from the folder it keeps.
  const installed = await skillAt(join(root, "installer", ".agents", "skills"), "installed")
  const installedLink = join(mine, "installed")
  await symlink(installed, installedLink)
  const before = structuredClone({ list, files: [...files] })
  const linkedToo = record("installed", installedLink)
  await device("installer", () => snapshot([])).follow(snapshot([{ ...linkedToo, origins: [...linkedToo.origins, ...universalRecord("installed", installed).origins] }]))
  assert.deepEqual(list.skills.map((skill) => skill.name), ["installed", "release-notes"], "the kept folder goes up, though a link to it was found first")
  list = before.list
  files.clear()
  for (const [sha256, bytes] of before.files) files.set(sha256, bytes)
  copied.length = 0
  console.log("ok  a skill linked into a harness's folder goes up from the folder that keeps it, and never from a link alone")

  // A second Mac with none: written into ~/.agents/skills, then copied to the harness that doesn't read that folder.
  const written = join(root, "second", ".agents", "skills", "release-notes")
  const second = device("second", () => snapshot([universalRecord("release-notes", written)]))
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

  // Made on this device in ~/.agents/skills: copied once to the harness that doesn't read that folder, with or without
  // an account; never over that harness's own copy, and not again once the person removed it there.
  copied.length = 0
  const made = await skillAt(join(root, "third", ".agents", "skills"), "made-here")
  const madeHere = universalRecord("made-here", made)
  const third = device("third", () => snapshot([madeHere]))
  const away = { ...store, list: async () => undefined }
  const offline = new SkillAccount({ store: away, sync: { preview: async (_snapshot, skillId, target) => ({ skillId, target, action: "add" as const, summary: "" }), apply: async (_snapshot, skillId, target) => void copied.push(`${target.provider}:${skillId}`) }, discover: async () => snapshot([madeHere]), agentsRoot: join(root, "third", ".agents", "skills"), file: join(root, "third", "skill-account.json") })
  await offline.follow(snapshot([madeHere]))
  assert.deepEqual(copied, ["claude:agents:made-here"], "a skill made here reaches Claude without an account")
  await third.follow(snapshot([madeHere]))
  assert.deepEqual(copied, ["claude:agents:made-here"], "copied once: removed from Claude, it isn't put back")
  // Read through the store: the asserts above narrowed `list` itself.
  assert.ok((await store.list())?.skills.some((skill) => skill.name === "made-here"), "it still goes up once an account is followed")
  const own = await skillAt(join(root, "third", ".agents", "skills"), "own-copy")
  const ownBoth = universalRecord("own-copy", own, [{ provider: "claude", account: "default", scope: "user", provenance: join(root, "claude-own", "SKILL.md"), hash: "other" }])
  await third.follow(snapshot([madeHere, ownBoth]))
  assert.deepEqual(copied, ["claude:agents:made-here"], "a harness's own copy of the name is never replaced")
  console.log("ok  a skill made on this device reaches the harnesses that don't read ~/.agents/skills, once, never over their own")

  // A device whose older record names every skill it had, as both "had here" and "in the account": none of them was
  // ever sent, because a name it had already seen was taken to be the account's. Each one the account lacks goes up
  // once; then a removal another device makes stands.
  list = { skills: [], revision: list.revision }
  const fourthRoot = join(root, "fourth", ".claude", "skills")
  const kept = await skillAt(fourthRoot, "kept-skill")
  const other = await skillAt(fourthRoot, "other-skill")
  await mkdir(join(root, "fourth"), { recursive: true })
  await writeFile(join(root, "fourth", "skill-account.json"), JSON.stringify({ version: 1, names: ["kept-skill", "other-skill"], spread: [] }))
  const fourth = device("fourth", () => snapshot([]))
  await fourth.follow(snapshot([record("kept-skill", kept), record("other-skill", other)]))
  assert.deepEqual((await store.list())?.skills.map((skill) => skill.name), ["kept-skill", "other-skill"], "skills this device saw but never sent go up")
  const listed = (await store.list())!
  assert.ok(await store.write(listed.skills.filter((skill) => skill.name !== "other-skill"), listed.revision), "another device removes one")
  await fourth.follow(snapshot([record("kept-skill", kept), record("other-skill", other)]))
  assert.deepEqual((await store.list())?.skills.map((skill) => skill.name), ["kept-skill"], "a removal another device made stands")
  console.log("ok  skills a device saw but never sent go up once, and a removal elsewhere still stands")

  // The same device following another account: what it agreed with the first says nothing of the second's list.
  let owner = "cloud first"
  const switching = new SkillAccount({ store, sync: { preview: async (_snapshot, skillId, target) => ({ skillId, target, action: "add" as const, summary: "" }), apply: async () => {} }, discover: async () => snapshot([]), agentsRoot: join(root, "fifth", ".agents", "skills"), file: join(root, "fifth", "skill-account.json"), owner: () => owner })
  const fifth = await skillAt(join(root, "fifth", ".claude", "skills"), "fifth-skill")
  await switching.follow(snapshot([record("fifth-skill", fifth)]))
  const firstList = (await store.list())!
  list = { skills: [], revision: firstList.revision + 1 }
  owner = "cloud second"
  await switching.follow(snapshot([record("fifth-skill", fifth)]))
  assert.deepEqual((await store.list())?.skills.map((skill) => skill.name), ["fifth-skill"], "another account's list gets this device's skills too")
  assert.ok(switching.stale(list.revision + 1) && !switching.stale(list.revision), "an event at the revision just read or written needs no look")
  console.log("ok  following another account sends this device's skills to it")

  const skills = areas.readings().areas.find((area) => area.area === "skills-sync")
  assert.equal(skills?.label, "Your skills")
  assert.ok(skills?.lastOkAt, "each look says where the skills stand in Settings › Diagnostics")
  console.log("ok  each skills look reports to the sync areas")
} finally {
  keeping()
  await rm(root, { recursive: true, force: true })
}
