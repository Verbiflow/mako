import type { NativeStores } from "@mako/sessions/read-only-sqlite"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { installedAppRoot } from "../base/host-environment.js"
import { MachineAbsentError } from "../base/machine.js"
import { detachedSecrets } from "../base/host-secrets.js"
import { unwatchedWork } from "../base/event-loop.js"
import { installAntigravity } from "./antigravity/index.js"
import { installClaude } from "./claude/index.js"
import { installCodex } from "./codex/index.js"
import { installCursor } from "./cursor/index.js"
import { installDevin } from "./devin/index.js"
import { installGrok } from "./grok/index.js"
import { HARNESSES, type HarnessId } from "./harness-list.js"
import { createProviderHost, type HarnessContext, type ProviderHost, type ProviderModule } from "./host.js"
import { installOpenCode } from "./opencode/index.js"

/** How each harness Mako ships is installed, by its id: keyed by `HarnessId`, so none on the list is left out. */
const INSTALLS = {
  claude: installClaude,
  codex: installCodex,
  cursor: installCursor,
  opencode: installOpenCode,
  grok: installGrok,
  devin: installDevin,
  antigravity: installAntigravity,
} satisfies Readonly<Record<HarnessId, ProviderModule>>

/** Every harness's install, in Mako's order (`HARNESSES`, the one list a harness joins): the host, its live drivers and the conformance suite all install from it. */
export const harnessModules: readonly ProviderModule[] = HARNESSES.map(({ provider }) => INSTALLS[provider])

/** A provider host with every harness Mako ships installed on it. */
export function createHarnessHost(context: HarnessContext): ProviderHost {
  const host = createProviderHost(context)
  for (const install of harnessModules) install(host, context)
  return host
}

/**
 * A context that reaches nothing of the person's: secrets held in memory, no
 * screen, and files under `dataRoot`, a temporary folder unless one is given,
 * so its harnesses run on their default logins. For a worker, a script or a
 * test. A script acting for the person, such as one exporting the sign-ins
 * their Mako runs on, passes their user root (`makoUserRoot()`).
 */
export function detachedHarnessContext(stores: NativeStores, dataRoot = join(tmpdir(), "mako-detached-harnesses"), userRoot = join(dataRoot, "user")): HarnessContext {
  return {
    dataRoot,
    userRoot,
    stores,
    appRoot: installedAppRoot(dirname(fileURLToPath(import.meta.url))),
    secrets: detachedSecrets(),
    openUrl: async () => {
      throw new MachineAbsentError("A detached harness host opens nothing on this machine.")
    },
    work: unwatchedWork,
  }
}
