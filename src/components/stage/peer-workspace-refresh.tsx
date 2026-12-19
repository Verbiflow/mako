import { useEffect } from "react"
import { followPeerWorkspace } from "@/state/peer-workspace-refresh"
import { actions, store } from "@/state/session"

/**
 * Mounted beside a live peer Thread's Changes or Files panel: reads its owner's status again while the panel is on
 * screen in a focused window and nothing else asked for a while (`followPeerWorkspace`). Files refresh with it, since
 * they read again whenever the status does.
 */
export function PeerWorkspaceRefresh() {
  useEffect(() => followPeerWorkspace({
    read: () => void actions.refreshGit("focus"),
    answered: (listener) => {
      let { git, gitFailure } = store.get()
      return store.subscribe(() => {
        const now = store.get()
        if (now.git === git && now.gitFailure === gitFailure) return
        ;({ git, gitFailure } = now)
        listener()
      })
    },
    attentive: () => document.visibilityState === "visible" && document.hasFocus(),
    attention: (listener) => {
      window.addEventListener("focus", listener)
      window.addEventListener("blur", listener)
      document.addEventListener("visibilitychange", listener)
      return () => {
        window.removeEventListener("focus", listener)
        window.removeEventListener("blur", listener)
        document.removeEventListener("visibilitychange", listener)
      }
    },
  }), [])
  return null
}
