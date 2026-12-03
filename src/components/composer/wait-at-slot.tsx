import { lazy, Suspense } from "react"
import { useWaitAt } from "@/state/wait-at"

/** The dialog behind "Wait ▾ › At a time…", loaded the first time it's asked for: the desk draws without it. */
const WaitAtHost = lazy(() => import("./wait-at").then((module) => ({ default: module.WaitAtHost })))

export function WaitAtSlot() {
  const asked = useWaitAt((state) => state.request !== null)
  return asked ? <Suspense fallback={null}><WaitAtHost /></Suspense> : null
}
