import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AuthoringFiles, revisionOf } from "@mako/host/tools/authoring-files"
import { BackupHistory } from "@mako/host/tools/backup-history"
import { skillBackupFolder } from "@mako/host/tools/skill-sync"

const root = await realpath(await mkdtemp(join(tmpdir(), "mako-backup-history-")))
try {
  const backups = { skills: join(root, "backups", "skills"), config: join(root, "backups", "native-config") }
  const files = new AuthoringFiles(backups.config)
  let changed = 0
  const history = new BackupHistory({ ...backups, files, skillsChanged: () => changed++ })
  assert.deepEqual(await history.list(), [], "nothing kept: nothing listed")

  // A skill a removal took away, as `skill remove` and a sync keep it.
  const skills = join(root, "agents-skills")
  const skill = join(skills, "triage")
  await mkdir(skill, { recursive: true })
  await writeFile(join(skill, "SKILL.md"), "---\nname: triage\ndescription: before\n---\nThe first words.\n")
  await rename(skill, await skillBackupFolder(backups.skills, skills, "triage"))
  // A harness's settings file, written twice through Mako's writer: each write keeps what it replaced.
  const settings = join(root, "harness", "settings.json")
  await mkdir(join(root, "harness"), { recursive: true })
  await writeFile(settings, "{\"theme\":\"first\"}")
  await files.write(join(root, "harness"), settings, revisionOf("{\"theme\":\"first\"}"), "{\"theme\":\"second\"}", null)

  const listed = await history.list()
  assert.deepEqual(listed.map((entry) => [entry.kind, entry.name, entry.target]), [["config", "settings.json", settings], ["skill", "triage", skill]], "newest first, each with where it goes back to")

  // Restoring the skill copies it back, and the copy stays listed.
  const restored = await history.restore(listed.find((entry) => entry.kind === "skill")!.id)
  assert.equal("outcome" in restored && restored.outcome, "restored")
  assert.match(await readFile(join(skill, "SKILL.md"), "utf8"), /The first words/)
  assert.equal(changed, 1, "what notes say of skills is read again")
  // Restoring it again over what's there now keeps that in turn.
  await writeFile(join(skill, "SKILL.md"), "---\nname: triage\ndescription: after\n---\nNewer words.\n")
  await history.restore(listed.find((entry) => entry.kind === "skill")!.id)
  assert.match(await readFile(join(skill, "SKILL.md"), "utf8"), /The first words/)
  assert.equal((await history.list()).filter((entry) => entry.kind === "skill").length, 2, "what the restore replaced is kept too")

  // Restoring the file goes through the writer, against what the file holds now.
  const file = await history.restore(listed.find((entry) => entry.kind === "config")!.id)
  assert.equal("outcome" in file && file.outcome, "restored")
  assert.equal(await readFile(settings, "utf8"), "{\"theme\":\"first\"}")
  assert.equal((await history.list()).filter((entry) => entry.kind === "config").length, 2, "the file's newer words are kept in turn")
  assert.deepEqual(await history.restore("skills/../../etc/passwd"), { refused: "missing", why: "That copy isn't kept any more." }, "only what list names")
} finally {
  await rm(root, { recursive: true, force: true })
}
console.log("Backup history: kept skills and settings files listed newest first; Restore writes one back and keeps what was there")
