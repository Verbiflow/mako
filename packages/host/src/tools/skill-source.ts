import type { HarnessAccount } from "./harnesses.js"

export interface ProviderSkillSource {
  provider: string
  command(): string | null
  userRoots(account: HarnessAccount): string[]
  workspaceFolder: string
  targetUserRoot(account: HarnessAccount): string
  /**
   * Whether the CLI loads `~/.agents/skills` and `.agents/skills` itself.
   * Declare `true` only after a live check shows the CLI listing a skill
   * that exists in that root alone; until then a reference to such a skill
   * is handed over in the prompt, which costs a few kilobytes and never
   * fails silently.
   */
  readsUniversalRoot: boolean
  /**
   * Whether the CLI loads a skill whose folder in its own root is a link to one elsewhere, by the same live check:
   * skill installers keep one copy in `~/.agents/skills` and link it into each harness's folder.
   */
  followsLinks?: boolean
  /**
   * The skill folders in `root` the harness's vendor put there itself, for that harness: no other is told of them, and
   * they neither follow the account nor show as the person's.
   */
  vendorSkills?(root: string): Promise<readonly string[]>
  /**
   * Whether it loads a project's `.agents/skills` though not the person's (`readsUniversalRoot` when absent), by the
   * same live check: Antigravity does.
   */
  readsUniversalWorkspace?: boolean
  /**
   * Whether a launch of it by Mako loads the Thread's own skills (`<MAKO_THREAD_DATA_DIR>/skills`): Claude does, through
   * the plugin Mako hands its launch (`claudeThreadPlugin`). Every other harness hears them in the `skills` block.
   */
  readsThreadSkills?: boolean
  /**
   * Whether the CLI loads the project's skills in `cwd`, its own folder's
   * and `.agents/skills`; always, when absent. A project skill it won't load
   * there is handed over like one from another provider.
   */
  readsWorkspace?(cwd: string): boolean
}
