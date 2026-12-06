import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react"

/**
 * What can be done about a file a preview failed to draw, given by whoever read it, so a picture, video, sound or
 * document that doesn't load never ends at a sentence.
 *
 * A preview draws from a URL its reader was handed. That URL can stop working while the preview still shows it: the
 * host that signed it restarted, the file was rewritten since, or (through the gateway) it outlived its hour
 * (`FILE_PREVIEW_TTL_MS`). Reading the file again gets one that works, so the reader does that once on its own
 * before anything is said.
 */
export interface PreviewRecovery {
  /**
   * Reads the file again for a new URL; the preview drawn from the old one is drawn again from it. `quiet`: on its
   * own, after a load failed, at most once per read; false when it didn't, and the failure should be said.
   */
  retry?(quiet?: boolean): boolean
  /** The original on this Mac, absolute: opened in its own app, or shown in Finder. */
  path?: string
  /** Saves the file's bytes, for one held only in the transcript (an inline attachment). */
  download?(): void
}

export const PreviewRecoveryContext = createContext<PreviewRecovery>({})

/**
 * A preview's load failure: `fail` asks its reader to read it again quietly, and says it failed (true) once that
 * can't help. It stays the same function, so a load that depends on it isn't started again as its reader changes.
 */
export function usePreviewFailure() {
  const { retry } = useContext(PreviewRecoveryContext)
  const [failed, setFailed] = useState(false)
  const latest = useRef(retry)
  useEffect(() => { latest.current = retry })
  const fail = useCallback(() => {
    if (latest.current?.(true)) return false
    setFailed(true)
    return true
  }, [])
  return { failed, fail }
}
