import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { MakoBotSchema, type MakoBot } from "../contracts/github-authorship.js"

/**
 * Agents' commits and pull requests in Mako Threads credit Mako, not the harness that ran the agent. Each harness adds
 * its own credit, which GitHub shows as a co-author beside the person: Claude Code `Co-Authored-By: Claude …
 * <noreply@anthropic.com>` and `🤖 Generated with [Claude Code](…)`; Codex `Co-authored-by: Codex <noreply@openai.com>`
 * and `Generated with [Codex](…).`, as its ChatGPT account's setting says; Cursor `Co-authored-by: Cursor
 * <cursoragent@cursor.com>`, from its server's instructions. The person stays the author.
 *
 * - Claude Code is told to add none (`attribution` in the settings Mako hands it, `claude/sdk-options.ts`). Codex and
 *   Cursor have no setting a session can pass, so what they write is taken out here.
 * - Commits: Mako's own `commit-msg` hook. Each agent process is started with Git told to look for hooks in Mako's
 *   folder (`core.hooksPath` through `GIT_CONFIG_*`, `applyThreadEnvironment`), which a login shell resetting `PATH`
 *   keeps; the person's own terminal and Mako's own Git calls are untouched. Each hook there runs the repository's own
 *   hook of its name first, from wherever the repository keeps them (its `core.hooksPath`, husky's `.husky/_` among
 *   them, or `.git/hooks`), and stops where it fails. Then `commit-msg` takes harness credits out of the message and
 *   ends it with Mako's one trailer, `Co-authored-by: mako-by-verbiflow[bot] <…>`: Mako's GitHub App's bot at
 *   GitHub's no-reply address for it, so GitHub shows Mako's App with its name and avatar. The account's gateway says
 *   which bot that is (`GitHubAuthorship.bot`, from the App it's configured with); until it has, and on a cloud machine
 *   or a Mac signed out, it's the one below. A commit the bot authors itself (a cloud Thread whose person chose that)
 *   gets none: Mako is its author already.
 * - Pull requests: `pull_request_open` writes the body so (`creditedBody`), and one an agent opens or edits with its
 *   own `gh` is put right as its turn ends (`pull-request-credit.ts`).
 *
 * The setting ("Credit Mako in commits and pull requests") decides only Mako's own line: off, a commit or pull request
 * carries neither Mako's credit nor a harness's.
 */

/**
 * Mako's GitHub App's bot, as the production and staging gateways name it (`GITHUB_APP_BOT_ID` 347704794, the App
 * `mako-by-verbiflow`): what agents' commits credit until the account's gateway says otherwise.
 */
export const MAKO_BOT: MakoBot = { name: "mako-by-verbiflow[bot]", email: "347704794+mako-by-verbiflow[bot]@users.noreply.github.com" }

/** The trailer a commit an agent makes in a Mako Thread ends with. */
export function coAuthorTrailer(bot: MakoBot): string {
  return `Co-authored-by: ${bot.name} <${bot.email}>`
}

/** It, with the bot the gateways name. */
export const MAKO_TRAILER = coAuthorTrailer(MAKO_BOT)

/** The line a pull request an agent opens in a Mako Thread ends with. */
export const PULL_REQUEST_LINE = "Made with [Mako](https://runmako.co)"

/**
 * Addresses harnesses (and the models they run, which copy them) put in a `Co-authored-by` trailer, as POSIX extended
 * regular expressions over the lowercased address: one set of rules for the hook (awk) and the host (JavaScript), so
 * they use only bracket expressions, `|`, `?`, `*`, `+` and escapes. A person's own address never matches.
 */
const AGENT_ADDRESSES = [
  "noreply@anthropic\\.com", // Claude Code
  "claude@anthropic\\.com",
  "noreply@openai\\.com", // Codex
  "codex@openai\\.com",
  "cursoragent@cursor\\.com", // Cursor
  "[^<>@ ]+@agents\\.mako\\.invalid", // Mako's own per-harness ones, before it credited itself
  // Agents' GitHub Apps and accounts, at GitHub's no-reply address for them.
  "[0-9]+\\+(claude|cursor|devin-ai-integration|copilot-swe-agent|chatgpt-codex-connector|google-labs-jules|gemini-code-assist|gemini-cli)\\[bot\\]@users\\.noreply\\.github\\.com",
  "[0-9]+\\+(copilot|gemini-cli)@users\\.noreply\\.github\\.com",
]

/**
 * Names after "Generated with", as one alternation: the words agents write in credits, Mako's harnesses' and others'
 * (Copilot, Windsurf), which no harness's definition holds, so not Mako's list of harnesses.
 */
const AGENT_NAMES = "claude code|claude|codex|openai codex|chatgpt|cursor|cursor agent|opencode|grok|grok build|gemini cli|gemini|antigravity|google antigravity|devin|windsurf|github copilot|copilot"

/** A Mako App's bot's address as a rule (`mako-by-verbiflow`, a local gateway's `mako-local`): its trailer comes out before the hook adds it again last, so a commit has it once. */
const MAKO_ADDRESS = "[0-9]+\\+mako(-[a-z0-9-]+)?\\[bot\\]@users\\.noreply\\.github\\.com"

/**
 * Whole lines, lowercased and with trailing space cut, that credit a harness or are Mako's own: an agent's
 * `Co-authored-by`; a "Generated with X" line (Claude Code's `🤖 Generated with [Claude Code](…)`, with its share in
 * brackets after it, Codex's `Generated with [Codex](…).`); the `Made-with: Mako (…)` trailer and "Made with Mako …"
 * line Mako wrote before; and Mako's own trailer and line, which go back once, at the end.
 */
const CREDIT_LINES = [
  `^co-authored-by:.*<(${AGENT_ADDRESSES.join("|")}|${MAKO_ADDRESS})>$`,
  `^[^a-z0-9]*generated (with|by|using) \\[?(${AGENT_NAMES})\\]?(\\([^)]*\\))?[.!]?( \\(.*\\))?[.!]?$`,
  "^made-with: mako( |$)",
  "^made with \\[?mako\\]?([ (.]|$)",
]
const CREDIT_PATTERNS = CREDIT_LINES.map((rule) => new RegExp(rule))

/** A line that opens or closes a fenced block, whose lines are never read as credits: an example stays as written. */
const FENCE = "^ ? ? ?(```|~~~)"
const FENCE_PATTERN = new RegExp(FENCE)

/**
 * The awk program the hook runs over a commit's message: credit lines out, everything else as it was. Comment lines
 * and everything under Git's scissors line (`git commit -v`) are Git's to remove, so they pass untouched.
 */
const CREDITS_AWK = [
  "# Mako's rules for credit lines in a commit message, written by Mako's host: packages/host/src/git/commit-attribution.ts.",
  "{ line = $0; sub(/\\r$/, \"\", line) }",
  "rest { print; next }",
  "/^# -+ >8 -+$/ { rest = 1; print; next }",
  "/^#/ { print; next }",
  `line ~ /${FENCE}/ { fenced = !fenced; print; next }`,
  "fenced { print; next }",
  "{ lower = tolower(line); sub(/[ \\t]+$/, \"\", lower) }",
  ...CREDIT_LINES.map((rule) => `lower ~ /${awkPattern(rule)}/ { next }`),
  "{ print }",
  "",
].join("\n")

function awkPattern(rule: string): string {
  if (rule.includes("/")) throw new Error(`A credit rule can't hold a slash: ${rule}`)
  return rule
}

/** The text with every harness credit and Mako's own line taken out, fenced blocks as they were; trailing blank lines cut. */
export function withoutCredits(text: string): string {
  let fenced = false
  let removed = false
  const kept: { line: string; fenced: boolean }[] = []
  for (const line of text.split("\n")) {
    const plain = line.replace(/\r$/, "")
    if (FENCE_PATTERN.test(plain)) fenced = !fenced
    else if (!fenced && CREDIT_PATTERNS.some((pattern) => pattern.test(plain.toLowerCase().replace(/[ \t]+$/, "")))) {
      removed = true
      continue
    }
    kept.push({ line, fenced })
  }
  if (!removed) return text.trimEnd()
  // What a line left behind: two blank lines meet where it was. Blank lines in a fenced block are the author's.
  const lines = kept.filter((entry, index) => entry.fenced || entry.line.trim() || index === 0 || kept[index - 1]!.line.trim() || kept[index - 1]!.fenced)
  return lines.map((entry) => entry.line).join("\n").trimEnd()
}

/** A pull request's body as an agent's should read: no harness's credit, and Mako's line last when the setting is on. */
export function creditedBody(body: string, on: boolean): string {
  const kept = withoutCredits(body)
  if (!on) return kept
  return kept ? `${kept}\n\n${PULL_REQUEST_LINE}` : PULL_REQUEST_LINE
}

/** The hooks a repository's own may be under; husky's list, and merges'. `reference-transaction` and `post-index-change` are left out: Git runs a hook that exists on nearly every command. */
const HOOKS = [
  "applypatch-msg", "pre-applypatch", "post-applypatch", "pre-commit", "pre-merge-commit", "prepare-commit-msg", "commit-msg",
  "post-commit", "pre-rebase", "post-checkout", "post-merge", "pre-push", "pre-auto-gc", "post-rewrite",
] as const

/** Bumped when the hook's text changes, so a host writes it again over an older one. */
const HOOK_FORMAT = 2

const RUNNER = `#!/bin/sh
# Mako's Git hooks for its agents' commits (format ${HOOK_FORMAT}), written by Mako's host: packages/host/src/git/commit-attribution.ts.
# Each runs the repository's own hook of its name first, from wherever the repository keeps its hooks, and stops
# where that fails; then commit-msg takes harness credits out of the message and ends it with Mako's trailer.
name=$1
shift
here=$(cd "$(dirname "$0")" && pwd -P)
top=$(git rev-parse --show-toplevel 2>/dev/null)
# The repository's own setting: Mako's own is the command line's (GIT_CONFIG_*), every other one a file's.
own=$(git config --show-origin --get-all core.hooksPath 2>/dev/null | grep -v '^command line:' | tail -n 1 | cut -f 2-)
if [ -n "$own" ]; then
  case "$own" in
    /*) ;;
    "~/"*) own="$HOME/\${own#"~/"}" ;;
    *) own="\${top:-$PWD}/$own" ;;
  esac
else
  common=$(git rev-parse --git-common-dir 2>/dev/null) || common=.git
  case "$common" in /*) ;; *) common="$PWD/$common" ;; esac
  own="$common/hooks"
fi
if [ -x "$own/$name" ] && [ "$(cd "$own" 2>/dev/null && pwd -P)" != "$here" ]; then
  "$own/$name" "$@" || exit $?
fi
[ "$name" = commit-msg ] || exit 0
message=$1
# An empty message aborts the commit: nothing here makes it one that goes.
grep -v '^#' "$message" | grep -q '[^[:space:]]' || exit 0
# Harness credits out, unless that would leave nothing: a message that was only a credit stays as it was.
kept="$message.mako"
if awk -f "$here/credits.awk" "$message" > "$kept" 2>/dev/null && grep -v '^#' "$kept" | grep -q '[^[:space:]]'; then
  cat "$kept" > "$message"
fi
rm -f "$kept"
[ -e "$here/off" ] && exit 0
# Mako's bot, as the account's gateway named it to the host.
bot=$(cat "$here/co-author" 2>/dev/null)
[ -n "$bot" ] || bot='${MAKO_BOT.name} <${MAKO_BOT.email}>'
# Mako's bot authoring the commit is Mako's credit already.
case "$(git var GIT_AUTHOR_IDENT 2>/dev/null)" in
  *"<\${bot##*<}"*) exit 0 ;;
esac
git interpret-trailers --in-place --trailer "Co-authored-by: $bot" "$message" || exit 0
exit 0
`

const wrapper = (name: string) => `#!/bin/sh\nexec "$(dirname "$0")/mako-hook" ${name} "$@"\n`

const SettingsSchema = z.object({ version: z.literal(1), on: z.boolean() })

export interface CommitAttributionSettings {
  /** Whether agents' commits and pull requests credit Mako. Off, they credit nobody: harness credits go either way. */
  on: boolean
}

export class CommitAttribution {
  readonly #root: string
  #settings: CommitAttributionSettings | undefined
  #bot: MakoBot = MAKO_BOT

  /** `root`: Mako's folder for its own hooks and the setting. */
  constructor(root: string) {
    this.#root = root
  }

  /** The folder Git is told to run hooks from. */
  get hooks(): string {
    return join(this.#root, "hooks")
  }

  /** Writes the hooks when they're missing or an older format, and the switch as the setting says. Idempotent. */
  install(): void {
    const hooks = this.hooks
    mkdirSync(hooks, { recursive: true })
    const files: [string, string][] = [["mako-hook", RUNNER], ["credits.awk", CREDITS_AWK], ...HOOKS.map((name): [string, string] => [name, wrapper(name)])]
    if (!existsSync(join(hooks, "co-author"))) files.push(["co-author", coAuthor(this.#bot)])
    for (const [name, text] of files) {
      const path = join(hooks, name)
      if (!existsSync(path) || readFileSync(path, "utf8") !== text) replace(path, text)
    }
    // Format 1 kept a file of trailers per conversation, naming its harness, model and Thread.
    rmSync(join(this.#root, "conversations"), { recursive: true, force: true })
    this.#switch(this.settings().on)
  }

  settings(): CommitAttributionSettings {
    if (this.#settings) return this.#settings
    try {
      const { on } = SettingsSchema.parse(JSON.parse(readFileSync(join(this.#root, "settings.json"), "utf8")))
      this.#settings = { on }
    } catch {
      this.#settings = { on: true }
    }
    return this.#settings
  }

  set(change: CommitAttributionSettings): CommitAttributionSettings {
    mkdirSync(this.#root, { recursive: true })
    const path = join(this.#root, "settings.json")
    writeFileSync(`${path}.tmp`, JSON.stringify({ version: 1, on: change.on }))
    renameSync(`${path}.tmp`, path)
    this.#settings = { on: change.on }
    this.#switch(change.on)
    return this.#settings
  }

  /**
   * Mako's bot as the account's gateway names it: the hook's trailer names it from the next commit. Anything not shaped
   * as a GitHub App's bot is refused, since the hook writes it into the message.
   */
  identify(bot: MakoBot): void {
    const named = MakoBotSchema.parse(bot)
    this.#bot = named
    const path = join(this.hooks, "co-author")
    if (!existsSync(path) || readFileSync(path, "utf8") !== coAuthor(named)) replace(path, coAuthor(named))
  }

  /** The trailer agents' commits end with while the setting is on. */
  get trailer(): string {
    return coAuthorTrailer(this.#bot)
  }

  /** A pull request body an agent wrote, as it goes to GitHub (`creditedBody`). */
  credit(body: string): string {
    return creditedBody(body, this.settings().on)
  }

  #switch(on: boolean): void {
    const off = join(this.hooks, "off")
    if (on) rmSync(off, { force: true })
    else if (existsSync(this.hooks)) writeFileSync(off, "")
  }
}

/** The `co-author` file the hook reads: `name <email>`. */
function coAuthor(bot: MakoBot): string {
  return `${bot.name} <${bot.email}>\n`
}

function replace(path: string, text: string): void {
  writeFileSync(`${path}.tmp`, text)
  chmodSync(`${path}.tmp`, 0o755)
  renameSync(`${path}.tmp`, path)
}
