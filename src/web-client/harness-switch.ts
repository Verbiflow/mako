import type { Origin } from "@/state/screen-origin"
import { cloudHold } from "@/state/cloud-recovery"
import { useEffect, useState } from "react"
import type { PromptAttachment } from "@mako/host/contracts/providers-acp"
import { PlaceHarnessesSchema } from "@mako/host/contracts/place-harnesses"
import { runsInCloud } from "@mako/host/contracts/cloud-placement"
import { activeLiveAcp, acp, useAcp } from "@/state/acp"
import { useThreads } from "@/state/thread-store"
import { cloudHarnesses } from "./account"
import { useAccountList } from "./account-list"
import { useWebClient } from "./client"
import { webHarnessCloud } from "./harness-cloud"
import { WEB_HARNESSES } from "./labels"
import type { SendTarget } from "./outbox"
import { macCall } from "./start"
import { wakeThread } from "./wake"

/**
 * The harness a Thread's next message goes on, when it isn't the one it's on: the composer's harness (`composerHarness`,
 * which the desk's own chip and its fixes set, and which opening the Thread sets to its own), once the Thread on screen
 * is this one. Undefined while it goes on where it is.
 */
export function useSwitchTo(conversation: string): string | undefined {
  const live = useAcp((state) => {
    const shown = activeLiveAcp(state)
    return shown?.key === conversation ? shown.harness : undefined
  })
  const chosen = useThreads((state) => state.composerHarness)
  return live && chosen && chosen !== live ? chosen : undefined
}

/** One harness the Thread's place runs, as its harness row lists it: whether a Session can go on on it there now. */
export interface PlaceHarness {
  harness: string
  ready: boolean
}

/**
 * The harnesses where the Thread runs, read as its sheet opens: a device's own word on what it has installed and signed
 * in (`mako:place-harnesses`, asked of that device), or the cloud's (the harnesses its machines run). The Thread's own
 * is always listed. Undefined until read; a place that can't be asked lists the Thread's own alone.
 */
export function usePlaceHarnesses(conversation: string, harness: string, open: boolean): readonly PlaceHarness[] | undefined {
  const client = useWebClient()
  const runsOn = useAccountList((state) => state.rows.find((row) => row.conversation === conversation)?.runsOn)
  const device = runsOn?.kind === "device" ? runsOn.deviceId : undefined
  const cloud = runsOn?.kind === "cloud"
  const [listed, setListed] = useState<readonly PlaceHarness[] | undefined>(undefined)
  useEffect(() => {
    if (!open) return
    let current = true
    const own = [{ harness, ready: true }]
    const asked: Promise<readonly PlaceHarness[]> = device
      ? macCall<unknown>(client.gateway, client.deviceId, device, "mako:place-harnesses", [], { passive: true }).then((said) => {
          const there = PlaceHarnessesSchema.safeParse(said).data
          return there ? there.harnesses.filter((each) => each.installed).map((each) => ({ harness: each.harness, ready: each.ready })) : own
        })
      : cloud
        ? cloudHarnesses(client.gateway).then((found) => (found.length ? found : [...WEB_HARNESSES]).filter((each) => runsInCloud(webHarnessCloud(each))).map((each) => ({ harness: each, ready: true })))
        : Promise.resolve(own)
    void asked.then(
      (found) => current && setListed(withOwn(found, harness)),
      () => current && setListed(own)
    )
    return () => {
      current = false
    }
  }, [open, client, device, cloud, harness])
  return listed
}

/** The place's harnesses in Mako's order, the Thread's own first and always there. */
function withOwn(found: readonly PlaceHarness[], harness: string): PlaceHarness[] {
  const rank = (each: string) => {
    const at = WEB_HARNESSES.indexOf(each)
    return at === -1 ? WEB_HARNESSES.length : at
  }
  const others = found.filter((each) => each.harness !== harness).toSorted((left, right) => rank(left.harness) - rank(right.harness))
  return [{ harness, ready: true }, ...others]
}

/**
 * The person's message, carried onto another harness: the Thread goes on there with its whole conversation, as the
 * desk's composer sends one when its harness changed (`acp.handoff`, `mako:live-transfer` on the Thread's owner). A
 * cloud Thread's machine is woken first, as a message to it is, so it goes as `by`, taken as the person sent it.
 */
export async function continueOnHarness(by: Origin, target: SendTarget, harness: string, text: string, attachments: PromptAttachment[]): Promise<boolean> {
  if (target.cloudThread) await wakeThread(target.cloudThread, target.conversation)
  if (cloudHold(target.conversation)) return false
  return acp.handoff(by, harness, text, attachments)
}
