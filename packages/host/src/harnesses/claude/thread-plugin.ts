import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { hostWarn } from "../../base/host-log.js"
import { entryAt, linkDirectory, pointsTo } from "../../base/links.js"
import { publishFile } from "../../base/published-files.js"
import { workspaceBases } from "../../tools/index.js"

/** The plugin's name: Claude names its skills `mako:<name>`, each with `<name>` as an alias. */
const THREAD_PLUGIN_NAME = "mako"

const MANIFEST = JSON.stringify({ name: THREAD_PLUGIN_NAME, description: "The skills of this Thread and its project that Claude Code doesn't read itself, from Mako.", version: "1.0.0" })

/** Each skill folder a Thread's plugin links, by name: the project's `.agents/skills`, then the Thread's own over them. */
async function linkedSkills(threadDataDir: string, cwd: string): Promise<Map<string, string>> {
  const wanted = new Map<string, string>()
  const folders = async (root: string) => (await readdir(root, { withFileTypes: true }).catch(() => []))
    .filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && existsSync(join(root, entry.name, "SKILL.md")))
    .map((entry) => entry.name)
  // Nearest folder first; one Claude reads itself from the project's `.claude/skills` isn't linked again.
  for (const base of workspaceBases(cwd))
    for (const name of await folders(join(base, ".agents", "skills")))
      if (!wanted.has(name) && !existsSync(join(base, ".claude", "skills", name))) wanted.set(name, join(base, ".agents", "skills", name))
  for (const name of await folders(join(threadDataDir, "skills"))) wanted.set(name, join(threadDataDir, "skills", name))
  return wanted
}

/**
 * Mako's plugin for a Thread's Claude launches (`<MAKO_THREAD_DATA_DIR>/claude-plugin`): its manifest and a link in
 * `skills` to each project and Thread skill Claude doesn't read itself, made to match them as they are now, so a
 * launch, and `reloadPlugins` after a skill is written, load each as `mako:<name>`. Claude Code 2.1.335 follows the
 * links and takes a new one on `reloadPlugins` (checked live, on Mako's pinned build). A skill that can't be linked is
 * left out and logged: it never keeps a conversation from starting. Answers the plugin's folder.
 */
export async function claudeThreadPlugin(threadDataDir: string, cwd: string): Promise<string> {
  const plugin = join(threadDataDir, "claude-plugin")
  const skills = join(plugin, "skills")
  await mkdir(skills, { recursive: true })
  const manifest = join(plugin, ".claude-plugin", "plugin.json")
  if ((await readFile(manifest, "utf8").catch(() => undefined)) !== MANIFEST) await publishFile(manifest, MANIFEST, { mode: 0o644 })
  const wanted = await linkedSkills(threadDataDir, cwd)
  for (const name of await readdir(skills)) {
    const at = join(skills, name)
    const target = wanted.get(name)
    if (target !== undefined && (await entryAt(at))?.isSymbolicLink() && await pointsTo(at, target)) wanted.delete(name)
    else await rm(at, { recursive: true, force: true })
  }
  for (const [name, target] of wanted)
    await linkDirectory(target, join(skills, name)).catch((error) =>
      hostWarn("skills", "a skill couldn't be linked for Claude Code, so this launch goes without it", { skill: name, error: error instanceof Error ? error.message : String(error) }))
  return plugin
}
