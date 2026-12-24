import "./lib/harness-launch-guard.mjs"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { Sandbox } from "./harness-sandbox.ts"
import type { ScriptedReply } from "./scripted-model.ts"

/**
 * Pointing a harness that Mako's own host launches at a local stand-in for
 * its model (`scripted-model.ts`, `scripted-windsurf.ts`), through what the
 * person's own setup would hold: the harness's settings files in the
 * sandbox's home, or the environment the host passes on. `key` is the API
 * key each harness sends, which names the test in the stand-in's log.
 */

/** The GETs a stand-in answers besides the conversation: Grok's key check and model catalog, as harness-decode-pairs.ts answers them. */
export const SCRIPTED_GETS: ReadonlyMap<string, string> = new Map([
  ["/v1/api-key", JSON.stringify({ redacted_api_key: "xai-...questions", user_id: "questions", name: "questions", acls: ["api-key:model:*", "api-key:endpoint:*"], api_key_blocked: false, api_key_disabled: false, team_blocked: false })],
  ["/v1/models", JSON.stringify({ object: "list", data: [{ id: "grok-4.6", object: "model", name: "Grok", context_window: 256_000 }] })],
])

/** The small model OpenCode names titles and summaries with, on each provider a stand-in answers as. */
const OPENCODE_SMALL_MODELS = new Map([["anthropic", "claude-haiku-4-5"], ["openai", "gpt-5-mini"]])

export interface OpenCodeStandIn {
  $schema: string
  enabled_providers: string[]
  provider: Record<string, { options: { baseURL: string; apiKey: string } }>
  small_model?: string
}

/**
 * An OpenCode config that sends every model request to the stand-in at `baseURL`, `provider`'s wire. Every stand-in
 * config goes through here: OpenCode's own hosted models (Zen) answer whenever another provider is enabled, and the
 * small model it titles a session with can sit on any enabled provider, so the provider list and small model are set
 * every time. test:real-model-guard faults a config that names a baseURL without it.
 */
export function openCodeStandIn(baseURL: string, apiKey: string, provider = "anthropic"): OpenCodeStandIn {
  const small = OPENCODE_SMALL_MODELS.get(provider)
  return {
    $schema: "https://opencode.ai/config.json",
    enabled_providers: [provider],
    provider: { [provider]: { options: { baseURL, apiKey } } },
    ...small && { small_model: `${provider}/${small}` },
  }
}

/** What points a harness's model somewhere: variables for its environment, and arguments that go before its own. */
export interface Pointed {
  env: Record<string, string>
  args: string[]
}

/** A model endpoint nothing answers: port 9 on this computer, which refuses the connection. */
export const NOWHERE = "http://127.0.0.1:9"

/**
 * For a run that sends no prompt (listing servers, reading hooks, starting and stopping): the environment and leading
 * arguments that point `harness` at `NOWHERE`, so a prompt it sent anyway would go nowhere, and the launch guard lets
 * it start. Codex takes its endpoint only from its config, so it gets an override on its command line.
 */
export function pointNowhere(harness: string): Pointed {
  switch (harness) {
    case "claude": return { env: { ANTHROPIC_BASE_URL: NOWHERE }, args: [] }
    case "codex": return { env: {}, args: ["-c", `openai_base_url="${NOWHERE}/v1"`] }
    case "grok": return { env: { GROK_XAI_API_BASE_URL: `${NOWHERE}/v1`, GROK_CLI_CHAT_PROXY_BASE_URL: `${NOWHERE}/v1` }, args: [] }
    case "opencode": return { env: { OPENCODE_CONFIG_CONTENT: JSON.stringify(openCodeStandIn(`${NOWHERE}/v1`, "nowhere")) }, args: [] }
    case "devin": return { env: { WINDSURF_API_SERVER_URL: NOWHERE, DEVIN_API_URL: NOWHERE }, args: [] }
    case "antigravity": return { env: { GOOGLE_GEMINI_BASE_URL: NOWHERE }, args: [] }
    case "cursor": return { env: { CURSOR_BACKEND_URL: NOWHERE }, args: [] }
    default: throw new Error(`There is no endpoint setting for ${harness}'s model`)
  }
}

/** Points the harness Mako launches at the stand-in model, through what the person's own setup would hold. */
export async function pointAt(harness: string, sandbox: Sandbox, url: string, env: NodeJS.ProcessEnv, key: string): Promise<void> {
  switch (harness) {
    case "claude":
      // Mako launches the CLI's own login without a key or endpoint from its environment (`nativeEnv`); the CLI's settings are the person's.
      await mkdir(join(sandbox.home, ".claude"), { recursive: true })
      await writeFile(join(sandbox.home, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: key, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } }))
      // As Claude Code leaves it after its first run; Mako reads who is signed in from it.
      await writeFile(join(sandbox.home, ".claude.json"), "{}")
      return
    case "codex":
      await mkdir(join(sandbox.home, ".codex"), { recursive: true })
      await writeFile(join(sandbox.home, ".codex", "config.toml"), `openai_base_url = "${url}/v1"\nchatgpt_base_url = "${url}/backend-api"\n\n[features]\nplugins = false\n`)
      await writeFile(join(sandbox.home, ".codex", "auth.json"), JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: key }))
      if (process.env.CODEX_EXECUTABLE) env.CODEX_EXECUTABLE = process.env.CODEX_EXECUTABLE
      return
    case "grok":
      Object.assign(env, { GROK_HOME: join(sandbox.home, ".grok"), XAI_API_KEY: key, GROK_XAI_API_BASE_URL: `${url}/v1`, GROK_CLI_CHAT_PROXY_BASE_URL: `${url}/v1`, GROK_MODELS_BASE_URL: `${url}/v1` })
      return
    case "opencode":
      if (process.env.OPENCODE_BIN_PATH) env.OPENCODE_BIN_PATH = process.env.OPENCODE_BIN_PATH
      Object.assign(env, {
        // Anthropic's models only, through the stand-in: OpenCode's own free hosted models would answer otherwise.
        OPENCODE_CONFIG_CONTENT: JSON.stringify(openCodeStandIn(`${url}/v1`, key)),
        OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_AUTOUPDATE: "1",
      })
      return
    case "devin":
      await mkdir(join(sandbox.home, ".config", "devin"), { recursive: true })
      await writeFile(join(sandbox.home, ".config", "devin", "config.json"), JSON.stringify({ auto_update: false }))
      // Its own sign-in's file: a host runs the default account on that alone, whatever key its environment holds (`accountEnv`).
      await mkdir(join(sandbox.home, ".local", "share", "devin"), { recursive: true, mode: 0o700 })
      await writeFile(join(sandbox.home, ".local", "share", "devin", "credentials.toml"), `windsurf_api_key = "${key}"\napi_server_url = "${url}"\n`, { mode: 0o600 })
      if (process.env.DEVIN_CLI_PATH) env.DEVIN_CLI_PATH = process.env.DEVIN_CLI_PATH
      Object.assign(env, { WINDSURF_API_KEY: key, WINDSURF_API_SERVER_URL: url, DEVIN_API_URL: url, WINDSURF_WEBSITE_URL: url, DEVIN_WEBAPP_URL: url })
      return
    case "antigravity":
      // Gemini's wire, which agy takes from a key's endpoint; its store in files, its updater off.
      // Mako's own copy, where the run names its folder of copies, as a host finds it.
      if (process.env.MAKO_HARNESS_BUILDS) env.MAKO_HARNESS_BUILDS = process.env.MAKO_HARNESS_BUILDS
      Object.assign(env, { GEMINI_API_KEY: key, GOOGLE_GEMINI_BASE_URL: url, AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true" })
      return
    default:
      throw new Error(`There is no stand-in for ${harness}'s model`)
  }
}

/** The shell call, in the harness's own tool. */
export function shellCall(harness: string, command: string): NonNullable<ScriptedReply["call"]> {
  const id = "call_shell"
  switch (harness) {
    case "claude": return { id, name: "Bash", arguments: { command, description: "Run it" } }
    case "grok": return { id, name: "run_terminal_command", arguments: { command, description: "Run it" } }
    case "opencode": return { id, name: "shell", arguments: { command } }
    case "devin": return { id, name: "exec", arguments: { command } }
    case "antigravity": return { id, name: "run_command", arguments: { CommandLine: command, WaitMsBeforeAsync: 5000, toolSummary: "Run it" } }
    // Codex's gpt-6 models call its tools from an `exec` cell.
    case "codex": return { id, name: "exec", input: `text(JSON.stringify(await tools.exec_command(${JSON.stringify({ cmd: command })})))` }
    default: throw new Error(`no shell for ${harness}`)
  }
}
