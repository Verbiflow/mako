import { harnessCloud } from "@/dev/harness-cloud"
import { cloudUnknown, runsInCloud, type CloudStanding } from "@mako/host/contracts/cloud-placement"

/**
 * Whether a cloud machine runs a harness, as its definition declares (`HarnessDefinition.cloud`, generated into
 * `src/dev/harness-cloud.ts`): what this browser reads before it starts, moves or continues a Thread there, since it
 * holds no host. One this build doesn't know never runs there.
 */
export function webHarnessCloud(harness: string): CloudStanding {
  return harnessCloud[harness] ?? cloudUnknown(harness)
}

export const webRunsInCloud = (harness: string): boolean => runsInCloud(webHarnessCloud(harness))
