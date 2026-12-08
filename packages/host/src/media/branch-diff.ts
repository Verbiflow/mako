import { defaultBranch, type Git } from "@mako/git"

/**
 * A Thread's branch as it delivered it: when the checkout at `cwd` is on a branch of its own with commits its default
 * branch lacks, the diff from where it left that branch, its stat first. Undefined on the default branch, a detached
 * head, or a branch with nothing of its own. Read as idle reads, so a turn's end never waits behind it.
 */
export async function branchDiff(git: Git, cwd: string): Promise<{ label: string; text: string } | undefined> {
  const read = async (args: string[], codes: number[] = [0]) => {
    const ran = await git.run({ cwd, args, read: true, idle: true, codes })
    return ran.code === 0 ? ran.stdout.toString("utf8").trim() : undefined
  }
  const branch = await read(["symbolic-ref", "-q", "--short", "HEAD"], [0, 1, 128])
  if (!branch) return undefined
  const base = await defaultBranch(git, cwd)
  if (!base || base === branch) return undefined
  const from = (await read(["rev-parse", "-q", "--verify", `refs/remotes/origin/${base}`], [0, 1])) ?? (await read(["rev-parse", "-q", "--verify", `refs/heads/${base}`], [0, 1]))
  if (!from) return undefined
  const fork = await read(["merge-base", from, "HEAD"], [0, 1])
  const ahead = fork ? Number(await read(["rev-list", "--count", `${fork}..HEAD`])) : 0
  if (!fork || !(ahead > 0)) return undefined
  const stat = (await read(["diff", "--no-ext-diff", "--stat", fork, "HEAD"])) ?? ""
  const patch = (await read(["diff", "--no-ext-diff", "--no-color", fork, "HEAD"])) ?? ""
  return { label: `Changes on ${branch} (${ahead} ${ahead === 1 ? "commit" : "commits"} past ${base})`, text: `${stat}\n\n${patch}\n` }
}
