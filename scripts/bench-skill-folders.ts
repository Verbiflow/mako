import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { discoverSkillRecords, type RootSkills, type SkillRoot } from "@mako/host/tools/skill-registry"
import { SkillSnapshots } from "@mako/host/tools/skill-snapshots"

/**
 * What new worktrees' first notes cost in skills: `npm run bench:skill-folders`.
 *
 * Each Fin's first message carries the skills its harness doesn't load itself, read for its worktree
 * (`SkillSnapshots.folder`). A new worktree read every skill root again, the person's own among them: on a real Mac
 * those held ~80 skills in ~2,000 files (~66 MB), and ten Fins starting together each waited 35-43 s for their first
 * note. The world here is a person's skill set that size (`--skills` skills of `--files` files) and `--folders` new
 * worktrees, each with a skill of its own, read at once after one folder has been. It prints one JSON line and exits 1
 * when the new folders take over `--budget-ms` at the median; `--every-root` reads every root for each folder, as before.
 */
const { values } = parseArgs({
  options: {
    skills: { type: "string", default: "80" },
    files: { type: "string", default: "25" },
    folders: { type: "string", default: "10" },
    runs: { type: "string", default: "3" },
    "budget-ms": { type: "string", default: "500" },
    "every-root": { type: "boolean", default: false },
  },
})
const base = await mkdtemp(join(tmpdir(), "mako-bench-skill-folders-"))
try {
  const person: SkillRoot[] = (["claude", "codex", "agents"] as const).map((provider) => ({ provider, account: "local", scope: "user", root: join(base, "home", `.${provider}`, "skills") }))
  const filler = "x".repeat(27_000)
  const skills = Number(values.skills)
  for (let skill = 0; skill < skills; skill++) {
    const root = person[skill % person.length]?.root ?? person[0]?.root ?? base
    const directory = join(root, `skill-${skill}`)
    await mkdir(join(directory, "references"), { recursive: true })
    await writeFile(join(directory, "SKILL.md"), `---\nname: skill-${skill}\ndescription: one of the person's\n---\nBody.\n`)
    for (let file = 0; file < Number(values.files); file++) await writeFile(join(directory, "references", `${file}.md`), filler)
  }
  const project = (cwd: string): SkillRoot => ({ provider: "agents", account: "local", scope: "workspace", root: join(cwd, ".agents", "skills") })
  const folders = Array.from({ length: Number(values.folders) }, (_, index) => join(base, "worktrees", `w${index}`))
  for (const folder of [join(base, "first"), ...folders]) {
    await mkdir(join(folder, ".agents", "skills", "own"), { recursive: true })
    await writeFile(join(folder, ".agents", "skills", "own", "SKILL.md"), "---\nname: own\ndescription: the worktree's\n---\nBody.\n")
  }
  const times: number[] = []
  let firstMs = 0
  for (let run = 0; run < Number(values.runs); run++) {
    // As the host's registry reads a folder: the person's roots and the folder's project roots, through `read`.
    const registry = {
      discover: async (cwd: string, read?: RootSkills) => ({ cwd, generatedAt: 0, skills: await discoverSkillRecords([...person, project(cwd)], values["every-root"] ? undefined : read), providers: [] }),
    }
    const snapshots = new SkillSnapshots(registry, () => 0)
    const first = performance.now()
    await snapshots.folder(join(base, "first"))
    firstMs = Math.max(firstMs, performance.now() - first)
    const start = performance.now()
    const read = await Promise.all(folders.map((folder) => snapshots.folder(folder)))
    times.push(performance.now() - start)
    if (read.some((snapshot) => snapshot.skills.length !== skills + 1)) throw new Error("a folder missed a skill")
  }
  times.sort((a, b) => a - b)
  const median = times[Math.floor(times.length / 2)] ?? 0
  const budget = Number(values["budget-ms"])
  console.log(JSON.stringify({ skills, files: skills * (Number(values.files) + 1), folders: folders.length, everyRoot: values["every-root"], firstFolderMs: Math.round(firstMs), newFoldersMedianMs: Number(median.toFixed(1)), newFoldersMaxMs: Number((times.at(-1) ?? 0).toFixed(1)), budgetMs: budget }))
  if (median > budget) {
    console.error(`${folders.length} new folders took ${median.toFixed(0)} ms at the median to read their skills, over the ${budget} ms budget`)
    process.exitCode = 1
  }
} finally {
  await rm(base, { recursive: true, force: true })
}
