import fsPromises from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { mock } from "node:test"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises"
import { linkDirectory } from "@mako/host/base/links"
import { discoverSkillRecords, workspaceBases, type SkillRoot } from "@mako/host/tools/skill-registry"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SKILLS_BLOCK_CHARS, skillsBlock, unloadedSkills } from "@mako/host/contracts/skill-reach"
import type { SkillProviderStatus, SkillRecord } from "@mako/host/contracts/mcp-skills-integrations"
import { claudeThreadPlugin } from "@mako/host/harnesses/claude/thread-plugin"
import { SKILL_SNAPSHOT_MS, SkillSnapshots } from "@mako/host/tools/skill-snapshots"

const record = (name: string, scope: "user" | "workspace", provider = "agents"): SkillRecord => ({
  id: `${provider}:${name}`, name, description: `What ${name} does`, hash: name, bytes: 10, files: 1, portable: true,
  origins: [{ provider, account: "local", scope, provenance: `/x/${name}/SKILL.md`, hash: name }],
})
const status = (id: string, extra: Partial<SkillProviderStatus> = {}): SkillProviderStatus => ({ id, label: id, account: "default", available: true, readsUniversalRoot: true, readsWorkspace: true, ...extra })
const snapshot = {
  skills: [record("release", "user"), record("deploy", "workspace"), record("ship", "user", "claude")],
  providers: [status("codex"), status("claude", { readsUniversalRoot: false, readsUniversalWorkspace: true, readsThreadSkills: true }), status("antigravity", { readsUniversalRoot: false, readsUniversalWorkspace: true })],
}
const thread = [record("notes", "workspace")]
const names = (harness: string) => unloadedSkills(snapshot, thread, harness).map((skill) => skill.name)

// Who hears which skill: a harness loads what it reads itself, and hears the rest in the block.
assert.deepEqual(names("codex"), ["notes", "ship"], "Codex reads both universal roots; the Thread's skills and Claude's own are listed")
assert.deepEqual(names("claude"), ["release"], "Claude's plugin loads the project's and the Thread's; ~/.agents/skills it reads once Mako copies them, so until then it's listed")
assert.deepEqual(names("antigravity"), ["notes", "release", "ship"], "Antigravity reads the project's .agents/skills only")
assert.deepEqual(unloadedSkills(snapshot, [record("deploy", "workspace")], "codex").map((skill) => skill.name), ["deploy", "ship"], "a Thread skill takes its name's place")

// The block: once a line each, and how to read one; nothing when the harness loads them all.
const block = skillsBlock(unloadedSkills(snapshot, thread, "codex"))!
assert.equal(block.id, "skills")
assert.match(block.text, /skill read <name>/)
assert.match(block.text, /^- notes: What notes does$/m)
assert.equal(skillsBlock([]), undefined, "a harness that loads every skill hears nothing")
const many = Array.from({ length: 80 }, (_, index) => ({ name: `skill-${index}`, description: "x".repeat(60) }))
const capped = skillsBlock(many)!
assert.ok(capped.text.length <= SKILLS_BLOCK_CHARS, `${capped.text.length} characters`)
const more = Number(/…and (\d+) more: skill list names them\.$/.exec(capped.text)?.[1])
assert.equal(more + capped.text.split("\n").filter((line) => line.startsWith("- ")).length, 80, "past the cap, how many more, all counted")

// Snapshots: read once and kept, until a skill is written or the follow's tick passes.
let reads = 0
let clock = 0
const snapshots = new SkillSnapshots({ roots: async () => (reads++, []), readers: () => [] }, () => clock)
await snapshots.folder("/a")
await snapshots.folder("/a")
assert.equal(reads, 1, "a second note reads nothing")
snapshots.changed()
await snapshots.folder("/a")
assert.equal(reads, 2, "a skill written: read again")
clock += SKILL_SNAPSHOT_MS
await snapshots.folder("/a")
assert.equal(reads, 3, "and after the follow's tick")

// Each root a folder reads is kept as the folder is: a new folder reads only its own project's, and a written skill
// reads every root again.
{
  const base = await realpath(await mkdtemp(join(tmpdir(), "mako-skills-roots-")))
  try {
    const skillAt = async (dir: string, name: string) => { await mkdir(join(dir, name), { recursive: true }); await writeFile(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: d\n---\nx\n`) }
    const person: SkillRoot = { provider: "agents", account: "local", scope: "user", root: join(base, "home", ".agents", "skills") }
    const project = (cwd: string): SkillRoot => ({ provider: "agents", account: "local", scope: "workspace", root: join(cwd, ".agents", "skills") })
    const registry = {
      roots: async (cwd: string) => [person, project(cwd)],
      readers: () => [],
    }
    const named = async (kept: SkillSnapshots, cwd: string) => (await kept.folder(cwd)).skills.map((skill) => skill.name).sort()
    await skillAt(person.root, "mine")
    await skillAt(project(join(base, "a")).root, "a-only")
    await skillAt(project(join(base, "b")).root, "b-only")
    const kept = new SkillSnapshots(registry, () => 0)
    const reference = join(person.root, "mine", "reference.txt")
    await writeFile(reference, "Needed only when using the skill")
    const reads = mock.method(fsPromises, "readFile")
    syncBuiltinESMExports()
    try {
      await Promise.all([named(kept, join(base, "a")), named(kept, join(base, "a"))])
      const paths = reads.mock.calls.map(call => String(call.arguments[0]))
      assert.ok(!paths.includes(reference), "a note must not read a skill's reference files")
      assert.equal(paths.filter(path => path === join(person.root, "mine", "SKILL.md")).length, 1)
    } finally {
      reads.mock.restore()
      syncBuiltinESMExports()
    }
    assert.deepEqual(await named(kept, join(base, "a")), ["a-only", "mine"])
    const [full] = await discoverSkillRecords([person])
    assert.equal(full?.files, 2, "full registry still hashes the package")
    await skillAt(person.root, "later")
    assert.deepEqual(await named(kept, join(base, "b")), ["b-only", "mine"], "a new folder reads its own project's skills, and the person's as another folder read them")
    kept.changed()
    assert.deepEqual(await named(kept, join(base, "b")), ["b-only", "later", "mine"], "a skill written through Mako: every root is read again")
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

// Claude's plugin: links to the project's .agents/skills and the Thread's own, kept to match them.
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-skills-block-")))
try {
  const project = join(root, "project")
  const data = join(root, "thread")
  const skill = async (dir: string, name: string) => { await mkdir(join(dir, name), { recursive: true }); await writeFile(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: d\n---\nx\n`) }
  await mkdir(join(project, ".git"), { recursive: true })
  await skill(join(project, ".agents", "skills"), "deploy")
  await skill(join(project, ".agents", "skills"), "both")
  await skill(join(project, ".claude", "skills"), "both")
  await skill(join(data, "skills"), "notes")
  const plugin = await claudeThreadPlugin(data, project)
  const linked = async () => Object.fromEntries(await Promise.all((await readdir(join(plugin, "skills"))).sort().map(async (name) => [name, await realpath(join(plugin, "skills", name))])))
  assert.deepEqual(await linked(), { deploy: join(project, ".agents", "skills", "deploy"), notes: join(data, "skills", "notes") }, "one Claude reads from .claude/skills itself isn't linked again")
  await rm(join(project, ".agents", "skills", "deploy"), { recursive: true })
  await skill(join(data, "skills"), "later")
  await linkDirectory(join(root, "nowhere"), join(plugin, "skills", "stray"))
  await claudeThreadPlugin(data, project)
  assert.deepEqual(Object.keys(await linked()), ["later", "notes"], "a removed skill's link goes, a new one's comes, a stray goes")

  // A folder in no repository, below the person's home (2026-12-21, Windows): the walk up reached the home and linked
  // every skill of the person's as the project's, and no message could be sent there, as Windows refused the links.
  const home = join(root, "home")
  const folder = join(home, "work", "notes-only")
  await mkdir(folder, { recursive: true })
  await skill(join(home, ".agents", "skills"), "mine")
  await skill(join(home, "work", ".agents", "skills"), "shared")
  const homeVariable = process.platform === "win32" ? "USERPROFILE" : "HOME"
  const before = process.env[homeVariable]
  process.env[homeVariable] = home
  try {
    assert.deepEqual(workspaceBases(folder), [folder, join(home, "work")], "up to the home and never it")
    assert.deepEqual(workspaceBases(home), [], "the home's own skills are the person's, not a project's")
    if (process.platform === "win32") assert.deepEqual(workspaceBases(folder.toLowerCase()), [folder, join(home, "work")].map((path) => path.toLowerCase()), "a path in another case stops at the home too")
    await claudeThreadPlugin(data, folder)
    assert.deepEqual(Object.keys(await linked()), ["later", "notes", "shared"], "the person's own skills aren't linked as a project's")
  } finally {
    if (before === undefined) delete process.env[homeVariable]
    else process.env[homeVariable] = before
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
console.log("Skills block: each harness hears the skills it doesn't load itself, within its cap; notes read kept snapshots, and a new folder only its own project's roots; Claude's Thread plugin links the project's and the Thread's skills and follows them")
