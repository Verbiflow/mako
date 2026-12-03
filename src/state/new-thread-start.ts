import { toast } from "sonner"
import { newThreadRoute } from "@mako/host/contracts/new-thread-route"
import { localWords } from "@mako/protocol/computer-words"
import { harnessLabel } from "@/lib/harness-label"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import type { HarnessDescriptor, PromptAttachment } from "@/lib/types"
import { descriptorFor } from "@/state/descriptors"
import { installHarness } from "@/state/harness-install"
import { threads, threadsStore } from "@/state/threads"

/** The one notice a send to a harness that can't start here leaves, and the one action that fixes it. */
export function sayUnavailable(harness: string): void {
  const label = harnessLabel(harness)
  // One id per harness: a second send says it again in place of a second notice.
  toast.error(localWords(`${label} isn't installed on this Mac. Your message is kept.`), {
    id: `new-thread-unavailable:${harness}`,
    duration: ACTION_TOAST_MS,
    action: { label: `Install ${label}`, onClick: () => void installHarness(harness) },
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

/** A new Thread from the composer, routed by what the host says now. */
export async function startNewThread(harness: string, cwd: string, prompt: string, attachments: PromptAttachment[]): Promise<boolean> {
  const route = newThreadRoute(await currentDescriptor(harness), harness)
  if (route.kind === "unavailable") {
    sayUnavailable(route.harness)
    return false
  }
  const { acp } = await import("@/state/acp")
  return acp.startThread(harness, cwd, prompt, attachments)
}
