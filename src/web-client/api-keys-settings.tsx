import { useEffect, useMemo } from "react"
import { ApiKeysSettings } from "@/components/settings/api-keys"
import type { ApiKeyDevice } from "@/state/api-keys"
import { useAccountList } from "./account-list"
import { webApiKeys } from "./api-keys"
import { useWebClient } from "./client"
import { useForm } from "./route"

/**
 * Settings › Integrations › API keys in a browser: the desktop's own section over the gateway. A laptop's browser draws
 * it in the desktop's panes; a phone or an iPad in its own Settings, under its own heading, with rows a finger takes.
 */
export function WebApiKeys() {
  const client = useWebClient()
  const keys = useMemo(() => webApiKeys(client.gateway), [client])
  const listed = useAccountList((state) => state.devices)
  // The devices a key can name: read once as the section shows, so a device that just turned on API runs is offered.
  useEffect(() => {
    let live = true
    void client.list.refreshDevices(() => live).catch(() => undefined)
    return () => {
      live = false
    }
  }, [client])
  // An empty list is taken as one not read yet, so a key naming a device never reads as removed meanwhile.
  const devices = useMemo<ApiKeyDevice[] | undefined>(() => (listed.size ? [...listed.values()].flatMap((device) => (device.apiRuns === undefined ? [] : [{ id: device.id, name: device.name, accepts: device.apiRuns }])) : undefined), [listed])
  const desk = useForm() === "desk"
  const openUrl = (url: string) => void window.open(url, "_blank", "noopener,noreferrer")
  const page = <ApiKeysSettings client={keys} devices={devices} layout={desk ? "desk" : "touch"} openUrl={openUrl} />
  if (desk) return page
  return (
    <section className="flex flex-col gap-2" data-touch-api-keys>
      <h2 className="text-label font-medium text-faint">API keys</h2>
      {page}
    </section>
  )
}
