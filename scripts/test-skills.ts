import assert from "node:assert/strict"
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  discoverSkillRecords,
  hashSkillDirectory,
  skillRegistry,
  type SkillRoot,
} from "@mako/host/tools/skill-registry"
import { anthropicSkills } from "@mako/host/harnesses/claude/skills"
import { skillSync } from "@mako/host/tools/skill-sync"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { toolHarnesses } from "@mako/host/harnesses/tool-harnesses"
import type { SkillRegistrySnapshot } from "@mako/host/contracts/mcp-skills-integrations"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

const nativeStores = new NativeStores(false)

const providerHost = createHarnessHost(detachedHarnessContext(nativeStores))

const directory = await mkdtemp(join(tmpdir(), "mako-skills-"))
const harnesses = toolHarnesses(providerHost)
const sync = skillSync(harnesses, skillRegistry(harnesses), join(directory, "backups"))

async function writeSkill(
  root: string,
  name: string,
  description: string,
  body: string
) {
  const path = join(root, name)
  await mkdir(join(path, "scripts"), { recursive: true })
  await writeFile(
    join(path, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\nlicense: MIT\n---\n\n${body}\n`
  )
  await writeFile(join(path, "scripts", "check.sh"), "echo checked\n")
  return path
}

try {
  const agentsRoot = join(directory, ".agents", "skills")
  const claudeRoot = join(directory, ".claude-source", "skills")
  const cursorRoot = join(directory, ".cursor-source", "skills")
  const review = await writeSkill(
    agentsRoot,
    "code-review",
    "Review changes safely.",
    "# Review\nCheck behavior and tests."
  )
  await writeSkill(
    claudeRoot,
    "code-review",
    "Review changes safely.",
    "# Review\nCheck behavior and tests."
  )
  await writeSkill(
    cursorRoot,
    "code-review",
    "Review changes differently.",
    "# Review\nOnly inspect formatting."
  )
  const unsafe = await writeSkill(
    agentsRoot,
    "unsafe-link",
    "Contains a symlink.",
    "# Unsafe"
  )
  await symlink("/tmp", join(unsafe, "references"))

  const roots: SkillRoot[] = [
    {
      provider: "agents",
      account: "local",
      scope: "workspace",
      root: agentsRoot,
    },
    {
      provider: "claude",
      account: "default",
      scope: "user",
      root: claudeRoot,
    },
    {
      provider: "cursor",
      account: "default",
      scope: "user",
      root: cursorRoot,
    },
  ]
  const records = await discoverSkillRecords(roots)
  const reviews = records.filter((skill) => skill.name === "code-review")
  assert.equal(reviews.length, 1)
  assert.equal(reviews[0]?.conflict, "drift")
  assert.equal(reviews[0]?.origins.length, 3)
  assert.equal(
    records.find((skill) => skill.name === "unsafe-link")?.portable,
    false
  )

  // An installer keeps one copy and links it into a harness's folder: listed where that harness follows links, and only right in its root.
  const elsewhere = join(directory, "kept")
  const linked = await writeSkill(elsewhere, "linked-in", "Kept elsewhere.", "# Linked")
  const linkRoot = join(directory, "link-root")
  await writeSkill(linkRoot, "own", "Its own.", "# Own")
  await symlink(linked, join(linkRoot, "linked-in"))
  await symlink(elsewhere, join(linkRoot, "own", "more"))
  await symlink(join(elsewhere, "gone"), join(linkRoot, "broken"))
  const linkNames = async (followsLinks: boolean) =>
    (await discoverSkillRecords([{ provider: "claude", account: "default", scope: "user", root: linkRoot, followsLinks }])).map((skill) => skill.name).toSorted()
  assert.deepEqual(await linkNames(false), ["own"])
  assert.deepEqual(await linkNames(true), ["linked-in", "own"])

  // Anthropic's own skills, which Claude Code syncs into its folder, are for Claude alone; one the person made on claude.ai stays theirs.
  const claudeFolder = join(directory, "claude-folder")
  const syncedAccount = join(claudeFolder, "synced", "account")
  await writeSkill(syncedAccount, "vendor-widgets", "For Claude's own app.", "# Widgets")
  await writeSkill(syncedAccount, "my-own", "Made on claude.ai.", "# Mine")
  await writeFile(join(syncedAccount, "manifest.json"), JSON.stringify({ skills: [{ name: "vendor-widgets", source: "anthropic-example" }, { name: "my-own", source: "user" }] }))
  const claudeSkills = await discoverSkillRecords([{ provider: "claude", account: "default", scope: "user", root: claudeFolder, vendorSkills: anthropicSkills }])
  assert.deepEqual(claudeSkills.map((skill) => skill.name), ["my-own"])

  const selected = reviews.find((skill) =>
    skill.origins.some((origin) => origin.provider === "agents")
  )
  assert.ok(selected)
  const snapshot: SkillRegistrySnapshot = {
    cwd: directory,
    generatedAt: 1,
    skills: records,
    providers: [
      {
        id: "grok",
        label: "Grok",
        account: "default",
        available: true,
        readsUniversalRoot: false,
        readsWorkspace: true,
      },
    ],
  }
  const target = {
    provider: "grok" as const,
    account: "default",
    scope: "workspace" as const,
  }
  const preview = await sync.preview(snapshot, selected.id, target)
  assert.equal(preview.action, "add")
  await sync.apply(snapshot, selected.id, target)
  const installed = join(directory, ".grok", "skills", "code-review")
  assert.equal(await hashSkillDirectory(installed), selected.hash)
  assert.equal(
    await readFile(join(installed, "scripts", "check.sh"), "utf8"),
    "echo checked\n"
  )
  await assert.rejects(
    sync.apply(snapshot, selected.id, target),
    /Preview this skill change/
  )

  const [alternative] = await discoverSkillRecords([roots[2]!])
  assert.ok(alternative)
  snapshot.skills.push(alternative)
  const replace = await sync.preview(snapshot, alternative.id, target)
  assert.equal(replace.action, "replace")
  await writeFile(join(installed, "SKILL.md"), "changed after preview")
  await assert.rejects(
    sync.apply(snapshot, alternative.id, target),
    /changed after preview/
  )

  const removePreview = await sync.previewRemove(snapshot, selected.id, target)
  assert.equal(removePreview.action, "remove")
  await sync.apply(snapshot, selected.id, target)
  await assert.rejects(readFile(join(installed, "SKILL.md")), /ENOENT/)
  // The removed copy is in Mako's backups, under its root's hash, never beside the harness's folder.
  const [kept] = await readdir(join(directory, "backups"))
  assert.equal(existsSync(join(directory, ".grok", ".mako-skill-backups")), false)
  assert.ok((await readdir(join(directory, "backups", kept!))).some((name) => name.startsWith("code-review-")))
  assert.equal((await readFile(join(directory, "backups", kept!, "root.txt"), "utf8")).trim(), join(directory, ".grok", "skills"))
  assert.equal(await hashSkillDirectory(review), selected.hash)

  // Looked at from the home itself, as the account follow does: the home's folders stay user roots.
  const home = join(directory, "home")
  await writeSkill(join(home, ".agents", "skills"), "home-skill", "A skill in the home", "Do it.")
  const homeWas = process.env.HOME
  process.env.HOME = home
  try {
    const fromHome = await skillRegistry(harnesses).discover(home)
    assert.deepEqual(fromHome.skills.find((skill) => skill.name === "home-skill")?.origins.map((origin) => `${origin.provider}:${origin.scope}`), ["agents:user"])
  } finally {
    process.env.HOME = homeWas
  }
} finally {
  await rm(directory, { recursive: true, force: true })
}

console.log("skill registry and transactional sync checks passed")
