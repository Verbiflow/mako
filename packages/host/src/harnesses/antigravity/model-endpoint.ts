import { existsSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { z } from "zod"
import { onThisComputer } from "../../base/sealed-host.js"
import { flag, jsoncSettings, placed, text, type ModelEndpoint, type ModelPlace, type SealedLaunch } from "../sealed-launch.js"
import { SIGN_IN_FILE } from "./sign-in-file.js"

/** What of an app data dir's `settings.json` says how agy signs in: a Google, Gemini Enterprise or Agent Platform sign-in. */
const AgySettings = z.lazy(() => z.object({ auth: z.object({ type: z.string().optional().catch(undefined) }).optional().catch(undefined) }).catch({}))

const on = (value: string | undefined) => value !== undefined && value !== "" && value !== "0" && value !== "false"

/**
 * Antigravity's model: Gemini's API, Vertex or a gateway, unless each it would use points at this computer. Only a
 * launch on a key goes to `GOOGLE_GEMINI_BASE_URL`: without `GEMINI_API_KEY` or `GOOGLE_API_KEY` agy runs on the
 * Google sign-in, which talks to Google's Code Assist service (cloudcode-pa.googleapis.com) whatever that says, as does
 * a launch whose app data dir keeps a sign-in (its token, or a sign-in method in its `settings.json`). agy's own release
 * notes, in its binary (1.5.x): "Added support for `GEMINI_API_KEY`, so the CLI can run against the Gemini API directly
 * without signing in … point `GOOGLE_GEMINI_BASE_URL` at a custom endpoint".
 */
export const antigravityModelEndpoint: ModelEndpoint = {
  via: "`GOOGLE_GEMINI_BASE_URL` on a Gemini API key, or Vertex's when `GOOGLE_GENAI_USE_VERTEXAI` is on, and any `AGY_LLM_GATEWAY_*URL`; Google's Code Assist on a Google sign-in (no key, or a sign-in kept in its app data dir).",
  read(launch: SealedLaunch): ModelPlace {
    const gateways = Object.entries(launch.env).filter(([name, value]) => /^AGY_LLM_GATEWAY_.*URL$/i.test(name) && value).map(([, value]) => text(value)).filter((url) => url !== undefined)
    const model = on(launch.env.GOOGLE_GENAI_USE_VERTEXAI) ? text(launch.env.GOOGLE_VERTEX_BASE_URL) ?? "Vertex AI" : text(launch.env.GOOGLE_GEMINI_BASE_URL) ?? "https://generativelanguage.googleapis.com"
    const outside = [model, ...gateways].find((url) => !onThisComputer(url))
    if (outside) return placed(outside)
    const signIn = "Google's Code Assist (cloudcode-pa.googleapis.com), for a Google sign-in"
    if (!text(launch.env.GEMINI_API_KEY) && !text(launch.env.GOOGLE_API_KEY)) return placed(signIn)
    const gemini = launch.env.GEMINI_HOME || join(launch.home, ".gemini")
    const named = [flag(launch.args, "--app-data-dir"), text(launch.env.MAKO_AGY_DATA_DIRECTORY), "mako-antigravity-key", "antigravity-cli"].filter((folder) => folder !== undefined)
    const folders = named.map((folder) => (isAbsolute(folder) ? folder : join(gemini, folder)))
    const keeps = folders.some((folder) => existsSync(join(folder, SIGN_IN_FILE)) || jsoncSettings(join(folder, "settings.json"), AgySettings).auth?.type)
    return placed(keeps ? signIn : model)
  },
}
