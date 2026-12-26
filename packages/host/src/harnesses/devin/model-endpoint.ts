import { join } from "node:path"
import { settingsText, text, placed, type ModelEndpoint, type ModelPlace, type SealedLaunch } from "../sealed-launch.js"

/** Devin's model: its server, from its environment or its sign-in's `credentials.toml`; Windsurf's by default. */
export const devinModelEndpoint: ModelEndpoint = {
  via: "`WINDSURF_API_SERVER_URL` or `DEVIN_API_URL`, else `api_server_url` in its sign-in's `credentials.toml`.",
  read(launch: SealedLaunch): ModelPlace {
    const credentials = settingsText(join(launch.env.XDG_DATA_HOME || join(launch.home, ".local", "share"), "devin", "credentials.toml"))
    const stored = credentials && /^\s*api_server_url\s*=\s*"([^"]+)"/m.exec(credentials)?.[1]
    return placed(text(launch.env.WINDSURF_API_SERVER_URL) ?? text(launch.env.DEVIN_API_URL) ?? (stored || undefined) ?? "https://server.codeium.com")
  },
}
