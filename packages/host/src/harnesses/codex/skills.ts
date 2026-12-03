import { homedir } from "node:os"
import { join } from "node:path"
import type { ProviderSkillSource } from "../../tools/index.js"
import { codexExecutableCandidates } from "./executable.js"

export const codexSkillSource: ProviderSkillSource = {
  provider: "codex",
  command: () => codexExecutableCandidates()[0] ?? null,
  userRoots: (account) => [
    join(account.dir ?? join(homedir(), ".codex"), "skills"),
  ],
  workspaceFolder: ".codex",
  targetUserRoot: (account) =>
    join(account.dir ?? join(homedir(), ".codex"), "skills"),
  readsUniversalRoot: true,
}
