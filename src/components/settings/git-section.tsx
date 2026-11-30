import { lazy, Suspense, useEffect, useState } from "react"
import { RotateCcwIcon } from "lucide-react"
import { Action, Keys, ListCard, Segmented, SettingRow, Toggle } from "@/components/ui/kit"
import { commitAttribution, useCommitAttribution } from "@/state/commit-attribution"
import { formatChord } from "@/extend/commands"
import type { CommitAnalysisMode } from "@/lib/types"
import { setPref, usePrefs } from "@/state/prefs"
import { git } from "@/state/git"
import { refreshCommitModel } from "@/state/commit-model"
import { CommitKeys } from "./model-connections"
import { WorktreesSection } from "./worktrees-section"
import { PullRequestsAsMe } from "./pull-requests-as-me"
import { desktopGitHubTokens } from "@/state/github-token"
import { desktopGitHubAuthorships } from "@/state/github-authorship"
import { useGitHub } from "@/state/github"

/** GitHub on this Mac, loaded as Settings › Git opens rather than with the window. */
const GitHubOnThisMac = lazy(() => import("./github-sign-in").then((module) => ({ default: module.GitHubOnThisMac })))

/** Settings › Git: GitHub on this Mac, what writes commit messages, who cloud commits and pull requests are from, and worktrees. How Changes looks is its own panel's menu. */
export function GitSection() {
  // The repository in view, which a new GitHub token is checked against.
  const repository = useGitHub((state) => state.status?.repo)
  return (
    <div className="flex flex-col gap-8">
      <Suspense fallback={null}>
        <GitHubOnThisMac />
      </Suspense>
      <CommitMessages />
      <AgentCommits />
      <PullRequestsAsMe tokens={desktopGitHubTokens} authorships={desktopGitHubAuthorships} repository={repository} />
      <section className="flex flex-col gap-3">
        <h3 className="text-ui font-medium">Worktrees</h3>
        <WorktreesSection />
      </section>
    </div>
  )
}

/**
 * Whether agents' commits and pull requests name the harness, model and Thread that made them: a `Made-with` trailer,
 * and a co-author for a harness that adds none. Only IDs, never a title. Agents change it through the settings tool too.
 */
function AgentCommits() {
  const on = useCommitAttribution((state) => state.on)
  useEffect(() => {
    void commitAttribution.load()
  }, [])
  if (on === null) return null
  return (
    <ListCard>
      <SettingRow
        title="Name the agent on its commits"
        description="Each commit and pull request an agent makes says which harness and model made it, and the Thread's ID: Made-with: Mako (Codex gpt-6.1) · Thread 1a2b3c4d."
      >
        <Toggle
          label="Name the agent on its commits"
          on={on}
          onChange={() => void commitAttribution.set(!on)}
        />
      </SettingRow>
    </ListCard>
  )
}

const DEPTH_TEXT = {
  fast: "Reads the diff in one request when it fits, or in summarized pieces when it doesn't, at low reasoning.",
  deep: "Reasons harder, and may reread parts of the original diff before writing. Slower, and more requests.",
} satisfies Record<CommitAnalysisMode, string>

/**
 * Everything about Generate in one place: the API key that writes the
 * message, how hard it reads, and the person's instructions. Harnesses never
 * draft, so nothing here depends on an agent's sign-in.
 */
function CommitMessages() {
  const stored = usePrefs((prefs) => prefs.commitPrompt)
  const depth = usePrefs((prefs) => prefs.commitAnalysis)
  const draftKeys = usePrefs((prefs) => prefs.keybindings["workspace.generate-commit"] ?? "mod+shift+g")
  const [fallback, setFallback] = useState("")
  const [draft, setDraft] = useState<string | null>(null)
  useEffect(() => {
    void git.defaultPrompt().then(setFallback, () => setFallback(""))
    void refreshCommitModel()
  }, [])
  const value = draft ?? stored ?? fallback
  const customized = Boolean(stored && stored !== fallback)
  return (
    <section id="commit-messages" className="flex scroll-mt-9 flex-col gap-3">
      <div className="flex items-start justify-between gap-6">
        <div>
          <h3 className="text-ui font-medium">Commit messages</h3>
          <p className="mt-0.5 text-label text-muted-foreground">
            Generate writes one from the exact diff with your own API key, and names any file that looks like a secret
            and was left out. Your agents' subscriptions aren't used.
          </p>
        </div>
        <span className="mt-0.5 flex shrink-0 items-center gap-1 text-label text-faint">
          <Keys keys={formatChord(draftKeys)} /> Generate
        </span>
      </div>
      <CommitKeys />
      <ListCard>
        <SettingRow title="Depth" description={DEPTH_TEXT[depth]}>
          <Segmented
            label="Depth"
            value={depth}
            options={[{ value: "fast", label: "Fast" }, { value: "deep", label: "Deep" }]}
            onChange={(next) => setPref("commitAnalysis", next)}
          />
        </SettingRow>
      </ListCard>
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <label htmlFor="commit-instructions" className="text-ui font-medium">Instructions</label>
          <span className="text-label text-faint">{customized ? "Customized" : "Default"}</span>
        </div>
        <textarea
          id="commit-instructions"
          aria-label="Commit instructions"
          value={value}
          spellCheck={false}
          rows={8}
          maxLength={12_000}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            if (draft !== null) setPref("commitPrompt", draft.trim() ? draft : undefined)
            setDraft(null)
          }}
          className="w-full resize-y bg-raised px-2.5 py-2 font-mono text-ui leading-relaxed focus:outline-none focus-visible:ring-1 focus-visible:ring-border"
        />
        <div>
          <Action
            tone="ghost"
            size="xs"
            disabled={!customized}
            onClick={() => {
              setDraft(null)
              setPref("commitPrompt", undefined)
            }}
          >
            <RotateCcwIcon />
            Restore default
          </Action>
        </div>
      </div>
    </section>
  )
}
