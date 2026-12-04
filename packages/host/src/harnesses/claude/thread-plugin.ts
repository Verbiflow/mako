import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, readlink, rm, symlink } from "node:fs/promises"
import { join } from "node:path"
import { publishFile } from "../../base/published-files.js"
import { workspaceBases } from "../../tools/index.js"

/** The plugin's name: Claude names its skills `mako:<name>`, each with `<name>` as an alias. */
export const THREAD_PLUGIN_NAME = "mako"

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
 * links and takes a new one on `reloadPlugins` (checked live, on Mako's pinned build). Answers the plugin's folder.
 */
export async function claudeThreadPlugin(threadDataDir: string, cwd: string): Promise<string> {
  const plugin = join(threadDataDir, "claude-plugin")
  const skills = join(plugin, "skills")
  await mkdir(skills, { recursive: true })
  const manifest = join(plugin, ".claude-plugin", "plugin.json")
  if ((await readFile(manifest, "utf8").catch(() => undefined)) !== MANIFEST) await publishFile(manifest, MANIFEST, { mode: 0o644 })
  const wanted = await linkedSkills(threadDataDir, cwd)
  for (const name of await readdir(skills)) {
    const target = await readlink(join(skills, name)).catch(() => undefined)
    if (target !== undefined && target === wanted.get(name)) wanted.delete(name)
    else await rm(join(skills, name), { recursive: true, force: true })
  }
  for (const [name, target] of wanted) await symlink(target, join(skills, name))
  return plugin
}
