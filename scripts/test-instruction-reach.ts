import "./lib/scratch-git.mjs"
// Which of a project's instruction files reach each harness (`instructionReach`), from the files `InstructionFiles`
// finds around a working directory: a repository like Mako's own (CLAUDE.md = `@AGENTS.md` and more), a subfolder of
// it, a worktree of it under another folder, a CLAUDE.md-only repository, a project folder of repositories, rule
// folders, a gitignored CLAUDE.local.md, a harness that cuts long files, and a link that is the same file twice.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { CLAUDE_VOCABULARY, CODEX_VOCABULARY, CURSOR_VOCABULARY, GROK_VOCABULARY, OPENCODE_VOCABULARY, ANTIGRAVITY_VOCABULARY, DEVIN_VOCABULARY } from "@mako/sessions/harnesses"
import { instructionReach, QUOTE_LIMIT, type InstructionHandover, type InstructionReach } from "@mako/host/contracts/instruction-reach"
import { InstructionFiles } from "@mako/host/workspaces/instruction-files"

const root = await realpath(await mkdtemp(join(tmpdir(), "mako-instruction-reach-")))
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" })
async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}
async function repository(path: string, files: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(files)) await put(join(path, name), text)
  git(path, "init", "-q", "-b", "main")
  git(path, "add", "-A")
  git(path, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init")
}

const HARNESSES = {
  claude: { reads: CLAUDE_VOCABULARY.concepts.instructions, via: "block" },
  codex: { reads: CODEX_VOCABULARY.concepts.instructions, via: "fallback-names" },
  opencode: { reads: OPENCODE_VOCABULARY.concepts.instructions, via: "instruction-paths" },
  grok: { reads: GROK_VOCABULARY.concepts.instructions, via: "block" },
  antigravity: { reads: ANTIGRAVITY_VOCABULARY.concepts.instructions, via: "block" },
  devin: { reads: DEVIN_VOCABULARY.concepts.instructions, via: "block" },
  cursor: { reads: CURSOR_VOCABULARY.concepts.instructions, via: "block" },
} as const satisfies Record<string, { reads: unknown; via: InstructionHandover }>
type Harness = keyof typeof HARNESSES

const files = new InstructionFiles(join(root, "home"))
async function reach(harness: Harness, cwd: string): Promise<InstructionReach> {
  return instructionReach(await files.around(cwd), HARNESSES[harness])
}
/** Everything a reach hands over, as one text: the block, and the files its switch takes, by path. */
const handed = (reach: InstructionReach) => [reach.block?.text ?? "", ...reach.paths, ...reach.fallbackNames].join("\n")

try {
  await mkdir(join(root, "home"))
  const org = join(root, "home", "org")
  const repo = join(org, "repo")
  await put(join(org, "CLAUDE.md"), "PARENT-CLAUDE\n")
  await repository(repo, {
    "CLAUDE.md": "@AGENTS.md\n\nROOT-CLAUDE: also see @docs/imported.md, and `@not/an/import.md` is code.\n",
    "AGENTS.md": "ROOT-AGENTS\n",
    "docs/imported.md": "IMPORT\n",
    "not/an/import.md": "CODE-PATH\n",
    ".gitignore": "CLAUDE.local.md\n",
    ".claude/rules/always.md": "CLAUDE-RULE\n",
    ".claude/rules/paths.md": "---\npaths:\n  - \"src/**\"\n---\nPATH-RULE\n",
    ".cursor/rules/r.mdc": "---\nalwaysApply: true\n---\nCURSOR-RULE\n",
    "sub/AGENTS.md": "NESTED-AGENTS\n",
    "sub/note.txt": "x\n",
  })
  await put(join(repo, "CLAUDE.local.md"), "LOCAL\n")

  // At the root, Claude Code reads it all itself, its imports too, the parent's CLAUDE.md included; not the other harnesses' rules.
  {
    const claude = await reach("claude", repo)
    assert.deepEqual([claude.fallbackNames, claude.paths], [[], []])
    const text = handed(claude)
    for (const read of ["ROOT-AGENTS", "IMPORT", "PARENT-CLAUDE", "CLAUDE-RULE", "LOCAL"]) assert.ok(!text.includes(read), `Claude reads ${read} itself`)
    assert.ok(text.includes("CURSOR-RULE"), "Cursor's always-on rule is handed over")
    assert.ok(text.includes(join(repo, "sub", "AGENTS.md")), "a subfolder's AGENTS.md, which Claude Code skips beside a CLAUDE.md, is named")
    assert.ok(!text.includes("paths.md"), "Claude Code applies its own rules for some paths")
  }
  // From a subfolder, Claude Code doesn't expand the root CLAUDE.md's imports: AGENTS.md and the import are handed over.
  {
    const text = handed(await reach("claude", join(repo, "sub")))
    assert.ok(text.includes("ROOT-AGENTS") && text.includes("IMPORT"), "the root CLAUDE.md's imports reach a Claude started in a subfolder")
    assert.ok(!text.includes("ROOT-CLAUDE"), "nothing Claude reads is handed over again")
    assert.ok(text.includes("NESTED-AGENTS"), "Claude Code skips every AGENTS.md in a project with a CLAUDE.md, the working directory's too")
  }
  // Codex reads AGENTS.md: CLAUDE.md's own words, its import, the parent's file and the rules are handed over; nested files named.
  {
    const codex = await reach("codex", repo)
    const text = handed(codex)
    assert.deepEqual(codex.fallbackNames, [], "the root has an AGENTS.md, so the fallback name would never be read")
    for (const read of ["ROOT-CLAUDE", "IMPORT", "PARENT-CLAUDE", "CLAUDE-RULE", "CURSOR-RULE", "LOCAL"]) assert.ok(text.includes(read), `Codex gets ${read}`)
    assert.ok(!text.includes("ROOT-AGENTS"), "AGENTS.md, which Codex reads, isn't quoted")
    assert.ok(text.includes(join(repo, "sub", "AGENTS.md")), "a folder's AGENTS.md below is named for Codex, which never reads it")
    assert.ok(!text.includes("CODE-PATH"), "a path in code is no import")
    assert.match(text, /Rules that apply only where they say: [^\n]*paths\.md \(for "src\/\*\*"\)/, "a rule for some paths is named with them, not quoted")
  }
  // OpenCode takes what it misses by path, in its own list, not quoted.
  {
    const opencode = await reach("opencode", repo)
    assert.ok(opencode.paths.includes(join(repo, "CLAUDE.md")) && opencode.paths.includes(join(repo, "docs", "imported.md")))
    assert.ok(!(opencode.block?.text ?? "").includes("ROOT-CLAUDE"), "a file OpenCode takes by path isn't quoted too")
    assert.ok(!(opencode.block?.text ?? "").includes("sub/AGENTS.md"), "OpenCode reads a folder's AGENTS.md below as it touches it")
  }
  // Grok skips what Git ignores: the person's CLAUDE.local.md is handed over; it reads CLAUDE.md and AGENTS.md both.
  {
    const text = handed(await reach("grok", repo))
    assert.ok(text.includes("LOCAL") && text.includes("IMPORT"))
    assert.ok(!text.includes("ROOT-CLAUDE") && !text.includes("ROOT-AGENTS") && !text.includes("CLAUDE-RULE"))
  }

  // A CLAUDE.md-only repository: Codex reads it through its own fallback name, agy quoted; OpenCode reads it itself.
  {
    const solo = join(root, "home", "solo")
    await repository(solo, { "CLAUDE.md": "ONLY-CLAUDE\n" })
    const codex = await reach("codex", solo)
    assert.deepEqual(codex.fallbackNames, ["CLAUDE.md"])
    assert.equal(codex.block, undefined, "nothing else to say")
    assert.deepEqual((await reach("opencode", solo)).paths, [], "OpenCode reads a CLAUDE.md where it finds no AGENTS.md")
    assert.ok(handed(await reach("antigravity", solo)).includes("ONLY-CLAUDE"))
    assert.ok(!handed(await reach("devin", solo)).includes("ONLY-CLAUDE"), "Devin reads CLAUDE.md itself")
  }

  // A worktree under another folder keeps its main checkout's parent CLAUDE.md, handed over even to Claude Code.
  {
    const worktree = join(root, "home", ".mako", "worktrees", "repo-1", "fin")
    git(repo, "worktree", "add", "-q", "-b", "fin", worktree)
    const text = handed(await reach("claude", worktree))
    assert.ok(text.includes("PARENT-CLAUDE"), "the parent folder's CLAUDE.md reaches a Fin's worktree")
    assert.ok(!text.includes("ROOT-AGENTS"), "the worktree's own files are Claude's to read")
  }

  // A project folder of repositories: each member's instructions, which Codex never reads from the folder, are handed over.
  {
    const codex = await reach("codex", org)
    assert.ok(handed(codex).includes("ROOT-CLAUDE") && handed(codex).includes("IMPORT"), "a member repository's CLAUDE.md reaches Codex at the folder")
    assert.deepEqual(codex.fallbackNames, ["CLAUDE.md"], "the folder's own CLAUDE.md, Codex reads by its fallback name")
    assert.ok(!handed(await reach("opencode", org)).includes("PARENT-CLAUDE"), "OpenCode reads the folder's CLAUDE.md, with no AGENTS.md up from it, whatever its members hold")
    const claude = handed(await reach("claude", org))
    assert.ok(!claude.includes("ROOT-") && !claude.includes("IMPORT"), "Claude Code reads a member's files as it touches them")
  }

  // Finishing a folder first must never give it precedence over an earlier member.
  {
    const group = join(root, "group")
    for (const name of ["first", "second", "third", "fourth", "fifth"]) {
      await mkdir(join(group, name, ".git"), { recursive: true })
      await put(join(group, name, "AGENTS.md"), name)
      await put(join(group, name, "CLAUDE.local.md"), name + "-local")
      await put(join(group, name, ".claude", "rules", "one.md"), name + "-rule")
    }
    const expected = (await readdir(group)).flatMap(name => [name, name + "-local", name + "-rule"])
    assert.deepEqual((await files.around(group)).files.map(file => file.text), expected)
  }

  // A harness that cuts long files: what it reads only in part is named; past the quote limit, a missed file is named, not quoted.
  {
    const long = join(root, "home", "long")
    await repository(long, { "AGENTS.md": `${"LONG ".repeat(QUOTE_LIMIT)}\n`, "CLAUDE.md": "@AGENTS.md\nCLAUDE-EXTRA\n" })
    const codex = handed(await reach("codex", long))
    assert.match(codex, /Loaded only in part here \(the harness cuts it at 32 KB\)[^\n]*long\/AGENTS\.md/)
    assert.ok(codex.includes("CLAUDE-EXTRA"))
    assert.ok(!handed(await reach("claude", long)).includes("LONG"), "Claude reads it whole at the root")
    await mkdir(join(long, "src"))
    const fromSub = handed(await reach("claude", join(long, "src")))
    assert.match(fromSub, /Too long to quote here; read what bears on your work: [^\n]*long\/AGENTS\.md \(\d+ KB\)/)
  }

  // A CLAUDE.md that links to AGENTS.md is one file: whoever reads either name has it, and nobody is handed it again.
  {
    const linked = join(root, "home", "linked")
    await repository(linked, { "AGENTS.md": "LINKED\n" })
    await symlink("AGENTS.md", join(linked, "CLAUDE.md"))
    // SAFETY: HARNESSES is a const object literal, so its own keys are exactly Harness.
    for (const harness of Object.keys(HARNESSES) as Harness[]) assert.ok(!handed(await reach(harness, linked)).includes("LINKED"), `${harness} reads the linked file itself`)
  }

  // A changed file is read again; an unchanged one isn't.
  {
    await put(join(repo, "docs", "imported.md"), "IMPORT-CHANGED\n")
    assert.ok(handed(await reach("codex", repo)).includes("IMPORT-CHANGED"))
  }
  console.log(`instruction reach: ${Object.keys(HARNESSES).length} harnesses; imports from a subfolder, a worktree's parent, a CLAUDE.md-only repository, a project folder's members, rules, ignored files, cuts and links`)
} finally {
  await rm(root, { recursive: true, force: true })
}
