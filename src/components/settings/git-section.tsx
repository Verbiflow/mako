import { useEffect, useState } from "react"
import { RotateCcwIcon } from "lucide-react"
import { Action, Keys, ListCard, Segmented, SettingRow, Toggle } from "@/components/ui/kit"
import { commitAttribution, useCommitAttribution } from "@/state/commit-attribution"
import { formatChord } from "@/extend/commands"
import type { CommitAnalysisMode } from "@/lib/types"
import { setPref, usePrefs } from "@/state/prefs"
import { openSettings } from "@/lib/open-settings"
import { git } from "@/state/git"
import { refreshCommitModel } from "@/state/commit-model"
import { CommitKeys } from "./model-connections"
import { WorktreesSection } from "./worktrees-section"
import { PullRequestsAsMe } from "./pull-requests-as-me"
import { desktopGitHubTokens } from "@/state/github-token"
import { desktopGitHubAuthorships } from "@/state/github-authorship"
import { useGitHub } from "@/state/github"
import { GitHubForCloud } from "./github-for-cloud"
import { cloudAccount, useCloudAccount } from "@/state/cloud-account"
import { desktopGitHubCloud, desktopGitHubDevices } from "@/state/github-cloud"

/** Settings › Git covers what writes commit messages, who cloud commits and pull requests are from, and worktrees. How Changes looks is its own panel's menu. */
export function GitSection() {
  // The repository in view, which a new GitHub token is checked against.
  const repository = useGitHub((state) => state.status?.repo)
  const state = useCloudAccount((store) => store.account?.state)
  useEffect(() => cloudAccount.load(), [])
  const signedIn = state?.status === "signed-in" && state.device.kind === "desktop" ? state : undefined
  const devices = !signedIn?.account.entitlements.includes("cloud")
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-ui">GitHub on this device</span>
        <Action tone="tonal" size="xs" onClick={() => openSettings("agents#you-github")}>Manage GitHub account</Action>
      </div>
      <CommitMessages />
      <AgentCommits />
      {signedIn ? <GitHubForCloud
        key={JSON.stringify([signedIn.account.id, signedIn.device.id, signedIn.device.createdAt, signedIn.account.githubId, devices])}
        client={devices ? desktopGitHubDevices : desktopGitHubCloud}
        desktop={devices ? { account: signedIn.account.id, device: signedIn.device.id, createdAt: signedIn.device.createdAt } : undefined}
      /> : null}
      <PullRequestsAsMe tokens={desktopGitHubTokens} authorships={desktopGitHubAuthorships} repository={repository} />
      <section className="flex flex-col gap-3">
        <h3 className="text-ui font-medium">Worktrees</h3>
        <WorktreesSection />
      </section>
    </div>
  )
}

/**
 * Whether agents' commits and pull requests credit Mako: a `Co-authored-by: Mako` trailer, and a line at the end of a
 * pull request. Harnesses' own credits are left out either way. Agents change it through the settings tool too.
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
        title="Credit Mako in commits and pull requests"
        description="Agents' commits list Mako's GitHub bot as a co-author, and their pull requests end with “Made with Mako”. You stay the author. Credits from Claude Code, Codex and other harnesses are left out either way."
      >
        <Toggle
          label="Credit Mako in commits and pull requests"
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
      <div className="flex items-start justify-between gap-6 max-lg:flex-col max-lg:gap-2">
        <div>
          <h3 className="text-ui font-medium">Commit messages</h3>
          <p className="mt-0.5 text-label text-muted-foreground">
            Generate uses your API key to draft a message from the diff. It lists any files skipped for possible secrets.
            It doesn’t use your agents’ subscriptions.
          </p>
        </div>
        {/* How hard Generate reads was a row of its own; it's the heading's one choice, said in its tip. */}
        <span className="mt-0.5 flex flex-wrap items-center gap-3 lg:shrink-0 text-label text-faint">
          <span data-setting-row="depth" title={DEPTH_TEXT[depth]} className="flex items-center gap-1.5">
            Depth
            <Segmented
              label="Depth"
              value={depth}
              options={[{ value: "fast", label: "Fast" }, { value: "deep", label: "Deep" }]}
              onChange={(next) => setPref("commitAnalysis", next)}
            />
          </span>
          <span className="flex items-center gap-1"><Keys keys={formatChord(draftKeys)} /> Generate</span>
        </span>
      </div>
      <CommitKeys />
      <div data-setting-row="commit-instructions" className="flex flex-col gap-2">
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
