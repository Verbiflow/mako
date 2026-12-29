import { useCallback, useEffect, useState } from "react"
import { getMako } from "@/lib/bridge"

export const readProject = async (threadId: string) => getMako().projectCoordination({ threadId })
export const readRules = async (folder: string) => getMako().ruleLayers(folder)

/** The view is keyed by account, project and owner. Keep its last answer through a disconnect, never across keys. */
export function useProjectRead<T>(read: (key: string) => Promise<T>, key: string, remote = false) {
  const [online, setOnline] = useState(() => navigator.onLine)
  const [revision, setRevision] = useState(0)
  const [answer, setAnswer] = useState<{ data?: T; status: "reading" | "ready" | "stale" }>({ status: "reading" })
  const refresh = useCallback(() => {
    setAnswer(current => ({ ...current, status: "reading" }))
    setRevision(current => current + 1)
  }, [])
  useEffect(() => {
    const visible = () => { if (!document.hidden && (!remote || navigator.onLine)) refresh() }
    const offline = () => setOnline(false)
    const connected = () => { setOnline(true); refresh() }
    window.addEventListener("online", connected)
    window.addEventListener("offline", offline)
    document.addEventListener("visibilitychange", visible)
    return () => {
      window.removeEventListener("online", connected)
      window.removeEventListener("offline", offline)
      document.removeEventListener("visibilitychange", visible)
    }
  }, [refresh, remote])
  useEffect(() => {
    if (remote && !online) return
    let active = true
    void read(key).then(data => {
      if (active) setAnswer({ data, status: "ready" })
    }).catch(() => {
      if (active) setAnswer(current => ({ ...current, status: "stale" }))
    })
    return () => { active = false }
  }, [read, revision, key, remote, online])
  return { ...answer, refresh, offline: remote && !online }
}
