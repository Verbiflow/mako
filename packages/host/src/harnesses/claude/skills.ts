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
  // Its own list of skills named 1,771 of the 1,773 linked ones Mako told it it lacked (2.1.351, 101 sessions).
  followsLinks: true,
  // Not the CLI itself: a Mako launch hands it a plugin linking the project's `.agents/skills` and the Thread's own
  // skills (`claudeThreadPlugin`), which it loads as `mako:<name>` (2.1.335, checked live on Mako's pinned build).
  readsUniversalWorkspace: true,
  readsThreadSkills: true,
}
