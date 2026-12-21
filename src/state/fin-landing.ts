import { toast } from "sonner"
import { getMako } from "@/lib/bridge"

/** Cancel on a Fin's row while Mako lands its pull request. The row says the rest; only a Cancel that came too late speaks. */
export async function cancelLanding(conversation: string, nativeId: string): Promise<void> {
  const ended = await getMako().agentsLandCancel(conversation, nativeId).catch((error: Error) => ({ late: `Couldn't cancel: ${error.message}` }))
  if ("late" in ended) toast(ended.late)
}
