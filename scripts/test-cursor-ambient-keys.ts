import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { CURSOR_AMBIENT_KEYS, withoutAmbientKeys } from "@mako/host/harnesses/cursor/sdk/ambient-keys"

/**
 * Cursor runs the account Mako chose. With no key named, the SDK looks for one in the environment before the
 * signed-in key (1.5.6: `GROK_BUILD_API_KEY`, `CURSOR_API_KEY`, a key file, a service account key), so the SDK child
 * drops every one of those but the `CURSOR_API_KEY` Mako hands it (`withoutAmbientKeys`), and points the key file
 * where no file is. The names are the SDK's own credential list in its bundle, so an SDK that reads a new one fails here.
 */

const bundles = join(import.meta.dirname, "..", "node_modules", "@cursor", "sdk", "dist", "esm")
const sdkLists = new Set<string>()
for (const file of await readdir(bundles)) {
  if (!file.endsWith(".js")) continue
  const text = await readFile(join(bundles, file), "utf8")
  for (const list of text.matchAll(/new Set\(\[((?:"[A-Z_]+",?)+)\]\)/g))
    if (list[1]!.includes('"CURSOR_API_KEY"')) for (const name of list[1]!.matchAll(/"([A-Z_]+)"/g)) sdkLists.add(name[1]!)
}
assert.ok(sdkLists.has("CURSOR_SERVICE_ACCOUNT_KEY"), "the SDK bundle's credential list was found")
const handled = new Set<string>([...CURSOR_AMBIENT_KEYS, "CURSOR_API_KEY"])
for (const name of sdkLists) assert.ok(handled.has(name), `the SDK reads ${name} as a key; add it to CURSOR_AMBIENT_KEYS`)

const env: NodeJS.ProcessEnv = { PATH: "/usr/bin", CURSOR_API_KEY_FILE: "/run/secrets/other", CURSOR_SERVICE_ACCOUNT_KEY: "other", GROK_BUILD_API_KEY: "other", CURSOR_AUTH_TOKEN: "other" }
withoutAmbientKeys(env)
assert.deepEqual(env, { PATH: "/usr/bin", CURSOR_API_KEY_FILE: "/dev/null" }, "only the key Mako named, or the signed-in one, is left to the SDK")

console.log("cursor ambient keys: every key source the SDK reads besides Mako's is dropped from its child")
