import { useEffect, useState } from "react"

/** Recheck long lifetimes in daily steps so the browser timer cannot overflow. */
export function useShareExpiry(expiresAt?: string): boolean {
  const [now, setNow] = useState(Date.now)
  const remaining = expiresAt ? Date.parse(expiresAt) - now : undefined
  useEffect(() => {
    if (remaining === undefined || remaining <= 0) return
    const timer = setTimeout(() => setNow(Date.now()), Math.min(remaining, 86400000))
    return () => clearTimeout(timer)
  }, [remaining])
  return remaining !== undefined && remaining <= 0
}
