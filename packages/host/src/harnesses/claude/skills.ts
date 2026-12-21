import { readdir, readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import type { ProviderSkillSource } from "../../tools/index.js"
import { claudeRuntime } from "./runtime.js"

const SyncedManifest = z.lazy(() => z.object({ skills: z.array(z.object({ name: z.string(), source: z.string() })) }))

/**
 * Anthropic's own skills, which Claude Code copies from the person's claude.ai account into `skills/synced/<account>`:
 * how to use Claude's browser pane or make a widget for its phone app. Other harnesses were told of them, with
 * descriptions of up to 900 characters each: 30% of what Codex heard in Mako's notes over five days. One the person
 * made there has another `source` in the folder's manifest and stays listed.
 */
export async function anthropicSkills(root: string): Promise<string[]> {
  const synced = join(root, "synced")
  const accounts = await readdir(synced).catch(() => [])
  const found = await Promise.all(accounts.map(async (account) => {
    try {
      const { skills } = SyncedManifest.parse(JSON.parse(await readFile(join(synced, account, "manifest.json"), "utf8")))
      return skills.filter((skill) => skill.source.startsWith("anthropic")).map((skill) => join(synced, account, skill.name))
    } catch {
      return []
    }
  }))
  return found.flat()
}

export const claudeSkillSource: ProviderSkillSource = {
  provider: "claude",
  command: () => claudeRuntime()?.executable ?? null,
  userRoots: (account) => [
    join(account.dir ?? join(homedir(), ".claude"), "skills"),
  ],
  workspaceFolder: ".claude",
  targetUserRoot: (account) =>
    join(account.dir ?? join(homedir(), ".claude"), "skills"),
  readsUniversalRoot: false,
  // Its own list of skills named 1,771 of the 1,773 linked ones Mako told it it lacked (2.1.351, 101 sessions).
  followsLinks: true,
  vendorSkills: anthropicSkills,
  // Not the CLI itself: a Mako launch hands it a plugin linking the project's `.agents/skills` and the Thread's own
  // skills (`claudeThreadPlugin`), which it loads as `mako:<name>` (2.1.335, checked live on Mako's pinned build).
  readsUniversalWorkspace: true,
  readsThreadSkills: true,
}
