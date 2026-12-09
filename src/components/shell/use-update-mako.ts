import { application, useApplication } from "@/state/application"
import { updates, useUpdates } from "@/state/updates"
import { openSettings } from "@/lib/open-settings"
import { updateMakoStep } from "@/lib/update-mako"

/** Update Mako as one action: install a downloaded update, look for one, or open Updates (`updateMakoStep`). */
export function useUpdateMakoAction() {
  const status = useUpdates((state) => state.status)
  const distribution = useApplication((state) => state.installation?.distribution)
  // A build the Mac was too busy to measure installs from Updates, where what was measured is shown.
  const localReady = useApplication((state) => state.installation?.local.kind === "ready" && !state.installation.local.performance)
  const { label, busy, act: step } = updateMakoStep(status, distribution, localReady)
  const act = () => {
    if (step === "install") void application.request("install")
    else if (step === "check") void updates.check()
    else openSettings("updates")
  }
  return { label, disabled: busy, onClick: act }
}
