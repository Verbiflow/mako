import { useEffect, useState } from "react"
import type { PersonLayers } from "@mako/host/contracts/apexes"
import type { ProjectCoordination } from "@mako/host/contracts/project-coordination"
import { getMako } from "@/lib/bridge"

export const readProject = (threadId: string) => getMako().projectCoordination({ threadId })
export const readRules = (folder: string) => getMako().ruleLayers(folder)

/** The view is keyed by account, project and owner. Keep its last answer through a disconnect, never across keys. */
export function useProjectRead<T>(read: () => Promise<T>) {
  const [revision, setRevision] = useState(0)
  const [answer, setAnswer] = useState<{ data?: T; status: "reading" | "ready" | "stale" }>({ status: "reading" })
  useEffect(() => {
    const refresh = () => setRevision(current => current + 1)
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
  }, [])
  useEffect(() => {
    let active = true
    setAnswer(current => ({ ...current, status: "reading" }))
    void read().then(data => {
      if (active) setAnswer({ data, status: "ready" })
    }).catch(() => {
      if (active) setAnswer(current => ({ ...current, status: "stale" }))
    })
    return () => { active = false }
  }, [read, revision])
  return { ...answer, refresh: () => setRevision(current => current + 1) }
}

export type ProjectReader = () => Promise<ProjectCoordination>
export type RuleReader = () => Promise<PersonLayers>
