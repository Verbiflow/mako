import { existsSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import type { NativeStores } from "@mako/sessions/read-only-sqlite"
import type { Secrets } from "../../base/secrets.js"
import type { AccountRoot } from "../accounts-common.js"
import { withApiKeyAccounts } from "../api-key-accounts.js"
import { openCodeAccountCapability, openCodeAuthFile } from "./accounts.js"

/**
 * OpenCode resolves a database credential before an environment key. Keep Zen sessions in a store
 * apart from the terminal's and outside the key folder, so withdrawing a key leaves history intact.
 * A login someone added there would take precedence. Leave it untouched and refuse that launch.
 */
export function openCodeAccounts(stores: NativeStores, root: AccountRoot, secrets: Secrets) {
  const data = root.dir("opencode", "zen")
  const database = join(data, "opencode", "opencode.db")
  return withApiKeyAccounts(openCodeAccountCapability(stores), root, secrets, async (key, env) => {
    env.XDG_DATA_HOME = data
    env.OPENCODE_DB = database
    delete env.OPENCODE_AUTH_CONTENT
    await mkdir(join(data, "opencode"), { recursive: true, mode: 0o700 })
    const conflict = "This OpenCode store has its own login. Choose the terminal account in Settings."
    if (existsSync(openCodeAuthFile(env))) throw new Error(conflict)
    if (existsSync(database)) {
      const db = stores.open(database, { timeout: 1_000 })
      try {
        if (db.prepare("SELECT 1 FROM credential WHERE integration_id IS NOT NULL LIMIT 1").get())
          throw new Error(conflict)
      } finally {
        db.close()
      }
    }
    env.OPENCODE_API_KEY = key
    env.MAKO_OPENCODE_ZEN = "1"
    return env
  })
}
