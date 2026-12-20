# MCP

This page holds Mako's MCP registry and servers. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## What a Thread sees

The `mako` server lists tools for the calling Thread. Top-level Threads can
link issues and change appearance. Fins can report to the Thread that started
them. Both keep the tools to lead Fins because they can start one after a
harness has cached its listing. An automation run also gets `automation_run`.
Simulator tools depend on setup or borrowing and project consent. A listing
before the first turn can precede that consent check. The host checks access
again when a tool runs.

A harness with a tool budget gets a shorter listing (`fields=0`). Each tool
keeps its description, field names, types and choices. The listing keeps
field guidance for retry keys, rules, settings and the person's choice to
use an app for a pull request. Put conditions that the schema cannot express
in the tool description. For example, `worktree_bring` takes at most one of
`entries`, `stayed` and `putBack`. Starting a `wait` needs a description even
though listing and cancelling a wait do not. All three require a `clientKey`.

Use `worktree_status.editsIn` to decide whether to move. A Session already
in this Thread's worktree gets its folder and branch before `worktree_move`
validates a requested branch or base. A Session in another Thread's worktree
can still move out. For a move across several repositories omit `base` so
each starts at its own commit.

`npm run test:tool-budget` measures each role and checks the UTF-8 bytes
counted by `fitTools`, including a run with simulators, `mako-computer` and
room for `more_tools` and `call_tool`. Those last two appear only when a
launch has servers that did not fit. The host validates calls against the
same schemas for both listings.

## MCP

Mako owns a redacted, provider-neutral MCP registry. Use the current
`@modelcontextprotocol/sdk` and its latest negotiated protocol (currently
2025-11-25); do not hand-roll legacy SSE framing. Streamable HTTP is the remote
transport, stdio is the local transport, and tool annotations must accurately
state read-only, destructive, idempotent, and open-world behavior. Provider
OAuth remains provider-owned. Never send secret values over IPC, logs, tests,
or registry snapshots.

Mako keeps a list of its own (`tools/mcp-list.ts`,
Settings › Integrations › MCP servers › Every harness): a server added there is
origin provider `mako` in the registry and every harness's launch gets it
through the same projection as another harness's portable server
(`projectedMcpServers`), without any harness's file being written. A harness
whose own file holds the same server loads its own; a name defined two ways is
a conflict, projected nowhere. The list holds no secret (a server whose
arguments or URL carry one is refused) and is read once per host, so a launch
reads nothing more for it. A server can name secrets instead (a stdio server's
environment variables, an HTTP server's headers); their values are typed in
Settings, kept in `Secrets` (kind `mcp-secret`, by owner, server and name), and never
reach a harness: such a server is never projected, and every launch is handed
it as one of Mako's servers, on the binding's endpoint (`/servers/<name>`,
`ToolGrant.servers`, `conversationServers`) with the grant's token, once its
values are all saved. `McpProxy` (`tools/mcp-proxy.ts`) forwards an HTTP
server's requests with its headers filled, and starts a stdio server itself as
the grant is handed out (a harness that doesn't wait for a slow server, Grok,
would leave it unconnected for the turn), in the Thread's checkout, with the
default environment and its own variables only, stopping it with the grant. A missing
value is answered as an MCP error naming it. A harness connects to them as its
session opens, before its first turn (Grok, OpenCode, agy): the handshake and the
listings go on the grant alone, and a call needs the binding's turn, as on `mako`. `npm run test:mcp`
(`test-mcp-list.ts`, `test-mcp-proxy.ts`) holds it.

A stdio server the proxy starts runs once for every grant that would start the same process
(`SharedStdioServers`, `tools/mcp-shared.ts`). The key is its definition, a digest of its values and the folder it
starts in. Each harness session reaches it over Streamable HTTP through a front of its own: an MCP `Server` that
answers `initialize` as the server did and forwards every other request to one upstream `Client`, so nothing rewrites
ids or shares a stdin stream. Fourteen sessions' copies of one small Node server held 516 MB; one copy holds about 37 MB.

- **Which servers share.** A stdio server on Mako's list runs once for every Thread when its "One copy for every
  Thread" switch is on (`McpList.shares`, `action: "share"`). It's on by default for a server of every Thread that
  names no path in a checkout (`sharesByDefault`) and off for a project's, which starts in a Thread's checkout and
  may keep state for the one client it expects. The choice is this device's, kept beside the list in its file
  (`shared`), never in a definition that follows the account: older builds pass over a server with a field they
  don't know. A shared server is handed to every launch as Mako's endpoint (`servedByMako`, the origin's `shared`,
  `servedThroughMako`), never projected for a harness to start, with or without values. Off, a server without
  values is projected as before and each harness session starts its own. A Thread's own servers are never shared.
- **Where it starts.** A shared server of every Thread starts in the person's home, a project's in the Thread's
  checkout (so Threads of one checkout share), and one that isn't shared runs for its grant alone in the checkout.
  Each starts on the login shell's `PATH` (`McpProxyDeps.path`), as harness launches do: an app opened from the
  Finder has launchd's, where `node` or `uvx` isn't found.
- **Values.** Each grant still borrows a server's values under its own lease before it joins; grants whose values
  differ get separate processes. The digest is only part of the key and is never logged.
- **What it asks back.** Stdio doesn't say which call a server's own request (sampling, elicitation, `roots/list`)
  is for. It goes to the one grant with calls in flight, on its oldest call's stream, or to the only grant that holds
  the server when none is. When two grants' calls are in flight it's refused rather than guessed, since the other
  Thread's harness would read it; `roots/list` then answers no roots. A list that changed, a log line and a resource
  update reach every session. A call's progress comes back under the session's own token.
- **Lifetime.** A shared process lingers a minute after its last grant, so a Thread that opens then joins it
  instead of starting it again. One that exits starts again on the next request. The endpoint's close stops all of
  them (`McpProxy.stopAll`).
- **Measured** (`scripts/bench-shared-mcp.ts`: N sealed sessions of one harness's pinned build opened side by side,
  one turn each, then the process tree's `footprint`). With Claude Code and a Node server of about 39 MB, 4 sessions
  went from 4 server copies (156 MB) to 1 (39 MB) and the tree from 321 MB to 204 MB; 8 sessions from 8 copies
  (315 MB) to 1 (40 MB) and the tree from 636 MB to 363 MB. How long a session took to open didn't move beyond the
  noise. A tool call through Mako takes 3.5 to 4.5 ms at the median (11 to 13 ms at p95) against under 0.2 ms
  straight over stdio; a session joins a running server in 3 to 6 ms against 270 to 410 ms to start one; 8
  sessions making 50 calls each at once finished in 395 ms on the one process.
  `scripts/prove-shared-mcp-live.ts` runs Claude, Codex, Grok, OpenCode, Antigravity and Devin on their pinned builds against the scripted model: each lists the shared server's
  tools and calls one, every call answered by one process. Codex lists it as a deferred namespace its `exec` reaches,
  OpenCode behind its Code Mode `search`, Grok through `search_tool` and `use_tool`, Devin through
  `mcp_list_tools` and `mcp_call_tool`. Cursor has no sealed run.

A harness's own server of the same name as a shared one is still started by that harness; moving it onto Mako's
list is what lets it share. An agent proposes that with the `mcp` tool's `move`, which `list` offers for a harness's
local server for every folder (`movable`). It's always the person's to approve, whatever "Agents may add servers"
says, because it changes a harness's own file. The card shows where it's taken from and the values it will need by
name, never a value: Mako reads only the names of a harness's variables. Once approved, the server goes on Mako's
list, where it runs once for every Thread. Each harness's copy that runs the same command, arguments and variables
comes off through that harness's authoring path, which keeps the file as it was in Mako's backups, but only once the
person has given the server's values, so no harness goes without it meanwhile (`McpProposals.valuesGiven`). A copy
that changed since the card was shown stays as it is. A command that holds what looks like a key can't move.

An agent changes these servers with the `mcp` tool on the `mako` server
(`tools/mcp-tool.ts`, `contracts/mcp-tool.ts`): `list` names every server its
Thread reaches (its own, Mako's list's for its project and the person, its
harness's) and the values each waits on; `add`, `edit` and `remove` act in three
scopes. A Thread's own server (`ThreadServers`: Mako's list's shape in
`mcp-servers.json` in its data folder, its values under `thread/<thread>/`) is
written at once and handed to that Thread's launches alone, every one through
Mako's endpoint, with or without values. The project's and the person's go on
Mako's list as `mcp` config proposals, unless the person's "Agents may add
servers" (`agents.addServers`) lets them apply at once. A definition whose
command, arguments or URL hold a value is refused with which part: a server
names the values it needs (`secrets`). Once it's in place (at once, or when the
person approves it), the values not saved yet are asked of the person on the
variables card (`VariablesWant.server`, `serverSecretsDetail`), whose Provide
writes each through `mako:mcp-secret-provide` into `Secrets` for that server
alone; the agent hears "Provided Authorization for linear" in Mako's note and
its harness gets the server from its next start. No value is in an answer, a
note, a proposal or a transcript (`test-mcp-tool.ts`, `test-agent-ask-cards.tsx`,
`scripts/prove-config-proposals-live.ts`).

Mako's list follows the person's account (`McpListAccount`,
`tools/mcp-list-account.ts`, the `mcp.list` preference): each server by its name
with when it was last edited, a removal kept as `null` for a month, at most 64
and 16 KB. Definitions and the names of their values only: a device that lacks a
value shows the server waiting on it. A project's server follows by its
project's identity (`accountProject`, the one the rail groups by); one of a
folder without a GitHub remote stays on its device. A project folder of several
repositories was kept by its path before it had an identity: a server kept so
reaches the project's Threads still. So does one kept by a repository's own key
before that repository filed under a project folder (`ProjectIdentities.keys`,
`accountProjects`): it reaches the Threads in that repository, there and in a
clone of it on its own, and a server added now is kept by the project's key.
The signed-in list and its agreement live together under
`<userRoot>/preferences/<owner>/`. The owner is the same hash of the cloud
origin and account ID that selects desktop settings. Saved values and OAuth
sign-ins use that owner's prefix. Signing out restores the device's own
`<userRoot>/mcp-servers.json`. That older file has no owner, so Mako keeps it
local and leaves its agreement and values in place. Each enrollment retires the
previous enrollment's queued edits and background repairs.

Each look compares the list here, the account's and what the two last agreed on
(`mcp-list-account.json`): a server changed only here goes up, one changed only
in the account comes down, and where both changed the account's stands. It runs
on the account's `preferences-changed`, on the ten-minute look and five seconds after the list changes here
(`McpList.changed`, a demand), never on a turn's path; a look asked for while one
runs joins it. Background repair keeps the changes that succeeded and leaves failed entries pending.
A move checks that the whole list applied, even when it joins background repair. A missing
change, a newer definition or a list that exceeds the account limits stops the move.
Both devices refresh the account first, apply the definitions and check agreement before
departure or warmup. Local edits need an account receipt on either device. A cloud machine reads the account
directly. An unchanged list needs one account read and no write. The local list stays usable
offline. The next check can retry missing changes without replacing successful ones.

A server only one device can reach never follows the account (`deviceLocal`, `tools/mcp-local.ts`): one at the
device's own address (`localhost`, a loopback or unspecified IP), or one whose command is an absolute path outside the
device's home. A path inside the home travels, since the person's other devices of the same kind keep their tools
where this one does; a device whose home is elsewhere reads it as outside its own, leaves it in the account for the
device it came from, and doesn't put it on its list or serve it. On Mako's list in Settings, a server that follows
the account says its removal reaches every device ("Remove … from every device", `McpServerOrigin.everyDevice`).

A harness configuration on this device does not identify a Mako account. Automatic
sync leaves native files alone. Settings can still copy a server to a harness when the person requests it.

The account's older list, `mcp.servers` (2026-11-29 to 2026-12-15), is retired. Builds of that time shared each
harness's user-scope servers through it and installed what it held into every harness on every device, including
another device's command and another device's address, which then failed to start every session; later builds served
it to launches. Nothing reads it now. Each device, once (`retireLegacyMcpServers`, `tools/mcp-legacy.ts`, an hourly
job that does nothing once it's done): keeps a copy of the list as it last heard it
(`preferences/<owner>/mcp-servers-retired.json`), clears it from the account, and removes from its harnesses'
user-scope files, through their authoring path (which keeps each file as it was in Mako's backups), the copies that
can't run there: one whose command is outside its home and missing, and, where that proves the list came from another
device, one at the device's own address with the same definition. A copy that may be the device's own stays. The copy
of the list and the older builds' `mcp-account.json` go once nothing is left to remove. It logs one
`mcp-sync retire older list` line with what it removed and kept. Each look of the list is the `mcp-sync` area's
`look` line (`docs/tracing.md`), in Settings › Diagnostics too; a failed one names its reason, never the error's text,
which may hold a definition.
See `test-mcp-list-account.ts` and `test-mcp-legacy.ts`.

A cloud machine serves the account's list read-only (`McpList.followed`,
`followedServers`, from `mcp.list` as its preferences route reads it), beside
any server its own file holds, which wins a name: a server with no value reaches
every harness's launch there as on a Mac. Values and sign-ins never come to a
machine, so one that needs either waits, no card asks for it there, and the
agent and its harness hear that it lives on the person's own device
(`ON_THE_DEVICE`, `McpTool.onMachine`, `McpProxy.onMachine`;
`test-mcp-machine.ts`). Carrying a value or a token to a machine is the
person's to decide, separately.

A remote server Mako serves that answers 401 to an unauthenticated
`initialize` signs in with OAuth (`McpOAuth`, `tools/mcp-oauth.ts`): found when
it's put in place, it's marked `auth: "oauth"`, which only routes it through
Mako's endpoint and raises its card, the variables card with one button
(`VariablesWant.signIn`, cause `secrets:<server>`). Only the person's press
starts the sign-in (`mako:mcp-list-sign-in`, no agent's door reaches it), in
their default browser: the MCP SDK's discovery, dynamic client registration
(again when the listener's port changed), PKCE S256 (an authorization server
without it is refused) and the `resource` indicator, redirecting to
`/oauth/callback` on the loopback listener, which checks the state before
anything else, uses it once, and answers a page with no code or token that
clears its address. The tokens are kept in `Secrets` (kind `mcp-oauth`, by the
server's key), with the issuer and resource that are their identity: a server
that later names another authorization server needs a fresh sign-in. The proxy
sets `Authorization` itself, refreshing within a minute of expiry and once on
a 401. Only requests for the same record version share a refresh. A new login
gets a random ID. Refresh preserves that ID, using the existing record version
for older logins. The store checks the expected version under the write lock,
so late callbacks, refreshes and issuer changes cannot replace or delete a
newer login. Sign out cancels pending sign-ins and removes this login before
revocation. A refused refresh ends this sign-in and raises the card. Nothing
of it goes to the account or a cloud machine (`test-mcp-oauth.ts`,
`test-agent-ask-cards.tsx`, `scripts/prove-mcp-oauth-live.ts`).

Each harness's own hooks, commands and MCP servers are read and edited where
the harness reads them, from its definition's `hooks`, `commands` and
`mcpEditing` families (`packages/host/src/harnesses/<harness>/authoring.ts`),
on the shared editors in `packages/host/src/tools/authoring-*.ts`. A family
lists every source in the harness's order with its scope and trust, says what
the order decides (`names`: all run, first wins, last wins) and which
operations it has, each absent one with the harness's reason; `read` and
`change` are pure over what `sources` found. Nothing reads a hook by running
it, or a server by starting it. A change is previewed (`mako:native-authoring-preview`)
as the diff of the one file it writes, credentials redacted, and applied only
while that file is still the revision the preview read; the file as it was is
copied into `<data root>/backups/native-config`, never beside it. Edits change
only their entry: JSON with comments through `jsonc-parser`'s edits, TOML on
its text and then checked on its meaning (`verifyToml`), so comments, key
order and unknown keys survive. A switch is written the way the harness's own
command writes it (`grok mcp disable`, `devin mcp disable`, Codex's
`[hooks.state]`, Claude Code's `disabledMcpServers`), and the live tests hold
Mako's writes to the harness's own. `npm run harness:doctor -- <harness>
--cwd <project>` shows what Mako reads, and `npm run harness:authoring --
<harness> <family>` previews any change as a diff (`--apply` writes it).
`test-native-authoring.ts` round-trips the recorded shapes in
`scripts/fixtures/native-authoring`, `test-harness-concepts.ts` holds every
source to a place the harness reads, and `test:native-authoring-live` reads
back what Mako wrote with Codex, Grok and Devin in scratch homes.

Whether a harness's own route for work Mako has a tool for goes ahead is one
decision (`routeShellCall`, `routeNativeTool`, `contracts/native-calls.ts`;
`spawnRefusal`, `contracts/native-routing.ts`), each driver delivering it
as its harness allows. Claude and Codex can give a note before the call.
Grok, OpenCode, Devin and Antigravity give it after the command runs.
Cursor rewrites the shell command. The shared gate reads commands only on
declared shell tools and their aliases. A patch or an MCP tool can quote a
command without running it. Arguments stay separate so a Git option or
search term can't become a shell script.

A workaround of how a Thread hands off and waits is a deny,
refused before it runs with the exact Mako call to make: an agent CLI
(`agent-cli-*`, foreground or nohup'd: `agents_start` with its harness),
watching checks (`gh-watch`), a sleep loop that polls `gh` or sleeps 10 s or
more a round (`sleep-loop`), a sleep of 10 s or more before a `gh` status read
(`sleep-then-poll`) and a foreground sleep of a minute or more (`long-sleep`),
each `wait` with what it waits on, then ending the turn. A short sleep, a
readiness loop of short sleeps (a warn), and a backgrounded sleep (`sleep 300
&`, or Claude's Bash with `run_in_background`, a timer its harness wakes the
agent on) go ahead; one-off `gh pr checks`, `gh run view` and `gh api` reads,
background work and the rest stay warns. A deny but `git-worktree-add` and
the waits lets a command starting with `MAKO_NATIVE=1` run, after the Mako
tool failed or when the person asked for that very command; an agent CLI's says
only once `agents_start` itself refused the work, since an OpenCode agent asked
to run one took the plainer offer at once (2026-11-26). A wait has no failure
that sleeping or watching gets round.

Mako's steering is a preference, never a reason to refuse the person
(2026-12-04, after another app's agent refused `gh` for a pull request because
its instructions forbade it, and kept explaining): the routes say why Mako's
tool is better (it shows in Mako, goes on in the cloud, keeps device
approvals), and when the person names another tool or command (`gh`,
Playwright, a script) the agent uses it, mentioning Mako's in a line at most.
No instruction is worded as a rule the model could cite against the person. A
native subagent, or an agent CLI run from the shell, is the exception, refused
for the reasons below: the agent starts a Fin without explaining the switch
(`routedMessage`, `cliOverrideLine`), and only if the person insists says once
that the native tool is off in Mako. `cases-plain.ndjson` holds the cases
(`plain-pr-with-gh`, `plain-gh-insists`, `plain-subagent-insists`).

What confuses agents in Mako's own tools is counted from real Threads
(`base/tool-refusals.ts`). Each `mako` tool call that's refused or fails is one
line of `tool-refusals.jsonl` beside the host log: the tool, its code (a
refusal's own, `invalid-input` for arguments the schema refused, `usage` for the
`mako` command's own arguments, else `failed`), the harness, the conversation's id (so
Agent friction can leave out an automation's own runs), and how many calls
of that tool in a row had failed before it in the conversation (`repeat`, a
streak ending after ten quiet minutes); a call that goes after a streak is one
more line, `recovered`. No argument's value and no refusal's words are kept: they
quote what the agent passed. The `mako` server hears every call as it answers
(`heardToolCalls`, beside `retainToolResults`); the `mako` command and `mako mcp`
tell the host how each of theirs went after printing its answer (`mako:tool-told`,
an agent's own door, its harness read from the caller's Session). `mako diagnostics
refusals [--since 24h] [--json]` tallies the file by tool and code, with repeats,
recoveries and harnesses. The repository's `confusion-daily` automation
(`.mako/automations.json`, off until the person turns it on) has an agent read
that tally and the day's Threads, read-only, count refusals, calls repeated
after one, reads fetched again after a cut, and guides read at length for one
call, and open a pull request fixing the worst causes in descriptions, defaults
or refusal words, each with a case in `scripts/eval-orch-tools`.
`test-tool-refusals.ts` (in `test:mcp`) holds the lines.

A harness's own agent-starting tools never start an agent on a Thread with
`agents_start`, an Apex's or not (`contracts/native-routing.ts`): all
delegation is a Fin the person can see, place, budget and read. Each driver
enforces it as firmly as its harness allows and declares how in its
`nativeRouting`, read on every Thread the same way, never by role: `per-call`
refuses each call before it runs with the one message (`spawnRefusal`:
`agents_start` in the harness's spelling, then one call per worker in this
turn with brief.objective, brief.doneWhen, `touches` and workspace, then what
the tool's call adds, `NativeSpawn.instead`); `at-launch` switches the tools
off as the harness starts, where no hook can answer them; `instructions` is
Mako's words alone, with the reason. Claude refuses `Agent` and `Task` of any
type, in the turn or the background (Mako's own `fin` goes), and `Workflow`,
with agent teams off; agy refuses `invoke_subagent`, `swarm` (its `add`;
`status`, `models`, `model`, `kill` and `title` start none) and
`run_workflow`, and `send_message`, which reaches only its own agents, with
words naming `agents_send` (`NativeSpawnTools.messages`, `messageRefusal`);
its prompt teaches those tools by name, so its declared `layer.ownAgents`
puts them in Mako's `own-agents` block with Mako's call for each ask
(`ownAgentsBlock`); Devin refuses `run_subagent` through its PreToolUse hook and
OpenCode `subagent` through Mako's plugin, both posting to `callGateAnswer`.
Codex (`agents.enabled = false`), Grok (`GROK_SUBAGENTS=0` and
`GROK_WORKFLOWS=0`, which also put `/goal` on its `update_goal` driver, as a
kept `workflow` would not) and Cursor (`disallowedTools: ["task"]`) switch off
at launch. A harness that decides each call declares every tool of its that
can start an agent once, in its `nativeRouting.spawns` (`NativeSpawnTools`:
how each call reads, or none for one that starts no agent), and every hook
reads that table (`callGateAnswer`, `namedHookAnswer`, Claude's PreToolUse);
a tool its vocabulary draws as an agent must be in it. List only what the
model calls to delegate: compactions, summaries, side questions and title
agents run no tool of the model's and stay as they are. A launch with no Mako
tools routes nothing, and what runs natively is in the roster as before.
`npm run test:native-calls` and `test:native-routing` hold each rule and each
case that must go ahead; `test:native-routing-live` runs each harness that
takes the scripted model on an ordinary Thread, an Apex and with no Mako
tools, and `test:native-routing-cursor` runs Cursor against its own service.

A move starts the destination’s refresh alongside checkout preparation. It waits for the
definitions before warming harnesses. If either host reports a refresh failure, a worktree
handoff stops before the running turn pauses. This check concerns the list of definitions.
It cannot verify that each server is reachable or signed in.

### Reading Thread tool results

The tools a Thread sees depend on its role, access and setup. The full
`mako` listing has these reply formats.

| Tools | Text in a successful reply |
| --- | --- |
| All `agents_*` and `simulator_*` tools | One JSON object |
| `thread_move`, `thread`, `settings`, `appearance_get`, `appearance_set`, `harness`, `machine`, `automation`, `automation_run`, `wait`, `apex`, `memory_save`, `memory_recall`, `skill`, `hook`, `mcp` | One JSON object |
| `worktree_status`, `worktree_bring`, `worktree_update`, `app_status`, `pull_request_status` | YAML reports or a short message |
| Other `worktree_*`, `app_*` and `pull_request_*` tools, `recipe_*`, `port_holder`, `diff_comments`, `issue_link`, `thread_history`, `show`, `environment_variables` | Text for the reader, including logs, recipes or requested history |
| `more_tools` and `call_tool` when other servers exceed the listing budget | Tool descriptions and schemas, or the other server's own content |

Simulator replies put the JSON on one line so indentation in a console or
accessibility tree doesn't push a complete reading out of the reply.
Refusals set `isError`. For JSON tools the first line is `refused: <code>`
and the rest is JSON. The exception is `agents_status`, which returns just
the object with `refused` and `why`. A thrown host error is text, except
that status puts the message in `error`. The SDK handles invalid arguments
before a tool runs.

Both HTTP and in-process Thread servers keep each text block through 32,000
UTF-16 code units. Longer prose and YAML get an excerpt. Longer JSON gets
a smaller object, with any refusal line still in front. `overflow.chars`
counts the original text including that line. Read `overflow.file` for the
complete text. If storage failed or the Thread has no scratch folder,
`overflow.unkept` says why. No operation runs again to recover its answer.

The object keeps outcomes and references first. Long explanations show
their beginning and end. `overflow.counts` gives row counts, including
pending stops, moves still in flight (`moving`) and unconfirmed children.
`overflow.reportStatus` counts reports by status. A field ending in
`Example` shows one row when the list doesn't fit. Without a file, look
for `movingExample`, `unconfirmedExample` or `reportExample` to identify a Fin
to inspect with `agents_read`. Missing rows say nothing about whether an
action completed. Treat an unsettled result as unknown even if the
file is unavailable. The standalone `mako mcp` command has no Thread
output limit.

### Reading long run output

Checks share a limit of 400 lines and 24,000 characters across failed steps. Each
step keeps its start and end, then errors ahead of source locations, with nearby
lines where space permits. A gap appears as `[…]`. The log path still names the
local process log. Mako masks held values and common terminal credentials before
selecting lines. A Basic or Bearer prefix in a credential field is masked together
with its value, including in the full retained copy. A parser's quoted
punctuation after “unexpected token” stays visible. A clipped first or last
line can include a second slice for a hidden error within the same budget. A progress redraw keeps errors as well as the last reading.

An oversized app log reply keeps the start, matching lines and the end within
11,500 characters. Its first line points to the full scrubbed reply in Thread
scratch or says why it could not be kept. Other tools keep their own ordering,
including the outcome and recovery advice before any prints in a computer call.

## Using a tool on a paired desktop

A Windows Thread can ask a named Mac to run one shared tool with the Mac's sign-in.
A cloud Thread can use the same call. In Control, for example,

```js
await control.device("Studio").mcp({
  server: "issues", tool: "lookup", args: { id: 42, project: "desk" },
  reason: "Read issue 42", key: "read-issue-42-1"
})
```

Nothing is shared by default. Pair each participating desktop and sign in to the named
server on the receiving desktop. In Settings › Devices there, turn on Use
from elsewhere and set protection to Enforce. A command grant is unnecessary.
Only the receiving desktop can share a tool.

1. The first signed call for an unshared tool is refused without contacting
   the server or prompting anyone. It can leave a request in memory for up to
   ten minutes. Only the latest 32 pending requests are kept.
2. On the receiving desktop, refresh **MCP tools** in Devices. Review the
   sending device, Thread, connection, tool and exact inputs. **Share tool**
   allows that Thread to use those inputs again. For an integer or boolean
   you can explicitly allow other values of its type. Strings stay fixed.
   Dismiss removes the request. Neither action runs it.
3. After sharing, call the tool again. Below full access, existing approval
   rules apply. A prompt for this call offers allow once or decline. A device
   or Thread denial still wins. **Stop sharing** withdraws access immediately
   for subsequent calls, including answer recovery. No restart is needed.

The local host seals up to 64 shares per owner in its device operations
database. It binds each to the receiving account and device, signed source
key, Thread and Apex context, server, tool, resource URL, issuer and login.
A new sign-in always needs fresh consent, even if the clock has moved back.
Checks run before each outbound request and before returning data. A change
cannot recall an operation the server already received.

This first version accepts only global, enabled OAuth servers on Mako's own
list with an exact HTTPS resource URL, no extra headers, redirects, session
IDs or event streams. The server must return JSON, advertise tools and list
the named tool exactly once in one page of up to 256 tools. Each request
must supply exactly the reviewed fields, up to 12 booleans, safe integers
or short identifiers.
No connection settings come from the caller. Only share tools whose text is
safe for this Thread. The receiver rejects direct token echoes and auth headers,
but cannot recognize arbitrary sensitive data or a malicious server's encoding.
Only text comes back, up to 32 KiB. Each HTTP reply is limited to 256 KiB.
At most four tools execute at once. The audit records server and tool names,
caller and outcome without arguments, credentials or returned content.

Use a unique non-secret key per intended effect. The receiver spends it before
execution. If the link drops, use only the identical call and key from the same
Thread and device to recover a sealed answer for up to 24 hours. An answered
receipt means the host recorded a result. A status lookup requires the original
request and the same live share. Re-sharing cannot recover an old answer or
free its key. An unknown receipt proves nothing about the effect. Check independently and never try another key to repeat it.
The spent key survives restart and answer expiry. Caller cancellation after
send may leave work running within the receiver's own deadline. No automatic
transport or authentication retry runs the tool again.

Cloud calls require link 41, an active turn and a platform-certified runner.
The receiving desktop matches the account relay’s Thread to the certificate,
then binds the share to that Thread, its Apex, the machine generation and
the runner key. A replacement runner needs a new share. Every cloud call
requires local approval for that exact request, even at full access or when
other calls are always allowed. The desktop checks the current assignment
and device access after approval, before calling the tool and before releasing
text. Only local windows can use `mako:device-mcp` to manage shares.

Only a receipt ID, device ID, action and disposition can follow a saved turn.
Older readers omit MCP receipts. A replacement leaves an uncertain effect
unknown. It cannot automatically recover the old answer or repeat the call.
Run `npx tsx scripts/test-device-mcp.ts` for the in-process proof and timings.
