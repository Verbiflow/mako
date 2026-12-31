import "./scratch-git.mjs"
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/** Make the history through the index so a large deletion needs no large working tree. */
export function largeResumeBranch(repo: string, count: number) {
  mkdirSync(repo, { recursive: true })
  const env = { ...process.env, GIT_AUTHOR_NAME: "Fin", GIT_AUTHOR_EMAIL: "fin@example.com", GIT_COMMITTER_NAME: "Fin", GIT_COMMITTER_EMAIL: "fin@example.com" }
  const git = (args: string[], input?: string) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env, input }).trim()
  git(["init", "-q", "-b", "fin"])
  const blob = git(["hash-object", "-w", "--stdin"], "generated\n")
  const paths = Array.from({ length: count }, (_, i) => `generated assets/東京 ${i} ${"long name ".repeat(8)}model.json`)
  git(["update-index", "-z", "--index-info"], paths.map(path => `100644 ${blob}\t${path}\0`).join(""))
  writeFileSync(join(repo, "old.txt"), "rename this\n")
  git(["add", "old.txt"])
  git(["commit", "-qm", "Base"])
  git(["mv", "old.txt", "new 東京.txt"])
  git(["commit", "-qm", "Delete assets and rename", "-a"])
  git(["read-tree", "HEAD^"])
  git(["update-index", "--force-remove", "--", paths.at(-1)!])
  git(["update-index", "--add", "--cacheinfo", "100644", git(["hash-object", "-w", "--stdin"], "shared\n"), "new 東京.txt"])
  const main = git(["commit-tree", git(["write-tree"]), "-p", "HEAD^", "-m", "Update shared assets"])
  git(["update-ref", "refs/remotes/origin/main", main])
  git(["read-tree", "HEAD"])
  return paths
}
