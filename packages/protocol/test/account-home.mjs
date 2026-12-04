import assert from "node:assert/strict"
import { test } from "node:test"
import { AccountHomeAnswerSchema, AccountHomeFilesSchema, AccountHomeSchema, GLOBAL_INSTRUCTION_BYTES, MachineHomeSchema, accountHomePath, globalInstructionPath, homeDigest } from "../dist/account-home.js"

const file = (path, text = "Be brief.") => ({ path, text })

test("a file goes only to a Markdown path under a harness's own folder", () => {
  assert.ok(globalInstructionPath(".claude/CLAUDE.md"))
  assert.ok(globalInstructionPath(".claude/rules/tests.md"))
  assert.ok(!globalInstructionPath(".ssh/config.md"), "not a harness's folder")
  assert.ok(!globalInstructionPath(".claude/../.ssh/id.md"))
  assert.ok(!globalInstructionPath("/Users/me/.claude/CLAUDE.md"))
  assert.ok(!globalInstructionPath(".claude/settings.json"))
  assert.equal(accountHomePath("u 1"), "/v1/accounts/u%201/home-instructions")
})

test("the account takes nothing past the limits or outside the harnesses' folders", () => {
  assert.ok(AccountHomeFilesSchema.safeParse([file(".claude/CLAUDE.md"), file(".codex/AGENTS.md")]).success)
  assert.ok(!AccountHomeFilesSchema.safeParse([file(".zshrc.md")]).success)
  const big = "x".repeat(60 * 1024)
  const many = Array.from({ length: 5 }, (_, at) => file(`.claude/rules/r${at}.md`, big))
  assert.ok(5 * big.length > GLOBAL_INSTRUCTION_BYTES)
  assert.ok(!AccountHomeFilesSchema.safeParse(many).success, "past 256 KiB in all")
  assert.ok(!AccountHomeFilesSchema.safeParse(Array.from({ length: 65 }, (_, at) => file(`.claude/rules/r${at}.md`))).success, "past 64 files")
  assert.ok(!AccountHomeSchema.safeParse({ files: [], at: 1, sha256: "x" }).success)
  assert.ok(AccountHomeAnswerSchema.safeParse({ kept: null }).success)
  assert.ok(MachineHomeSchema.safeParse({ files: [file(".grok/GROK.md")], at: 2 }).success)
})

test("a set's digest is the same in any order, and differs when a file does", async () => {
  const one = await homeDigest([file(".claude/CLAUDE.md", "a"), file(".codex/AGENTS.md", "b")])
  assert.equal(one, await homeDigest([file(".codex/AGENTS.md", "b"), file(".claude/CLAUDE.md", "a")]))
  assert.notEqual(one, await homeDigest([file(".claude/CLAUDE.md", "a"), file(".codex/AGENTS.md", "c")]))
  assert.match(one, /^[0-9a-f]{64}$/)
})
