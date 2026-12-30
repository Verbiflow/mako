import "./harness-launch-guard.mjs"
import { resolve, sep } from "node:path"
import { z } from "zod"
import type { RuntimeValue } from "@mako/host/contracts/runtime"
import { appDataFolder } from "@mako/host/transport/service"
import { harnessStoreRoots } from "@mako/sessions"
import { assertRealModels } from "./real-models.mjs"

/** Whether `dataRoot` is in `appData`: the person's own Mako or one of its profiles. */
function inApplicationData(dataRoot: string, appData: string): boolean {
  const root = resolve(dataRoot)
  const applications = resolve(appData)
  return root === applications || root.startsWith(applications + sep)
}

/**
 * A proof drives a host of its own, never this Mac's own Mako nor one of its profiles: their Threads, sessions and
 * worktrees are the person's, and a proof's would join their sidebar. Its data root must sit outside the
 * application-data folder (an isolated host's, `HostEnvironment.isolated`), such as a `PackagedApp`'s profile or a root
 * `prove-cloud-moves --spawn-host` starts a host on.
 */
export function proofDataRoot(dataRoot: string | undefined, what: string, { standIn = false }: { standIn?: boolean } = {}): string {
  // The host it drives runs real harnesses on the sign-ins its home holds: a scratch home's are the person's. A host
  // whose harnesses all answer from stand-ins holds none of them (`standInHostHome`), so it needs no opt-in.
  if (!standIn) assertRealModels(what, "prompts through a running host's harnesses, signed in as the person")
  if (!dataRoot) throw new Error(`${what} runs only on a host of its own: name its data root with --data-root, never this Mac's own Mako`)
  if (inApplicationData(dataRoot, appDataFolder()))
    throw new Error(`${what}: refused, ${dataRoot} is a profile of this Mac's own Mako, whose Threads and sessions are the person's; use a host of its own (a PackagedApp's profile)`)
  return dataRoot
}

const Listed = z.object({ ready: z.boolean(), threads: z.array(z.object({ path: z.string() }).loose()) }).loose()

/**
 * The host runs its harnesses in a home of its own (`scratchHostHome`): its catalog lists no session from the person's
 * harness stores, the folders their own Mako reads. A host in their home would write a proof's sessions there, into
 * their sidebar. Waits for the host's first full catalog.
 */
export async function assertOwnHarnessStores(call: (channel: string, args: unknown[]) => Promise<RuntimeValue>, dataRoot: string): Promise<void> {
  const theirs = harnessStoreRoots().flatMap(({ roots }) => roots)
  for (const deadline = Date.now() + 180_000; ; await new Promise((resolve) => setTimeout(resolve, 500))) {
    // A host's first start from a fresh build can still be loading its domains when it answers (on Windows, a scan of
    // every new file it loads): asked again until the deadline.
    const answer = await call("mako:threads", []).catch((error: Error) => {
      if (/domain is still loading/.test(error.message) && Date.now() < deadline) return undefined
      throw error
    })
    if (answer === undefined) continue
    const listed = Listed.parse(answer)
    const shared = listed.threads.find(({ path }) => theirs.some((root) => path === root || path.startsWith(`${root}/`) || path.startsWith(`${root}\\`)))
    if (shared) throw new Error(`the host at ${dataRoot} lists ${shared.path}: it runs in the person's own home, where its harnesses would write a proof's sessions into their stores. Start it in a scratch home (scratchHostHome, as PackagedApp does)`)
    if (listed.ready) return
    if (Date.now() > deadline) throw new Error(`the host at ${dataRoot} hasn't read its catalog within three minutes`)
  }
}
