import type { Origin } from "@/state/screen-origin"
import { projectApexId } from "./project-draft"
import { getMako } from "@/lib/bridge"
import { toast } from "sonner"
import { newThreadRoute } from "@mako/host/contracts/new-thread-route"
import { localWords } from "@mako/protocol/computer-words"
import { harnessLabel } from "@/lib/harness-label"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import type { HarnessDescriptor, PromptAttachment } from "@/lib/types"
import { descriptorFor } from "@/state/descriptors"
import { providerStore } from "./providers"
import { installHarness } from "@/state/harness-install"
import { cloudBlockWords, cloudHarnessBlock, type CloudHarnessBlock } from "@/state/cloud-harness"
import { currentHarnessOrder } from "@/state/harness-order"
import { acpStore } from "./acp-state"
import { cloudAccountStore } from "./cloud-account"
import { availableProject } from "./synced-project"
import { accountId, projectVisible, composerDraftKey, runPlaceStore } from "@/state/run-place"
import { setComposerHarness } from "@/state/thread-tuning"
import { cloudSwitchLabel } from "@mako/host/contracts/cloud-placement"
import { threads, threadsStore } from "@/state/threads"
import { startAccountFor } from "@/state/start-account"
import { personActed } from "@/state/open-when-listed"

/** The one notice a send to a harness that can't start here leaves, and the one action that fixes it. */
export function sayUnavailable(harness: string): void {
  const label = harnessLabel(harness)
  const action = providerStore.get().runtimeUpdates?.[harness]?.download === "removed" ? "Reinstall" : "Install"
  // One id per harness: a second send says it again in place of a second notice.
  toast.error(localWords(`${label} isn't installed on this Mac. Your message is kept.`), {
    id: `new-thread-unavailable:${harness}`,
    duration: ACTION_TOAST_MS,
    action: { label: `${action} ${label}`, onClick: () => void installHarness(harness) },
  })
}

/**
 * Reads what each harness can do from the host now, over what this window last heard: a window that read it before
 * Mako's copy of a harness landed must not route a send by that. Kept when the host can't answer.
 */
export async function currentDescriptor(harness: string): Promise<HarnessDescriptor | undefined> {
  await threads.refreshCapabilities()
  return descriptorFor(threadsStore.get(), harness)
}

/**
 * The one notice a cloud start on a harness a cloud machine doesn't run leaves: why, and the switch to the nearest
 * harness that runs there. The composer's line says it before the send; this is for a send that came anyway.
 */
function sayNotInCloud(block: CloudHarnessBlock): void {
  const { instead } = block
  toast.error(`${cloudBlockWords(block, harnessLabel)} Your message is kept.`, {
    id: `new-thread-cloud:${block.harness}`,
    duration: ACTION_TOAST_MS,
    ...(instead && { action: { label: cloudSwitchLabel(harnessLabel(instead)), onClick: () => setComposerHarness(instead) } }),
  })
}

/** A new Thread from the composer, routed by what the host says now. */
export async function startNewThread(by: Origin, harness: string, cwd: string, prompt: string, attachments: PromptAttachment[]): Promise<boolean> {
  personActed(by)
  // On another device: by what that device has, read from it now. Its harness is never required here.
  const place = runPlaceStore.get()
  const { device, cloud, project } = place
  const account = startAccountFor(harness, composerDraftKey(cwd))
  const choice = project?.devices.find(owner => owner.source.device === device)
  const missing = device && !choice && !cloudAccountStore.get().devices?.list.some(item => item.id === device)
  if (project && (missing || !projectVisible(project, accountId(cloudAccountStore.get())) || project.workspace !== cwd || (!project.local && (!choice || cloud)) ||
      (choice && !availableProject(choice, acpStore.get(), cloudAccountStore.get().account?.state)))) {
    toast.error("Choose a connected device or open a local folder before sending. Your draft is saved.")
    return false
  }
  if (!device) {
    const descriptor = await currentDescriptor(harness)
    const block = cloud ? cloudHarnessBlock(threadsStore.get().descriptors, harness, currentHarnessOrder(), harnessLabel) : undefined
    if (block) {
      sayNotInCloud(block)
      return false
    }
    const route = newThreadRoute(descriptor, harness)
    if (route.kind === "unavailable") {
      sayUnavailable(route.harness)
      return false
    }
  }
  const apex = project && projectApexId(project.key)
  if (apex && project) {
    if (device || cloud || project.local !== cwd) {
      toast.error("Choose this computer for the project Apex or start a new Thread on another device.")
      return false
    }
    const binding = await getMako().projectApex(cwd, project.account)
    if (binding.thread || binding.conversation !== apex || binding.replacement !== project.replacement || acpStore.get().conversations[project.replacement ?? apex]) {
      toast.error("Reopen this project to continue in its Apex. Your draft is saved.")
      return false
    }
  }
  const { acp } = await import("@/state/acp")
  if (place !== runPlaceStore.get()) return false
  if (!device && account !== startAccountFor(harness, composerDraftKey(cwd))) return false
  return acp.startThread(by, harness, cwd, prompt, attachments)
}
