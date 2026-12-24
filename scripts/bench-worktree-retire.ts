import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { Git } from "@mako/git"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { ColdCheckpoints } from "@mako/host/workspaces/cold-checkpoint-store"
import { ColdWorktrees } from "@mako/host/workspaces/cold-worktrees"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"
import { AgentsWorld } from "./lib/agents-world.ts"
import { childWriteRecorder, diskWriteReader, megabytes, type ChildWrites } from "./lib/process-disk-writes.ts"

/**
 * What retiring a cold Thread's worktree writes: a checkout of `--files` tracked files, an install of `--packages`
 * files beside it, and some work of its own (an unpushed commit, staged, unstaged and untracked changes, an ignored
 * `.env`), taken to this Mac's store and removed as the background pass does (`ColdWorktrees`,
 * `ThreadWorktreeService.remove`). It says what this process wrote (the host's share) and, on macOS, what each of
 * Git's processes wrote, which no count of the host takes in: staging (`add`, `write-tree`) on private copies of the
 * index, and the removal, whose writes are the file system's own bookkeeping for each file it deletes.
 *
 * A retirement captures each repository once and verifies it twice, the last time after Git moved it aside. With
 * `--budget`, staging may write at most `STAGING_BUDGET` times the index: one capture's worth, verifications that
 * find nothing changed writing no index.
 *
 *   tsx scripts/bench-worktree-retire.ts [--files 8000] [--packages 2000] [--bytes 1024] [--budget] [--root <folder>]
 */
const DAY = 86_400_000
const STAGING_BUDGET = 6
const { values } = parseArgs({ options: {
  files: { type: "string", default: "8000" }, packages: { type: "string", default: "2000" }, bytes: { type: "string", default: "1024" },
  budget: { type: "boolean", default: false }, root: { type: "string" },
} })
const root = await realpath(await mkdtemp(join(values.root ?? process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "mako-retire-bench-")))
const recorder = childWriteRecorder(join(root, "sampler"), new Git().executable)
const git = new Git(recorder ? { resolveExecutable: () => recorder.executable } : {})
const commit = (cwd: string, message: string) => git.output(cwd, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgSign=false", "commit", "-qm", message])
const written = diskWriteReader(join(root, "sampler"))
const ownBytes = () => written?.([process.pid]).get(process.pid) ?? 0
/** A Git process by what it did: its subcommand, past the options before it. */
const subcommand = ({ args }: ChildWrites) => {
  const at = args.findIndex((arg, index) => !arg.startsWith("-") && args[index - 1] !== "-c")
  return args.slice(at, args[at] === "worktree" ? at + 2 : at + 1).join(" ")
}

/** `count` files of about `bytes` each under `folder`, a hundred to a directory. */
async function files(folder: string, count: number, bytes: number) {
  for (let at = 0; at < count; at++) {
    const dir = join(folder, `d${Math.floor(at / 100)}`)
    if (at % 100 === 0) await mkdir(dir, { recursive: true })
    await writeFile(join(dir, `f${at}.ts`), `// ${at}\n${randomBytes(bytes / 2).toString("hex")}\n`)
  }
}

try {
  const project = join(root, "project"), remote = join(root, "remote.git"), worktree = join(root, "worktrees", "cold")
  await mkdir(project, { recursive: true })
  await git.output(project, ["init", "-q", "-b", "main"])
  await writeFile(join(project, ".gitignore"), "node_modules/\n.env\n")
  await files(join(project, "src"), Number(values.files), Number(values.bytes))
  await git.output(project, ["add", "."]); await commit(project, "base")
  await git.output(root, ["init", "-q", "--bare", remote])
  await git.output(project, ["remote", "add", "origin", remote])
  await git.output(project, ["push", "-q", "origin", "main"])
  await git.output(project, ["fetch", "-q", "origin"])
  const base = await git.output(project, ["rev-parse", "HEAD"])
  await git.output(project, ["worktree", "add", "-q", "-b", "fin/cold", worktree])
  await files(join(worktree, "node_modules"), Number(values.packages), 2 * Number(values.bytes))
  await writeFile(join(worktree, "src", "committed.ts"), "export const committed = 1\n")
  await git.output(worktree, ["add", "."]); await commit(worktree, "unpushed work")
  for (let at = 0; at < 20; at++) await writeFile(join(worktree, "src", "d0", `f${at}.ts`), `// edited ${at}\n`)
  await files(join(worktree, "src", "new"), 10, 4_096)
  await writeFile(join(worktree, ".env"), "ONLY_HERE=1\n")
  // A cold checkout's files are older than its index, which was written days ago. A file as new as the index that Git
  // last wrote is racily clean: every index Git writes after marks it, and every look reads it again and writes again.
  await new Promise((resolve) => setTimeout(resolve, 2_000))
  await git.output(worktree, ["add", "src/d0/f0.ts"])
  await new Promise((resolve) => setTimeout(resolve, 1_100))

  const world = new AgentsWorld({ root: join(root, "host"), script: () => "ok" })
  try {
    const apex = await world.apex("codex", "full")
    const thread = ThreadIdSchema.parse(world.store.journalPlacement(apex.conversation)?.thread)
    world.store.attachWorktree({ path: worktree, thread, repoRoot: project, project, branch: "fin/cold", base })
    const service = new ThreadWorktreeService({ git, root: join(root, "mako"), threads: world.store })
    const held = new ColdCheckpoints(join(root, "held"), () => undefined)
    service.followColdCheckpoints((sha256, file) => held.read(sha256, file))
    const cold = new ColdWorktrees({
      root: join(root, "worktrees"), worktrees: () => world.store.worktrees(), closedFinished: () => true,
      settings: async () => ({ days: 7, kept: [], finishedFins: true }),
      quietAt: () => Date.now() - 10 * DAY, leadsOpenFins: () => false, title: () => "Cold work",
      using: async () => [], openFiles: async () => [], account: () => held,
      capture: (row, folder) => service.coldCapture(row, folder),
      retire: async (path, checkpoints) => { await service.remove(path, "finished", checkpoints) },
      scratch: join(root, "scratch"),
    })
    const [item] = await cold.items()
    assert.ok(item, "the worktree is cold")
    const indexBytes = (await stat(await git.output(worktree, ["rev-parse", "--path-format=absolute", "--git-path", "index"]))).size
    recorder?.take()
    const before = ownBytes()
    const started = performance.now()
    const outcome = (await cold.reclaim([item])).get(item.id)
    const ms = performance.now() - started
    const host = ownBytes() - before
    assert.equal(outcome, true, `the worktree went: ${String(outcome)}`)

    const runs = recorder?.take() ?? []
    const by = new Map<string, { runs: number; bytes: number; disk: number }>()
    for (const run of runs) {
      const at = by.get(subcommand(run)) ?? { runs: 0, bytes: 0, disk: 0 }
      by.set(subcommand(run), { runs: at.runs + 1, bytes: at.bytes + run.bytes, disk: at.disk + run.disk })
    }
    const sum = (names: readonly string[], key: "bytes" | "disk") => names.reduce((total, name) => total + (by.get(name)?.[key] ?? 0), 0)
    const staging = sum(["add", "write-tree"], "bytes")
    console.log(JSON.stringify({
      platform: process.platform,
      indexMb: megabytes(indexBytes),
      ms: Math.round(ms),
      hostWrittenMb: written ? megabytes(host) : null,
      git: recorder && {
        writtenMb: megabytes(runs.reduce((total, run) => total + run.bytes, 0)),
        diskMb: megabytes(runs.reduce((total, run) => total + run.disk, 0)),
        stagingMb: megabytes(staging),
        stagingPerIndex: Math.round(staging / indexBytes * 10) / 10,
        removalMb: megabytes(sum(["worktree remove"], "bytes")),
        byCommand: Object.fromEntries([...by].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 8).map(([name, at]) => [name, { runs: at.runs, mb: megabytes(at.bytes), diskMb: megabytes(at.disk) }])),
      },
      stagingBudgetPerIndex: STAGING_BUDGET,
    }, null, 1))
    if (values.budget) {
      assert.ok(recorder, "the budget reads Git's own processes, which only macOS counts")
      assert.ok(staging <= STAGING_BUDGET * indexBytes, `staging wrote ${megabytes(staging)} MB, past ${STAGING_BUDGET} times the ${megabytes(indexBytes)} MB index`)
    }
  } finally {
    await world.close()
  }
} finally {
  await git.close()
  await rm(root, { recursive: true, force: true })
}
