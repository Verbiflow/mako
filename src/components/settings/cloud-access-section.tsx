import { useEffect, useMemo, useState } from "react"
import { Action } from "@/components/ui/kit"
import { useApexList } from "@/state/apexes"
import { cloudAccount, useCloudAccount } from "@/state/cloud-account"
import { desktopCloudAccess, type CloudAccessCandidate } from "@/state/cloud-access"
import { readProjectSettings, useProjectGroups } from "@/state/project-settings"
import { CloudAccessSettings } from "./cloud-access"

const folderName = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path

/**
 * Settings › Integrations on the desktop: the account's, through this Mac's host, with this Mac's projects (each by its
 * GitHub repository, its origin as Settings › Projects & Git reads it) to narrow a connection to. Signed out, the account
 * can't be read: the section offers signing in, the one thing that fixes it.
 */
export function CloudAccessSection() {
  const status = useCloudAccount((state) => state.account?.state.status)
  useEffect(() => cloudAccount.load(), [])
  const candidates = useCandidates()
  const apexList = useApexList()
  const apexes = useMemo(() => [...new Set(apexList.map((apex) => apex.name))], [apexList])
  const busy = useCloudAccount((state) => state.busy)
  // A build with no cloud has no clouds to give: nothing is drawn, rather than a line with nothing to do.
  if (status === "unavailable") return null
  // Signed out, the one thing that lets cloud Threads reach your clouds is signing in, so that's the one action here.
  const blocked = status && status !== "signed-in" ? (
    <div className="flex items-center gap-3" data-cloud-access="signed-out">
      <p className="min-w-0 flex-1 text-ui text-muted-foreground">
        {status === "signing-in" ? "Finish signing in to Mako in your browser." : "Sign in to Mako to let cloud Threads sign in to your clouds."}
      </p>
      {status === "signing-in" ? null : (
        <Action size="sm" tone="tonal" disabled={busy === "sign-in"} onClick={() => void cloudAccount.signIn()}>Sign in to Mako</Action>
      )}
    </div>
  ) : undefined
  return <CloudAccessSettings client={desktopCloudAccess} candidates={candidates} apexes={apexes} blocked={blocked} />
}

/** Every project of this Mac's, with the GitHub repository its origin names; undefined until each is read. */
function useCandidates(): CloudAccessCandidate[] | undefined {
  const { active, hidden } = useProjectGroups()
  const key = [...active, ...hidden].join("\n")
  const [candidates, setCandidates] = useState<CloudAccessCandidate[] | undefined>(undefined)
  useEffect(() => {
    let live = true
    const roots = key ? key.split("\n") : []
    void Promise.all(roots.map(async (root): Promise<CloudAccessCandidate> => {
      const settings = await readProjectSettings(root).catch(() => null)
      return { name: folderName(root), folder: root, repository: settings?.cloud ? `https://github.com/${settings.cloud}` : null }
    })).then((read) => live && setCandidates(read))
    return () => {
      live = false
    }
  }, [key])
  return candidates
}
