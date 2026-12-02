import { useEffect, useMemo, useState } from "react"
import { CloudAccessSettings } from "@/components/settings/cloud-access"
import { useApexList } from "@/state/apexes"
import type { CloudAccessCandidate } from "@/state/cloud-access"
import { accountProjects } from "./account"
import { webCloudAccess } from "./cloud-access"
import { useWebClient } from "./client"
import { useForm } from "./route"

/**
 * Settings › Cloud access in a browser: the desktop's own page over the gateway, with the account's projects (the
 * repositories its Macs offered and its cloud Threads ran in) to narrow a connection to. A laptop's browser draws it
 * in the desktop's panes; a phone or an iPad in its own Settings, under its own heading, with rows a finger takes.
 */
export function WebCloudAccess() {
  const client = useWebClient()
  const access = useMemo(() => webCloudAccess(client.gateway, client.account.id), [client])
  const [candidates, setCandidates] = useState<CloudAccessCandidate[] | undefined>(undefined)
  useEffect(() => {
    let live = true
    void accountProjects(client.gateway).then(
      (projects) => live && setCandidates(projects.map((project) => ({ name: project.name, repository: project.url }))),
      // Unread, a connection is narrowed to what it named already.
      () => live && setCandidates([]),
    )
    return () => {
      live = false
    }
  }, [client])
  const apexList = useApexList()
  const apexes = useMemo(() => [...new Set(apexList.map((apex) => apex.name))], [apexList])
  const desk = useForm() === "desk"
  const page = <CloudAccessSettings client={access} candidates={candidates} apexes={apexes} layout={desk ? "desk" : "touch"} />
  if (desk) return page
  return (
    <section className="flex flex-col gap-2" data-touch-cloud-access>
      <h2 className="text-label font-medium text-faint">Cloud access</h2>
      {page}
    </section>
  )
}
