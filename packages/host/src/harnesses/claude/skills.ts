import { homedir } from "node:os"
import { join } from "node:path"
import type { ProviderSkillSource } from "../../tools/index.js"
import { claudeRuntime } from "./runtime.js"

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
  // Not the CLI itself: a Mako launch hands it a plugin linking the project's `.agents/skills` and the Thread's own
  // skills (`claudeThreadPlugin`), which it loads as `mako:<name>` (2.1.335, checked live on Mako's pinned build).
  readsUniversalWorkspace: true,
  readsThreadSkills: true,
}
