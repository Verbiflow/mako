# Devin and Antigravity in a Thread

Mako prepares the same policy before opening a new ACP session or loading one.
The person's provider settings stay in place. A provider launched outside Mako
keeps its own tools.

## Devin

When the launch routes calls to an authenticated Thread server, its temporary
config sets `subagents_enabled` to false. Devin removes both `run_subagent`
and `read_subagent` together. The host can still observe previous children.
A spawn that reaches the hook gets directions to use `agents_start`.
Reviews run in the Thread with the usual read-only review prompt. After a
native computer call, the hook can recommend Mako Control when available.
A missing Control session leaves the native tool alone.

On macOS, Devin 3000.18.13 still offered `run_subagent` when only
`disabled_tools` named it. With the dedicated switch, fresh and resumed
requests to a scripted Windsurf API omitted both subagent tools. A forced call
was unavailable. The control launch offered both tools and started a child.

## Antigravity

The native tools remain visible. Mako checks calls before they run. New
workers and agent workflows go through `agents_start`, messages through
`agents_send`, recurring schedules through `automation` and one-shot delays through `wait`.
Swarm status, cleanup and task management stay available. Workflow scripts can start agents and run commands outside the
hook, so use `run_command` for ordinary Python scripts.

A restored workspace can retain Mako's hook folder. Without a launch address
the hooks do nothing. If a configured gate fails, the hook refuses the tools
that can start or coordinate work, including mixed-purpose swarm
calls it cannot classify offline. Ordinary tools keep their own permissions.

On macOS, Antigravity 1.6.4 offered `invoke_subagent` on a new session and a
resume against a scripted Gemini endpoint. Both calls returned the Fin guidance.
The control launch started a child. Schedule routing is tested with hook
fixtures. The inventory captures for older versions test names and matchers
only. See `scripts/test-devin-session-mcp.ts` and `scripts/test-antigravity-hooks.ts`.
