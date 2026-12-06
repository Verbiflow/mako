import { useEffect, useState } from "react"
import { everyWhileShown } from "@/lib/window-shown"

/** The time, to the minute while the window shows, for the board's ages ("3h") and when it was read. */
export function useMinute(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => everyWhileShown(60_000, () => setNow(Date.now())), [])
  return now
}
