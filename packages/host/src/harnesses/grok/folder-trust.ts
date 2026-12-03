import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { parse as parseToml, stringify as stringifyToml } from "smol-toml"
import { z } from "zod"
import { grokHome } from "@mako/sessions"
import { GROK_VOCABULARY } from "@mako/sessions/harnesses"
import type { JsonObject } from "../../contracts/json.js"
import type { AcpAsk, AcpFolderTrust, AcpVendorRequest } from "../acp-source.js"
import { localWords } from "@mako/protocol/computer-words"
import { publishFile } from "../../base/published-files.js"

/**
 * Grok's folder trust, from grok 1.0.46's source (`folder_trust_prompt.rs`).
 * A project's own config can run commands or steer the model, so Grok
 * ignores it in a folder the person hasn't trusted: MCP servers, hooks,
 * plugins, agents, language servers, permission rules, `.envrc`, workflows,
 * instructions and skills. Grok's terminal app asks at launch; a client
 * that sets `x.ai/folderTrust.interactive` in its `initialize` capabilities
 * is sent `_x.ai/folder_trust/request` once the session opens instead.
 * Grok goes on without the project's config meanwhile, and waits up to 30
 * minutes for `{ outcome: "trust" }`, which it saves to
 * `~/.grok/trusted_folders.toml` before reloading the session's MCP servers,
 * plugins and hooks. Instructions and skills apply from the next session, so
 * Mako hands a session trusted this way the project's instructions in its
 * note (`ProviderLiveDriver.projectFilesUnread`).
 * Any other outcome leaves the folder untrusted, and Grok asks again in its
 * next process.
 *
 * So a first conversation in a new project ran without its AGENTS.md and
 * CLAUDE.md even when the person trusted it at once, and a Fin there ran
 * without them behind a card it never waited on. Mako asks first
 * (`GROK_FOLDER_TRUST`, `AcpFolderTrust`): before a new session opens, nothing
 * running, and writes the trust where Grok reads it as the session opens.
 * Grok keeps a session's instructions from when it was made: after a trust
 * granted mid-conversation, neither `session/resume` nor `session/load`, in
 * the same process or a new one, gave the next request the files; only a new
 * session did (grok 1.0.100, `npm run harness:grok-trust`, its `mid` case).
 *
 * Grok keys trust by real path: the folder, or its repository's root. A
 * worktree of a trusted repository is trusted too (checked with `grok
 * inspect` on 1.0.100), so Mako grants a repository's main checkout, which
 * covers every Fin's worktree of it. A Fin's folder of several repositories
 * is a new folder each time: Mako grants it without asking when the person
 * trusts the project folder its repositories come from.
 */
export const GROK_FOLDER_TRUST_METHOD = "_x.ai/folder_trust/request"

/** The card's title, which a proof finds the card by. */
export const GROK_TRUST_TITLE = "Trust this project in Grok?"

const TrustSchema = z.object({
  folders: z.record(z.string(), z.object({ trusted: z.boolean().catch(false) }).loose().catch({ trusted: false })).catch({}),
}).loose()

/** The folders Grok reads a project's settings from, `cwd` up to its repository's root, nearest first; `cwd` alone outside one. */
export function grokProjectDirs(cwd: string, home: string): string[] {
  const dirs: string[] = []
  for (let dir = cwd; dir !== home; dir = dirname(dir)) {
    dirs.push(dir)
    if (isRepositoryRoot(dir)) return dirs
    if (dirname(dir) === dir) break
  }
  return dirs.slice(0, 1).filter((dir) => dir !== home)
}

/** A `.git` folder with a `HEAD`, or a worktree's `.git` file: Grok asks git, and an empty `.git` is no repository. */
function isRepositoryRoot(dir: string): boolean {
  const git = join(dir, ".git")
  try {
    return statSync(git).isFile() || existsSync(join(git, "HEAD"))
  } catch {
    return false
  }
}

/** The main checkout a worktree's root belongs to, read from its `.git` file; undefined for anything else. */
function mainCheckout(root: string): string | undefined {
  try {
    const pointer = /^gitdir: (.+)$/m.exec(readFileSync(join(root, ".git"), "utf8"))?.[1]?.trim()
    if (!pointer) return undefined
    const gitdir = resolve(root, pointer)
    const common = resolve(gitdir, readFileSync(join(gitdir, "commondir"), "utf8").trim())
    return basename(common) === ".git" ? dirname(common) : undefined
  } catch {
    return undefined
  }
}

function realPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function trustedFolders(grokHome: string): Set<string> {
  try {
    const trust = TrustSchema.safeParse(parseToml(readFileSync(join(grokHome, "trusted_folders.toml"), "utf8"))).data
    return new Set(Object.entries(trust?.folders ?? {}).flatMap(([path, entry]) => (entry.trusted ? [path] : [])))
  } catch {
    return new Set()
  }
}

/** Whether Grok trusts the project these folders (`grokProjectDirs`) are: the first, its repository's root, or that root's main checkout. */
export function grokTrustsProjectDirs(project: readonly string[], grokHome: string): boolean {
  if (!project.length) return false
  const trusted = trustedFolders(grokHome)
  const root = project.at(-1)!
  const main = isRepositoryRoot(root) ? mainCheckout(root) : undefined
  const candidates = isRepositoryRoot(root) ? [project[0]!, root, ...main ? [main] : []] : [project[0]!]
  return candidates.some((dir) => trusted.has(realPath(dir)))
}

/**
 * The project folder a folder of several repositories is Mako's copy of: the one folder every repository in it is a
 * worktree of a checkout in. Undefined for any other folder.
 */
function projectOfCopy(folder: string): string | undefined {
  let entries: string[]
  try {
    entries = readdirSync(folder)
  } catch {
    return undefined
  }
  const parents = new Set<string>()
  for (const name of entries) {
    const member = join(folder, name)
    if (!isRepositoryRoot(member)) continue
    const main = mainCheckout(member)
    if (!main) return undefined
    parents.add(realPath(dirname(main)))
  }
  return parents.size === 1 ? [...parents][0] : undefined
}

function tildePath(path: string, home: string): string {
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

/** Grok's trust file as a grant rewrites it: every folder's entry and anything else it holds, kept as they are. */
const TrustFileSchema = z.looseObject({ folders: z.record(z.string(), z.looseObject({})).catch({}) })

/** What Grok keeps in its trust file, whole; nothing for a missing or unreadable one, which Grok writes anew too. */
function readTrustFile(file: string): z.infer<typeof TrustFileSchema> {
  try {
    return TrustFileSchema.catch({ folders: {} }).parse(parseToml(readFileSync(file, "utf8")))
  } catch {
    return { folders: {} }
  }
}

/** Mako's card before a Grok session opens in a folder it doesn't trust. */
function trustAsk(project: string, home: string): AcpAsk {
  return {
    request: {
      title: GROK_TRUST_TITLE,
      detail: [
        `Grok reads none of ${tildePath(project, home)}'s own instructions, skills, MCP servers or hooks until you trust it, and this conversation starts once you answer.`,
        localWords("A project's settings can run commands on this Mac, so trust only one you know."),
      ].join(" "),
      options: [
        { optionId: "trust", name: "Trust project", kind: "allow_always" },
        { optionId: "reject", name: "Start without them", kind: "reject_once" },
      ],
    },
    answers: [
      { optionId: "trust", result: { outcome: "trust" } },
      { optionId: "reject", result: { outcome: "reject" } },
    ],
    dismissed: { outcome: "reject" },
  }
}

/**
 * What Grok skips in a folder it doesn't trust, by the name it has in each of the project's folders: its instruction
 * files and rule folders, and where its MCP servers, hooks, plugins, agents, skills, Claude Code's and Cursor's settings
 * and `.envrc` live. Grok asks only about a folder that has some, so Mako asks only then too.
 */
const GATED = [
  ...GROK_VOCABULARY.concepts.instructions.files,
  ...GROK_VOCABULARY.concepts.instructions.rules.map((path) => path.split("/")[0]!),
  ".grok", ".agents", ".claude", ".cursor", ".mcp.json", ".envrc",
]

/** Grok's folder trust, asked and granted by Mako (`AcpFolderTrust`). */
export const GROK_FOLDER_TRUST: AcpFolderTrust = {
  standing(cwd, env) {
    const home = env.HOME || homedir()
    const folder = grokHome(env, home)
    const project = grokProjectDirs(cwd, home)
    if (grokTrustsProjectDirs(project, folder)) return { kind: "trusted" }
    // Nothing here Grok would skip: no card, as Grok's own scan asks nothing.
    if (!project.some((dir) => GATED.some((name) => existsSync(join(dir, name))))) return { kind: "trusted" }
    const workspace = realPath(project.at(-1) ?? cwd)
    if (!isRepositoryRoot(workspace)) {
      const original = projectOfCopy(workspace)
      if (original && trustedFolders(folder).has(original)) return { kind: "inherited", folders: [workspace] }
      return { kind: "untrusted", folders: original ? [original, workspace] : [workspace], ask: trustAsk(original ?? workspace, home) }
    }
    const main = mainCheckout(workspace)
    return { kind: "untrusted", folders: [realPath(main ?? workspace)], ask: trustAsk(main ?? workspace, home) }
  },
  granted: (answer) => answer["outcome"] === "trust",
  async grant(folders, env) {
    const file = join(grokHome(env, env.HOME || homedir()), "trusted_folders.toml")
    const kept = readTrustFile(file)
    const granted = Object.fromEntries(folders.map((path) => [realPath(path), { ...kept.folders[realPath(path)], trusted: true }]))
    await publishFile(file, stringifyToml({ ...kept, folders: { ...kept.folders, ...granted } }), { mode: 0o600, dirMode: 0o700 })
  },
}

/** The `initialize` capability that makes Grok ask instead of ignoring the project's config. */
export const GROK_FOLDER_TRUST_CAPABILITY = { "x.ai/folderTrust": { interactive: true } }

const FolderTrustRequestSchema = z.object({
  sessionId: z.string().min(1),
  cwd: z.string(),
  /** The folder the grant covers: the repository's root, or the working folder outside one. */
  workspace: z.string().min(1),
  configKinds: z.array(z.string()).catch([]),
})

/** Grok's `configKinds`, in the order its scan finds them, as the person would name them. */
const KIND_NAMES = new Map([
  ["mcp", "MCP servers"],
  ["plugins", "plugins"],
  ["permission", "permission rules"],
  ["lsp", "language servers"],
  ["envrc", ".envrc"],
  ["claude", "Claude Code settings"],
  ["hooks", "hooks"],
  ["agents", "agents"],
  ["roles", "roles"],
  ["personas", "personas"],
  ["workflows", "workflows"],
  ["instructions", "instructions"],
  ["skills", "skills"],
])

/** What Grok applies only from its next session, which Mako doesn't hand over: the instructions it does. */
const NEXT_SESSION = new Set(["skills", "lsp"])

export function folderTrustRequest(params: JsonObject, home = homedir()): AcpVendorRequest | undefined {
  const parsed = FolderTrustRequestSchema.safeParse(params)
  if (!parsed.success) return undefined
  const { sessionId, configKinds } = parsed.data
  const workspace = parsed.data.workspace.startsWith(`${home}/`) ? `~${parsed.data.workspace.slice(home.length)}` : parsed.data.workspace
  const named = [...new Set(configKinds.map((kind) => KIND_NAMES.get(kind) ?? kind))]
  const skipped = named.length ? list(named) : "settings"
  const later = configKinds.some((kind) => NEXT_SESSION.has(kind))
  return {
    sessionId,
    updates: [],
    trust: { folders: [parsed.data.workspace] },
    ask: {
      request: {
        title: GROK_TRUST_TITLE,
        detail: [
          `Grok ignores the ${skipped} in ${workspace} until you trust it.`,
          localWords("A project's settings can run commands on this Mac, so trust only one you know."),
          later ? "Skills and language servers apply from the next conversation." : "",
        ].filter(Boolean).join(" "),
        options: [
          { optionId: "trust", name: "Trust project", kind: "allow_always" },
          { optionId: "reject", name: "Not now", kind: "reject_once" },
        ],
      },
      answers: [
        { optionId: "trust", result: { outcome: "trust" } },
        { optionId: "reject", result: { outcome: "reject" } },
      ],
      dismissed: { outcome: "reject" },
    },
  }
}

function list(items: readonly string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`
}
