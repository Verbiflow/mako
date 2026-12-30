# Native tools in Claude Code and Codex

The host computes replacements when it opens a session. Starting, resuming and forking
use the same policy. Neither adapter writes a preference to the person's home.

Claude Code gets `disallowedTools` on the SDK query. Where Mako supplies delegation,
the query excludes Agent (formerly Task), Workflow and native team coordination.
The launch sets the teams flag to zero even when inherited. A call in an old transcript
naming a `fin` subtype has no special permission. Use `agents_start` directly.

The query also excludes CronCreate, ScheduleWakeup, EnterWorktree and ExitWorktree
where the Thread supplies scheduling and worktree tools. CronList and CronDelete
remain available to inspect or cancel older jobs. PreToolUse guards stale calls
and routes RemoteTrigger creation, updates and runs while preserving reads.
Monitor commands follow shell routing. WebSocket subscriptions remain available.

Codex sets `agents.enabled` and `features.multi_agent_v2` to false on the thread.
In the 0.180.0 captures this also removes `list_agent_models`. The paired captures
show no independent switch for it. The code execution tool's `wait` continues a
running cell. It does not schedule a new turn.

Run `npx tsx scripts/test-claude-codex-policy.ts` for the launch options, hooks,
app-server requests and recorded Codex inventories. These checks exercise the
adapters without a model account. A configured executable may differ from the
recorded build. Only a model request capture establishes which tools it offers.
