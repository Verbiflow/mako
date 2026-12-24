/**
 * Where a harness CLI's model traffic goes, read the way the harness reads it: its environment, its own settings files in
 * the home it runs in, and the overrides on its command line. A launch is on a stand-in when that endpoint is on this
 * computer (`scripts/scripted-model.ts` and its kin listen on 127.0.0.1); anything else is a real hosted model, its
 * default when nothing points it elsewhere. `scripts/scripted-harness-env.ts`'s `pointAt` writes what this reads, and
 * `scripts/test-real-model-guard.ts` checks the two agree for every harness, so a new harness or a new way of pointing
 * one is added to both.
 */
import { existsSync, readFileSync } from "node:fs"
import { userInfo } from "node:os"
import { basename, join } from "node:path"
import { parse as parseJsonc } from "jsonc-parser"
import { parse as parseToml } from "smol-toml"
import { z } from "zod"

/** Executable names each harness runs as, by harness. */
const EXECUTABLES = new Map([
  ["claude", "claude"], ["codex", "codex"], ["grok", "grok"], ["opencode", "opencode"], ["opencode2", "opencode"],
  ["devin", "devin"], ["agy", "antigravity"], ["antigravity", "antigravity"], ["cursor-agent", "cursor"],
])

/** The harness an executable is, by its name (`claude`, `codex.exe`), or undefined. */
export function harnessOf(file) {
  return EXECUTABLES.get(basename(file).replace(/\.(exe|cmd|bat)$/i, ""))
}

/** Whether `url` is on this computer. */
export function onThisComputer(url) {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "")
    return host === "localhost" || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host)
  } catch {
    return false
  }
}

const readText = (path) => (path && existsSync(path) ? readFileSync(path, "utf8") : undefined)
const readToml = (path) => {
  const text = readText(path)
  return text === undefined ? {} : parseToml(text)
}
const readJsonc = (path) => {
  const text = readText(path)
  return text === undefined ? {} : parseJsonc(text) ?? {}
}
// What a settings file holds is whatever the person wrote: a table where a table belongs, or nothing; a non-empty
// string where a URL or a name belongs, or nothing.
const TABLE = z.record(z.string(), z.unknown())
const TEXT = z.string().min(1)
const record = (value) => TABLE.safeParse(value).data ?? {}
const text = (value) => TEXT.safeParse(value).data

/** The value after `name` (`--model x`, `--model=x`, or one of several names). */
function flag(args, ...names) {
  for (let index = 0; index < args.length; index++) {
    for (const name of names) {
      if (args[index] === name) return args[index + 1]
      if (args[index].startsWith(`${name}=`)) return args[index].slice(name.length + 1)
    }
  }
  return undefined
}

/** Codex's `-c key=value` overrides as one nested table, each value read as TOML when it parses as TOML. */
function codexOverrides(args) {
  const table = {}
  for (let index = 0; index < args.length; index++) {
    const pair = args[index] === "-c" || args[index] === "--config" ? args[index + 1] : args[index].startsWith("--config=") ? args[index].slice(9) : undefined
    const split = pair?.indexOf("=") ?? -1
    if (!pair || split < 1) continue
    const path = pair.slice(0, split).trim().split(".")
    let value = pair.slice(split + 1).trim()
    try { value = parseToml(`v = ${value}`).v } catch { /* a bare word, as Codex takes one */ }
    let at = table
    for (const key of path.slice(0, -1)) at = at[key] = record(at[key])
    at[path.at(-1)] = value
  }
  return table
}

/** Where Claude Code's managed settings are, by platform (`packages/host/src/harnesses/claude/authoring.ts` has the same). */
const CLAUDE_MANAGED = new Map([["darwin", "/Library/Application Support/ClaudeCode/managed-settings.json"], ["linux", "/etc/claude-code/managed-settings.json"], ["win32", "C:\\ProgramData\\ClaudeCode\\managed-settings.json"]])

/**
 * Claude Code: the Anthropic API unless `ANTHROPIC_BASE_URL` says otherwise, or a cloud's when one is turned on. Each
 * settings layer's `env` goes over the process's, as Claude applies them: managed, `--settings`, the project's local
 * and shared settings, then the user's.
 */
function claude({ args, env, home, cwd }) {
  const passed = flag(args, "--settings")
  const layers = [
    readJsonc(CLAUDE_MANAGED.get(process.platform)),
    passed && (passed.trim().startsWith("{") ? parseJsonc(passed) : readJsonc(passed)),
    cwd && readJsonc(join(cwd, ".claude", "settings.local.json")),
    cwd && readJsonc(join(cwd, ".claude", "settings.json")),
    readJsonc(join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json")),
  ].map((layer) => record(record(layer).env))
  const value = (name) => layers.map((layer) => text(layer[name])).find(Boolean) ?? text(env[name])
  const cloud = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"].find((name) => { const on = value(name); return on !== undefined && on !== "0" && on !== "false" })
  if (cloud) return { endpoint: `the cloud ${cloud} turns on` }
  return { endpoint: value("ANTHROPIC_BASE_URL") ?? "https://api.anthropic.com" }
}

/** Codex: its model provider's base URL, from `-c` overrides, a `--profile`, then `config.toml`; OpenAI's API by default. */
function codex({ args, env, home }) {
  const codexHome = env.CODEX_HOME || join(home, ".codex")
  const config = readToml(join(codexHome, "config.toml"))
  const overrides = codexOverrides(args)
  const profileName = flag(args, "--profile", "-p") ?? text(overrides.profile) ?? text(config.profile)
  const profile = record(record(config.profiles)[profileName ?? ""])
  const setting = (key) => overrides[key] ?? profile[key] ?? config[key]
  const provider = text(setting("model_provider")) ?? "openai"
  if (provider === "openai") {
    const auth = (() => { try { return record(JSON.parse(readText(join(codexHome, "auth.json")) ?? "{}")) } catch { return {} } })()
    // Signed in with ChatGPT, Codex talks to ChatGPT's backend; with a key, to the API.
    if (auth.tokens) return { endpoint: text(setting("chatgpt_base_url")) ?? "https://chatgpt.com/backend-api" }
    // Not OPENAI_BASE_URL: Codex's built-in provider takes its base URL from its config alone, so a launch pointed only
    // through its environment may still reach OpenAI.
    return { endpoint: text(setting("openai_base_url")) ?? "https://api.openai.com/v1" }
  }
  if (provider === "ollama") return { endpoint: "http://localhost:11434/v1" }
  if (provider === "lmstudio") return { endpoint: "http://localhost:1234/v1" }
  const declared = record(record(overrides.model_providers)[provider])
  return { endpoint: text(declared.base_url) ?? text(record(record(config.model_providers)[provider]).base_url) ?? `Codex's ${provider} provider` }
}

/** Grok: xAI's API unless its base URLs, or the default model in `config.toml`, point elsewhere. */
function grok({ args, env, home }) {
  const urls = ["GROK_XAI_API_BASE_URL", "GROK_CLI_CHAT_PROXY_BASE_URL"].map((name) => text(env[name])).filter(Boolean)
  const elsewhere = urls.find((url) => !onThisComputer(url))
  if (elsewhere) return { endpoint: elsewhere }
  if (urls.length) return { endpoint: urls[0] }
  const config = readToml(join(env.GROK_HOME || join(home, ".grok"), "config.toml"))
  const model = flag(args, "--model", "-m") ?? text(record(config.models).default)
  return { endpoint: text(record(record(config.model)[model ?? ""]).base_url) ?? "https://api.x.ai" }
}

/**
 * OpenCode: every provider it may use. Unless `enabled_providers` lists them, that includes OpenCode Zen's hosted free
 * models, which need no sign-in, so each enabled provider must name a base URL on this computer.
 */
function opencode({ args, env, home, cwd }) {
  const sources = [
    readJsonc(join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode", "opencode.json")),
    readJsonc(join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode", "opencode.jsonc")),
    readJsonc(env.OPENCODE_CONFIG),
    env.OPENCODE_CONFIG_DIR ? readJsonc(join(env.OPENCODE_CONFIG_DIR, "opencode.json")) : {},
    env.OPENCODE_CONFIG_DIR ? readJsonc(join(env.OPENCODE_CONFIG_DIR, "opencode.jsonc")) : {},
    cwd ? readJsonc(join(cwd, "opencode.json")) : {},
    cwd ? readJsonc(join(cwd, "opencode.jsonc")) : {},
    env.OPENCODE_CONFIG_CONTENT ? parseJsonc(env.OPENCODE_CONFIG_CONTENT) ?? {} : {},
  ].map(record)
  const enabled = sources.map((source) => source.enabled_providers).findLast(Array.isArray)
  if (!enabled?.length) return { endpoint: "OpenCode Zen's hosted free models" }
  const providers = Object.assign({}, ...sources.map((source) => record(source.provider)))
  // A model or small model named on a provider that isn't enabled means the config isn't the stand-in it looks like.
  const named = [flag(args, "--model", "-m"), ...sources.flatMap((source) => [source.model, source.small_model])].map(text).filter(Boolean)
  const elsewhere = named.find((model) => !enabled.includes(model.split("/")[0]))
  if (elsewhere) return { endpoint: `OpenCode's ${elsewhere.split("/")[0]} provider, for ${elsewhere}` }
  for (const name of enabled) {
    const url = text(record(record(providers[name]).options).baseURL)
    if (!url || !onThisComputer(url)) return { endpoint: url ?? `OpenCode's ${name} provider` }
  }
  return { endpoint: text(record(record(providers[enabled[0]]).options).baseURL) }
}

/** Devin: its server, from its environment or its sign-in's `credentials.toml`; Windsurf's by default. */
function devin({ env, home }) {
  const credentials = readText(join(env.XDG_DATA_HOME || join(home, ".local", "share"), "devin", "credentials.toml"))
  const stored = credentials && /^\s*api_server_url\s*=\s*"([^"]+)"/m.exec(credentials)?.[1]
  return { endpoint: text(env.WINDSURF_API_SERVER_URL) ?? text(env.DEVIN_API_URL) ?? stored ?? "https://server.codeium.com" }
}

/** Antigravity: Gemini's API, Vertex or a gateway, unless each it would use points at this computer. */
function antigravity({ env }) {
  const gateways = Object.entries(env).filter(([name, value]) => /^AGY_LLM_GATEWAY_.*URL$/i.test(name) && value).map(([, value]) => value)
  const vertex = env.GOOGLE_GENAI_USE_VERTEXAI && env.GOOGLE_GENAI_USE_VERTEXAI !== "false" && env.GOOGLE_GENAI_USE_VERTEXAI !== "0"
  const urls = [vertex ? text(env.GOOGLE_VERTEX_BASE_URL) ?? "Vertex AI" : text(env.GOOGLE_GEMINI_BASE_URL) ?? "https://generativelanguage.googleapis.com", ...gateways]
  return { endpoint: urls.find((url) => !onThisComputer(url)) ?? urls[0] }
}

/** Cursor's agent: Cursor's service unless `CURSOR_BACKEND_URL` points elsewhere. */
function cursor({ env }) {
  return { endpoint: text(env.CURSOR_BACKEND_URL) ?? "https://api2.cursor.sh" }
}

const READERS = { claude, codex, grok, opencode, devin, antigravity, cursor }

/** The harnesses this reads, each as `pointAt` knows it. */
export const HARNESSES = Object.keys(READERS)

/**
 * Where `harness`, started with `args` in `env` from `cwd`, sends its model's requests, and whether that is a stand-in
 * on this computer. A launch with no HOME runs in the person's own home.
 */
export function modelEndpoint(harness, { args = [], env = {}, cwd } = {}) {
  const read = READERS[harness]
  if (!read) throw new Error(`No reader for ${harness}'s model endpoint`)
  const { endpoint } = read({ args, env, home: env.HOME || userInfo().homedir, cwd })
  return { endpoint, standIn: onThisComputer(endpoint) }
}
