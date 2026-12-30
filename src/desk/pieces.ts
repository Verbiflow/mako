import { chunk, idleChunks } from "@/lib/code-chunk"

/**
 * Pieces of the desk its first paint never draws, each code of its own: read where it's used, the first time it's
 * asked for, or on idle once the window has settled into its first transcript (`readDeskPieces`), so each opens in the
 * frame it's asked for. `scripts/check-desk-start-set.mjs` holds what the first paint loads to its budget.
 */
/** The Automations pane: its list, pages, editor and trigger fields (`automations-view.tsx`). */
export const automationsCode = chunk(() => import("@/components/automations/automations-pane"))
/** The Inbox: its rows, answers and automation proposals (`inbox-view.tsx`). */
export const inboxCode = chunk(() => import("@/components/inbox/inbox-pane"))
/** The command palette: its search, sources and rows (`palette-slot.tsx`). */
export const paletteCode = chunk(() => import("@/components/palette/command-palette"))
/** Open project (`palette-slot.tsx`). */
export const openProjectCode = chunk(() => import("@/components/palette/open-project-palette"))
/** The menu behind the rail's account row: accounts, their usage, sign-ins (`identity-row.tsx`). */
export const identityMenuCode = chunk(() => import("@/components/identity/identity-menu"))
/** New Apex and Make this an Apex (`apex-dialog-slot.tsx`). */
export const apexDialogCode = chunk(() => import("@/components/apexes/apex-dialog"))
/** The + menu's "What this agent loads" (`composer-additions.tsx`). */
export const agentLoadCode = chunk(() => import("@/components/composer/agent-load"))
/** The update, restart and quit sheet (`application-dialog-slot.tsx`). */
export const applicationDialogCode = chunk(() => import("@/components/settings/application-dialog"))
/** `/review`'s choices (`review-picker-slot.tsx`). */
export const reviewPickerCode = chunk(() => import("@/components/composer/review-picker"))
/** An automation run's line and its calendar words (`automation-run-line.tsx`). */
export const runWordsCode = chunk(() => import("@/components/automations/automation-run-words"))
/**
 * What a new Thread's start elsewhere says and reads: its cloud start's line beside the place picker
 * (`run-place-choice.tsx`), and for another device its harness and model chip (`model-trigger.tsx`), its line,
 * and what a send and a start there read (`new-thread-start.ts`, `acp.ts`).
 */
export const cloudStartCode = chunk(() => import("@/components/composer/start-elsewhere-code"))

/** Wake (`wake-piece.ts`): read sets the desk's driver, so every quiet device's surface offers it; the off panel's button. */
export const deskWakeCode = chunk(() => import("@/desk/wake-piece").then((wake) => (wake.bindDeskWake(), wake)))
/** The Agents panel and an Apex's Overview, the side panel's Agents tab (`builtins.tsx`). */
export const agentsPanelCode = chunk(() => import("@/components/inspector/agents-panel"))
/** The model button, history link and app controls stay in the desk while their choices load separately. */
export const modelMenuCode = chunk(() => import("@/components/composer/agent-model-picker"))
export const cloudHistoryCode = chunk(() => import("@/components/search/cloud-history"))
export const appProbeCode = chunk(() => import("@/components/stage/app-probe"))
/** Screen and file viewers and their side panels. The transcript keeps its preview anchor. */
export const screenViewCode = chunk(() => import("@/components/shell/screen-view"))
export const binaryDiffCode = chunk(() => import("@/components/inspector/binary-diff"))
export const controlCardCode = chunk(() => import("@/components/inspector/control-preview-card"))
export const controlPanelCode = chunk(() => import("@/components/inspector/control-preview-panel"))
export const simulatorCode = chunk(() => import("@/components/inspector/simulator-panel"))
export const filesCode = chunk(() => import("@/components/rail/file-tree"))
/** The side panel's Setup tab: a Thread's place, its apps and their asks (`setup-panel.tsx`). */
export const setupPageCode = chunk(() => import("@/components/setup/setup-page"))
/** A Thread's Share panel in its popover (`share-dialog.tsx`). */
export const sharePanelCode = chunk(() => import("@/components/share/share-panel"))
/** Search over the conversation: its field, toggles and results (`search-view.tsx`). */
export const searchCode = chunk(() => import("@/components/search/search-pane"))
/** A Thread's Restore versions dialog, mounted when its menu's Restore is first chosen (`thread-actions.tsx`). */
export const restoreVersionsCode = chunk(() => import("@/components/rail/restore-versions"))
/** The context meter's popover: the context's fill, the conversation's spend and the harness's total (`context-meter.tsx`). */
export const usageDetailsCode = chunk(() => import("@/components/composer/usage-details"))
/** A plan window's bar beside each account in the model picker, with its reading and pace (`meter-bar.tsx`). */
export const meterBarCode = chunk(() => import("@/components/usage/meter-bar"))
/** The element chooser the + menu and the palette open (`element-pick-button.tsx`). */
export const elementPickCode = chunk(() => import("@/components/composer/element-pick-chooser"))
/** The branch or pull request a new Thread's own branch starts from, searched in the Workspace menu (`workspace-choice.tsx`). */
export const branchSearchCode = chunk(() => import("@/components/composer/branch-search"))

/** The line above the composer while a Thread's messages wait for its folder, read once one does (`folder-notice-slot.ts`). */
export const folderNoticeCode = chunk(() => import("@/components/composer/folder-notice"))
/** An agent's asks over the composer, their cards and words, read once a Thread on screen has one (`agent-asks-slot.tsx`). */
export const agentAsksCode = chunk(() => import("@/components/composer/agent-ask-card"))
/** A committed recipe's card over the composer, its commands and Approve (`recipe-approval-slot.tsx`). */
export const recipeApprovalCode = chunk(() => import("@/components/composer/recipe-approval-card"))
/** An agent's questions over the composer and in the Inbox: their tabs, answers and Send (`question-form-slot.tsx`). */
export const questionFormCode = chunk(() => import("@/components/composer/question-form"))
/** A cloud Thread's machine notice above the composer, read when a Thread has one (`machine-notice.tsx`). */
export const machineNoticeCode = chunk(() => import("@/components/composer/machine-notice-words"))
/** What this Mac's cloud checkpoints mean, or a Thread they keep out, above the composer (`checkpoints-notice.tsx`). */
export const checkpointsNoticeCode = chunk(() => import("@/components/composer/checkpoints-notice-words"))
/** An open Thread's devices in its chip's popover, each weighed before it moves there (`run-place-choice.tsx`). */
export const threadMovePlacesCode = chunk(() => import("@/components/composer/thread-move-places"))
/** A cloud Thread's machine in its Cloud chip's popover: its state, Keep awake, its time and setup (`run-place-choice.tsx`). */
export const cloudMachineCode = chunk(() => import("@/components/composer/cloud-machine-section"))
/**
 * Background work as the transcript draws it: which calls fold into which row, the standing at a row's end, an opened
 * row's output and what later calls did (`background-work.ts`, its rows in `background-rows.tsx`). Read as a transcript is drawn (`ConversationTimeline`).
 */
export const backgroundWorkCode = chunk(() => import("@/components/transcript/background-work"))

// These controls can be the first click on the first Thread. Read them alongside Settings
// at the shell's first idle, ahead of the other pieces. A click and both idle passes share one read.
const firstControls = [modelMenuCode, filesCode, controlPanelCode]

export function readFirstControls(): void {
  void Promise.allSettled(firstControls.map((code) => code.read()))
}

/**
 * Reads every piece, and those declared beside what draws them (`readOnIdle`); each one already here or on its way is
 * handed back, not read again. Once each has landed or failed it marks `mako:desk-pieces`: the slots that draw them
 * commit as they land, as soon as the dev server or disk hands them over, so a count of a settled desk's commits
 * (`audit-desk-performance.mjs`) starts after the mark.
 */
export function readDeskPieces(): void {
  const pieces = [
    paletteCode, inboxCode, agentAsksCode, questionFormCode, openProjectCode,
    identityMenuCode, apexDialogCode, automationsCode, runWordsCode, agentLoadCode,
    applicationDialogCode, reviewPickerCode, cloudMachineCode, threadMovePlacesCode, backgroundWorkCode,
    cloudStartCode, searchCode, usageDetailsCode, restoreVersionsCode, meterBarCode,
    elementPickCode, branchSearchCode, deskWakeCode, agentsPanelCode, appProbeCode,
    cloudHistoryCode, screenViewCode, binaryDiffCode, controlCardCode,
    simulatorCode, setupPageCode, sharePanelCode, ...firstControls,
    ...idleChunks(),
  ]
  void Promise.allSettled(pieces.map((code) => code.read())).then(() => performance.mark("mako:desk-pieces"))
}
