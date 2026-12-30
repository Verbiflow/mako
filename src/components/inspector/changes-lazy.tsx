import { GitLoading } from "@/components/inspector/git-loading"
import { CodePiece } from "@/components/ui/code-piece"
import { chunk, readOnIdle } from "@/lib/code-chunk"

// Keep the diff engine out of boot. A returning window can show Changes as soon as the code arrives,
// without Suspense holding the placeholder over a panel the last desk already showed.
const panel = chunk(() => import("@/components/inspector/changes-panel"))
readOnIdle(panel)

export function ChangesPanel() {
  return (
    <div data-corners="square" className="contents">
      <CodePiece code={panel} what="Changes" fallback={<GitLoading label="Loading changes…" />}>
        {({ ChangesPanel: Panel }) => <Panel />}
      </CodePiece>
    </div>
  )
}
