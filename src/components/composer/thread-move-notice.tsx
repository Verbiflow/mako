import { useEffect } from "react"
import type { ReturnFix, ReturnProjectMissing, ThreadMoveStep, ThreadReturnStep } from "@mako/host/contracts/cloud-threads"
import type { ComposerNotice } from "@/extend/notices"
import { MoveSteps as Steps } from "./move-steps"
import { activeAcp, useAcp } from "@/state/acp"
import { askReturnAgain, bringBack, fixFailedMove, giveMoveAccess, bringBackFromChosenProject, checkMoveAgain, dismissCheckoutStayed, dismissFailedMove, dismissFollowStopped, dismissFix, loadAwayHeld, runHereAnyway, dismissMissingProject, fixAsk, retryFailedMove, useCloudMoves, whileAwaySentence } from "@/state/cloud-moves"
import { askAgent } from "@/state/git-actions"
import { localWords } from "@mako/protocol/computer-words"
import { cloudStepWords, handoffProgress, comingBackWords, MOVE_WORDS, moveHere, returnStepWords, stillOnWords } from "@/lib/move-words"

/** A move's steps in the order they're taken, each in the words every client says it in (`move-words.ts`). */
const stepsOf = (kinds: readonly string[], handOff: boolean) => kinds.map((kind) => ({ kind, words: cloudStepWords(kind, handOff) }))
const STEPS = stepsOf(["packing", "handing-over", "resuming"], false)

/** A Thread in the main checkout goes onto its own branch first, then the move's own steps. */
const OWN_BRANCH_STEPS = stepsOf(["own-branch", "packing", "handing-over", "resuming"], false)

/** A handoff's steps: its running turn is paused between sending ahead and the hand-over, and goes on in the cloud. */
const HANDOFF_STEPS = stepsOf(["packing", "pausing", "handing-over", "resuming"], true)

/** What each step means for the person, under the title. */
function detail(step: ThreadMoveStep, handOff: boolean, there?: string): string {
  switch (step.kind) {
    case "own-branch":
      return "Only its own changes leave the project folder; yours and other threads' stay there. It moves to the cloud from its new worktree."
    case "packing":
      return handOff ? "Its worktree and sessions go ahead while its agent keeps working here." : "Its worktree and sessions go ahead while it still runs here."
    case "pausing":
      return handoffProgress(there)
    case "handing-over":
      return `Waiting for ${there ?? "the cloud"} to confirm it has the Thread.`
    case "resuming":
      return `${there ?? "The cloud"} has the Thread. ${handOff ? "The turn is continuing automatically." : "Your sessions are reopening."}`
    default:
      return ""
  }
}

/** The way back's steps, in the order they're taken. */
const RETURN_STEPS = ["packing", "bringing"].map((kind) => ({ kind, words: returnStepWords(kind, moveHere()) }))

function returnDetail(step: ThreadReturnStep): string {
  switch (step.kind) {
    case "packing":
      return "Its cloud machine takes no new work and sends back its worktree and sessions. Until they're sent, it's still the cloud's."
    case "bringing":
      return "The cloud let go of it. Its worktree and sessions are arriving here; nothing runs it until they have."
    default:
      return ""
  }
}

/**
 * Above the composer while the Thread on screen moves to the cloud or comes back: where it is, step by step, and what
 * that means for the Thread. An unsettled move says what it needs, including help with recovery.
 * A way back that's unsettled says who it waits on, the cloud or this Mac,
 * and offers to ask again now.
 */
export function useThreadMoveNotice(): ComposerNotice | null {
  const key = useAcp((state) => activeAcp(state)?.key)
  const moving = useCloudMoves((state) => (key ? state.moving[key] : undefined))
  const failed = useCloudMoves((state) => (key ? state.failedMoves[key] : undefined))
  const returning = useCloudMoves((state) => (key ? state.returning[key] : undefined))
  const missing = useCloudMoves((state) => (key ? state.missing[key] : undefined))
  const fix = useCloudMoves((state) => (key ? state.fixes[key] : undefined))
  const stopped = useCloudMoves((state) => (key ? state.followStopped[key] : undefined))
  const held = useCloudMoves((state) => (key ? state.awayHeld[key] === true : false))
  const stayed = useCloudMoves((state) => (key ? state.checkoutStayed[key] : undefined))
  // A window opened after this Mac came back hears which Threads still wait for the account.
  useEffect(() => {
    void loadAwayHeld()
  }, [])
  if (!key) return null
  if (moving) {
    const unsettled = moving.step.kind === "unsettled"
    const handOff = moving.handOff === true
    const phases = handOff ? HANDOFF_STEPS : moving.ownBranch ? OWN_BRANCH_STEPS : STEPS
    const device = moving.to?.name
    const steps = device ? phases.map((phase) => phase.kind === "resuming" ? { ...phase, words: `Resuming on ${device}` } : phase) : phases
    const at = steps.findIndex((each) => each.kind === moving.step.kind)
    if (moving.step.kind === "resuming" && moving.step.whileAway)
      return {
        id: "thread-move",
        tone: "progress",
        title: "Continued in the cloud",
        description: localWords("While this Mac was off"),
        detail: <p>{whileAwaySentence(moving.step.whileAway.behind, moving.step.whileAway.finsLeft)}</p>,
        data: { "data-thread-move": "resuming", "data-thread-while-away": true },
      }
    return {
      id: "thread-move",
      tone: unsettled ? "caution" : "progress",
      title: unsettled ? MOVE_WORDS.unconfirmed : device ? `Moving to ${device}` : handOff ? MOVE_WORDS.handingOff : MOVE_WORDS.moving,
      description: moving.step.kind === "unsettled" ? moving.step.reason : moving.step.kind === "pausing" ? "Saving changes · Resumes automatically" : steps[at]?.words,
      detail: unsettled ? undefined : (
        <>
          <p>{detail(moving.step, handOff, device)}</p>
          <Steps steps={steps} at={at} />
        </>
      ),
      actions: unsettled ? [{ label: moving.checking ? MOVE_WORDS.checking : MOVE_WORDS.checkStatus, disabled: moving.checking, primary: true, onClick: () => void checkMoveAgain(key) }] : undefined,
      data: { "data-thread-move": moving.step.kind, "data-thread-handoff": handOff || undefined },
    }
  }
  if (held) return awayHeldNotice(key)
  if (!returning) {
    if (stayed) return checkoutStayedNotice(key, stayed)
    if (failed) return {
      id: "thread-move",
      tone: "caution",
      title: stillOnWords(moveHere()),
      description: failed.reason,
      detail: <p>{failed.access ? localWords("It moves by itself once the cloud can clone it. Meanwhile it works here as before.") : failed.continued ? localWords("Its turn continues here. Keep this Mac awake while it works.") : localWords("Its work and sessions remain here. Keep this Mac awake while its agents are running.")}</p>,
      actions: failed.access?.install
        ? [{ label: MOVE_WORDS.giveAccess, primary: true, onClick: () => giveMoveAccess(failed.access!.install!) }]
        : failed.fix && failed.to
          ? [{ label: failed.fix.installing ? "Installing…" : failed.fix.action, primary: true, disabled: failed.fix.installing === true, onClick: () => void fixFailedMove(key, failed.move) }]
          : [{ label: MOVE_WORDS.retry, primary: true, onClick: () => void retryFailedMove(key, failed.move) }],
      onDismiss: () => dismissFailedMove(key, failed.move),
      dismissLabel: "Dismiss move failure",
      data: { "data-thread-move": "kept-here", "data-thread-move-failed": true, "data-thread-move-access": failed.access ? true : undefined, "data-thread-move-fix": failed.fix ? "install" : undefined },
    }
    if (missing) return missingProject(key, missing)
    if (fix) return fixNotice(key, fix)
    return stopped ? followStoppedNotice(key, stopped) : null
  }
  const step = returning.step
  if (step.kind === "unsettled") {
    const here = step.waitsOn === "here"
    return {
      id: "thread-move",
      tone: "caution",
      title: here ? "Couldn't finish coming back" : MOVE_WORDS.cloudAnswer,
      description: "Nothing runs it yet",
      detail: <p>{step.reason}</p>,
      actions: [{ label: "Ask again", primary: true, onClick: () => void askReturnAgain(key) }],
      data: { "data-thread-return": "unsettled", "data-waits-on": step.waitsOn },
    }
  }
  const at = RETURN_STEPS.findIndex((each) => each.kind === step.kind)
  return {
    id: "thread-move",
    tone: "progress",
    title: comingBackWords(moveHere()),
    description: RETURN_STEPS[at]?.words,
    detail: (
      <>
        <p>{returnDetail(step)}</p>
        <Steps steps={RETURN_STEPS} at={at} />
      </>
    ),
    data: { "data-thread-return": step.kind },
  }
}

/**
 * A Thread in the cloud whose worktree here stopped following it, because the person changed it here: nothing more is
 * laid over their changes, and bringing it back merges both. Put away, it stays in the cloud; its Cloud chip still
 * brings it back.
 */
/**
 * A Thread paused as this Mac went away, which Mako Cloud may have gone on with meanwhile: it runs nowhere here until
 * the account says whether it did, however long that takes. "Run it here" is the person's way past.
 */
function awayHeldNotice(conversationId: string): ComposerNotice {
  return {
    id: "thread-move",
    tone: "caution",
    title: "Waiting to hear from Mako Cloud",
    description: localWords("Paused while this Mac was away"),
    detail: <p>{localWords("Mako Cloud may have gone on with it while this Mac was away, so it doesn't run here until Mako Cloud says whether it did. Running it here anyway could leave two copies going.")}</p>,
    actions: [{ label: "Run it here", onClick: () => void runHereAnyway(conversationId) }],
    data: { "data-thread-away": "held" },
  }
}

/**
 * A Thread Mako Cloud went on with while this Mac was away: its own files that stayed in the project folder, since they
 * weren't as the cloud has them, and the commits not yet pushed that went with it. Never silent about either.
 */
function checkoutStayedNotice(conversationId: string, stayed: { paths: string[]; unpushed: number }): ComposerNotice {
  const files = stayed.paths.length === 1 ? "1 of its files" : `${stayed.paths.length} of its files`
  const pushed = stayed.unpushed === 1 ? "1 unpushed commit" : `${stayed.unpushed} unpushed commits`
  const named = stayed.paths.slice(0, 5).join(", ") + (stayed.paths.length > 5 ? ` and ${stayed.paths.length - 5} more` : "")
  const commits = stayed.unpushed ? localWords(`It includes ${stayed.unpushed === 1 ? "1 commit" : `${stayed.unpushed} commits`} not yet pushed from this Mac.`) : ""
  const here = stayed.paths.length ? `${named} ${stayed.paths.length === 1 ? "isn't" : "aren't"} as Mako Cloud has ${stayed.paths.length === 1 ? "it" : "them"}, so ${stayed.paths.length === 1 ? "it stays" : "they stay"} here as ${stayed.paths.length === 1 ? "it is" : "they are"}.` : ""
  return {
    id: "thread-move",
    tone: stayed.paths.length ? "caution" : "progress",
    title: stayed.paths.length ? `${files} stayed in your project folder` : "Continued in the cloud",
    description: stayed.unpushed ? `${pushed} went to Mako Cloud` : stayed.paths.length ? "Mako Cloud went on with it" : localWords("While this Mac was away"),
    detail: <p>{[here, commits].filter(Boolean).join(" ")}</p>,
    onDismiss: () => dismissCheckoutStayed(conversationId),
    dismissLabel: "Dismiss",
    data: { "data-thread-away": "stayed" },
  }
}

function followStoppedNotice(conversationId: string, stopped: { folders: string[] }): ComposerNotice {
  const where = stopped.folders.length > 1 ? `${stopped.folders.length} of its repositories` : "its worktree"
  return {
    id: "thread-move",
    tone: "caution",
    title: "You changed its worktree here",
    description: "Still in the cloud",
    detail: <p>{`So your changes stay, ${where} here no longer follows the cloud. Bring it back to edit here: what it did in the cloud is merged with your changes, and any file you both changed is marked for you and the agent to resolve.`}</p>,
    actions: [{ label: "Bring back to edit here", primary: true, onClick: () => void bringBack(conversationId) }],
    onDismiss: () => dismissFollowStopped(conversationId),
    dismissLabel: "Keep in the cloud",
    data: { "data-thread-follow": "stopped" },
  }
}

/**
 * A way back refused because this computer can't hold the cloud's files as they are named or left: the host's words, and
 * its agent asked to rename or commit them there. Once asked, the one thing left is bringing it back.
 */
function fixNotice(conversationId: string, { fix, reason, asked }: { fix: ReturnFix; reason: string; asked?: true }): ComposerNotice {
  const commits = fix.kind === "commit"
  const label = commits ? "Ask the agent to commit" : fix.there.length > 1 ? "Ask the agent to rename one" : "Ask the agent to rename it"
  const ask = () => {
    const prompt = fixAsk(conversationId)
    if (prompt) void askAgent(prompt)
  }
  return {
    id: "thread-move",
    tone: "caution",
    title: asked ? `Bring it back once it's ${commits ? "committed" : "renamed"}` : commits ? "Changes in no commit keep it in the cloud" : "A file name keeps it in the cloud",
    description: "Still in the cloud",
    detail: <p>{reason}</p>,
    actions: [asked
      ? { label: "Bring back", primary: true, onClick: () => void bringBack(conversationId) }
      : { label, primary: true, onClick: ask }],
    onDismiss: () => dismissFix(conversationId),
    dismissLabel: "Keep in the cloud",
    data: { "data-thread-return": asked ? "fixing" : fix.kind },
  }
}

/**
 * A way back refused before the cloud was asked, because the project the Thread's worktree was made from isn't on this
 * Mac: the host's words, and the one choice that brings it, the folder the project is in now. Putting it away keeps
 * the Thread in the cloud, where it goes on; its Cloud chip still brings it back.
 */
function missingProject(conversationId: string, entry: { missing: ReturnProjectMissing; reason: string }): ComposerNotice {
  return {
    id: "thread-move",
    tone: "caution",
    title: localWords("Its project isn't on this Mac"),
    description: "Still in the cloud",
    detail: (
      <>
        <p>{entry.reason}</p>
        <p>{`If you moved the project, locate it where it is now: Mako brings the Thread back into its worktree, ${entry.missing.folder}, as the cloud left it.`}</p>
      </>
    ),
    actions: [{ label: "Locate project…", primary: true, onClick: () => void bringBackFromChosenProject(conversationId) }],
    onDismiss: () => dismissMissingProject(conversationId),
    dismissLabel: "Keep in the cloud",
    data: { "data-thread-return": "missing-project" },
  }
}
