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
}
