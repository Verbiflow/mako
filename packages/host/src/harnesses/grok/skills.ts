import { homedir } from "node:os"
import { join } from "node:path"
import type { ProviderSkillSource } from "../../tools/index.js"
import { grokHome } from "@mako/sessions"
import { grokExecutable } from "./executable.js"
import { grokTrustsProject } from "./permission-policy.js"

const root = () => join(grokHome(process.env), "skills")

export const grokSkillSource: ProviderSkillSource = {
  provider: "grok",
  command: () => grokExecutable(),
  userRoots: () => [root()],
  workspaceFolder: ".grok",
  targetUserRoot: root,
  // grok 1.0.46 listed skills from `~/.agents/skills` and `.agents/skills` (`npm run harness:self-report -- grok`).
  readsUniversalRoot: true,
  // Grok skips a project's skills until the person trusts its folder (`folder-trust.ts`).
  readsWorkspace: (cwd) => grokTrustsProject({ cwd, home: homedir(), grokHome: grokHome(process.env) }),
}
