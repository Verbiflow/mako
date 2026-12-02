import { acpStore } from "@/state/acp-state"
import { getMako, hasBridge } from "@/lib/bridge"
import { toast } from "sonner"

export const manualReload = import.meta.env.DEV && import.meta.env.MAKO_MANUAL_RELOAD === true
export const interfacePreview = new URLSearchParams(globalThis.location?.search).has("preview")
export const sandboxProfile = new URLSearchParams(globalThis.location?.search).get("profile")

export function reloadInterface(): void {
  sessionStorage.setItem("mako:reload-conversation", acpStore.get().activeKey ?? "new")
  location.reload()
}

export async function openInterfacePreview(): Promise<void> {
  if (hasBridge()) {
    try {
      await getMako().openPreviewWindow()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
    return
  }
  const url = new URL(location.href)
  url.searchParams.set("preview", crypto.randomUUID())
  window.open(url.href, "_blank", "noopener")
}

/**
 * Dev only, while the person picks a style: the right rail's tabs as their icon and name rather than the icon alone.
 * `?tabs=labels` on the page, or `localStorage["mako:tab-labels"] = "1"` and a reload.
 */
export const labelledTabs = import.meta.env.DEV && (new URLSearchParams(globalThis.location?.search).get("tabs") === "labels" || readFlag("mako:tab-labels"))

function readFlag(key: string): boolean {
  try {
    return globalThis.localStorage?.getItem(key) === "1"
  } catch {
    return false
  }
}
