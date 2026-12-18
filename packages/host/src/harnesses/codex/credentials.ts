import { createHash } from "node:crypto"
import { lstat, readFile, realpath } from "node:fs/promises"
import { isAbsolute, join, resolve } from "node:path"
import { parse, stringify } from "smol-toml"
import { z } from "zod"
import { keychainItemWrittenAt, readKeychain } from "../accounts-common.js"
import { fileStamps } from "../sign-in-watch.js"
import type { SignInStores } from "../profile-loader.js"
import { homedir } from "node:os"
import { onMac, onWindows } from "../../base/platform.js"
import { publishFile } from "../../base/published-files.js"
const AuthConfig = z.lazy(() => z.object({
  cli_auth_credentials_store: z.enum(["file", "keyring", "auto", "ephemeral"]).default("file"),
  features: z.object({ secret_auth_storage: z.boolean().optional() }).optional(),
}))
const StorePath = z.lazy(() => z.string().min(1))
const ModelProviderConfig = z.lazy(() => z.object({ model_provider: z.string().min(1).default("openai") }))

async function optionalFile(path: string): Promise<string | null> {
  try { return await readFile(path, "utf8") }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null
    throw error
  }
}

/** Native storage policy; never let a stale auth.json shadow the chosen Keychain source. */
/** Where a Codex home keeps its sign-in, as its config names: its `auth.json`, or a Keychain item. */
export type CodexCredentialStore =
  | { kind: "file"; path: string }
  | { kind: "keychain"; service: string; account: string; fallback?: string }

/** The store a home's config names, or null for `ephemeral`, which keeps nothing. */
export async function codexCredentialStore(home: string): Promise<CodexCredentialStore | null> {
  const contents = await optionalFile(join(home, "config.toml"))
  const config = AuthConfig.parse(contents === null ? {} : parse(contents))
  const store = config.cli_auth_credentials_store
  if (store === "file") return { kind: "file", path: join(home, "auth.json") }
  if (store === "ephemeral") return null
  if (store !== "keyring" && store !== "auto") throw new Error("Codex credential storage is not recognized.")
  const secrets = config.features?.secret_auth_storage === true
  if (!onMac() || secrets)
    throw new Error("Mako cannot capture this Codex credential-store backend yet. Use native Codex sign-in with file storage to save this account.")
  const canonical = await realpath(home).catch(() => home)
  const account = `cli|${createHash("sha256").update(canonical).digest("hex").slice(0, 16)}`
  // `auto` reads the Keychain item first and the file when there is none.
  return store === "auto" ? { kind: "keychain", service: "Codex Auth", account, fallback: join(home, "auth.json") } : { kind: "keychain", service: "Codex Auth", account }
}

/**
 * Where Codex keeps the sign-in `env` runs on, for a `codex login` or `codex logout` made in a terminal
 * (`SignInWatch`): its home's `auth.json`, by size and time, and the Keychain item its config names instead, by write
 * date. `config.toml` is in it too, since it says which of them holds the sign-in.
 */
export const codexSignInStores: SignInStores = {
  where: "`auth.json` and `config.toml` in its `CODEX_HOME`, by size and time, and the Keychain item `config.toml` names instead (`Codex Auth`), by its write date.",
  async stamp(env) {
    const home = env.CODEX_HOME || join(homedir(), ".codex")
    const store = await codexCredentialStore(home).catch(() => null)
    const keychain = store?.kind === "keychain" ? await keychainItemWrittenAt(store.service, store.account) : null
    return JSON.stringify([await fileStamps([join(home, "auth.json"), join(home, "config.toml")]), keychain])
  },
}

export async function readCodexCredentials(home: string): Promise<string | null> {
  const store = await codexCredentialStore(home)
  if (!store) return null
  if (store.kind === "file") return optionalFile(store.path)
  const keychain = await readKeychain(store.service, store.account, "required")
  if (keychain !== null || !store.fallback) return keychain
  return optionalFile(store.fallback)
}

/** The provider a home's sessions run on; Codex's own default when its config names none. */
export async function codexModelProvider(home: string): Promise<string> {
  const contents = await optionalFile(join(home, "config.toml")).catch(() => null)
  if (contents === null) return "openai"
  try {
    return ModelProviderConfig.parse(parse(contents)).model_provider
  } catch { return "openai" }
}

/** Captured credentials belong to this home, irrespective of the original storage backend. */
export async function managedCodexConfig(sourceHome: string, home: string, oauth: boolean | "openai-key"): Promise<void> {
  const contents = await optionalFile(join(sourceHome, "config.toml"))
  const config = contents === null ? {} : parse(contents)
  if (oauth === "openai-key" && (config.openai_base_url !== undefined || (config.model_provider !== undefined && config.model_provider !== "openai")))
    throw new Error("This Codex configuration points to a different API provider. Choose the terminal account for that configuration.")
  if (oauth === true && config.model_provider !== undefined && config.model_provider !== "openai")
    throw new Error("The shared Codex config selects another model provider. Use the CLI profile for that provider instead of routing a saved ChatGPT account to it.")
  // Codex resolves these paths relative to the file that declares them. Copying the settings
  // into a managed Windows home must not redirect either the state or the logs database there.
  if (onWindows()) {
    for (const key of ["sqlite_home", "log_dir"]) {
      const path = StorePath.safeParse(config[key])
      if (path.success && !isAbsolute(path.data)) config[key] = resolve(sourceHome, path.data)
    }
  }
  const serialized = stringify({ ...config, cli_auth_credentials_store: "file" })
  const destination = join(home, "config.toml")
  const existing = await lstat(destination).catch((error) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null
    throw error
  })
  if (!existing?.isSymbolicLink() && await optionalFile(destination) === serialized) return
  // Replaces a legacy symlink without writing through it into the ordinary home.
  await publishFile(destination, serialized, { mode: 0o600 })
}
