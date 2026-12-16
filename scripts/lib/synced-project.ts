import "./scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Git, type RunOptions } from "@mako/git"

export const source = { account: "person", device: "source", conversation: "conversation", thread: "thread", session: "session", generation: 2 }

export class LocalGit extends Git {
  calls = 0
  blocked: string[] = []
  override async run(options: RunOptions) {
    this.calls += 1
    const [command = "", subcommand] = options.args
    if (command !== "rev-parse" && !(command === "remote" && subcommand === "get-url")) {
      this.blocked.push(command)
      throw new Error("Git is offline")
    }
    return super.run(options)
  }
}

export const localGit = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" })
export const init = (folder: string, path: string, repo = path) => {
  const cwd = join(folder, path)
  mkdirSync(cwd, { recursive: true })
  localGit(cwd, "init", "-q")
  localGit(cwd, "-c", "user.name=Example", "-c", "user.email=fixture@example.com", "commit", "-q", "--allow-empty", "-m", "base")
  localGit(cwd, "remote", "add", "origin", `git@github.com:Example/${repo}.git`)
  return cwd
}

export function dirtyCheckout(local: string) {
  writeFileSync(join(local, "work"), "staged")
  localGit(local, "add", "work")
  writeFileSync(join(local, "work"), "dirty")
  writeFileSync(join(local, "new"), "untracked")
  return () => {
    assert.equal(localGit(local, "ls-files", "--others", "--exclude-standard").trim(), "new")
    assert.equal(localGit(local, "show", ":work"), "staged")
    assert.equal(readFileSync(join(local, "work"), "utf8"), "dirty")
    assert.equal(readFileSync(join(local, "new"), "utf8"), "untracked")
  }
}
