import { getMako } from "@/lib/bridge"
import { preferenceScope } from "./preference"

/** The grant can change in another window. Read it back even after a lost answer, without repeating the edit. */
export async function saveModelGrant(id: string, owner: string, binding: string, previous: string | null, models: string[]) {
  if (owner !== preferenceScope.get().localScope) throw new Error("Reopen the model picker for this account.")
  const { readBackLive } = await import("./live-recovery")
  try {
    await getMako().liveModelGrant(id, owner, binding, previous, models)
  } finally {
    await readBackLive(id)
  }
}
