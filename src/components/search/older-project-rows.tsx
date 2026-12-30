import { useState } from "react"
import { CodePiece } from "@/components/ui/code-piece"
import { cloudHistoryCode } from "@/desk/pieces"
import { useCloudHistory } from "@/state/cloud-account"
import { useWindowRoutes } from "@/state/window-routes"

export const railLink = "flex h-7 w-full items-center pl-2.5 text-left text-label text-faint hover:bg-fill-hover hover:text-muted-foreground"

/** A heading's older Cloud copies: of its `folder`'s project, or of a `cloud` project it has no folder for. */
export function OlderProjectRows({ folder, cloud: project }: { folder?: string; cloud?: string }) {
  const cloud = useCloudHistory()
  const routed = useWindowRoutes(state => state.routes !== null)
  const [shown, setShown] = useState(false)
  if (!cloud || routed) return null
  return shown ? (
    <>
      <CodePiece code={cloudHistoryCode} what="Older Cloud copies">
        {({ SavedSessions }) => <SavedSessions surface="rail" term="" folder={folder} cloud={project} />}
      </CodePiece>
      <button type="button" className={railLink} onClick={() => setShown(false)}>Hide older copies</button>
    </>
  ) : <button type="button" data-older-project className={railLink} onClick={() => setShown(true)}>Older Cloud copies</button>
}
