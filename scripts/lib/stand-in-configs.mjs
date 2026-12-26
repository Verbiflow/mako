/**
 * What points a harness's model at a stand-in on this computer, for any script, TypeScript or not
 * (`scripts/scripted-harness-env.ts` adds `pointAt`, which writes a harness's settings files too).
 */

import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/** The small model OpenCode names titles and summaries with, on each provider a stand-in answers as. */
const OPENCODE_SMALL_MODELS = new Map([["anthropic", "claude-haiku-4-5"], ["openai", "gpt-5-mini"]])

/**
 * An OpenCode config that sends every model request to the stand-in at `baseURL`, `provider`'s wire. Every stand-in
 * config goes through here: OpenCode's own hosted models (Zen) answer whenever another provider is enabled, and the
 * small model it titles a session with can sit on any enabled provider, so the provider list and small model are set
 * every time. The guard and a sealed host refuse a config that enables a provider with no base URL on this computer, and
 * `npm run check:real-model-reach` warns about a config written by hand.
 */
export function openCodeStandIn(baseURL, apiKey, provider = "anthropic") {
  const small = OPENCODE_SMALL_MODELS.get(provider)
  return {
    $schema: "https://opencode.ai/config.json",
    enabled_providers: [provider],
    provider: { [provider]: { options: { baseURL, apiKey } } },
    ...small && { small_model: `${provider}/${small}` },
  }
}

/** A model endpoint nothing answers: port 9 on this computer, which refuses the connection. */
export const NOWHERE = "http://127.0.0.1:9"

/**
 * For a run that sends no prompt (listing servers, reading hooks, starting and stopping): the environment and leading
 * arguments that point `harness` at `NOWHERE`, so a prompt it sent anyway would go nowhere, and the launch guard lets
 * it start. Codex takes its endpoint only from its config, so it gets an override on its command line; a host builds
 * Codex's command line itself, so a sealed host's Codex is pointed through its `config.toml` (`pointHomeNowhere`).
 */
export function pointNowhere(harness) {
  switch (harness) {
    case "claude": return { env: { ANTHROPIC_BASE_URL: NOWHERE }, args: [] }
    case "codex": return { env: {}, args: ["-c", `openai_base_url="${NOWHERE}/v1"`] }
    case "grok": return { env: { GROK_XAI_API_BASE_URL: `${NOWHERE}/v1`, GROK_CLI_CHAT_PROXY_BASE_URL: `${NOWHERE}/v1` }, args: [] }
    case "opencode": return { env: { OPENCODE_CONFIG_CONTENT: JSON.stringify(openCodeStandIn(`${NOWHERE}/v1`, "nowhere")) }, args: [] }
    case "devin": return { env: { WINDSURF_API_SERVER_URL: NOWHERE, DEVIN_API_URL: NOWHERE }, args: [] }
    // On a key: a Google sign-in talks to Code Assist whatever its base URL says.
    case "antigravity": return { env: { GOOGLE_GEMINI_BASE_URL: NOWHERE, GEMINI_API_KEY: "nowhere" }, args: [] }
    case "cursor": return { env: { CURSOR_BACKEND_URL: NOWHERE }, args: [] }
    default: throw new Error(`There is no endpoint setting for ${harness}'s model`)
  }
}

/**
 * Every harness a sealed host starts in `home` pointed nowhere, for a test whose stand-ins send nothing anyway: the
 * variables to start the host with, and the settings that only a harness's own files can say (a host builds Codex's
 * command line itself, and passes Claude no endpoint from its environment).
 */
export function pointHomeNowhere(home) {
  mkdirSync(join(home, ".codex"), { recursive: true })
  writeFileSync(join(home, ".codex", "config.toml"), `openai_base_url = "${NOWHERE}/v1"\n`)
  mkdirSync(join(home, ".claude"), { recursive: true })
  writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ env: pointNowhere("claude").env }))
  return Object.assign({}, ...["claude", "grok", "opencode", "devin", "antigravity", "cursor"].map((harness) => pointNowhere(harness).env))
}
