# MCP

This page holds Mako's MCP registry and servers. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## What a Thread sees

The `mako` server lists tools for the calling Thread. Top-level Threads can
link issues and change appearance. Fins can report to the Thread that started
them. Both keep the tools to lead Fins because they can start one after a
harness has cached its listing. An automation run also gets `automation_run`.
Simulator tools depend on setup or borrowing and project consent. A listing
before the first turn reads consent from the Session its grant names, as a
turn would, so a harness that lists once at launch (agy) isn't handed eight
tools its project never allowed. A server built before its Session is known
(Claude's in-process one) lists them and leaves consent to the call. The host
checks access again when a tool runs. Their inputs are built once and shared by every
server: converting the simulator inputs each time cost 12 ms (`npm run bench:mako-mcp -- --simulators`).

An HTTP harness's requests are stateless, each answered by a server of its own.
That server isn't registered each time: a grant registers the `mako` server once
for each set of inputs its requests have (`RegisteredFrom`), and each request
answers with a bare server carrying that registration's handlers and, once
listed, its listing. The inputs are everything a registrar reads as it registers,
not only as a tool runs: the URL's listing options, the Thread's role, whether
it's in an automation run, full access as a turn reads it, whether its
simulators are offered. A new fit of the person's servers registers again, since
`more_tools` reaches the servers it was registered with. A registrar that comes
to read something new as it registers adds it to the host's `RegisteredFrom`
(`core-conversation-tools.ts`), or its listing goes stale. Built per request, a
call took 2.2–3.6 ms of the host's CPU and a listing 10–14 ms; kept, 0.5–1 ms and
0.9–2 ms (`npm run bench:mako-mcp`, which fails past 1.5 and 3.5 ms;
`test-mako-registrations.ts`). Claude's in-process server is built once per grant
already.

A harness with a tool budget gets a shorter listing (`fields=0`). Each tool
keeps its description, field names, types and choices. The listing keeps
field guidance for retry keys, rules, settings and the person's choice to
use an app for a pull request. It leaves out the bounds the server checks
anyway (lengths, numbers, item counts) and `additionalProperties: false`
(`LEAN_DROPPED`): a call past one is refused by the field's name, and they
were 2.3 KB of a Fin's 43 KB on agy. Put conditions that the schema cannot express
in the tool description. For example, `worktree_bring` takes at most one of
`entries`, `stayed` and `putBack`. Starting a `wait` needs a description even
though listing and cancelling a wait do not. Use one event per object, such
as `on: [{run: "npm test", device: "studio"}, {fin: "docs"}]`. A run starts
a command. Use `job` to follow one already running. The optional `clientKey`
identifies one request. End the turn on `armed` or `asked` and continue on
`already-done`. A short `hold` answers in the same call.

For new work, `agents_start` chooses a destination automatically when
`place` is absent. Pin execution with `"here"` for this host, `"device:<name>"`
for a named device or `"cloud"` for the cloud. These choices appear in the
tool description even when a harness omits field guidance.

Both `wait` and `thread_move` reject unknown arguments before calling the host,
including extra fields in individual wait events. This prevents a misspelled
destination from running a command locally. For a Thread handoff, supply
`device` only with `to: "device"`. Follow the result's `next` for approval or
handoff. A worktree move changes the checkout and leaves execution in place.

Use `worktree_status.editsIn` to decide whether to move. The default status
uses one fresh inventory of ignored paths for the count, carried paths and
missing files. Literal recipe paths and their descendants match directly.
If already in this Thread's worktree, continue there. To switch branches,
commit tracked changes and call `worktree_move` with an unused branch name. A Session in another Thread's worktree
can still move out. For a move across several repositories omit `base` so
each starts at its own commit.

Every listing leaves out what absence says the same: the SDK's default
`execution: { taskSupport: "forbidden" }` on each tool, zod's safe-integer
bounds and the patterns zod writes beside the `uuid` and offset `date-time`
formats (`compactSchema`). Together that was about 1,150 tokens a role. A
tool's annotations list only the hints that differ from what MCP says their
absence means (`readOnlyHint: false`, `destructiveHint: true`,
`idempotentHint: false`, `openWorldHint: true`), about 370 tokens more: a
read-only tool still says `readOnlyHint: true`, which Claude Code and Mako read
for approvals, and a destructive one says nothing, as MCP reads it.
`mako-computer`'s manifest (`tools/computer-manifest.ts`) is written through
the same `compactToolLists`, so it loses the same defaults, hints included, and
its `$schema` as well: 520 → 417 tokens. `test:tool-budget` holds it under 550 tokens and the documentation its
first `js` answer carries under 1,300 (986 today).

`npm run test:tool-budget` measures each role and checks the UTF-8 bytes
counted by `fitTools`: each role's lean listing with `mako-computer` and
room for `more_tools` and `call_tool` within 85% of agy's budget, so 15% is
the person's (`OWN_SHARE`). With project mail, simulators and `automation_run`
all available, the listing must still fit the whole budget. Only launches
with servers that did not fit need the overflow tools. The host validates
calls against the same schemas for both listings.

`port_holder` takes one port or a list of 1–10 ports in `port`. It validates
the entire list first and checks each port in order, including duplicates.
`app_status` with `probe: true` returns diagnostics alone unless `recipe` or
`versions` is also true. Then it reads status first and probes second.
These are separate observations. Both tools stop on the first failure and
label the failed read. Revocation discards earlier results.

When every item in `worktree_bring` entries or putBack, or an app process
list, has the same type error, the refusal gives one range of zero-based
indices. Single, mixed and nested issues keep their individual paths.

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
server's requests with its headers filled, and starts a stdio server itself on
its first call (`tools/lazy-stdio.ts`, below), or as the grant is handed out when
nothing of it is kept yet (a harness that doesn't wait for a slow server, Grok,
would leave it unconnected for the turn), in the Thread's checkout, with the
default environment on the login shell's PATH (an app opened from the Finder
has launchd's, where `node` or `uvx` isn't found) and its own variables only,
stopping it with the grant, and with it everything it started: `HostStdioTransport`
(`tools/stdio-server.ts`) starts it as a harness is started (`spawnFollowed`), where the
SDK's transport ends only the process it spawned and left the server behind an `npx`,
or a server's browser, running. For that it also gets one variable of Mako's, a random
mark (`MAKO_STARTED_BY`) that grants nothing. A missing
value is answered as an MCP error naming it. A harness connects to them as its
session opens, before its first turn (Grok, OpenCode, agy): the handshake and the
listings go on the grant alone, and a call needs the binding's turn, as on `mako`. `npm run test:mcp`
(`test-mcp-list.ts`, `test-mcp-proxy.ts`) holds it.

Each request a grant makes to an HTTP server that names a value takes the
value under that grant's one lease (`GrantedSecrets.lend`). The first takes
the borrowing folder's lock and opens the record. A repeat is answered from
the lease it holds while the borrowing state's stamp (`LocalBorrowing.stamp`,
a stat without the lock) is the one it was lent over: a revoke, replacement or
deletion by any host over the folder moves it, and the next request asks the
broker again. Asked every time, a request waited for the lock and a hash of the
whole state, which then held every worktree's file leases: with 800 of them (1 MB)
the hop added 21 ms and 9 ms of CPU to a call; answered from the lease, 2 ms
and 0.8 ms (`npm run bench:mcp-proxy -- --leases 800`, which also times the
stdio path and a grant's stdio start). The saved keys now keep a borrowing
folder of their own (`docs/secrets.md`), so a first ask doesn't step the
worktrees' leases either.

A lease lasts a day (`LEASE_TTL_MS`), and a launch can run longer. Once a
need's lease has expired, the broker's answer to that need stays "expired", so
`GrantedSecrets.lend` lends the next day's lease under a correlation of its own
(`~day<n>` after the grant's). A host started since walks to the current one.
A revoke or a replaced value still ends the launch's lease, and a record whose
own expiry has passed isn't lent again.

As a grant closes, `McpProxy.close` stops its stdio servers and then releases
its leases (`GrantedSecrets.releaseLent`): only that grant's, by the correlation
its leases were lent under, so another launch of the same Thread keeps its own.
A value lent after its grant closed (a request already under way) is released
as it's lent. Released, a lease no longer stands live for the rest of its day,
and the lease log says `released`. A released lease leaves the borrowing state
an hour after (`RELEASED_RETIRE_MS`); an expired or revoked one stays a week
(`RETIRE_MS`). With 300 launches a day and two values each, the state held
6.6 MB after 9 days with every lease left to expire, 5.8 MB with each released but kept a week, and 37 KB as it is now
(`npx tsx scripts/bench-secret-leases.ts`). The record of each lend and release
is the lease log (`events.jsonl` beside the state in `secret-borrowing`,
`events.1.jsonl` past 16 MB; an older build's lends are in the shared
`borrowing` folder's), which the broker appends as it decides and never trims
to the state.

A stdio server runs once per Thread on purpose: each harness session, or each
grant Mako starts one for, gets its own process in that Thread's checkout.
Running one copy for every Thread was tried (#2769) and removed. It saved
memory (one 39 MB Node server across 8 Claude Code sessions: 8 copies, 315 MB,
became one), but it backfired for parallel Threads. A stateful server (a
Playwright browser, a memory server) mixed one Thread's state into another's.
A shared copy started in the home folder instead of the Thread's checkout. A
server that answers one request at a time made Threads wait on each other. And
what a server asks back (sampling, elicitation, `roots/list`) had to be refused
while two Threads' calls were in flight, since stdio doesn't say which call
asked. A list file from that build may still hold a `shared` map of the person's
choices: it's passed over, and gone at the next write.

### A stdio server starts on its first call

Once per Thread still cost a process for every session that never called the
server: seven open Claude Code sessions held seven copies of one person's
budget server. Instead every stdio server Mako can reach is started when its
session first needs it (`LazyStdio`, `tools/lazy-stdio.ts`):

- Mako's list's, a Thread's own, and the ones Mako projects into a harness
  (Claude Code, Codex, Cursor, OpenCode, and ACP harnesses that take HTTP) are
  handed as Mako's endpoint (`/servers/<name>`), never as a command.
- A harness's own server in its own file (Claude Code's `~/.claude.json`, user
  scope) is handed the same way under its own name, which replaces the file's
  copy for that launch (`ownStdioServers`, `tools/handed-stdio.ts`). Its
  environment is read from the file as the server starts, never sent anywhere
  else. One whose command, arguments or variables name a variable (`${...}`)
  stays the harness's: Mako would expand it differently.

The handshake and the first page of each list (`tools/list`, `prompts/list`,
`resources/list`, `resources/templates/list`) are answered from what the server
answered last (`StdioListings`, `mcp-stdio-listings.json` in the user root,
mode 0600), keyed by its command, arguments and variable names, never values.
So is what a harness asks before its handshake (Claude Code's
`server/discover`, which most servers refuse). The first other request starts
it, replays the harness's own `initialize` and `notifications/initialized`, and
is answered once it's up; every start answers the lists again, so a changed
server lists as it is from its next launch. A server with nothing kept starts as
the harness connects, as before. A server that asks for `roots/list` is told the
Thread's checkout; one that asks anything else back (sampling, elicitation) is
refused once and left to its harness from its next launch, which can answer.
agy measures every server's listing against its tool budget (`ToolListings`):
that reads the kept stdio listing too, rather than starting a copy to ask.
Mako measures its own tools afresh for each grant and role. If either built-in
listing fails, the whole budget is spoken for. External servers stay reachable
through `more_tools` and `call_tool`, listed on demand. HTTP and SSE listings
with request headers are measured separately because one URL can serve
different grants.

The fitter reserves 1,800 bytes for the two discovery tools, including the
JSON-escaped server summary. `more_tools` shows up to 24 matches at a time.
Repeat the same `words` and `server` with the returned numeric `cursor` for
the next page. The total counts matches on reachable servers. A miss suggests
a few names. Use the exact name as `words` and select its `server` for the
full schema, including schemas too large for a search preview. `call_tool`
still accepts the server, tool and arguments directly.

`npm run bench:mcp-lazy -- --threads 7` stands in for that setup with pinned
Claude Code against the scripted model: 7 idle sessions held 7 server
processes, 542 MB (77 MB a Thread), before; none after. The first call, start
included, took 127-628 ms model turn to model turn; the next took 10 ms.
`scripts/test-lazy-stdio.ts` (in `npm run test:mcp`) holds the behaviour.

### A server that's off, or keeps failing

Claude Code ignores `disabled: true` on a server in `~/.claude.json`, so one the
desk shows off still started. A harness's own server that's off, or waiting
below, is now named in the launch's `deniedMcpServers` and doesn't start.

A start that fails (its command isn't found, it exits or errs before answering
`initialize`, or doesn't answer in 30 s) counts once per launch against the
server (`McpFailures`, `mcp-failures.json` in the user root). After 3 launches
in a row it waits 10 minutes, doubling to a day, and isn't started or handed
meanwhile: the registry marks it `waiting` and unavailable. Settings ›
Integrations › MCP servers shows why, in Mako's words (never the server's
output, which can hold a value), when it's tried again, and Try again
(`mako:mcp-retry`), which forgets its failures. A start that answers forgets
them too.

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
the waits lets a command starting with `MAKO_NATIVE=1` run
(`$env:MAKO_NATIVE=1;` in PowerShell, which has no such prefix), after the Mako
tool failed or when the person asked for that very command; an agent CLI's says
only once `agents_start` itself refused the work, since an OpenCode agent asked
to run one took the plainer offer at once (2026-11-26). A wait has no failure
that sleeping or watching gets round.

A polling loop that feeds a timed `read` from `< <(tail -f /dev/null)` also
gets the `sleep-loop` refusal, even in the background. Each timeout can leave
another follower running. Give `wait` the condition to check with `passes`
and end the turn. Following a real log or opening the input once outside
the loop does not trigger this rule.

A line is read as the shell it runs in reads it, and a refusal gives the
override as that shell writes it (`CallThread.shell`). Codex runs its lines in
PowerShell on Windows (its driver's `windowsShell`) and Claude's Bash is Git
Bash there. The others don't say: a line only PowerShell could run is read as
PowerShell (`looksPowershell`), and their refusals give both forms. Read as
Bash, a here-string's own lines are commands and `& $python` leaves one in the
background (`contracts/powershell-words.ts`; `test-powershell-calls.ts`).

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

A cloud machine's check is its read of the account's preferences (`syncForMove`). It holds while the machine's
credential renews, which a standby does as it resumes, often just as a continue's `host.move-ready` reaches it.
A renewal is the same machine of the same account, so the store keeps its account and each request goes on the
credential current then (`followMachineLink`). Only a link to another machine or gateway binds the store anew. A
request made before the machine paused can hang on its dead connection until it times out. Once the link is back
(`PreferenceStore.linked`, on a new link or a renewed credential), a check doesn't wait behind it. A wake that renews
nothing, or the agent's same link again, does the same through `PreferenceStore.resumed`
(`MachineRuntimeOptions.resumed`), restoring or not, without the rest of a relink. Nothing is read again: a request
that had failed before waits for the next sync, and one lost in flight that then fails is retried once, as after a
relink. A refused check says the Thread stays where it was,
without sending the person anywhere. The host's log says why, as `account-changed`, `no-answer`, `mcp-changed`,
`timeout`, or the account's HTTP status.

### Reading Thread tool results

The tools a Thread sees depend on its role, access and setup. The full
`mako` listing has these reply formats.

| Tools | Text in a successful reply |
| --- | --- |
| All `agents_*` and `simulator_*` tools | One JSON object |
| `thread_move`, `thread`, `settings`, `appearance_set`, `harness`, `machine`, `automation`, `automation_run`, `wait`, `apex`, `memory_save`, `memory_recall`, `skill`, `hook`, `mcp` | One JSON object |
| `worktree_status`, `worktree_bring`, `worktree_update`, `app_status`, `pull_request_status` | YAML reports or a short message |
| Other `worktree_*`, `app_*` and `pull_request_*` tools, `recipe_*`, `port_holder`, `diff_comments`, `issue_link`, `thread_search`, `thread_read`, `show`, `environment_variables` | Text for the reader, including logs, recipes or requested history |
| `more_tools` and `call_tool` when other servers exceed the listing budget | Tool descriptions and schemas, or the other server's own content |

### Merged tools

A tool that was only a mode of another is that tool's mode, so a listing pays for one tool, not two, and
`thread_history`, whose seven actions shared one schema, is two tools with a small schema each
(`contracts/merged-tools.ts`, 2026-12-23):

| Old tool | Now |
| --- | --- |
| `agents_wait` | `wait` with `action: "hold"`, its Fins in `on` |
| `app_restart` | `app_start` with `restart: true` |
| `app_probe` | `app_status` with `probe: true` |
| `appearance_get` | `appearance_set` naming nothing to change |
| `recipe_guide` | `recipe_save` with `guide` (`index`, a section or `all`) |
| `thread_history` | `thread_search` for `action: "search"`; `thread_read` for the rest, picked by what the call names: nothing or `index: true` for `turns`, `turns` for `read`, `ref` for `payload`, `export: true`, `thread: "project"` for `list`, `sessions` for `batch`; `read` without `turns`, the newest turn, is `turns: "last"` |

At link 46 the host retired all six old names. Saved transcripts still show them. Stale callers
must list tools again. A held wait goes through `mako:turn-wait`. Already armed waits keep their
keys and pending actions keep their original owners.

Read-only modes still ask nobody at any access (`readsOnly`). Restarting, saving a recipe and
changing the look retain their usual access checks.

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

A scoped `agents_read`, `thread_read` or `thread_search` never creates an automatic overflow file.
The grant is checked again before returning. Large report replies keep the report ID when
available. Reduce `maxChars` or use `select` to read the original field. Explicit history
exports still require their own authorization.

For exploratory local logs, `app_logs` with `jsonl: true` leaves short replies inline.
A successful reply over the limit replaces its usual preview and file with one local
scratch file and a receipt giving its size and SHA-256. Each JSON line contains `line`
(one-based) and `text` from the cleaned, scrubbed tail, including empty lines.
Search that file on the same host. It describes only the returned lines, may disappear
with scratch cleanup and grants no right to run a command or settle work.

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

### Waiting for checks and device answers

A check or an answer can arrive while another item in the same call is still being read. The host keeps the first
answer from each subscription during setup. With `any`, an early answer can finish the call inline. With `all`,
the saved wait includes the answers already received, even without a deadline. Only that wait can hear subsequent
answers. Cancelling, replacing or finishing it retires those listeners, as does leaving setup without a new wait.

The host registers checks before reading device answers, regardless of the order in the request.
Stopping the host aborts pending subscriptions and prevents further dispatch or arming from that setup.
If a queued check had no start time saved when the host stopped, the restored wait reports its outcome
as unknown. A later run in the same slot cannot supply its result.

An app has one check slot per tier. Wait for one full target at a time. A failed device read leaves the outcome
unknown. Retry observation of the same ask when connected and verify the outcome before repeating an action.

A running check is identified by its app, tier and start time. A named target must match the one that started
the run. A queued check follows its own build-slot request through start or failure. If a newer run has taken the
slot before the result is read, Mako reports that the original ended without attributing the new exit code to it.

A PR watch counts reviews from the start of setup. A read in flight can answer only registrations that stayed
open on that PR. If this host has no reader, the wait is unavailable. A temporary read failure still arms the
wait and the response explains the retry. Fifteen minutes of continuous failures yield an unknown outcome.
Rate-limit pauses do not count. A head with no checks for fifteen minutes reports missing checks. Neither
outcome means CI passed. These intervals are checked on the next scheduled read.
