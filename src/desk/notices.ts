import { useStopNotice } from "@/components/composer/stop-notice"
import { useElementPickNotice } from "@/components/composer/element-pick-notice"
import { useProviderConnectionNotice } from "@/components/composer/connection-notice"
import { useAccountLimitNotice, useAccountRoomNotice, useAccountSwitchNotice, useLimitBackNotice, useLimitContinueNotice } from "@/components/composer/account-notice"
import { useModelChoiceNotice } from "@/components/composer/model-notice"
import { useRuntimeVersionNotice } from "@/components/composer/runtime-version-notice"
import { useHarnessInstallNotice } from "@/components/composer/harness-install-notice"
import { useRestoreVersionNotice } from "@/components/composer/restore-version-notice"
import { useLedgerNotice } from "@/components/composer/ledger-notice"
import { useCopyNotice } from "@/components/composer/copy-notice"
import { useContinueNotice } from "@/components/composer/continue-notice"
import { useThreadMoveNotice } from "@/components/composer/thread-move-notice"
import { useMachineNotice } from "@/components/composer/machine-notice"
import { useSignInRecoveryNotice } from "@/components/composer/sign-in-recovery"
import { useFolderHoldNotice } from "@/components/composer/folder-notice-slot"
import { useMovedReviewNotice } from "@/components/composer/moved-review-notice"
import { useWorkspaceMoveNotice } from "@/components/composer/workspace-move-card"
import { useSetupAskNotice } from "@/components/composer/setup-ask-notice"
import { useInterruptedSendsNotice, useRejectedDraftsNotice } from "@/components/composer/unsent-notices"
import { useFailureNotice } from "@/components/viewer/failure-notice"
import { useTransferNotice } from "@/components/viewer/transfer-notice"
import { useLiveActionNotice } from "@/components/viewer/live-action-notice"
import { useApprovalStatusNotice } from "@/components/viewer/approval-status-notice"
import { useStaleSendNotice } from "@/components/composer/stale-send-notice"
import { useCheckpointsNotice } from "@/components/composer/checkpoints-notice"
import { registerNotice } from "@/extend/notices"

/**
 * The desk's notices above the composer, one line each (`ComposerNotices`), the most urgent in front. Among equals,
 * `order` says which goes first: a harness too old to run before sign-in, since signing in won't help it. Returns
 * their disposers; a fixture page that draws the composer installs these alone.
 */
export function installComposerNotices(): Array<() => void> {
  return [
    registerNotice("element-pick", useElementPickNotice),
    registerNotice("stop-status", useStopNotice, -13),
    registerNotice("stale-send", useStaleSendNotice, -12),
    // An access refusal explains the missing history before local harness setup can help.
    registerNotice("device-copy", useCopyNotice, -11),
    registerNotice("harness-install", useHarnessInstallNotice, -10),
    registerNotice("runtime-version", useRuntimeVersionNotice, -10),
    registerNotice("restore-version", useRestoreVersionNotice, -9),
    registerNotice("newer-ledger", useLedgerNotice, -8),
    registerNotice("cloud-continue", useContinueNotice, -1),
    registerNotice("provider-connection", useProviderConnectionNotice, -7),
    registerNotice("sign-in-recovery", useSignInRecoveryNotice, -6),
    registerNotice("folder-hold", useFolderHoldNotice, -6),
    registerNotice("message-failure", useFailureNotice, -5),
    registerNotice("account-limit", useAccountLimitNotice, -4),
    registerNotice("limit-continue", useLimitContinueNotice, -4),
    registerNotice("limit-back", useLimitBackNotice, -4),
    registerNotice("account-room", useAccountRoomNotice, -4),
    registerNotice("account-switch", useAccountSwitchNotice),
    registerNotice("model-choice", useModelChoiceNotice),
    registerNotice("interrupted-sends", useInterruptedSendsNotice),
    registerNotice("rejected-drafts", useRejectedDraftsNotice),
    registerNotice("transfer-status", useTransferNotice),
    registerNotice("live-action-status", useLiveActionNotice),
    registerNotice("approval-status", useApprovalStatusNotice),
    registerNotice("workspace-move", useWorkspaceMoveNotice),
    registerNotice("setup-ask", useSetupAskNotice),
    registerNotice("thread-move", useThreadMoveNotice),
    registerNotice("cloud-machine", useMachineNotice),
    registerNotice("checkpoints", useCheckpointsNotice),
    registerNotice("moved-review", useMovedReviewNotice),
  ]
}
