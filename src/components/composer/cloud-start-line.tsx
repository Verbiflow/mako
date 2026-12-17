import { useEffect } from "react"
import { accessWords, awayWords, LEFT_HERE_WORDS, staysWords, type CloudStartPlan } from "@mako/host/contracts/cloud-start"
import { LockIcon, SparklesIcon } from "lucide-react"
import { localWords } from "@mako/protocol/computer-words"
import { Action } from "@/components/ui/kit"
import { ConnectGitHub } from "@/components/github/connect-github"
import { desktopGitHubCloud } from "@/state/github-cloud"
import { cloudSetupNeed, giveStartAccess, noteSettingUp, readCloudStartPlan, useCloudStart, type CloudSetupNeed } from "@/state/cloud-start"
import { readEnvironmentSetup, rebuildSetup, useEnvironmentSetup } from "@/state/environment-setup"
import { startProjectSetup } from "@/state/project-setup"
import { runPlaceStore, useRunPlace } from "@/state/run-place"
import { chooseRunPlace } from "@/state/place-choice"
import { HERE_PLACE } from "@mako/host/contracts/run-places"
import { useSession } from "@/state/session"
import { useThreads } from "@/state/thread-store"
import { useHarnessOrder } from "@/state/harness-order"
import { cloudHarnessBlock, type CloudHarnessBlock } from "@/state/cloud-harness"
import { setComposerHarness } from "@/state/thread-tuning"
import { harnessLabel } from "@/lib/harness-label"
import { cloudSwitchLabel } from "@mako/host/contracts/cloud-placement"
import { NewThreadPicker } from "./new-thread-picker"
import { DeviceHarnessLine } from "./device-harness-picker"

/**
 * The place picker for a new Thread in `folder` (`NewThreadPicker`), and beside Cloud once it's chosen what its start
 * starts from and leaves here (`CloudStartLine`). A folder no machine can clone (no remote, or one not on GitHub) can't
 * choose the cloud, its row saying why. `cloud`: the account has the cloud; without it there's nothing of it to read.
 * With another device chosen, what keeps the composer's harness from starting there (`DeviceHarnessLine`).
 */
export function NewThreadRunPlace({ folder, cloud }: { folder: string; cloud: boolean }) {
  return (
    <>
      {cloud ? <CloudNewThreadRunPlace folder={folder} /> : <NewThreadPicker folder={folder} cloud={false} />}
      <DeviceHarnessLine />
    </>
  )
}

function CloudNewThreadRunPlace({ folder }: { folder: string }) {
  const cloud = useRunPlace((state) => state.cloud)
  // The composer's harness as the host declares it for the cloud: one a machine doesn't run is said beside Cloud.
  const harness = useThreads((state) => state.composerHarness)
  const descriptors = useThreads((state) => state.descriptors)
  const order = useHarnessOrder()
  const block = cloudHarnessBlock(descriptors, harness, order, harnessLabel)
  const away = useCloudStart((state) => {
    const plan = state.byFolder[folder]
    return plan?.kind === "away" ? awayWords(plan) : undefined
  })
  useEffect(() => void readCloudStartPlan(folder), [folder])
  useEffect(() => {
    if (away && runPlaceStore.get().cloud) chooseRunPlace(HERE_PLACE)
  }, [away])
  return (
    <>
      <NewThreadPicker folder={folder} cloud away={away} blocked={block ? `${block.line}: ${block.reason}` : undefined} />
      {cloud && !away ? block ? <CloudHarnessLine block={block} /> : <CloudStartLine folder={folder} /> : null}
    </>
  )
}

const lineClass = "flex h-7 min-w-0 items-center gap-1.5 px-1 text-ui text-faint"
const actClass = "shrink-0 px-1.5 text-muted-foreground hover:text-foreground"

/**
 * Cloud with a harness a cloud machine doesn't run (`HarnessDescriptor.cloud`): one quiet line, its reason on hover,
 * and the one switch that fixes it, to the person's nearest harness that runs there, or else back to this Mac.
 */
export function CloudHarnessLine({ block }: { block: CloudHarnessBlock }) {
  const { instead } = block
  return (
    <span data-cloud-start="harness" data-cloud-harness={block.harness} className={lineClass}>
      <span data-collapse="2" className="truncate" title={block.reason}>
        {block.line}
      </span>
      {instead ? (
        <Action size="xs" className={actClass} data-cloud-start-act="use" title={block.reason} onClick={() => setComposerHarness(instead)}>
          {cloudSwitchLabel(harnessLabel(instead))}
        </Action>
      ) : (
        <Action size="xs" className={actClass} data-cloud-start-act="run-here" onClick={() => chooseRunPlace(HERE_PLACE)}>
          {localWords("Run on this Mac")}
        </Action>
      )}
    </span>
  )
}

/**
 * What a cloud start of the composer's folder starts from and what stays here, beside the Cloud choice, said before
 * the send rather than found after it: "From origin/main · 3 uncommitted files and 2 commits stay here" with Bring them;
 * or, first, what keeps a machine from cloning it (Give access, or Run on this Mac); or a project the cloud has no
 * setup for, with Let an agent set it up. Each with the one action that changes it, and nothing when there's nothing
 * to say but where it starts.
 */
export function CloudStartLine({ folder }: { folder: string }) {
  const plan = useCloudStart((state) => state.byFolder[folder])
  const settingUp = useCloudStart((state) => state.settingUp[folder])
  const bring = useRunPlace((state) => state.bring)
  const setup = useEnvironmentSetup((state) => state.byFolder[folder])
  const rebuilding = useEnvironmentSetup((state) => state.busy[folder] === "rebuild")
  // Read again as the folder's Git moves: a commit, a push, a file saved.
  const revision = useSession((state) => (state.git ? `${state.git.branch}\n${state.git.ahead}\n${state.git.files.length}` : ""))
  useEffect(() => void readCloudStartPlan(folder), [folder, revision])
  useEffect(() => void readEnvironmentSetup(folder), [folder])
  // An unpushed commit holding a secret keeps every change here: a Bring asked before it came is dropped.
  const held = plan?.kind === "clones" ? plan.held : undefined
  useEffect(() => {
    if (held && bring) runPlaceStore.set({ bring: false })
  }, [held, bring])
  if (!plan || plan.kind !== "clones") return null
  const blocked = accessWords(plan.access, plan.repository)
  if (blocked) return <AccessLine folder={folder} plan={plan} words={blocked.words} action={blocked.action} />
  const need = settingUp ? undefined : cloudSetupNeed(setup)
  const stays = staysWords(plan)
  const bringing = bring && !held
  return (
    <span data-cloud-start={stays ? (held ? "held" : bringing ? "brings" : "stays") : "clean"} className={lineClass}>
      <span data-collapse="2" className="truncate" title={startTitle(plan, bringing)}>
        {stays ? (bringing ? `From ${plan.base}, bringing ${stays}` : `From ${plan.base} · ${stays} stay here`) : `From ${plan.base}`}
      </span>
      {stays && held ? (
        <span data-cloud-start-held={held} className="flex shrink-0 items-center gap-1 px-1.5" title={startTitle(plan, false)}>
          <LockIcon className="size-3 shrink-0" />
          Can't bring them
        </span>
      ) : null}
      {stays && !held ? (
        <Action size="xs" className={actClass} data-cloud-start-act={bringing ? "leave" : "bring"} onClick={() => runPlaceStore.set({ bring: !bringing })}>
          {bringing ? "Leave them" : "Bring them"}
        </Action>
      ) : null}
      {settingUp ? (
        <span data-cloud-setup="started" data-collapse="1" className="truncate" title={`Setting the project up for the cloud in “${settingUp}”`}>
          · Setting up
        </span>
      ) : need ? (
        <SetupAction folder={folder} need={need} busy={rebuilding} />
      ) : null}
    </span>
  )
}

/** A repository no machine of the account can read yet: why, and the one thing that changes it. */
function AccessLine({ folder, plan, words, action }: { folder: string; plan: Extract<CloudStartPlan, { kind: "clones" }>; words: string; action?: "give-access" | "connect-github" | "run-here" }) {
  const install = plan.access.kind === "not-installed" ? plan.access.install : undefined
  return (
    <span data-cloud-start="no-access" className={lineClass}>
      <LockIcon className="size-3 shrink-0" />
      <span data-collapse="2" className="truncate" title={words}>
        {words}
      </span>
      {action === "connect-github" ? (
        <span data-cloud-start-act="connect-github" className="flex min-w-0 shrink-0 items-center">
          <ConnectGitHub client={desktopGitHubCloud} quiet connected={() => void readCloudStartPlan(folder)} />
        </span>
      ) : action === "give-access" && install ? (
        <Action
          size="xs"
          className={actClass}
          data-cloud-start-act="give-access"
          onClick={() => giveStartAccess(folder, install)}
        >
          Give access
        </Action>
      ) : (
        <Action size="xs" className={actClass} data-cloud-start-act="run-here" onClick={() => chooseRunPlace(HERE_PLACE)}>
          {localWords("Run on this Mac")}
        </Action>
      )}
    </span>
  )
}

/**
 * The project's cloud setup, when it needs one: no recipe or one that doesn't read, or a build that failed, start an
 * agent on it (its publish builds the snapshot by itself); a snapshot behind its published version is built again.
 */
function SetupAction({ folder, need, busy }: { folder: string; need: CloudSetupNeed; busy: boolean }) {
  const project = folder.slice(folder.lastIndexOf("/") + 1)
  if (need.kind === "behind")
    return (
      <Action size="xs" className={actClass} data-cloud-setup="behind" disabled={busy} title={`The cloud snapshot was built before version ${need.version} of the setup`} onClick={() => void rebuildSetup(folder)}>
        {busy ? "Building…" : `Build setup v${need.version}`}
      </Action>
    )
  const why = need.kind === "none" ? "No cloud setup yet" : need.kind === "invalid" ? "Its setup doesn't read" : "Its cloud setup failed"
  const title = need.kind === "failed" && need.why ? `${why}: ${need.why}` : why
  return (
    <Action
      size="xs"
      className={`${actClass} gap-1`}
      data-cloud-setup={need.kind}
      title={`${title}. An agent works out how the project installs, starts and gets checked, and the cloud builds it once it's proved.`}
      onClick={() => {
        noteSettingUp(folder, `Set up ${project}`)
        void startProjectSetup(folder, project)
      }}
    >
      <SparklesIcon className="size-3" />
      <span data-collapse="1">{why} ·</span> Let an agent set it up
    </Action>
  )
}

function startTitle(plan: Extract<CloudStartPlan, { kind: "clones" }>, bring: boolean): string {
  const stays = staysWords(plan)
  if (!stays) return `A cloud machine clones ${plan.repository} at ${plan.base}. This folder has nothing that isn't pushed.`
  if (plan.held) return `A cloud machine clones ${plan.repository} at ${plan.base}. This folder's ${stays} stay here: an unpushed commit holds ${plan.held}, and a commit goes whole or not at all. Remove it from the commit to bring them.`
  return bring
    ? `A cloud machine clones ${plan.repository} at ${plan.base}, then lays this folder's ${stays} on it, as they are here. This folder keeps its own. ${LEFT_HERE_WORDS}`
    : `A cloud machine clones ${plan.repository} at ${plan.base}. This folder's ${stays} stay here; Bring them to start from them instead. ${LEFT_HERE_WORDS}`
}
