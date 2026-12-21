// Native calls written for PowerShell, which Codex runs its lines in on Windows (`routeShellCall`).
// - Its words: quotes, backticks, here-strings, `&` and blocks, which read as Bash come apart into commands nobody ran.
// - `$env:MAKO_NATIVE=1;` opens what `MAKO_NATIVE=1` opens in Bash, and nothing it doesn't.
// - Each refusal gives the form its own shell takes, and that form works.
// - A line that only names a refused command, or runs one outside the Thread's folders, goes.
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/test-powershell-calls.ts
import assert from "node:assert/strict"
import { NATIVE_OVERRIDE, POWERSHELL_OVERRIDE, routeShellCall, setsOverride, type CallThread } from "@mako/host/contracts/native-calls"
import { powershellWords } from "@mako/host/contracts/powershell-words"
import { callGateAnswer, HookCall } from "@mako/host/harnesses/call-gate"

assert.deepEqual(
  powershellWords("git commit -m 'it''s; done' `\n  --file \"C:\\a b\\m.txt\"; & \"C:\\bin\\gh.exe\" pr view 2>&1 | Select -First 1 # note"),
  ["git", "commit", "-m", "it's; done", "--file", "C:\\a b\\m.txt", ";", "C:\\bin\\gh.exe", "pr", "view", "2>&1", "|", "Select", "-First", "1"],
)
assert.deepEqual(
  powershellWords("$m=@'\ndon't\ngit worktree add ../x\n'@\ngit commit -m $m"),
  ["$m=don't\ngit worktree add ../x", "\n", "git", "commit", "-m", "$m"],
  "a here-string is one word",
)
assert.deepEqual(powershellWords('echo "a `"b`" $(Get-Item "c d").Name" <# gh pr merge #> x'), ["echo", 'a "b" $(Get-Item "c d").Name', "x"])
assert.deepEqual(powershellWords("@''\n@'\nopen"), ["@", "\n", "open"], "an empty string isn't a here-string, and one left open runs to the end")

const worktree = "C:\\Users\\someone\\.mako\\worktrees\\proj\\fix"
const main = "C:\\Users\\someone\\proj"
const inWorktree: CallThread = { folder: worktree, worktree, main, recipe: { kind: "ready", processes: ["web"] }, computer: true, shell: "powershell" }
const inMain: CallThread = { folder: main, recipe: { kind: "ready", processes: ["web"] }, computer: true, shell: "powershell" }
/** The same Thread in a harness that doesn't say which shell it runs on Windows. */
const unsaid = (thread: CallThread): CallThread => ({ ...thread, shell: "unknown" })

const route = (command: string, thread = inWorktree, cwd = thread.folder) => routeShellCall(thread, { command, ...cwd && { cwd } })
const rule = (command: string, thread?: CallThread, cwd?: string) => {
  const found = route(command, thread, cwd)
  return found.kind === "allow" ? "allow" : `${found.kind} ${found.rule}`
}
/** A line on its own, and inside the shell Codex reports it in, quoted for `sh` as Codex quotes it. */
const wrapped = (line: string) => {
  const quoted = `'${line.replaceAll("'", `'\\''`)}'`
  return [line, `powershell.exe -NoProfile -Command ${quoted}`, `"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoLogo -Command ${quoted}`]
}

// The override, however it is spaced, quoted and cased.
for (const form of ["$env:MAKO_NATIVE=1;", "$env:MAKO_NATIVE = 1;", "$env:MAKO_NATIVE='1';", '$env:MAKO_NATIVE = "1" ;', "$Env:mako_native=1\n", "${env:MAKO_NATIVE}=1;", "git status; $env:MAKO_NATIVE=1;"]) {
  assert.ok(setsOverride(form), form)
  for (const thread of [inWorktree, unsaid(inWorktree)]) for (const [command, expected] of [
    ["gh pr merge 5", "allow"],
    ['claude.exe -p "review this"', "allow"],
    ["git worktree add ../x", "deny git-worktree-add"],
    ["gh pr checks 5 --watch", "deny gh-watch"],
    ["sleep 120", "deny long-sleep"],
  ] as const) for (const line of wrapped(`${form} ${command}`)) assert.equal(rule(line, thread), expected, line)
}
for (const line of [
  ...wrapped("gh pr merge 5"),
  "$env:MAKO_NATIVE=0; gh pr merge 5",
  "$env:OTHER=1; gh pr merge 5",
  "gh pr merge 5; $env:MAKO_NATIVE=1",
  '& "C:\\Program Files\\GitHub CLI\\gh.exe" pr merge 5',
  "$out = gh pr merge 5",
  "if ($?) {gh pr merge 5}",
]) assert.equal(rule(line), "deny gh-pr-merge", line)

// Each refusal gives the form its own shell takes, and taken at its word that form works.
const refusal = (command: string, thread: CallThread) => {
  const found = route(command, thread)
  assert.ok(found.kind === "deny", command)
  return found.message
}
for (const command of ["gh pr merge 5", 'codex exec "port it"']) {
  const message = refusal(command, inWorktree)
  assert.ok(message.includes(`starting with \`${POWERSHELL_OVERRIDE}\`.`) && !message.includes(`with ${NATIVE_OVERRIDE}`), message)
  assert.equal(rule(`${/starting with `([^`]+)`/.exec(message)?.[1]} ${command}`), "allow")
  const either = refusal(command, unsaid(inWorktree))
  assert.ok(either.includes(`starting with \`${POWERSHELL_OVERRIDE}\` in PowerShell, or with ${NATIVE_OVERRIDE} in Bash.`), either)
  assert.ok(refusal(command, { ...inWorktree, shell: "posix" }).includes(`starting with ${NATIVE_OVERRIDE}.`), "Claude's Bash on Windows is Git Bash")
}
assert.ok(!refusal("git worktree add ../x", inWorktree).includes("MAKO_NATIVE"), "a worktree's offers none")

// Folders as Windows writes them, whichever way.
for (const line of [
  "git switch -c fix",
  "Set-Location .\\packages; git switch -c fix",
  "cd C:/Users/Someone/PROJ/src; git switch -c fix",
  `git -C "${main}" switch -c fix`,
  "Push-Location C:\\scratch; Pop-Location; git switch -c fix",
]) assert.equal(rule(line, inMain), "deny git-new-branch-in-checkout", line)
assert.equal(rule("git.exe worktree add ../x", inWorktree, `${worktree}\\packages\\host`), "deny git-worktree-add", "a folder inside the worktree")

// Lines that only name a refused command, or run one somewhere else, go.
for (const line of [
  "git commit -m @'\nSay how to merge\n\ngh pr merge 5\ngit worktree add ../x isn't for this\n'@",
  "@\"\nsleep 600\ncodex exec \"port it\"\n\"@ | Set-Content notes.md",
  "Select-String -Path docs\\*.md -Pattern 'gh pr merge|git worktree add'",
  "rg -n 'gh pr merge' docs; if ($LASTEXITCODE -ne 0) { Write-Output 'no \"gh pr merge\" here' }",
  "Write-Output 'it''s fine; gh pr merge 5'",
  "# gh pr merge 5\ngit status",
  "$note = 'gh pr merge 5'; $note",
  "Set-Location C:\\scratch\\copy; git worktree add ../x; git switch -c fix",
  "Push-Location D:/scratch/copy\ngit switch -c fix\nPop-Location\ngit status",
  "git -C C:/scratch/copy worktree add ../x",
  "git worktree list | Select-String fix",
  "git checkout -- src\\a.ts; git log -1 --format='%an'",
  "foreach ($f in Get-ChildItem *.json) { Get-Content $f.FullName | ConvertFrom-Json | Select-Object -First 1 }",
  "for ($i = 0; $i -lt 5; $i++) { if (Test-Path out.txt) { break }; Write-Host $i }",
  "Start-Sleep -Milliseconds 500; Get-Process node | Where-Object { $_.CPU -gt 10 }",
  "$base=& $python -c \"import sys; print(sys.base_prefix)\"; & $python -m unittest; exit $LASTEXITCODE",
  "Get-Command claude, codex | Select-Object Source; codex --version; claude mcp list",
  "Get-Content build.log -Tail 20 | & { process { $_ } }",
]) for (const thread of [inMain, unsaid(inMain)]) assert.equal(rule(line, thread), "allow", line)

// The gate a hook posts to answers in the Thread's shell; words a hook gave apart are quoted for `sh` as they're joined.
const gate = (command: string | string[]) =>
  String(callGateAnswer("before", HookCall.parse({ tool_name: "Bash", tool_input: { command }, cwd: worktree }), inWorktree, "c").reason ?? "")
assert.ok(gate("gh pr merge 5").includes(POWERSHELL_OVERRIDE))
assert.equal(gate(`${POWERSHELL_OVERRIDE} gh pr merge 5`), "")
assert.equal(gate(["powershell.exe", "-Command", `${POWERSHELL_OVERRIDE} gh pr merge 5 --body 'it''s done'`]), "")
assert.ok(gate(["powershell.exe", "-Command", "gh pr merge 5 --body 'it''s done'"]).includes("pull_request_merge"))

console.log("PASS: PowerShell lines are read as PowerShell, and a refusal's own form opens it")
