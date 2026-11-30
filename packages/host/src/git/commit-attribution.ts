import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import type { HarnessCommits } from "../harnesses/harness-definition.js"

/**
 * Every commit an agent makes in a Mako Thread names the harness and model that made it and the Thread, the same on
 * every harness: `Made-with: Mako (Codex gpt-6.1) · Thread 1a2b3c4d`, and `Co-Authored-By` for a harness that adds
 * none of its own (`HarnessCommits`). A Fin's names its Apex's Thread too. Only IDs go in, never a title: a public
 * repository's history keeps them.
 *
 * Mako's own `commit-msg` hook adds them. Each agent process is started with Git told to look for hooks in Mako's
 * folder (`core.hooksPath` through `GIT_CONFIG_*`, `applyThreadEnvironment`), so the person's own terminal and
 * Mako's own Git calls are untouched. Each hook there runs the repository's own hook of its name first, from wherever
 * the repository keeps them (its `core.hooksPath`, husky's `.husky/_` among them, or `.git/hooks`), and stops where
 * it fails. The trailers come from a file per conversation the host rewrites as each prompt goes, so a switch of
 * harness or model mid-Thread names the new one at once. A trailer the message already has is never added again.
 */

/** The hooks a repository's own may be under; husky's list, and merges'. `reference-transaction` and `post-index-change` are left out: Git runs a hook that exists on nearly every command. */
const HOOKS = [
  "applypatch-msg", "pre-applypatch", "post-applypatch", "pre-commit", "pre-merge-commit", "prepare-commit-msg", "commit-msg",
  "post-commit", "pre-rebase", "post-checkout", "post-merge", "pre-push", "pre-auto-gc", "post-rewrite",
] as const

/** Bumped when the hook's text changes, so a host writes it again over an older one. */
const HOOK_FORMAT = 1

const RUNNER = `#!/bin/sh
# Mako's Git hooks for its agents' commits (format ${HOOK_FORMAT}), written by Mako's host: packages/host/src/git/commit-attribution.ts.
# Each runs the repository's own hook of its name first, from wherever the repository keeps its hooks, and stops
# where that fails; then commit-msg adds the trailers that name the harness, model and Thread.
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
file=$MAKO_COMMIT_ATTRIBUTION
if [ -z "$file" ] || [ ! -r "$file" ] || [ -e "$here/off" ]; then exit 0; fi
message=$1
# An empty message aborts the commit: a trailer must not make it one that goes.
grep -v '^#' "$message" | grep -q '[^[:space:]]' || exit 0
tab=$(printf '\\t')
while IFS="$tab" read -r key value match; do
  [ -n "$key" ] && [ -n "$value" ] || continue
  if [ -n "$match" ]; then
    grep -i '^co-authored-by:' "$message" | grep -iqF "$match" && continue
  else
    grep -iq "^$key:" "$message" && continue
  fi
  git interpret-trailers --in-place --if-exists add --trailer "$key: $value" "$message" || exit 0
done < "$file"
exit 0
`

const wrapper = (name: string) => `#!/bin/sh\nexec "$(dirname "$0")/mako-hook" ${name} "$@"\n`

const SettingsSchema = z.object({ version: z.literal(1), on: z.boolean() })

export interface CommitAttributionSettings {
  /** Whether agents' commits and pull requests name the harness, model and Thread. */
  on: boolean
}

/** What made a conversation's latest prompt go: its harness and model, as the trailers name them. */
export interface CommitMaker {
  harness: string
  model?: string
}

/** Where a conversation sits: its Thread, and its Apex's when it's a Fin. */
export interface CommitPlace {
  thread: string
  apex?: string
}

export interface CommitAttributionDependencies {
  /** Mako's folder for its own hooks and their files. */
  root: string
  harnessLabel(harness: string): string
  commits(harness: string): HarnessCommits | undefined
  place(conversation: string): CommitPlace | undefined
}

/** A Thread's ID as a commit names it: short, and nothing of its title. */
export function shortThread(id: string): string {
  return id.replace(/-/g, "").slice(0, 8)
}

/** The words after `Mako`: `(Codex gpt-6.1) · Thread 1a2b3c4d`, or `· Fin 1a2b3c4d of Thread 5e6f7a8b`. */
export function madeWith(label: string, maker: CommitMaker, place: CommitPlace | undefined): string {
  const by = `Mako (${[label, maker.model].filter(Boolean).join(" ")})`
  if (!place) return by
  return place.apex ? `${by} · Fin ${shortThread(place.thread)} of Thread ${shortThread(place.apex)}` : `${by} · Thread ${shortThread(place.thread)}`
}

/** The lines `mako-hook` reads: `key\tvalue\tmatch`, `match` naming a co-author to look for before adding one. */
export function attributionLines(label: string, maker: CommitMaker, place: CommitPlace | undefined, commits: HarnessCommits | undefined): string {
  const lines = [`Made-with\t${madeWith(label, maker, place)}\t`]
  if (commits && !commits.signs) lines.push(`Co-Authored-By\t${[commits.name, maker.model].filter(Boolean).join(" ")} <${commits.email}>\t${commits.name}`)
  return `${lines.join("\n")}\n`
}

export class CommitAttribution {
  readonly #deps: CommitAttributionDependencies
  readonly #notes = new Map<string, { maker: CommitMaker; text: string }>()
  #settings: CommitAttributionSettings | undefined

  constructor(deps: CommitAttributionDependencies) {
    this.#deps = deps
  }

  /** The folder Git is told to run hooks from. */
  get hooks(): string {
    return join(this.#deps.root, "hooks")
  }

  /** The trailers file of `conversation`, which its processes are told of (`MAKO_COMMIT_ATTRIBUTION`). */
  file(conversation: string): string {
    return join(this.#deps.root, "conversations", `${conversation.replace(/[^A-Za-z0-9-]/g, "_")}.tsv`)
  }

  /** Writes the hooks when they're missing or an older format, and the switch as the setting says. Idempotent. */
  install(): void {
    const hooks = this.hooks
    mkdirSync(hooks, { recursive: true })
    mkdirSync(join(this.#deps.root, "conversations"), { recursive: true })
    const runner = join(hooks, "mako-hook")
    if (!existsSync(runner) || readFileSync(runner, "utf8") !== RUNNER) replace(runner, RUNNER)
    for (const name of HOOKS) {
      const path = join(hooks, name)
      if (!existsSync(path) || readFileSync(path, "utf8") !== wrapper(name)) replace(path, wrapper(name))
    }
    this.#switch(this.settings().on)
  }

  settings(): CommitAttributionSettings {
    if (this.#settings) return this.#settings
    try {
      const { on } = SettingsSchema.parse(JSON.parse(readFileSync(join(this.#deps.root, "settings.json"), "utf8")))
      this.#settings = { on }
    } catch {
      this.#settings = { on: true }
    }
    return this.#settings
  }

  set(change: CommitAttributionSettings): CommitAttributionSettings {
    mkdirSync(this.#deps.root, { recursive: true })
    const path = join(this.#deps.root, "settings.json")
    writeFileSync(`${path}.tmp`, JSON.stringify({ version: 1, on: change.on }))
    renameSync(`${path}.tmp`, path)
    this.#settings = { on: change.on }
    this.#switch(change.on)
    return this.#settings
  }

  /** The prompt going now is `maker`'s: the conversation's next commits name it. Rewritten only when it changed. */
  note(conversation: string, maker: CommitMaker): void {
    const place = this.#deps.place(conversation)
    const text = attributionLines(this.#deps.harnessLabel(maker.harness), maker, place, this.#deps.commits(maker.harness))
    if (this.#notes.get(conversation)?.text === text) return
    try {
      replace(this.file(conversation), text)
      this.#notes.set(conversation, { maker, text })
    } catch {
      // A commit made before the next prompt names who made the last one; nothing waits on this.
    }
  }

  /** The line a pull request the conversation opens ends with, or undefined while the setting is off or nothing went yet. */
  pullRequestLine(conversation: string): string | undefined {
    const noted = this.#notes.get(conversation)
    if (!this.settings().on || !noted) return undefined
    return `Made with ${madeWith(this.#deps.harnessLabel(noted.maker.harness), noted.maker, this.#deps.place(conversation))}`
  }

  /** The conversation closed for good: its file goes. */
  forget(conversation: string): void {
    this.#notes.delete(conversation)
    rmSync(this.file(conversation), { force: true })
  }

  #switch(on: boolean): void {
    const off = join(this.hooks, "off")
    if (on) rmSync(off, { force: true })
    else if (existsSync(this.hooks)) writeFileSync(off, "")
  }
}

/** A body ending with Mako's line, unless it already names Mako's making. */
export function withPullRequestLine(body: string, line: string | undefined): string {
  if (!line || /Made with Mako/i.test(body)) return body
  return `${body.trimEnd()}\n\n${line}\n`
}

function replace(path: string, text: string): void {
  writeFileSync(`${path}.tmp`, text)
  chmodSync(`${path}.tmp`, 0o755)
  renameSync(`${path}.tmp`, path)
}
