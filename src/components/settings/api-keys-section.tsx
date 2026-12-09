import { useEffect, useMemo } from "react"
import { Action } from "@/components/ui/kit"
import { desktopApiKeys, type ApiKeyDevice } from "@/state/api-keys"
import { cloudAccount, useCloudAccount, watchAccountDetail } from "@/state/cloud-account"
import { desktop } from "@/state/desktop"
import { ApiKeysSettings } from "./api-keys"

/**
 * Settings › Integrations › API keys on the desktop: the account's keys, through this Mac's host. Signed out, the
 * account can't be read, and the section offers signing in, the one thing that fixes it.
 */
export function ApiKeysSection() {
  const state = useCloudAccount((store) => store.account?.state)
  const busy = useCloudAccount((store) => store.busy)
  const listed = useCloudAccount((store) => store.devices?.list)
  useEffect(() => cloudAccount.load(), [])
  const account = state?.status === "signed-in" ? state.account.id : undefined
  // The devices a key can name, read as the section shows: the ones that run Mako's host, with whether each takes API runs.
  useEffect(() => {
    if (!account) return
    void cloudAccount.loadDevices()
    return watchAccountDetail("devices", account)
  }, [account])
  const devices = useMemo<ApiKeyDevice[] | undefined>(() => listed?.flatMap((device) => (device.apiRuns === undefined ? [] : [{ id: device.id, name: device.name, accepts: device.apiRuns }])), [listed])
  // A build with no cloud has no keys to make: nothing is drawn, rather than a line with nothing to do.
  if (state?.status === "unavailable") return null
  const blocked = state && state.status !== "signed-in" ? (
    <div className="flex items-center gap-3" data-api-keys-signed-out>
      <p className="min-w-0 flex-1 text-ui text-muted-foreground">
        {state.status === "signing-in" ? "Finish signing in to Mako in your browser." : "Sign in to Mako to make keys for its API."}
      </p>
      {state.status === "signing-in" ? null : (
        <Action size="sm" tone="tonal" disabled={busy === "sign-in"} onClick={() => void cloudAccount.signIn()}>Sign in to Mako</Action>
      )}
    </div>
  ) : undefined
  return <ApiKeysSettings client={desktopApiKeys} devices={devices} blocked={blocked} openUrl={(url) => void desktop.openUrl(url)} />
}
