import { useCallback, useEffect, useState } from "react"
import { getMako } from "@/lib/bridge"

export const readProject = (threadId: string) => getMako().projectCoordination({ threadId })
export const readRules = (folder: string) => getMako().ruleLayers(folder)

/** The view is keyed by account, project and owner. Keep its last answer through a disconnect, never across keys. */
export function useProjectRead<T>(read: (key: string) => Promise<T>, key: string) {
  const [revision, setRevision] = useState(0)
  const [answer, setAnswer] = useState<{ data?: T; status: "reading" | "ready" | "stale" }>({ status: "reading" })
  const refresh = useCallback(() => {
    setAnswer(current => ({ ...current, status: "reading" }))
    setRevision(current => current + 1)
  }, [])
  useEffect(() => {
    const visible = () => { if (!document.hidden) refresh() }
    const offline = () => setAnswer(current => ({ ...current, status: "stale" }))
    window.addEventListener("online", refresh)
    window.addEventListener("offline", offline)
    document.addEventListener("visibilitychange", visible)
    return () => {
      window.removeEventListener("online", refresh)
      window.removeEventListener("offline", offline)
      document.removeEventListener("visibilitychange", visible)
    }
  }, [refresh])
  useEffect(() => {
    let active = true
    void read(key).then(data => {
      if (active) setAnswer({ data, status: "ready" })
    }).catch(() => {
      if (active) setAnswer(current => ({ ...current, status: "stale" }))
    })
    return () => { active = false }
  }, [read, revision, key])
  return { ...answer, refresh }
}
