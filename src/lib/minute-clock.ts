import { useEffect, useState } from "react"
import { everyWhileShown } from "@/lib/window-shown"

/** The time now, again every half minute while the window is shown: reset times are relative, and stay true. */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    return everyWhileShown(30_000, () => setNow(Date.now()))
  }, [])
  return now
}
