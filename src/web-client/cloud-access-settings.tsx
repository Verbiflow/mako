import { useEffect, useMemo, useState } from "react"
import { CloudAccessSettings } from "@/components/settings/cloud-access"
import { useApexList } from "@/state/apexes"
import type { CloudAccessCandidate } from "@/state/cloud-access"
import { accountProjects } from "./account"
import { webCloudAccess } from "./cloud-access"
import { useWebClient } from "./client"

/**
 * Settings › Cloud access in a laptop's browser: the desktop's own section, over the account's projects (the
 * repositories its Macs offered and its cloud Threads ran in) and the gateway.
 */
export function WebCloudAccess() {
  const client = useWebClient()
  const access = useMemo(() => webCloudAccess(client.gateway, client.account.id), [client])
  const [candidates, setCandidates] = useState<CloudAccessCandidate[] | undefined>(undefined)
  useEffect(() => {
    let live = true
    void accountProjects(client.gateway).then(
      (projects) => live && setCandidates(projects.map((project) => ({ name: project.name, repository: project.url }))),
      // Unread, the list is the account's own cloud access: what it has targets for.
      () => live && setCandidates([]),
    )
    return () => {
      live = false
    }
  }, [client])
  const apexList = useApexList()
  const apexes = useMemo(() => [...new Set(apexList.map((apex) => apex.name))], [apexList])
  return <CloudAccessSettings client={access} candidates={candidates} apexes={apexes} />
}
