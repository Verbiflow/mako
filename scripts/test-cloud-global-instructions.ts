import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { VOCABULARIES } from "@mako/sessions/harnesses"
import { globalInstructionPath, looksSecret } from "@mako/host/contracts/cloud-global-instructions"
import { CloudGlobalInstructions, placeGlobalInstructions } from "@mako/host/workspaces/cloud-global-instructions"
import { captureCarry, openCarry } from "@mako/host/workspaces/move-carry"

/**
 * The person's own instruction files on cloud machines (`npm run test:moves`), in a scratch home: off until the person
 * says so; then every harness's declared files for every project go, with a CLAUDE.md's `@` imports under a harness's
 * folder, and a file that looks like it holds a secret, a link or one past the limit stays, said by name. A move's carry
 * takes them unnamed in its manifest, and a machine writes them under its home, never outside a harness's folder.
 */
const root = await mkdtemp(join(tmpdir(), "mako-global-instructions-"))
const git = new Git()
try {
  const home = join(root, "home")
  const write = async (path: string, text: string) => {
    await mkdir(join(home, path, ".."), { recursive: true })
    await writeFile(join(home, path), text)
  }
  await write(".claude/CLAUDE.md", "# Mine\n\n@shared/style.md\n@~/notes/private.md\n`@not/an-import.md`\n")
  await write(".claude/shared/style.md", "Short sentences.\n")
  await write("notes/private.md", "outside every harness's folder\n")
  await write(".claude/rules/tests.md", "Run the tests you touch.\n")
  await write(".claude/rules/deep/ci.md", "Never skip CI.\n")
  await write(".claude/rules/keys.md", "My key: sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789\n")
  await write(".codex/AGENTS.md", "Prefer small diffs.\n")
  await write(".config/opencode/AGENTS.md", "x".repeat(64 * 1024 + 1))
  await mkdir(join(home, ".gemini"), { recursive: true })
  await symlink(join(home, ".codex", "AGENTS.md"), join(home, ".gemini", "GEMINI.md"))
  const file = join(root, "data", "cloud", "global-instructions.json")
  const userPaths = () => VOCABULARIES.flatMap((vocabulary) => vocabulary.concepts.instructions.user)
  const instructions = new CloudGlobalInstructions({ file, home, userPaths })

  const unasked = await instructions.view()
  assert.equal(unasked.decision, "unasked", "off until the person says so")
  assert.equal(await instructions.carried(), undefined, "and nothing goes meanwhile")
  const going = unasked.files.map((each) => each.path).sort()
  assert.deepEqual(going, [".claude/CLAUDE.md", ".claude/rules/deep/ci.md", ".claude/rules/tests.md", ".claude/shared/style.md", ".codex/AGENTS.md"], "every harness's declared files, a rules folder whole, and an import under a harness's folder")
  assert.deepEqual(unasked.staying.map((each) => [each.path, each.why]).sort(), [[".claude/rules/keys.md", "secret"], [".config/opencode/AGENTS.md", "too-large"], [".gemini/GEMINI.md", "link"]], "a secret, one past the limit and a link stay, by name")

  assert.equal((await instructions.decide(false)).decision, "declined")
  assert.equal(await instructions.carried(), undefined)
  assert.equal((await instructions.decide(true)).decision, "allowed")
  const carried = await instructions.carried()
  assert.deepEqual(carried?.map((each) => each.path).sort(), going, "once allowed, they go as they stand")
  assert.equal(JSON.parse(await readFile(file, "utf8")).decision, "allowed", "the word is kept on this Mac")

  // The rules of what may land, and what reads as a secret.
  assert.ok(globalInstructionPath(".claude/rules/a.md") && globalInstructionPath(".cursor/rules/x.mdc"))
  for (const path of [".ssh/config.md", ".zshrc", "../x.md", ".claude/../.ssh/x.md", "/etc/x.md", ".claude/settings.json"]) assert.equal(globalInstructionPath(path), false, path)
  assert.ok(looksSecret("token = abcdefghijklmnop1234") && looksSecret("-----BEGIN OPENSSH PRIVATE KEY-----") && looksSecret("ghp_abcdefghijklmnopqrstuvwxyz0123456789"))
  assert.ok(!looksSecret("Never put a token in a commit.\nRotate the API key monthly."))

  // A move carries them, unnamed in its manifest; a machine writes them under its home and nowhere else.
  const thread = join(root, "thread")
  await mkdir(join(thread, ".git"), { recursive: true })
  const repositories = [{ path: thread, checkpoint: { version: 1 as const, sha256: "a".repeat(64), bytes: 10, head: "b".repeat(40), index: "c".repeat(40), work: "d".repeat(40) } }]
  const bare = await captureCarry(git, { folder: thread, repositories, outside: [], left: [] }, await mkdtemp(join(root, "scratch-")))
  const withHome = await captureCarry(git, { folder: thread, repositories, outside: [], left: [], home: [...carried!, { path: ".ssh/authorized_keys.md", text: "no" }] }, await mkdtemp(join(root, "scratch-")))
  assert.deepEqual(withHome.carry, bare.carry, "the manifest says nothing of them")
  const opened = await openCarry(git, withHome.file, withHome.ref, await mkdtemp(join(root, "open-")))
  assert.deepEqual(opened.home?.map((each) => each.path).sort(), going, "they open as they went, and nothing at a path they may not take")
  assert.equal((await openCarry(git, bare.file, bare.ref, await mkdtemp(join(root, "open-")))).home, undefined)
  const machine = join(root, "machine")
  await mkdir(join(machine, ".codex"), { recursive: true })
  await writeFile(join(machine, ".codex", "AGENTS.md"), "the image's\n")
  const placed = await placeGlobalInstructions(machine, [...opened.home!, { path: "../escape.md", text: "no" }, { path: ".ssh/x.md", text: "no" }])
  assert.deepEqual(placed.placed.sort(), going)
  assert.equal(await readFile(join(machine, ".claude", "shared", "style.md"), "utf8"), "Short sentences.\n")
  assert.equal(await readFile(join(machine, ".codex", "AGENTS.md"), "utf8"), "Prefer small diffs.\n", "the person's copy is the one the machine's harness reads")
  await assert.rejects(lstat(join(root, "escape.md")))
  await assert.rejects(lstat(join(machine, ".ssh")))
  console.log("global instructions: off until allowed, every harness's own files with their imports, secrets and links staying by name, carried unnamed and written only under a harness's folder: ok")
} finally {
  await rm(root, { recursive: true, force: true })
}
