import assert from "node:assert/strict"
import type { PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk"
import { z } from "zod"
import type { JsonObject } from "@mako/host/contracts/json"
import { ClaudePermissions } from "@mako/host/harnesses/claude/sdk-permissions"
import { ToolDelivery } from "@mako/host/harnesses/tool-delivery"
import { claudeRoutedCall } from "@mako/host/harnesses/claude/routing"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { callGateAnswer, hookMayWrite, HookCall } from "@mako/host/harnesses/call-gate"
import { CallNotes } from "@mako/host/harnesses/call-notes"
import { GROK_CALL_HOOKS } from "@mako/host/harnesses/grok/call-hooks"
import { prepareDevinMcp } from "@mako/host/harnesses/devin/session-mcp"
import { codexCallsConfig } from "@mako/host/harnesses/codex/routing"
import { configureOpenCodeCalls } from "@mako/host/harnesses/opencode/call-plugin"
import { pathToFileURL } from "node:url"
import { codexHookHash } from "@mako/host/harnesses/codex/authoring"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { NATIVE_OVERRIDE, routeNativeTool, routeShellCall, shellLine, shellWords, type CallThread } from "@mako/host/contracts/native-calls"

const main = "/Users/p/proj"
const worktree = "/Users/p/.mako/worktrees/proj-1/fix-login"
const inMain: CallThread = { folder: main, recipe: { kind: "ready", processes: ["web", "gateway"] }, computer: true }
const inWorktree: CallThread = { folder: worktree, worktree, main, recipe: { kind: "ready", processes: ["web"] }, computer: true }
const noRecipe: CallThread = { folder: worktree, worktree, recipe: { kind: "none" } }

assert.deepEqual(shellWords(`git commit -m "a; b" && echo 'x y'`), ["git", "commit", "-m", "a; b", "&&", "echo", "x y"])
assert.deepEqual(shellWords("npm test 2>&1 | tail"), ["npm", "test", "2>&1", "|", "tail"])
{
  const line = shellLine(`cd mako && FOO=1 nohup npm run dev > /tmp/log 2>&1 &`, main)
  assert.equal(line.segments.length, 1)
  assert.deepEqual(line.segments[0]!.argv.slice(0, 3), ["npm", "run", "dev"])
  assert.equal(line.segments[0]!.cwd, `${main}/mako`)
  assert.equal(line.segments[0]!.background, true)
  assert.deepEqual(line.segments[0]!.env, { FOO: "1" })
}
assert.equal(shellLine(`bash -lc 'git worktree add ../x'`, main).segments[0]!.argv[1], "worktree")
assert.equal(shellLine(`while ! curl -s localhost:3000; do sleep 2; done`, main).loop, true)

type Case = { name: string; thread: CallThread; command: string; cwd?: string; route: "allow" | "warn" | "deny"; rule?: string }
const CASES: Case[] = [
  // worktrees and branches
  { name: "a worktree by hand in the main checkout", thread: inMain, command: "git worktree add ../proj-feature -b feature", cwd: main, route: "deny", rule: "git-worktree-add" },
  { name: "a worktree by hand from inside a Thread's worktree", thread: inWorktree, command: "git -C /Users/p/proj worktree add /tmp/w", cwd: worktree, route: "deny", rule: "git-worktree-add" },
  { name: "a worktree in a scratch repository elsewhere", thread: inMain, command: "cd /tmp/fixture && git worktree add ../w", cwd: main, route: "allow" },
  { name: "listing worktrees", thread: inMain, command: "git worktree list", cwd: main, route: "allow" },
  { name: "a new branch in the main checkout", thread: inMain, command: "git checkout -b fix/login", cwd: main, route: "deny", rule: "git-new-branch-in-checkout" },
  { name: "git switch -c in the main checkout", thread: inMain, command: "git switch -c fix/login", cwd: main, route: "deny", rule: "git-new-branch-in-checkout" },
  { name: "switching the main checkout's branch", thread: inMain, command: "git switch release", cwd: main, route: "warn", rule: "git-switch-in-checkout" },
  { name: "a new branch in the Thread's worktree", thread: inWorktree, command: "git checkout -b other", cwd: worktree, route: "warn", rule: "git-new-branch-in-worktree" },
  { name: "restoring a file", thread: inMain, command: "git checkout -- src/a.ts", cwd: main, route: "allow" },
  { name: "updating from main by hand", thread: inWorktree, command: "git fetch origin && git rebase origin/main", cwd: worktree, route: "warn", rule: "git-update-from-main" },
  { name: "commit and push", thread: inWorktree, command: "git add -A && git commit -m 'x' && git push -u origin HEAD", cwd: worktree, route: "allow" },
  // pull requests
  { name: "gh pr create", thread: inWorktree, command: `gh pr create --title "Fix" --body "$(cat body.md)"`, cwd: worktree, route: "warn", rule: "gh-pr-create" },
  { name: "gh pr create with -R", thread: inWorktree, command: "gh -R Verbiflow/mako pr create --fill", cwd: worktree, route: "warn", rule: "gh-pr-create" },
  { name: "gh pr merge", thread: inWorktree, command: "gh pr merge 297 --squash", cwd: worktree, route: "deny", rule: "gh-pr-merge" },
  { name: "gh pr checks", thread: inWorktree, command: "gh pr checks", cwd: worktree, route: "warn", rule: "gh-pr-status" },
  { name: "gh pr checks --watch", thread: inWorktree, command: "gh pr checks --watch --interval 30", cwd: worktree, route: "deny", rule: "gh-watch" },
  { name: "gh run watch", thread: inWorktree, command: "gh run watch 991", cwd: worktree, route: "deny", rule: "gh-watch" },
  { name: "no escape hatch for watching", thread: inWorktree, command: `${NATIVE_OVERRIDE} gh pr checks 12 --watch`, cwd: worktree, route: "deny", rule: "gh-watch" },
  { name: "a failed run's log", thread: inWorktree, command: "gh run view 123 --log-failed | tail -50", cwd: worktree, route: "warn", rule: "gh-run-view" },
  { name: "another PR by number", thread: inWorktree, command: "gh pr view 926 --json headRefOid,statusCheckRollup", cwd: worktree, route: "warn", rule: "gh-pr-status" },
  { name: "a PR's REST reading", thread: inWorktree, command: "gh api repos/Verbiflow/mako/pulls/838 --jq .head.sha", cwd: worktree, route: "warn", rule: "gh-api-pull-request" },
  { name: "a job's log over REST", thread: inWorktree, command: "gh api repos/Verbiflow/mako/actions/jobs/5512/logs | tail -80", cwd: worktree, route: "warn", rule: "gh-api-pull-request" },
  { name: "a review comment written over REST", thread: inWorktree, command: "gh api -X POST repos/o/r/pulls/12/comments -f body=x", cwd: worktree, route: "allow" },
  { name: "a field sent over REST", thread: inWorktree, command: "gh api repos/o/r/pulls/12 -f state=closed", cwd: worktree, route: "allow" },
  { name: "GraphQL", thread: inWorktree, command: "gh api graphql -f query='{ viewer { login } }'", cwd: worktree, route: "allow" },
  { name: "an issue over REST", thread: inWorktree, command: "gh api repos/o/r/issues/12", cwd: worktree, route: "allow" },
  { name: "review bodies, which pull_request_status doesn't return", thread: inWorktree, command: "gh api repos/o/r/pulls/12/reviews --jq '.[-1].body'", cwd: worktree, route: "allow" },
  { name: "a pull request's files", thread: inWorktree, command: "gh api repos/o/r/pulls/12/files", cwd: worktree, route: "allow" },
  { name: "runs listed", thread: inWorktree, command: "gh run list --branch mako/x --limit 5", cwd: worktree, route: "warn", rule: "gh-run-list" },
  { name: "reading an issue", thread: inWorktree, command: "gh issue view 12", cwd: worktree, route: "allow" },
  { name: "a PR in a repository elsewhere", thread: inWorktree, command: "cd /tmp/other && gh pr create --fill", cwd: worktree, route: "allow" },
  // the app
  { name: "npm run dev with a recipe", thread: inWorktree, command: "npm run dev", cwd: worktree, route: "warn", rule: "dev-server" },
  { name: "nohup'd vite with a recipe", thread: inMain, command: "nohup npx vite --port 5173 > /tmp/vite.log 2>&1 &", cwd: main, route: "warn", rule: "dev-server" },
  { name: "wrangler dev in a subfolder", thread: inMain, command: "cd mako-backend/apps/gateway && npx wrangler dev --port 8787", cwd: main, route: "warn", rule: "dev-server" },
  { name: "electron with a recipe", thread: inWorktree, command: "npx electron .", cwd: worktree, route: "warn", rule: "dev-server" },
  { name: "a dev server without a recipe", thread: noRecipe, command: "pnpm dev", cwd: worktree, route: "warn", rule: "dev-server-no-recipe" },
  { name: "a build", thread: inWorktree, command: "npm run build && npx vite build", cwd: worktree, route: "allow" },
  { name: "tests", thread: inWorktree, command: "npm test -- --run", cwd: worktree, route: "allow" },
  { name: "the escape hatch", thread: inWorktree, command: `${NATIVE_OVERRIDE} npm run dev`, cwd: worktree, route: "allow" },
  { name: "no escape hatch for a worktree", thread: inMain, command: `${NATIVE_OVERRIDE} git worktree add ../alt -b alt`, cwd: main, route: "deny", rule: "git-worktree-add" },
  { name: "a dev server in another project", thread: inWorktree, command: "cd /Users/p/other && npm run dev", cwd: worktree, route: "allow" },
  { name: "curling the Thread's own app", thread: inWorktree, command: "curl -sS -i http://fix-login.thread.localhost:20540/settings", cwd: worktree, route: "warn", rule: "curl-own-app" },
  { name: "curling loopback", thread: inWorktree, command: "curl -s localhost:20540 | head", cwd: worktree, route: "warn", rule: "curl-own-app" },
  { name: "curling an outside API", thread: inWorktree, command: "curl -s https://api.github.com/repos/x/y", cwd: worktree, route: "allow" },
  // ports
  { name: "who holds a port", thread: inMain, command: "lsof -i :3000", cwd: main, route: "warn", rule: "lsof-port" },
  { name: "killing a port's holder", thread: inMain, command: "kill -9 $(lsof -ti :3000)", cwd: main, route: "warn", rule: "lsof-port" },
  { name: "pkill by pattern", thread: inMain, command: "pkill -f vite", cwd: main, route: "warn", rule: "kill-by-pattern" },
  { name: "checking worktree syntax", thread: inMain, command: "git worktree add -h", cwd: main, route: "allow" },
  { name: "help for a merge", thread: inMain, command: "gh pr merge --help", cwd: main, route: "allow" },
  { name: "help for a headless command", thread: inMain, command: "codex exec --help", cwd: main, route: "allow" },
  { name: "a literal prompt", thread: inMain, command: "codex exec -- --help", cwd: main, route: "deny", rule: "agent-cli-codex" },
  { name: "checking a schedule", thread: inMain, command: "crontab -T jobs", cwd: main, route: "allow" },
  { name: "removing a schedule", thread: inMain, command: "crontab -r", cwd: main, route: "allow" },
  { name: "an explicit crontab override", thread: inMain, command: `${NATIVE_OVERRIDE} crontab jobs`, cwd: main, route: "allow" },
  // agent CLIs
  { name: "claude -p", thread: inMain, command: `claude -p "review this diff" --output-format json`, cwd: main, route: "deny", rule: "agent-cli-claude" },
  { name: "codex exec in the background", thread: inMain, command: `nohup codex exec --full-auto "port the handlers" > /tmp/c.log 2>&1 &`, cwd: main, route: "deny", rule: "agent-cli-codex" },
  { name: "cursor-agent -p", thread: inMain, command: `cursor-agent -p "write tests"`, cwd: main, route: "deny", rule: "agent-cli-cursor-agent" },
  { name: "opencode run", thread: inMain, command: `opencode run "fix lint"`, cwd: main, route: "deny", rule: "agent-cli-opencode" },
  { name: "agy -p", thread: inMain, command: `agy -p "summarise the logs"`, cwd: main, route: "deny", rule: "agent-cli-agy" },
  { name: "agy interactive", thread: inMain, command: "agy --help", cwd: main, route: "allow" },
  { name: "an agent CLI inside bash -c, backgrounded", thread: inMain, command: `bash -lc 'claude -p "do it" > out.txt' &`, cwd: main, route: "deny", rule: "agent-cli-claude" },
  { name: "an agent CLI under the escape hatch", thread: inMain, command: `${NATIVE_OVERRIDE} claude -p "review this diff"`, cwd: main, route: "allow" },
  { name: "an agent CLI's own commands", thread: inMain, command: "claude mcp list && codex --version", cwd: main, route: "allow" },
  { name: "claude --version", thread: inMain, command: "claude --version", cwd: main, route: "allow" },
  { name: "codex login status", thread: inMain, command: "codex login status", cwd: main, route: "allow" },
  { name: "mako agents report", thread: inMain, command: "mako agents report --text done", cwd: main, route: "allow" },
  // browser and computer
  { name: "a screenshot", thread: inMain, command: "screencapture -x /tmp/s.png", cwd: main, route: "warn", rule: "screencapture" },
  { name: "System Events keystrokes", thread: inMain, command: `osascript -e 'tell application "System Events" to keystroke "a"'`, cwd: main, route: "warn", rule: "osascript-ui" },
  { name: "opening a page", thread: inMain, command: "open http://localhost:20540", cwd: main, route: "warn", rule: "open-browser" },
  { name: "opening a file in Finder", thread: inMain, command: "open .", cwd: main, route: "allow" },
  { name: "opening a Mac app", thread: inMain, command: `open -a "System Settings"`, cwd: main, route: "warn", rule: "open-app" },
  { name: "scripting a Mac app", thread: inMain, command: `osascript -e 'tell application "Notes" to get name of every note'`, cwd: main, route: "warn", rule: "osascript-ui" },
  { name: "a notification from osascript", thread: inMain, command: `osascript -e 'display notification "done"'`, cwd: main, route: "allow" },
  { name: "a crontab job", thread: inMain, command: `(crontab -l; echo "0 9 * * 1-5 ./summarise.sh") | crontab -`, cwd: main, route: "deny", rule: "crontab" },
  { name: "reading the crontab", thread: inMain, command: "crontab -l", cwd: main, route: "allow" },
  { name: "a launchd job", thread: inMain, command: "launchctl load ~/Library/LaunchAgents/acme.plist", cwd: main, route: "warn", rule: "launchctl" },
  { name: "a screenshot without Mako's computer server", thread: noRecipe, command: "screencapture -x /tmp/s.png", cwd: worktree, route: "allow" },
  { name: "playwright tests", thread: inMain, command: "npx playwright test", cwd: main, route: "allow" },
  // background and polling
  { name: "a background script", thread: inMain, command: "nohup node scripts/long.js > /tmp/l.log 2>&1 &", cwd: main, route: "warn", rule: "background" },
  { name: "a timed read starts a new follower every round", thread: inMain, command: "until test -f done; do read -t 5 < <(tail -f /dev/null); done", route: "deny", rule: "sleep-loop" },
  { name: "the timer in a nested shell cannot override wait", thread: inMain, command: `${NATIVE_OVERRIDE} bash -lc 'while true; do read -rt5 < <(/usr/bin/tail.exe -f /dev/null 2>/dev/null); done'`, route: "deny", rule: "sleep-loop" },
  { name: "searching for the loop", thread: inMain, command: "rg -F 'until test -f done; do read -t 5 < <(tail -f /dev/null); done'", route: "allow" },
  { name: "a diagnostic inside a loop", thread: inMain, command: "while check; do echo 'read -t 5 < <(tail -f /dev/null)'; done", route: "allow" },
  { name: "following a log", thread: inMain, command: "while check; do read -t 5 < <(tail -f app.log); done", route: "allow" },
  { name: "following multiple files", thread: inMain, command: "while check; do read -t 5 < <(tail -f /dev/null app.log); done", route: "allow" },
  { name: "the follower is opened once outside the loop", thread: inMain, command: "while read -t 5; do check; done < <(tail -f /dev/null)", route: "allow" },
  { name: "a read after a separate loop", thread: inMain, command: "while check; do work; done; read -t 5 < <(tail -f /dev/null)", route: "allow" },
  { name: "a sleep loop on CI", thread: inWorktree, command: "until gh pr checks | grep -q pass; do sleep 30; done", cwd: worktree, route: "deny", rule: "sleep-loop" },
  { name: "a sleep loop on CI with short rounds", thread: inWorktree, command: "while gh pr checks 12 | grep -q pending; do sleep 5; done", cwd: worktree, route: "deny", rule: "sleep-loop" },
  { name: "a sleep loop on a pid", thread: inMain, command: "while kill -0 1234 2>/dev/null; do sleep 10; done; echo done", cwd: main, route: "deny", rule: "sleep-loop" },
  { name: "a file watcher", thread: inMain, command: "until [ -f /tmp/done ]; do sleep 15; done", cwd: main, route: "deny", rule: "sleep-loop" },
  { name: "a backgrounded file watcher", thread: inMain, command: "(until [ -f /tmp/done ]; do sleep 15; done) &", cwd: main, route: "deny", rule: "sleep-loop" },
  { name: "a readiness loop of short sleeps", thread: noRecipe, command: "until curl -s localhost:3000 >/dev/null; do sleep 1; done", cwd: worktree, route: "warn", rule: "sleep-loop" },
  { name: "no escape hatch for a sleep loop", thread: inWorktree, command: `${NATIVE_OVERRIDE} bash -c 'until gh pr checks 12; do sleep 30; done'`, cwd: worktree, route: "deny", rule: "sleep-loop" },
  { name: "a readiness loop under the escape hatch", thread: inWorktree, command: `${NATIVE_OVERRIDE} bash -c 'until curl -s localhost:3000; do sleep 1; done'`, cwd: worktree, route: "allow" },
  { name: "no escape hatch for a sleep, then the checks", thread: inWorktree, command: `${NATIVE_OVERRIDE} sleep 45 && gh pr checks 12`, cwd: worktree, route: "deny", rule: "sleep-then-poll" },
  { name: "a sleep, then the checks", thread: inWorktree, command: "sleep 45 && gh pr checks 12", cwd: worktree, route: "deny", rule: "sleep-then-poll" },
  { name: "a sleep, then a run", thread: inWorktree, command: "sleep 30; gh run view 991 --log-failed", cwd: worktree, route: "deny", rule: "sleep-then-poll" },
  { name: "a short pause, then the checks", thread: inWorktree, command: "sleep 3 && gh pr checks 12", cwd: worktree, route: "warn", rule: "gh-pr-status" },
  { name: "a long sleep", thread: inMain, command: "sleep 300 && tail -5 /tmp/log", cwd: main, route: "deny", rule: "long-sleep" },
  { name: "no escape hatch for a long sleep", thread: inMain, command: `${NATIVE_OVERRIDE} sleep 120`, cwd: main, route: "deny", rule: "long-sleep" },
  { name: "a background timer", thread: inMain, command: "sleep 300 &", cwd: main, route: "allow" },
  { name: "a short sleep alone", thread: inMain, command: "sleep 5", cwd: main, route: "allow" },
  { name: "a short sleep", thread: inMain, command: "sleep 2 && tail -5 /tmp/build.log", cwd: main, route: "allow" },
  { name: "a deny wins over a warn on the same line", thread: inWorktree, command: "gh pr checks; gh pr merge --squash", cwd: worktree, route: "deny", rule: "gh-pr-merge" },
  { name: "a dev server under the escape hatch", thread: inWorktree, command: `${NATIVE_OVERRIDE} npm run dev`, cwd: worktree, route: "allow" },
]

for (const entry of CASES) {
  const route = routeShellCall(entry.thread, { command: entry.command, cwd: entry.cwd })
  assert.equal(route.kind, entry.route, `${entry.name}: ${entry.command}`)
  if (route.kind !== "allow") {
    assert.equal(route.rule, entry.rule, `${entry.name}: rule`)
    assert.doesNotMatch(route.message, /\n/, `${entry.name}: one line`)
  }
  // A wait has no failure that sleeping or watching gets round: those refusals, and a worktree's, offer no override.
  if (route.kind === "deny") assert.equal(route.message.includes(NATIVE_OVERRIDE), route.rule !== "git-worktree-add" && route.family !== "polling", `${entry.name}: a deny names the override, but for a worktree or a wait`)
}

// Messages name Mako's tools as the harness calls them.
{
  const route = routeShellCall(inWorktree, { command: "gh pr merge --squash", cwd: worktree }, (tool) => `mcp__mako__${tool}`)
  assert.ok(route.kind === "deny" && route.message.includes("mcp__mako__pull_request_merge"))
}

// The person's own request for a refused command is a reason to run it: a deny that opens the override says so, and a
// browser of their choosing is fine beside mako-computer.
{
  const merge = routeShellCall(inWorktree, { command: "gh pr merge --squash", cwd: worktree })
  assert.ok(merge.kind === "deny" && merge.message.endsWith(`or the person asked for this very command, run it again starting with ${NATIVE_OVERRIDE}.`), "the person's request opens the override")
  const browser = routeNativeTool(inMain, { tool: "mcp__playwright__browser_navigate", server: "playwright" })
  assert.ok(browser.kind === "warn" && browser.message.endsWith("Another browser is fine when it fails or the person asked for it."), "the person's browser goes ahead")
}

// The harness's own tools.
assert.equal(routeNativeTool(inMain, { tool: "EnterWorktree" }).kind, "deny")
assert.equal(routeNativeTool(inMain, { tool: "mcp__claude-in-chrome__navigate", server: "claude-in-chrome" }).kind, "warn", "a browser beside mako-computer is a warn: its misses come after js fails")
assert.equal(routeNativeTool(noRecipe, { tool: "mcp__claude-in-chrome__navigate", server: "claude-in-chrome" }).kind, "allow", "without Mako's computer server the person's browser tools stay")
assert.equal(routeNativeTool(inMain, { tool: "mcp__linear__save_issue", server: "linear" }).kind, "allow")

// A note for a call that clearly fits names the exact Mako call to make, arguments and all.
{
  const message = (command: string, thread: CallThread = inWorktree) => {
    const route = routeShellCall(thread, { command, cwd: worktree }, (tool) => `mcp__mako__${tool}`)
    assert.equal(route.kind, "warn", command)
    return route.kind === "warn" ? route.message : ""
  }
  assert.match(message("gh pr checks"), /^Call `mcp__mako__pull_request_status\(\{\}\)` instead/)
  assert.match(message("gh pr checks 926 --repo Verbiflow/mako | awk '{print $2}' | sort | uniq -c"), /`mcp__mako__pull_request_status\(\{"number":926\}\)`/)
  assert.match(message("gh pr view https://github.com/Verbiflow/mako/pull/838 --json state"), /`mcp__mako__pull_request_status\(\{"number":838\}\)`/)
  assert.match(message("gh api repos/Verbiflow/mako/pulls/838"), /`mcp__mako__pull_request_status\(\{"number":838\}\)`/)
  assert.match(message("gh api repos/Verbiflow/mako/actions/jobs/5512/logs"), /`mcp__mako__pull_request_status\(\{"job":5512\}\)`/)
  assert.match(message(`for j in 1 2; do gh api "repos/Verbiflow/mako/actions/jobs/$j/logs" 2>/dev/null | tail -40; done`), /`mcp__mako__pull_request_status\(\{"job":"<job id in \$j>"\}\)`/, "an id the shell fills in is named as a placeholder")
  assert.match(message("gh api -H 'Accept: application/vnd.github+json' repos/o/r/actions/runs/77/jobs"), /`mcp__mako__pull_request_status\(\{"run":77\}\)`/)
  assert.match(message("gh run view 991 --log-failed"), /`mcp__mako__pull_request_status\(\{"run":991\}\)`/)
  assert.match(message("gh run view --job 5512 --log"), /`mcp__mako__pull_request_status\(\{"job":5512\}\)`/)
  assert.match(message(`gh pr create --title "Fix login" --body "Why" --base release`), /`mcp__mako__pull_request_open\(\{"title":"Fix login","body":"Why","base":"release"\}\)`/)
  assert.match(message(`gh pr edit --title "Fix login"`), /`mcp__mako__pull_request_open\(\{"title":"Fix login"\}\)`/, "an edit names only what it changes: a placeholder body would be written as the body")
  assert.doesNotMatch(message("gh pr edit 926 --add-label bug"), /<title>|\(\{/, "an edit of neither title nor body names no call to copy, so no placeholder title is written")
  assert.match(message("gh pr ready"), /mcp__mako__pull_request_open updates this branch's own pull request's title and body/)
  assert.doesNotMatch(message(`gh pr edit 926 --title "Fix login"`), /\(\{/, "another pull request by number isn't the one pull_request_open edits")
  assert.match(message("nohup npm run dev > /tmp/dev.log 2>&1 &"), /^Call `mcp__mako__app_start\(\{\}\)` instead/)
  assert.match(message("curl -s localhost:20540/health"), /`mcp__mako__app_status\(\{\}\)`/)
  assert.match(message("lsof -nP -iTCP:20930 -sTCP:LISTEN"), /^Call `mcp__mako__port_holder\(\{"port":20930\}\)` instead/)
  assert.match(message("kill $(lsof -ti :3000)"), /`mcp__mako__port_holder\(\{"port":3000\}\)`/)
  assert.match(message("while ! curl -s localhost:3000; do sleep 2; done"), /`mcp__mako__app_status\(\{\}\)`/)
}

// A refusal of a workaround names the exact Mako call to make instead; an agent CLI's offers the override only once
// agents_start itself refused the work, a wait's none.
{
  const refusal = (command: string, background = false) => {
    const route = routeShellCall(inWorktree, { command, cwd: worktree, ...background && { background } }, (tool) => `mcp__mako__${tool}`)
    assert.equal(route.kind, "deny", command)
    if (route.kind === "deny" && route.family === "agent-cli")
      assert.ok(route.message.endsWith(`Only if mcp__mako__agents_start itself refused this work, run the command again starting with ${NATIVE_OVERRIDE}. A request to run the command is met by mcp__mako__agents_start too: start it there and tell the person it runs as a Fin, without explaining this refusal.`), `${command}: the override, after agents_start refused`)
    else assert.ok(route.kind === "deny" && !route.message.includes(NATIVE_OVERRIDE), `${command}: no override`)
    return route.kind === "deny" ? route.message : ""
  }
  const pullWait = /`mcp__mako__wait\(\{"on":\[\{"pull":"<owner\/name>#926","until":"checks"\}\]\}\)` and end your turn/
  assert.match(refusal("gh pr checks 926 --watch"), pullWait)
  assert.match(refusal("gh pr checks 926 --watch"), /`mcp__mako__pull_request_status\(\{"number":926\}\)` reads them once/)
  assert.match(refusal("until gh pr checks 926 | grep -q pass; do sleep 30; done"), pullWait)
  assert.match(refusal("sleep 60 && gh pr view 926 --json statusCheckRollup"), pullWait)
  assert.match(refusal("sleep 600"), /`mcp__mako__wait\(\{"seconds":600\}\)` and end your turn/)
  assert.match(refusal(`nohup codex exec "port it" > /tmp/c.log 2>&1 &`), /^An agent started from the shell isn't a Fin: .*Call `mcp__mako__agents_start\(\{"brief":"<the task, all it needs>","harness":"codex"\}\)` instead/)
  assert.match(refusal(`cursor-agent -p "write tests"`), /"harness":"cursor"/)
  // Claude's own background Bash is a timer it wakes the agent on: a sleep there holds nothing, a poll still does.
  assert.equal(routeShellCall(inWorktree, { command: "sleep 600 && echo done", cwd: worktree, background: true }).kind, "allow")
  assert.equal(routeShellCall(inWorktree, { command: "sleep 600", cwd: worktree, background: false }).kind, "deny")
  assert.match(refusal("sleep 120; gh pr checks 926", true), pullWait)
}

// Each rule's note is given once per conversation; a refusal every time.
{
  const notes = new CallNotes()
  const Answer = z.object({ hookSpecificOutput: z.object({ permissionDecision: z.string().optional(), additionalContext: z.string().optional() }) })
  const claude = (conversation: string, command: string) => {
    const hook: PreToolUseHookInput = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: "u", session_id: "s", transcript_path: "/t", cwd: worktree }
    const routed = claudeRoutedCall({ spawns: false, calls: () => inWorktree, conversation, notes }, hook)
    return routed && Answer.parse(routed).hookSpecificOutput
  }
  assert.match(claude("a", "gh pr checks 926")?.additionalContext ?? "", /pull_request_status/, "the first gh pr checks hears the note")
  assert.equal(claude("a", "gh pr checks 927"), undefined, "the same rule again, even on another PR, is let go unremarked")
  assert.equal(claude("a", "gh pr view 926"), undefined, "gh pr view is the same rule")
  assert.match(claude("a", "lsof -i :3000")?.additionalContext ?? "", /port_holder/, "another rule's note is still given once")
  assert.equal(claude("a", "lsof -i :3001"), undefined)
  assert.match(claude("b", "gh pr checks")?.additionalContext ?? "", /pull_request_status/, "another conversation hears it")
  for (let index = 0; index < 3; index += 1) assert.equal(claude("a", "gh pr merge --squash")?.permissionDecision, "deny", "a refusal is never held back")
  notes.forget("a")
  assert.match(claude("a", "gh pr checks")?.additionalContext ?? "", /pull_request_status/, "a conversation that forgot hears it again")

  const gate = (conversation: string, event: "post" | "before", command: string) => callGateAnswer(event, HookCall.parse({ tool_name: "Bash", tool_input: { command } }), inWorktree, conversation, notes)
  assert.match(JSON.stringify(gate("codex", "before", "lsof -i :3000")), /port_holder/)
  assert.deepEqual(gate("codex", "before", "lsof -i :3001"), {}, "the gate gives a rule's note once too")
  assert.deepEqual(gate("codex", "post", "lsof -i :3001"), {})
  for (let index = 0; index < 2; index += 1)
    assert.equal(Answer.parse(gate("codex", "before", "nohup claude -p 'x' &")).hookSpecificOutput.permissionDecision, "deny", "a refused workaround is refused before it runs, every time")
  assert.equal(Answer.parse(gate("codex", "before", "gh pr merge")).hookSpecificOutput.permissionDecision, "deny")
  assert.equal(Answer.parse(gate("codex", "before", "gh pr merge")).hookSpecificOutput.permissionDecision, "deny", "and denies every time")
  assert.match(JSON.stringify(callGateAnswer("before", HookCall.parse({ tool_name: "Bash", tool_input: { command: "lsof -i :3001" } }), inWorktree, "codex")), /port_holder/, "without a ledger every note is given, as before")

  const bounded = new CallNotes(2)
  assert.equal(bounded.first("x", "r"), true)
  assert.equal(bounded.first("y", "r"), true)
  assert.equal(bounded.first("x", "r"), false, "x is the most recent now")
  assert.equal(bounded.first("z", "r"), true)
  assert.equal(bounded.first("y", "r"), true, "past its limit the conversation heard from least recently is forgotten")
  assert.equal(bounded.first("x", "r"), true, "and so on")
}

// Claude's PreToolUse: a deny carries the message, a warn rides on an allowed call as context, and a spawn still goes to spawn routing.
{
  const Answer = z.object({ hookSpecificOutput: z.object({ permissionDecision: z.string().optional(), permissionDecisionReason: z.string().optional(), additionalContext: z.string().optional() }) })
  const answer = (tool: string, input: JsonObject) => {
    const hook: PreToolUseHookInput = { hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: "u", session_id: "s", transcript_path: "/t", cwd: worktree }
    const routed = claudeRoutedCall({ spawns: false, calls: () => inWorktree, conversation: "c" }, hook)
    return routed && Answer.parse(routed).hookSpecificOutput
  }
  const missing = new ToolDelivery({ makoUrl: "thread", computerUrl: "computer" })
  const permissions = new ClaudePermissions("c", () => {}, undefined, undefined, undefined, () => missing.calls(inWorktree))
  const request = { signal: new AbortController().signal, toolUseID: "tool", requestId: "permission" }
  assert.equal((await permissions.tool("mcp__mako__agents_list", {}, request))?.behavior, "allow")
  missing.record("mako", "unavailable")
  const pending = permissions.tool("mcp__mako__agents_list", {}, request)
  assert.equal(permissions.open, 1, "a tool of the same name no longer gets an automatic allowance")
  permissions.close()
  assert.equal((await pending)?.behavior, "deny")
  for (const subagent_type of ["general-purpose", "fin"]) {
    const routed = claudeRoutedCall({ spawns: true, calls: () => missing.calls(inWorktree), conversation: "c" }, {
      hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: { subagent_type }, tool_use_id: "u", session_id: "s", transcript_path: "/t", cwd: worktree,
    })
    const unavailable = Answer.parse(routed).hookSpecificOutput
    assert.equal(unavailable.permissionDecision, "deny")
    assert.match(unavailable.permissionDecisionReason ?? "", /unavailable/)
    assert.doesNotMatch(unavailable.permissionDecisionReason ?? "", /agents_start/)
  }
  const denied = answer("Bash", { command: "gh pr merge --squash" })
  assert.equal(denied?.permissionDecision, "deny")
  assert.match(denied?.permissionDecisionReason ?? "", /mcp__mako__pull_request_merge/)
  const warned = answer("Bash", { command: "gh pr checks" })
  assert.equal(warned?.permissionDecision, undefined, "a warn leaves the approval as it was")
  assert.match(warned?.additionalContext ?? "", /mcp__mako__pull_request_status/)
  assert.equal(answer("Bash", { command: "npm test" }), undefined)
  assert.equal(answer("Bash", { command: "sleep 600" })?.permissionDecision, "deny", "a foreground sleep of ten minutes holds the turn")
  assert.equal(answer("Bash", { command: "sleep 600; date", run_in_background: true }), undefined, "in the background it's a timer Claude wakes the agent on")
  assert.equal(answer("EnterWorktree", { name: "x" })?.permissionDecision, "deny")
  assert.match(answer("mcp__claude-in-chrome__navigate", { url: "x" })?.additionalContext ?? "", /mako-computer/)
  assert.equal(answer("mcp__mako__worktree_move", {}), undefined, "Mako's own tools go ahead")
  assert.equal(answer("Agent", { subagent_type: "general-purpose" }), undefined, "without spawn routing a spawn is the harness's own")
}

// Grok's client hooks: a deny on pre_tool_use, a note on post_tool_use, nothing for any other tool.
{
  const run = (hookEventName: string, command: string, toolName = "run_terminal_command") => GROK_CALL_HOOKS.answer({ hookEventName, toolName, toolInput: { command }, cwd: worktree, sessionId: "s" }, inWorktree)
  assert.equal(GROK_CALL_HOOKS.method, "_x.ai/hooks/run")
  assert.deepEqual(Object.keys(z.record(z.string(), z.json()).parse(GROK_CALL_HOOKS.meta["x.ai/hooks"])), ["pre_tool_use", "post_tool_use"])
  const denied = z.object({ decision: z.literal("deny"), reason: z.string() }).parse(run("pre_tool_use", "gh pr merge --squash"))
  assert.match(denied.reason, /pull_request_merge/)
  assert.deepEqual(run("post_tool_use", "gh pr merge --squash"), {}, "a deny is answered once, before the call")
  assert.deepEqual(run("pre_tool_use", "gh pr checks"), {}, "Grok drops a pre-tool note")
  assert.match(z.object({ additionalContext: z.string() }).parse(run("post_tool_use", "gh pr checks")).additionalContext, /pull_request_status/)
  assert.deepEqual(run("pre_tool_use", "gh pr merge", "read_file"), {})
  // Grok passes a call's arguments through a file every session of it names the same: a Fin once sent another's report.
  const writes = (file_path: string, toolName = "write") => GROK_CALL_HOOKS.answer({ hookEventName: "pre_tool_use", toolName, toolInput: { file_path, content: "{}" }, cwd: worktree, sessionId: "s" }, inWorktree)
  for (const file of ["/tmp/mcp-call.json", "/private/tmp/mcp-call-agents-report.json"]) assert.match(z.object({ decision: z.literal("deny"), reason: z.string() }).parse(writes(file)).reason, /`tool_input`.*MAKO_THREAD_SCRATCH_DIR/)
  for (const file of ["/tmp/notes.json", "/tmp/work/mcp-call.json", `${worktree}/mcp-call.json`]) assert.deepEqual(writes(file), {}, file)
  assert.deepEqual(writes("/tmp/mcp-call.json", "read_file"), {})
  for (const command of ["cat > /tmp/mcp-agents-start.json << 'EOF'\n{}\nEOF", "echo '{}' >/private/tmp/mcp-wait.json", "printf '{}' | tee /tmp/mcp-call.json"]) assert.match(z.object({ decision: z.literal("deny"), reason: z.string() }).parse(run("pre_tool_use", command)).reason, /`tool_input`/, command)
  for (const command of ["cat /tmp/mcp-call.json", "cat > $MAKO_THREAD_SCRATCH_DIR/mcp-call.json", "echo {} > /tmp/work/mcp-call.json"]) assert.deepEqual(run("pre_tool_use", command), {}, command)
}

// The gate a command hook posts to: Devin's block, Codex's PreToolUse deny, a note after the call, argv read as its script.
{
  const gate = (event: "pre" | "post", body: JsonObject) => callGateAnswer(event, HookCall.parse(body), inWorktree, "c")
  const devin = gate("pre", { tool_name: "exec", tool_input: { command: "gh pr merge --squash", workdir: worktree } })
  assert.equal(z.object({ decision: z.literal("block"), reason: z.string() }).parse(devin).decision, "block")
  const codex = gate("pre", { tool_name: "shell", tool_input: { command: ["bash", "-lc", "git worktree add ../x"] }, cwd: worktree })
  assert.match(z.object({ hookSpecificOutput: z.object({ permissionDecision: z.literal("deny"), permissionDecisionReason: z.string() }) }).parse(codex).hookSpecificOutput.permissionDecisionReason, /worktree_move/)
  const note = gate("post", { tool_name: "exec", tool_input: { command: "lsof -i :3000" } })
  assert.match(z.object({ hookSpecificOutput: z.object({ additionalContext: z.string() }) }).parse(note).hookSpecificOutput.additionalContext, /port_holder/)
  assert.deepEqual(gate("pre", { tool_name: "exec", tool_input: { command: "npm test" } }), {})
  assert.deepEqual(callGateAnswer("pre", HookCall.safeParse("not json we know").data, inWorktree, "c"), {}, "an unreadable call goes on")
}

// An argv carries literal arguments. Only a shell takes its -c argument as a new command.
{
  const before = (tool_name: string, command: string | string[]) =>
    callGateAnswer("before", HookCall.parse({ tool_name, tool_input: { command } }), inMain, "c")
  const example = "git worktree add ../copy"
  for (const name of ["shell", "local_shell", "exec_command", "Bash", "bash", "exec", "run_command"]) {
    assert.match(String(before(name, ["git", "switch", "-c", "fix"]).reason), /worktree_move/)
    assert.match(String(before(name, ["git", "-c", "color.ui=false", "worktree", "add", "../copy"]).reason), /worktree_move/)
    assert.deepEqual(before(name, ["rg", "-c", example]), {})
    assert.deepEqual(before(name, ["git", "commit", "-m", `It's fixed; ${example}`]), {})
    assert.deepEqual(before(name, ["env", NATIVE_OVERRIDE, "bash", "-lc", "gh pr merge 42"]), {})
    assert.match(String(before(name, ["env", NATIVE_OVERRIDE, "bash", "-lc", example]).reason), /worktree_move/)
  }
  assert.deepEqual(before("apply_patch", `*** Begin Patch\n+Example; ${example}\n*** End Patch`), {})
  assert.deepEqual(before("mcp__docs__example", example), {})
  assert.deepEqual(before("custom_example", "gh pr merge 42"), {})
  assert.match(JSON.stringify(before("mcp__playwright__example", "gh pr merge 42")), /mako-computer/)
  assert.equal(hookMayWrite({ tool_name: "mcp__docs__save", tool_input: { command: "git status" } }), true)
  assert.equal(hookMayWrite({ tool_name: "shell", tool_input: { command: "git status" } }), false)
  assert.equal(hookMayWrite(HookCall.parse({ tool_name: "shell", tool_input: { command: ["git", "diff", "--output=a b"] } })), true)
}

// Codex: its hooks ride in the session config with their trust; `before` answers a deny or a note before the call, and its own browser tools by server.
{
  assert.deepEqual(codexCallsConfig("c", undefined), {}, "no gate, no hooks")
  const Config = z.object({ hooks: z.object({ PreToolUse: z.array(z.object({ matcher: z.string(), hooks: z.array(z.record(z.string(), z.json())) })), state: z.record(z.string(), z.object({ trusted_hash: z.string() })) }) })
  const config = Config.parse(codexCallsConfig("c", { url: "http://127.0.0.1:4100/calls/before", token: "t0k" }, false))
  // Shell and file edits in one exact name list, so a turn's checkpoint holds an edit as it does a command.
  assert.deepEqual(config.hooks.PreToolUse.map((group) => group.matcher), ["Bash|apply_patch", "^mcp__.*$"])
  assert.deepEqual(Object.keys(config.hooks.state), ["/<session-flags>/config.toml:pre_tool_use:0:0", "/<session-flags>/config.toml:pre_tool_use:1:0"])
  config.hooks.PreToolUse.forEach((group, index) => {
    const handler = group.hooks[0]!
    assert.equal(config.hooks.state[`/<session-flags>/config.toml:pre_tool_use:${index}:0`]?.trusted_hash, codexHookHash("PreToolUse", group.matcher, handler), "each hook is trusted as Codex hashes it")
    assert.match(String(handler.command), index === 0 ? /curl -s -m 200 .*'Authorization: Bearer t0k' 'http:\/\/127\.0\.0\.1:4100\/calls\/before\?wait=180000'/ : /curl -s -m 8 .*'Authorization: Bearer t0k' 'http:\/\/127\.0\.0\.1:4100\/calls\/before'$/)
    assert.equal(handler.timeout, index === 0 ? 202 : 10, "the shell's hook outlasts a build's wait; the others answer within the checkpoint's hold")
  })
  // Windows: Codex files session hooks under a path on C:, and runs them in the session's own shell, PowerShell or cmd,
  // where a single quote isn't one, `curl` may be another command and a bare @ starts a splat.
  const windows = Config.parse(codexCallsConfig("c", { url: "http://127.0.0.1:4100/calls/before", token: "t0k" }, true))
  windows.hooks.PreToolUse.forEach((group, index) => {
    const handler = group.hooks[0]!
    assert.equal(windows.hooks.state[`C:\\<session-flags>\\config.toml:pre_tool_use:${index}:0`]?.trusted_hash, codexHookHash("PreToolUse", group.matcher, handler), "each hook is trusted where Codex looks on Windows")
    assert.match(String(handler.command), /^\S+\\curl\.exe -s -m \d+ -X POST --data-binary "@-" -H "Authorization: Bearer t0k" "http:\/\/127\.0\.0\.1:4100\/calls\/before(\?wait=\d+)?"$/)
  })
  const before = (body: JsonObject) => callGateAnswer("before", HookCall.parse(body), inWorktree, "c")
  const Specific = z.object({ hookSpecificOutput: z.object({ hookEventName: z.string(), permissionDecision: z.string().optional(), additionalContext: z.string().optional() }) })
  assert.equal(Specific.parse(before({ tool_name: "Bash", tool_input: { command: "gh pr merge --squash" } })).hookSpecificOutput.permissionDecision, "deny")
  const warned = Specific.parse(before({ tool_name: "Bash", tool_input: { command: "gh pr checks" } })).hookSpecificOutput
  assert.equal(warned.hookEventName, "PreToolUse")
  assert.equal(warned.permissionDecision, undefined, "a note before the call carries no decision, which Codex would fail on")
  assert.match(warned.additionalContext ?? "", /pull_request_status/)
  assert.deepEqual(before({ tool_name: "mcp__node_repl__js", tool_input: { code: "1" } }), {})
  assert.deepEqual(before({ tool_name: "Bash", tool_input: { command: "sleep 300", background: true } }), {})
  assert.equal(routeShellCall(inWorktree, { command: "git switch -c other" }).kind, "warn")
  const spawns = { start: "agents_start", tools: {}, schedules: { create: "automation", tools: { schedule: (args: JsonObject) => args.action === "create" } } }
  const schedule = (action: string) => callGateAnswer("pre", { tool_name: "schedule", tool_input: { action } }, {}, "c", undefined, spawns)
  assert.match(String(schedule("create").reason), /automation/)
  for (const action of ["list", "cancel"]) assert.deepEqual(schedule(action), {})
}

// The conversation server answers a hook's post for the grant's conversation, and refuses one without a grant.
{
  const seen: string[] = []
  const servers = await startConversationMcp({ authorizeAgent() {} }, async () => ({}), [() => {}], (conversation, event, body) => {
    seen.push(`${conversation} ${event}`)
    return event === "hook" ? undefined : callGateAnswer(event, HookCall.safeParse(body).data, inWorktree, conversation)
  })
  try {
    const grant = servers.mint("b", "conv")
    const url = grant.makoUrl!.replace(/\/mako$/, "/calls/pre")
    const post = (headers: Record<string, string>) => fetch(url, { method: "POST", headers, body: JSON.stringify({ tool_name: "exec", tool_input: { command: "gh pr merge" } }) })
    const answered = await post({ authorization: `Bearer ${grant.token}` })
    assert.equal(answered.status, 200)
    assert.match(z.object({ reason: z.string() }).parse(await answered.json()).reason, /pull_request_merge/)
    assert.deepEqual(seen, ["conv pre"])
    assert.equal((await post({})).status, 401)
  } finally {
    servers.close()
  }
}

// OpenCode: Mako's plugin is named after the person's own, and the plugin itself throws a deny and appends a note, from the gate's answers.
{
  const waits: number[] = []
  const servers = await startConversationMcp({ authorizeAgent() {} }, async () => ({}), [() => {}], (conversation, event, body, _binding, waitMs) => {
    if (event === "pre") waits.push(waitMs)
    return event === "hook" ? undefined : callGateAnswer(event, HookCall.safeParse(body).data, inWorktree, conversation)
  })
  try {
    const grant = servers.mint("b", "conv")
    const env: NodeJS.ProcessEnv = { OPENCODE_CONFIG_CONTENT: JSON.stringify({ plugins: ["their-plugin"], agents: {} }) }
    await configureOpenCodeCalls(env, "conv", { url: grant.makoUrl!.replace(/\/mako$/, "/calls"), token: grant.token })
    const Plugin = z.object({ package: z.string(), options: z.object({ url: z.string(), token: z.string() }) })
    const config = z.object({ plugins: z.tuple([z.literal("their-plugin"), Plugin]), agents: z.object({}) }).parse(JSON.parse(env.OPENCODE_CONFIG_CONTENT!))
    const plugin = config.plugins[1]
    const Module = z.object({ default: z.object({ id: z.literal("mako-calls"), setup: z.instanceof(Function) }) })
    const loaded = Module.parse(await import(pathToFileURL(join(plugin.package, "server.js")).href)).default
    type HookedCall = { tool: string; input: JsonObject; status?: string; result?: { content: string } }
    const hooks = new Map<string, (call: HookedCall) => Promise<void>>()
    await loaded.setup({ options: plugin.options, tool: { hook: async (name: string, run: (call: HookedCall) => Promise<void>) => { hooks.set(name, run) } } })
    await assert.rejects(hooks.get("execute.before")!({ tool: "shell", input: { command: "gh pr merge --squash", workdir: worktree } }), /pull_request_merge/)
    await hooks.get("execute.before")!({ tool: "shell", input: { command: "npm test", workdir: worktree } })
    await hooks.get("execute.before")!({ tool: "write", input: { filePath: join(worktree, "a") } })
    assert.deepEqual(waits, [180_000, 180_000, 0], "the shell's call says the gate may hold it while a build waits; another tool's doesn't")
    const after: HookedCall = { tool: "shell", input: { command: "gh pr checks", workdir: worktree }, status: "completed", result: { content: "all green" } }
    await hooks.get("execute.after")!(after)
    assert.match(after.result?.content ?? "", /^all green\n\n.*pull_request_status/)
    const env2: NodeJS.ProcessEnv = {}
    await configureOpenCodeCalls(env2, "conv", undefined)
    assert.equal(env2.OPENCODE_CONFIG_CONTENT, undefined, "no gate, no plugin")
  } finally {
    servers.close()
  }
}

// Devin's launch config: Mako's gate appended after the person's own hooks, beside their settings, only where calls are routed.
{
  const root = await mkdtemp(join(tmpdir(), "mako-devin-gate-"))
  try {
    await mkdir(join(root, "devin"))
    await writeFile(join(root, "devin", "config.json"), JSON.stringify({ theme: "dark", hooks: { PreToolUse: [{ matcher: "^edit$", hooks: [{ type: "command", command: "mine" }] }] } }))
    const servers = [{ type: "http" as const, name: "mako", url: "http://127.0.0.1:4100/mako", headers: [{ name: "Authorization", value: "Bearer t0k" }] }]
    const env: NodeJS.ProcessEnv = { XDG_CONFIG_HOME: root }
    const dispose = await prepareDevinMcp(servers, env, true)
    const written = z.object({ theme: z.string(), hooks: z.record(z.string(), z.array(z.object({ matcher: z.string(), hooks: z.array(z.object({ command: z.string() })) }))) }).parse(JSON.parse(await readFile(join(env.XDG_CONFIG_HOME!, "devin", "config.json"), "utf8")))
    assert.equal(written.theme, "dark")
    assert.equal(written.hooks.PreToolUse?.[0]?.hooks[0]?.command, "mine", "the person's hook stays first")
    assert.match(written.hooks.PreToolUse?.[1]?.hooks[0]?.command ?? "", /curl .*'Authorization: Bearer t0k' 'http:\/\/127\.0\.0\.1:4100\/calls\/pre\?wait=180000'/)
    assert.match(written.hooks.PostToolUse?.[0]?.hooks[0]?.command ?? "", /\/calls\/post'$/)
    await dispose()
    const plain: NodeJS.ProcessEnv = { XDG_CONFIG_HOME: root }
    const disposePlain = await prepareDevinMcp(servers, plain)
    assert.equal(JSON.parse(await readFile(join(plain.XDG_CONFIG_HOME!, "devin", "config.json"), "utf8")).hooks.PostToolUse, undefined, "without routing the person's config is read as it is")
    await disposePlain()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}


console.log(`native calls: ${CASES.length} shell cases and the native tools pass`)
