import type { AutomationOutput } from "@mako/host/contracts/automations"
import { getMako } from "@/lib/bridge"
import { downloadFile } from "@/state/download-file"

export async function accountOutputs(project: string, id: string): Promise<AutomationOutput[]> {
  return getMako().automationOutputs(project, id)
}

export async function readOutput(output: AutomationOutput) {
  if (output.state !== "kept" || !output.revision) throw new Error("No recorded revision")
  const binary = atob(await getMako().automationOutput(output.series, output.revision))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export async function downloadOutput(output: AutomationOutput) {
  const bytes = await readOutput(output)
  downloadFile(new Blob([bytes], { type: "application/octet-stream" }), "v" + output.revision + "-" + output.file)
}
