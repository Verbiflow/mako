import { existsSync } from "node:fs"
import { homedir } from "node:os"
import type { HarnessModelCatalog } from "@mako/sessions/model-catalog"
import {
  availableProviderProfile,
  type ProviderProfileLoader,
} from "../profile-loader.js"
import { ProviderLaunchTrace } from "../provider-launch.js"
import { resolveOpenCodeInstallation, OpenCodeVersions } from "./installation.js"
import type { OpenCodeServers } from "./servers.js"
import { awaitOpenCodePlugins, loadOpenCodeCatalog, openCodeLaunchId, whilePluginsActivate, type OpenCodeCatalog } from "./catalog.js"
import { openCodeAuthFile } from "./accounts.js"
import { fileStamps } from "../sign-in-watch.js"

/** OpenCode's model catalog, read from a server known to `servers` while it runs. */
export function openCodeProfileLoader(servers: OpenCodeServers, versions = new OpenCodeVersions()): ProviderProfileLoader {
  const loader: ProviderProfileLoader = {
    provider: "opencode",
    label: "OpenCode",
    defaults: { work: [], none: "OpenCode's models are the person's own providers, so it starts on the model they configured." },
    transport: "sdk",
    // The picker already names provider/model. Only options such as effort need a catalog before launch.
    nativeModelIds: true,
    // The default model, and the providers behind the list, come from these and from plugins a server must load.
    // A project's own providers add models the account's list, read elsewhere, doesn't have.
    folder: { files: ["opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".opencode/opencode.jsonc"], models: true },
    // Its configuration and executables. A login was part of it once, by `auth.json`'s time, which put every sign-in
    // under a new key; a login is now what `signIn` watches.
    cacheKey: (env) => JSON.stringify([env.XDG_DATA_HOME, env.XDG_CACHE_HOME, env.XDG_CONFIG_HOME, env.OPENCODE_CONFIG_DIR,
      env.OPENCODE_CONFIG, env.OPENCODE_CONFIG_CONTENT, env.OPENCODE_BIN_PATH, env.OPENCODE2_BIN_PATH]),
    signIn: {
      where: "OpenCode 1's `auth.json` in its data folder, by size and time. OpenCode 2 keeps its logins in the database that holds its sessions, which changes with every turn, so a sign-in there is seen by asking it again while it reads signed out.",
      stamp: (env) => fileStamps([openCodeAuthFile(env)]),
    },
    // A running session's server reads the same catalog, and hears OpenCode list more models once its providers load.
    listed: (listener) => servers.onListed(listener),
    async load(env, cwd, context) {
      const installation = await resolveOpenCodeInstallation(env, versions)
      const directory = cwd && existsSync(cwd) ? cwd : homedir()
      const catalog = await discoverOpenCodeCatalog(installation.command, env, directory, servers, context?.signal)
      if (!catalog.models.length)
        throw new Error("OpenCode reported no enabled models for this workspace")
      const profile: HarnessModelCatalog = { models: catalog.models }
      const fallback = catalog.defaultModel && openCodeLaunchId(catalog.defaultModel)
      const model = fallback ? catalog.models.find((candidate) => candidate.id === fallback) : undefined
      if (model) {
        profile.defaultModel = model.id
        profile.settings = {
          model: model.id,
          options: Object.fromEntries(
            model.options.flatMap((option) =>
              option.current === undefined ? [] : [[option.id, option.current]]
            )
          ),
        }
      } else {
        profile.configurationError = fallback
          ? "OpenCode's default model is not in its enabled catalog. Choose a model for this conversation."
          : "OpenCode has no default model configured. Choose a model for this conversation."
      }
      return availableProviderProfile(loader, profile)
    },
  }
  return loader
}

/**
 * The same native catalog a session reads, from a short-lived server, once
 * the folder's plugins are active. A catalog change reported while loading
 * (OpenCode refreshes models after startup) is read again rather than
 * answered from the older list, and a read refused while the plugins still
 * activate is tried again (`whilePluginsActivate`). A change a running
 * session hears later reaches the picker through `listed`.
 */
export async function discoverOpenCodeCatalog(command: string, env: NodeJS.ProcessEnv, directory: string, servers: OpenCodeServers, signal?: AbortSignal): Promise<OpenCodeCatalog> {
  // OpenCode's client and decoder load here, at the first read of its catalog, not with every host's start.
  const [{ startOpenCodeApi }, { openCodeCatalogChange, openCodePluginsActivated }] = await Promise.all([import("./native-api.js"), import("./decoder.js")])
  const trace = new ProviderLaunchTrace({ provider: "opencode", conversation: "model-discovery" }, { report() {} })
  const api = await startOpenCodeApi({ command, cwd: directory, env, conversationId: "model-discovery", trace, servers, signal })
  const stream = new AbortController()
  try {
    const events = api.client.event.subscribe({ signal: AbortSignal.any([stream.signal, api.signal]) })[Symbol.asyncIterator]()
    const hello = await api.watch.step("event stream", events.next())
    if (hello.done || hello.value.type !== "server.connected") throw new Error("OpenCode's event stream did not open")
    let changes = 0
    let pluginsActivated!: () => void
    const activated = new Promise<void>(resolve => { pluginsActivated = resolve })
    void (async () => {
      for (;;) {
        const next = await events.next()
        if (next.done) return
        if (openCodePluginsActivated(next.value, directory)) pluginsActivated()
        if (openCodeCatalogChange(next.value, directory)) changes++
      }
    })().catch(() => {})
    await whilePluginsActivate(() => api.watch.step("plugin activation", awaitOpenCodePlugins(api.client, directory, activated, api.signal)), api.signal)
    for (;;) {
      const seen = changes
      const catalog = await whilePluginsActivate(() => api.watch.step("catalog", loadOpenCodeCatalog(api.client, directory, api.signal, env)), api.signal)
      if (seen === changes) return catalog
    }
  } finally {
    stream.abort()
    await api.close()
  }
}
