# Provider composition

This page holds how each harness is installed, launched, observed and continued through the harness contract. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## Grok Build and Cursor

Choose **Grok Build** for the [terminal agent](https://docs.grok.com/build/cli/headless-scripting).
The stored harness ID stays `grok`. **Cursor** keeps the existing `cursor` ID and the
[desktop agent's TypeScript SDK](https://docs.grok.com/build/agents-window/sdk/typescript).
The SDK still ships as `@cursor/sdk`. The [Agent SDK](https://docs.grok.com/build/agents-window/agent-sdk/changelog)
is a separate package for building agents. Mako uses neither it nor headless prompts as a backup for a live Thread.

A saved ID selects the same driver on every start. The two stores, login methods and permission models differ.
Renaming the terminal agent leaves existing Threads, Fins, accounts, defaults and files in place. A failed
start never authorizes sending the message to the other driver. See [account routing](multiple-accounts.md#grok-build-sign-ins).

| Operation | Grok Build (`grok`) | Cursor (`cursor`) |
| --- | --- | --- |
| Interactive turn | ACP over `grok agent --no-leader stdio`. Text, reasoning and tool updates stream through the ACP decoder. | The SDK child streams run events and tool calls. Shell output needs one identifiable running shell. |
| Access and approvals | Ask, Auto and Full are launch choices. Plan changes live. Shell decisions have recovery evidence. Edit, MCP and plan answers prove submission only. | Full access only. Plan is per message. The adapter does not enable interactive approval callbacks. |
| Steer, queue and stop | Text reaches the next step after a running command. Attachments wait for the next turn. Only an explicit rejection releases a sent steer back to the queue. An unknown reply stays uncertain. Stop asks ACP to cancel. | A steer can interrupt a command but waits for a subagent. Stop cancels the SDK run. Both drivers use Mako's durable queue. |
| Restart and fork | `session/load` reads the session by ID under `GROK_HOME`. Native fork needs the saved prompt index. Older turns without one use transcript continuation. | `Agent.resume` reads the SDK store, importing legacy Cursor stores when needed. A native fork uses the selected run's saved checkpoint. |
| Tools and Fins | HTTP MCP, client hooks and the native spawn and workflow switches route delegation to Fins. | HTTP MCP, shell guard and exclusion of the main agent's task tool route delegation to Fins. |
| Models | The CLI list controls availability. Cached metadata supplies valid reasoning choices for listed models. Faster models have their own IDs. | The SDK reports model parameters, including effort and fast where offered. |

Concurrent subscription lookups for the same Grok account and settings share a running model query
across folders. Closing the last waiting folder cancels the process. Key accounts keep independent queries.
The model cache checks the saved key's version or the machine key's in-memory revision from the launch.
Changing keys in place invalidates the list without another secret read.

The account check in `execution-admission.ts` runs again before a steer. Setup cannot replace the
selected key, Grok login file, model endpoints or launch policy. A project can still use its own values
for its app. A fresh launch and a wake apply the same rules before the ACP fork or session opens.

The table describes the adapters in `packages/host/src/harnesses/grok/acp.ts`,
`cursor/sdk/live-declared.ts` and each harness's `layer.ts`. The synthetic checks are
`scripts/test-access-modes.ts`, `test-execution-admission.ts`, `test-queued-steering.ts`,
`test-grok-store.ts`, `test-grok-connection.ts`, `test-grok-models.ts` and `test-cursor-sdk.ts`.
They do not certify a new vendor build. [#3413](https://github.com/Verbiflow/mako/pull/3413)
reported successful scripted sessions and decoding on Grok 1.0.122, but its tool and concept records
still named 1.0.116. Keep the tested pin until those recordings have been reviewed.

## Provider composition

A provider is installed once from `packages/host/src/harnesses/<id>/index.ts`. That
module contributes independent capabilities to `providerHost`: metadata and
model discovery, native and ACP execution, accounts,
MCP discovery/writes, and skill roots.
Consumers query those registries; they never maintain another list of provider
ids or branch on all known providers. Provider-specific wire syntax and paths
belong under that provider's directory. A new provider adds one module to
`packages/host/src/harnesses/harness-host.ts`; it does not add switches to shared consumers.

On a start, resume or transfer, the driver names the harness that needs MCP discovery.
If its account setup fails, the launch fails. If another harness can't prepare its
account, the registry reports that harness as unavailable and retries on the next
start. It reads neither that harness's default profile nor a cached listing in its
place. Healthy sources still contribute their portable servers. To keep a known
conflict from becoming a new launch permission, the registry remembers server
names and fingerprints for the last 64 folders in this host. These can block a
conflicting definition but can never supply a server. Full discovery and account
sync still require every route, since a partial list could look like a removal.
`scripts/test-mcp-startup.ts` exercises both launch and recovery.

A harness's profile loader names the account its model list is cached under (`cacheKey`: what selects the account
and endpoint, never the whole environment or a salted fingerprint, since every host of the person shares the cache) and
where it keeps a sign-in (`signIn`: stores the host stamps by metadata to notice a login or logout made outside Mako).
`docs/access-and-steering.md` describes both, and `scripts/test-sign-in-watch.ts` holds them for every harness.

Each sign-in check reads the current installation state. A working native runner establishes availability.
The host checks the live driver when a runner is absent or unavailable. A missing or removed pinned Devin
build no longer triggers a search for a personal copy on PATH.

The host scopes a saved catalog to the harness, login name, loader key and sign-in store metadata. It stores a
digest of those fields. A changed sign-in stamp starts a new cache entry even for the same login name. A token
renewal can also change that stamp. A folder that defines models has its own list and expiry.

The composer and Fin pickers show the selected login's saved catalog immediately. A pinned account publishes no
default events, so the desk follows an expired snapshot with one explicit check. The host holds the account
environment until that check finishes. An account switch drops the previous choices. The chip can still use the
harness's labels for an explicitly selected model and effort while its login loads. Search stays local and keeps
its query during discovery and retry. An unanswered bridge call expires after 45 seconds.

A failed refresh leaves saved models visible and marks their cache entry stale across restarts. A new model
choice requires a current listing. A model-free start can use native defaults.

A local session on a loader declaring `nativeModelIds` can keep its own model without another discovery
process. The host matches the ID against its live session or the settings it recorded for a verified resume.
OpenCode resolves `provider/model` when the turn runs, after plugins can register providers. Its Zen restriction
still applies. Claude Code takes the model through its SDK. A pin must still be available. Options, new picks,
moves, remote calls and agent calls require catalog validation. No client field can declare a native session ID.
`scripts/test-opencode-settings.ts` checks both loaders and OpenCode's native model parser.
Run `npx tsx scripts/bench-model-catalog.ts` for synthetic cold, warm, switch, restart, failure and search timings.

Every harness's launch, and so every command its agent runs, starts from the person's login shell's `PATH`
(`base/login-path.ts`, `HarnessAccounts.launchOnLoginPath`). An app opened from the Finder has launchd's `PATH`, and
agy, OpenCode and Claude Code ran their agents' commands on it: no Homebrew, no `~/.local/bin`, no nvm, and a model
that found no python3 began every command with its own `export PATH=…`. So a host on a Mac or its own Linux asks
`$SHELL -i -l -c` for its `PATH` as it starts, as VS Code does, and a launch waits for that reading, the first at most
10 s; it's read again once a profile file changes. Launches, sign-in checks and MCP server starts ask several times a
second while agents work, so one look at the profiles' twenty-odd files answers for a second (`MARKS_MS`). Only `PATH` is taken: a profile exports sign-ins too, and a
harness's key reaching it would change its account with nobody choosing. Folders the host has that the shell doesn't
list come first, and Mako's own (a pinned build, Local Control's CLI) are put ahead of all by each launch. A shell that
fails or runs out of time is logged with why, never with what it printed, and leaves `PATH` as it was. A cloud
machine's host never reads it (its image sets `PATH`), nor Windows', nor the fixture desk's. `npm run test:login-path`
holds it; `npm run harness:layer` proves each harness's shell finds the profile's folders (`--no-login-path` shows the
hosts before it).

Every capability a harness has is an entry of the harness contract
(`HARNESS_CONTRACT`, `packages/host/src/harnesses/harness-contract.ts`): it
names the one field of the `HarnessDefinition` that declares it (a family, a
live driver field, `usage`, `rendering`, `models`, `features`), which is
implemented with how or absent with why (`lacks`/`notBuilt`,
`unavailable`/`not-built`, `harnessLacks`/`makoLacks`), never left out. A new
capability is one entry there and one required field; `installHarness`
refuses an entry that reads without words. `test-harness-definitions.ts`
walks every installed harness through the contract: the entries in
`REQUIRED` (`scripts/harness-contract-proofs.ts`) must be proven by the
harness's own recordings, decode pairs or tests, or named with why in
`AWAITING_PROOF`, and a declared lack its recordings contradict fails.
`docs/adding-a-harness.md` is generated from it (`npm run harness:checklist`):
the order to build in, every entry with the field that declares it and what
proves it, and where each harness stands; `npm run harness:doctor -- <harness>`
prints each entry's words.

Whether a cloud machine runs a harness is one required field of its definition, `cloud`
(`contracts/cloud-placement.ts`): `cloudAvailable(via, verified)` once its build is in the machine
image, its sign-in reaches a machine and a session there was proven (`installHarness` refuses
available without a tested build and `cloudSignIn`), else `cloudMakoLacks`/`cloudHarnessLacks` with
why. The contract's `cloud` entry reads it, and the checklist counts unavailable as a gap whoever
lacks it. Every cloud place reads that field and nothing else: a Fin placed there (`admitAway`,
`placeByFacts`; one named is refused with why and the nearest harness that runs there, one only
inherited goes to that harness), every Fin on a cloud machine (its `harnesses()` are those that run
there, so a start, a move and a fallback there alike), a cloud start, prepare, new tab and harness
switch (`CloudConversations.#cloudTakes`), a move (`HarnessKeepsError`, `ThreadHarnessCheck` kind
`harness` with `instead`), a continue (`continueRefusal`'s `harness`, from the clients that hold the
declarations), an automation's cloud run (`AutomationStartPorts.cloud`), `agents_status`'s and
`mako:agents-capabilities`' `cloud`, the composer's Cloud line and harness picker
(`cloudHarnessBlock`), and the web client's cloud catalog (generated `src/dev/harness-cloud.ts`).
Cursor says unavailable: its model runs behind Cursor's own service, so no sealed run proves it on a
machine. `npm run test:cloud-placement`.

Whether a harness is installed is what its driver's `available` says:
`npx tsx scripts/harnesses-installed.ts`. Never `which`: Devin's CLI ships
inside `Devin.app` and isn't on PATH, and Cursor runs through its SDK package.
Live tests take the executable from the same resolvers (`devinExecutable()`).

What a session runs besides its turn is one roster for every harness
(`NativeAgentRoster` in `contracts/native-agents.ts`): subagents and
workflows, and the commands and monitors the agent left running, each with
its `work` kind, `background`, `ambient`, `stoppable`, its command line or
prompt (`detail`), the end of its output once it settles, and the native
messages it was read from (`source`); the host stamps `startedAt` and
`settledAt`. A turn that ended while that work runs is its own state,
`backgroundWork` in `contracts/background-work.ts`: neither running nor done,
counted as the larger of the roster's active non-ambient entries and the
provider's own level (`backgroundTasks`), which can't wedge on a missed end.
The window shows it as an hourglass on the row and tab, a quiet line at the
transcript's end and the Agents panel (an Apex's Overview lists it as Background work); ambient watchers are listed and never
counted there. Work that is processes alone (a dev server, a monitor, a schedule: `backgroundProcesses`) isn't the
Thread at work: it reads idle, saying what still runs, and a restart lists it apart (`docs/updates-and-exit.md`,
"Processes agents leave running"). What a provider still holds that wakes it, ambient watchers such
as Claude's Monitor included, is `pendingWake`: a Fin's turn that ends on it
waits on it, and a session holding it is never hibernated (`canHibernate`),
since closing the process ends it and nothing would wake the Fin. An entry
nothing says the end of is believed for `HELD_WORK_CEILING_MS` (6 hours) from
its start, no longer (`heldWork`, `staleWork`), and a task Claude's level drops
between turns with no notification is settled unknown after
`DROPPED_GRACE_MS` (30 s; a Monitor that timed out or that TaskStop ended),
unless a later level lists it again. A notification later than that still
wakes the Fin, and the end the grace inferred leaves an unsent digest once the
Fin works or reports again, so its Apex hears one outcome. Each Fin has one
ceiling timer at a time. Claude's roster reads the SDK's task events and its
`background_tasks_changed` level (a Monitor reports as `local_bash`, so its
kind comes from the `tool_use` that started it), Codex's the terminal list,
Grok's its `background_tasks` list, Devin's its backgrounded exec calls and
OpenCode's its shells. A driver that can stop one entry alone declares
`stopNativeAgent` (`mako:live-stop-agent`); Stop ends all of it as each
`backgroundStop` says. Cursor's SDK 1.7.0 keeps a shell it moved to the
background running past its run, until the agent closes, so on Stop Mako's
SDK child closes the agent once a shell or subagent has run and resumes it
in the same process (`stopShells`; `scripts/prove-cursor-background-stop.ts`
checks it live). Cursor reports no list of those shells, so its roster
shows none and the desk offers no Stop for them between turns; an idle
child's close ends them. Cursor declares that `unobserved` until the roster
shows them. Its subagents still end with their run, which its driver
settles itself. On a
harness whose `backgroundStop` is `ends-with-turn` (none since then) the
host ends what the roster still shows at work when its turn ends, as the
turn ended (stopped, failed, or unknown for a turn that finished), and
heals a journal a build before saved that way when it reads it
(`endedTurnsOnRead`); `test-roster-turn-ends.ts` replays ten subagents over
a stopped and a failed turn and a restart. A roster entry's progress shares the frame's flush;
its start and end flush at once. `npm run test:background-work` replays
Claude's captured messages and covers the state, the ranking and the
conflation; Settings > Diagnostics lists each session's background work with
its sources.

If the Codex app-server exits during Stop, its disconnect reaches the host
immediately. Cleanup can no longer confirm how the turn ended. The session
shows the failure so the next message can resume the same thread without
repeating the interrupted request.

Work Mako runs for a turn that nothing wakes its agent from is named once
(`UnwaitedWork`, `conversations/unwaited-work.ts`): a turn that ends with its
app check running or waiting for a build slot (`EnvironmentTools.checksUnderWay`),
a command or a pull or push it left on another device (`RemoteControl.left`:
what each `exec` and `exec-read` answer said still runs, at most a day), or a
Fin it started with `wake: never` at work, and no wait of its agent's armed
(Mako's own Shiver check-in isn't one), is told at its next turn's start what
it left and how to wait on it, in the front door's lines. Each piece of work is
named once by its own key (a check's start, a job's ID, a Fin's last report),
never again however many turns it outlives; a Fin under the default `wake`
isn't counted, its result wakes its Apex anyway. `npm run test:unwaited-work`.

The transcript draws that work one way whatever the harness, from each tool's kind and what a harness declares
beyond it (`BACKGROUND_ROLES`, `@mako/sessions/background-roles`, read by `@mako/sessions/background-calls`): a
command that goes on past its call is the one row of the call that started it, named by its command, ending on its
standing (Running, Completed or Failed with its exit, Stopped, or In the background where nothing says its end), and
every later read, input or stop of it (Claude's TaskStop, Codex's empty `write_stdin`, Grok's
`get_command_or_subagent_output`, Devin's `get_output`, agy's `manage_task`) folds into that row (`BackgroundLinks`),
opening onto its newest output and a line for each. A call names its work by the handle the starting call's
arguments or result state, the roster's `toolId`, or, where the harness never says the handle over its wire (agy,
Grok), as the one command still running when it was made. No row is named by a handle. A subagent is one agent card
ending on the same marks, its waits and messages folded in the same way; a native spawn Mako's routing refused reads
"Didn't start …", never a failure. A stop the harness fails because its work had already finished (agy's kill of a
task whose status is DONE, which a model sends as the task ends: `BackgroundRole.over`) asked for what was already so:
it reads "It had already finished" in its command's row, which stands Completed, or ends "already finished" alone,
never red, since nobody has anything to do about it. A call that lists every task says so ("Listed background tasks"). The summary
over the work counts what its rows show: a folded call with its command, and a refused spawn as no agent started. A
Fin is a Thread, drawn as its card. The code that reads all of this is one piece
read as a transcript draws (`background-work.ts` and its rows, `backgroundWorkCode`), handed what it needs of the transcript
(`workKit`) so it splits nothing off the window's start; until it's here every call is its own row. The contract's
`backgroundRows` entry words each harness's mapping (`npm run harness:checklist`); `npm run test:background-rows`
renders each harness's recorded calls, and `npm run prove:background-rows-live` records them from the real builds.

Glossary: a Thread another started or took is a **Fin** (`FIN_WORD`), and a
Thread together with its Fins is a **Shiver** (`SHIVER_WORD`), as a group of
sharks is. An **Apex** (`APEX_WORD`) is only a Thread the person made one, to
own an area: its profile in the `apexes` table is what makes it one
(`Agents.isMadeApex`), never starting a Fin. Any Thread **leads** its Fins
(`Agents.leadsFins`: its roster, open or ended, a held start, or `role:
"lead"`), and agents' words call it their lead (`LEAD_WORD`, "the Thread that
started you"); the person reads "the Thread that started it" (`STARTED_IT`),
never "lead" as a noun. Three things follow, each its own:
- Leading Fins is every Thread's, the same mechanics whatever it's called:
  starting on any harness, reports, digests, decisions, `agents_answer`,
  waits, stop and resume, budgets, placement on devices and the cloud, and a
  Fin leading its own Fins (`role: "lead"`). A leading Thread stays a Thread
  on every surface, its Fins under it with their count, and is offered "Make
  this an Apex…".
- Peers are made Apexes only: `scope: apexes`, the account's Apex directory
  (`accountApexes`), the briefing's peers (`apexSystem`), Apex mail with its
  guardrails (here, across devices and the cloud), handoffs, `hand` and the
  router's drafts. Any Thread may write to an Apex (`apex:<name>`); an
  ordinary Thread is never advertised to others and is reached only as
  `thread:<handle>` when the person or a message names it, under the same
  per-pair limits (`apex:` still takes one, as older transcripts say it). A
  Fin writes to no other top-level Thread: its lead or its Shiver.
- Identity and files are made Apexes only: name, description, PLAN.md,
  RULES.md, FIN-RULES.md, the plan and needs-you lines at each turn, the
  Overview's header, the avatar and the Apexes section. A leading Thread that
  kept notes when every lead did keeps reading and writing them
  (`Apexes.keeperOf`, `ledRole`), and Make this an Apex adopts them where they
  are; a Thread that starts leading now keeps none. Every lead has the NOTES.md
  Mako writes for its Fins (`docs/access-and-steering.md`, "What a Fin starts
  with").
Every Thread's harness has its own subagent and workflow tools refused and
pointed at `agents_start` (#1588), Apex, leading Thread, Fin or neither.
Data structures still say parent and child (`thread_parents`, `ChildState`),
and the wire keeps `"lead"` for the role and for a question the lead answers
(`LEAD_ROLE`, `blocked.on`), so builds on either side read each other. The
engine's own identifiers predate the split and still say `apex` for a lead
(`Agents.apexOf`, `ApexCaller`, a tool role's internal `lead`). Settings ›
Fins keeps a rule field for each reader (`ROLE_RULES`): every Fin
(`fins.forFins`), every Thread that starts Fins (`fins.forLeads`: any
top-level Thread and a lead Fin) and every Apex (`fins.forApexes`, which
every top-level Thread read before Apexes were only the made ones). The group's word before the Shiver, `crew`, stays only where an older
build or a stored record still says it: `agents_list` takes `scope: crew` as
`scope: shiver` (`LEGACY_SHIVER_SCOPE`, never advertised in its schema), the
CLI takes `--crew`, a kept brief's intro still reads as one
(`CREW_INTRO_TAIL`), a kept transcript's `agents_list` row still reads as
the Shiver (`makoToolWords`), and a turn wait keeps its stored `crewStep` key
and ID seed (`SHIVER_WAIT_KEY`); a check-in stored as "Waiting for the crew"
reads as "Waiting for the Shiver" (`turnWaitDescription`).

A Fin's edge is the record (`thread_parents`, `contracts/agents.ts`), on its
`ThreadRef.parent`, so `threadList` lists it under its Apex and never as a
Thread of its own (`listedAsThread`), while its copy and originals still
sync right after its parent's (`uploadScope`). How a Fin stands is computed,
never stored (`childState(edge, thread, journal)`). `Agents`
(`conversations/agents.ts`) starts, follows, delivers and ends them; each
verb is defined once in `contracts/agent-tools.ts` as `mako:agents-<verb>`
(start, move, link, list, read, report, stop, wait, status), its schema generated from the
handler, and reaches the agent three ways from the one projection
(`conversations/agent-tools.ts`): the in-Thread `mako` server, `mako agents
<verb>` and `mako mcp`, the caller named by `MAKO_SESSION_ID` and proved by
`MAKO_SESSION_PROOF` (a claim without it can't do what only a lead may, and
every call that changes something logs its caller: `docs/oir.md`). A start
commits the Fin's Thread, its edge, its Session and its first request (the
brief, the Apex's words, not the person's) together
(`LiveStartOptions.parent`), at an access tier no higher than its Apex's.
Every brief ends saying how its final report reads (`FINAL_REPORT`: the outcome
first, what it needs, exact paths, commits and numbers, what was and wasn't
checked, then a stop, long evidence in a file), and a lead's carries
how a lead splits work (`LEAD_BRIEF`, `SPLIT_WORK`, `APEX_QUIET`): start every
independent piece in one turn with its files in `touches`, `after` for one that
needs another's output, a piece on the same files in the same Fin or stacked on
its branch, one feature, bug or refactor as one Fin; then merge in after-order,
check the whole and only then say it's done; and no word to the person on a
report that changes nothing for them. A deliberate Apex's role line decides who
does a task before that (`APEX_DECIDE`): another Apex's area goes to it, small
work is its own turn. `agents_start`'s description says it short, with worked
examples and what not to do. In the 14 days to 2026-11-26 none of 23 Fins
started with `after`. The person's card of a brief leaves those lines out
(`agentWords`, `test:orch-comms`). A lead Fin is an option, never the
default (the person's decision of 2026-12-04): no guidance sends a wave of
Fins to one. A brief may carry a Decision Packet (`brief.packet`: goal,
decisions, rejected alternatives, patterns, `sourceRef`, the starting
conversation by default), which a Fin starting its own Fins passes on merged
into each of their briefs (`mergeDecisionPacket`, `Agents.inheritedBrief`);
past 32 items a list, the rest is carried into the objective (`fitBrief`). A
placed device from before it drops it.
Several Apexes in one repository: a new deliberate Apex starts in its own
worktree (its integration branch, from a spare when one is ready), so its Fins
branch from it and merge into it (`homeOf`) and the person's checkout stays
theirs; a folder that isn't a checkout runs in place (`ApexesDeps.worktrees`,
`plannedCheckout`). A start's `touches` meet what another Apex's open Fins on
this device said they'd touch and what they changed, in the same repository,
and the refusal names that Apex to ask (`agents_send to apex:<handle>`), its
branch to stack on, or `proceed` (`startOverlap`, `OverlapMate.apex`); they
meet another Apex's queued and starting Fins' `touches` too, and what its Fins
placed elsewhere said they'd touch (`touches` crosses `mako:agents-place`). A Fin
stacked on another's branch (`workspace.base`) is told once a tip, queued
after its turn, when that branch moved under it: new commits, or a rebase or
force-push (`baseStanding`, `Agents.baseMoved`, read from Git's refs when the
base Fin's turn ends). `pull_request_merge` lands one Thread at a time into a
base on this device (`LandLeases`, `landing`, held at most `LAND_HOLD_MS`):
another lander waits ("Waits to land: Backend is landing #431"), and after
another Thread's land a branch that doesn't hold it is sent to bring the base
in first; a base whose rules use GitHub's merge queue gets it queued instead
(`mergeQueueRequired`, `queuePull`: GraphQL `enqueuePullRequest`, pinned to the
head its checks passed on, which needs no auto-merge setting), and the person's
own merge from the Git sidebar is queued the same way. The tool says its place
in line. It says queued only with the queue's entry to show for it; a pull
request GitHub won't take is refused naming why (`mergeBlockers`): a conflict, a
review it needs, a required check missing or failed, or the code scanning alerts
its change brings, by number, rule and file (those open on the base too don't
count, as the code scanning rule doesn't count them). A wait on it until merge
(`pullOutcome`) ends when it merges, when the queue takes it out without merging
(`dequeued`), or when auto-merge is on (`gh pr merge`, a Mac built before the
queue) but GitHub blocks it once its checks finish (`blocked`, with the same
reasons), all read over GraphQL only for a base with a queue
(`RequiredChecks.queue`, `readPull`'s `mergeQueue`). The removal's note says
GitHub's reason and, when the merge group's checks failed, which failed and the
run to read, from the same query (the removal's `beforeCommit` is the group's
head): "left the merge queue without merging: failed checks (Lint and
typecheck); run <url>". A removal GitHub writes as it merges (`merged`) is no
drop, and the queue's last word is what counts, so one it went back in after
isn't either. When that GraphQL reading fails, the issue's REST events
(`added_to_merge_queue`, `removed_from_merge_queue`, a conditional read) still
say whether it was taken out, without the reason (`readQueueEvents`). The watch
hears a removal from within `DEQUEUED_GRACE_MS` of the wait; a `wait` armed
later on a pull request the queue dropped, with auto-merge off, is answered at
once instead of armed (`pullStandingOutcome`), since nothing would end it until
someone queued it again. On 2026-12-11, #2258's wait for its merge sat an hour
after the queue dropped it for failed checks: the host ran a build from before
the queue's outcomes, and `test-turn-waits-engine.ts` replays that sequence. The lease is the account's once this
host's link agreed version 37 (`AccountLandLeases`, `@mako/protocol/land-lease`,
`LAND_LEASE_PATH` on a device's sign-in, `machineLandLeasePath` on a machine's
credential): one per repository and base across every device and machine, the
last land kept beside it so a lander elsewhere brings it in too, taken again
every `LAND_RENEW_MS` while a merge is under way and taken back past its hold.
A host that isn't signed in, or whose account has no path for it or can't be
reached, keeps its own (`LandLeases`), as before. `test:fin-collisions` holds
all three (`test-stacked-base.ts`, `test-land-lease.ts` on real Git, two
devices through the protocol's gateway for the account's lease).
A harness with no mode at or below the tier asked (Cursor's one mode is
full) sends a Fin that named no harness, model or rule to the person's next
harness that offers it, and otherwise runs it on the harness's nearest mode
within its Apex's own (`fitAccess`, `modeWithin`), the start's note saying
which; only a mode wider than the Apex's is refused. It starts
here, on another of the person's devices (`place: device:<name>`, below), or
in the cloud (`AgentsDeps.cloudFins`, wired for every device signed in to the
account, `accountCloudFins`), whose account says whether it takes one: its
plan, its spend ceiling, or a cloud that keeps Fins closed, each a refusal
with its reason. With no place named and no room here, a start goes to the
first place the facts say fits (`placeByFacts`): another of the person's
online devices with the harness and room, the most room first, as each says
of itself (`mako:agents-capabilities`), else the cloud once it has room; its
answer says where and why (`placedBecause`). A dip moves nothing: while this
device took one more within the last two minutes, or has room for it again
and is climbing back (`Allowed.lately`), the start waits here and its answer
says the shortage is of the moment. Another device may lack what the work
needs, and only its brief says so: on 2026-12-21 a brief to test every
harness left on a dip of seconds for a device with one. A shortage that lasts
does move it, and the answer's note says that was the only reason, with
`place: here` to wait instead. A start already waiting here stays here. Nothing fitting, the refusal
says what each place is ("Studio: offline", "cloud: closed to Fins by the
account"). A proof's host still opens cloud Fins on its own account
(`MAKO_CLOUD_FIN_PROOF=open`, `HostConfig.cloudFinProof`), and a host
that isn't isolated, is packaged, or names no cloud of its own (`MAKO_CLOUD_URL`
unset or the one its build was stamped with) refuses to start with it
(`scripts/prove-fins-cloud.ts` is that host, its Apex driven a line at a
time, against a gateway the driver names in `MAKO_PROOF_CLOUDS` whose
`/health` says `staging`, and ending through one path that signs out, stops
the host's process group and removes its folders): opened, a start keeps
its row (with its launch digest, `cloudFinInputSha256`, and its folder's
committed source, or with `workspace.branch` that branch's pushed tip in each
repository, else with `workspace.base` base's, as `docs/cloud-experience.md` says) before the account reserves it,
under the Thread this device lists for its lead (`listedThreadOf`, so a Fin
starts one as its lead does), and makes it into its own
cloud Thread (`cloudFinThread(op)`), then is placed there through
`mako:agents-place`, each step repeated under its op after a lost answer, and a
stop asks the account first (`scripts/test-fins-cloud.ts`, in
`test:fins-placed`). When its place has no
room, a start waits there and starts by itself, behind every start that waits
for the same place ("Queued: 3 ahead, waiting for room"); `queue: false` is
refused instead, with the count and the places that have room. Waiting is the
default because a refused agent only ever asked again with `queue: true`
(nine times in the week to 2026-12-20). The one start still refused unasked
is one to the cloud once its day's spend is reached or its limits can't be
read, since no Fin that ends makes room there (`freesAsOneEnds`).

Room belongs to the place a Fin runs in, and nobody sets it. No count goes
across places: a full cloud never holds back a start here, nor a busy Mac one
in the cloud. This device decides its own number, every other device says its
own (`slots`), and the cloud has the person's plan and daily spend. Builds
until 2026-12-21 had a number the person set per device, a ceiling over every
place and a running limit per tree; what a file or an account still holds of
those is read by nothing, and an older window's call to set one is refused as
unknown.

A device's usual number (`deviceCapacity`, `fin-capacity.ts`) is its cores and
memory, less a reserve for the person (a seventh of the cores and a fifth of
memory where they work at it, less on a headless box), less room for a few
builds, divided by what a Fin costs there: its light cores and memory outside
builds, and the share of its time a build runs. Costs are learned per harness
on that machine (`FinCostModel`, 75th percentiles moving over days, priors
from 2026-11-03: 0.35 core, 0.8 GB, builds 6 cores and 3 GB), and weighed by
the harnesses it has run over time, not by who is at work this minute, so the
number doesn't swing as Fins come and go. Memory is the
physical footprint of the Fin's process tree (`physicalFootprints`:
`ri_phys_footprint` on macOS, `Pss` on Linux), which counts a shared binary
once; summed resident sizes, which version 1 of `fin-cost.json` stored, read
two to three times higher (a Claude Fin about 0.3 GB against 0.13 GB). A
version 1 file's memory estimates are scaled once, per harness, by its first
reading's footprint over its resident sum; its cores are kept. That is 17 on
a 14-core, 36 GB Mac, 2 on a 2 vCPU 8 GB box, and at most `DEVICE_CEILING`
(64).

What the machine has left lowers that number (`roomNow`): the Fins at work,
and as many more as free memory past a sixteenth of the machine's, and free
disk past 5 GB, still fit. Whoever holds the rest (the person's apps, their
own Threads, warm providers, a build) reads the same in free memory. The
system's own memory warning halves the number and its critical level quarters
it; busy cores, averaged over a minute, and heat take it to half at the
lowest, since a thinking Fin needs next to no CPU. `CapacityGovernor` moves
the number there by the time that passed, never by how many starts looked: at
most to 55% in one 10 s look, and up a sixth of the usual a look, so a single
bad reading costs a machine some places and never all but one, a real
shortage closes within half a minute, and it's back about a minute after. A
running Fin is never stopped.
Free swap says nothing by itself: macOS adds a swap file whenever the ones it
has fill up, so it counts as gone only when the disk has no room for the next
(`swapSpent`). Until 2026-12-21 little free swap, or one Fin's build passing
the memory kept for builds, set the number to 1 with many GB free, and it came
back one place every 10 s; replayed on the same readings, that spent up to 35
minutes at 1 where this one spends none (`scripts/lib/fin-capacity-traces.ts`,
which `test-fin-capacity.ts` holds the number to).
A start reads none of this from the process table: free memory and the CPU's
own counters, held for 5 s, are all it waits for, and what each Fin costs is
read on the engine's look alone.
A restarting host brings its Fins back before it starts anything that waited,
a few at a time between looks, as far as there's room, and keeps the places of
those still to come. Their exit and crash continuations reacquire
a place the same way.
Stop and closure still win, and ordinary Threads need no Fin place.
When the account replays changes to cloud Fin limits, all changes during
one pending read share a single follow-up. The earlier answer stays out of
the cache. Signing out cancels the follow-up.
A machine's work is CPU time really spent since the last reading
(`coresBusy`), never the load average: on 2026-11-05 six short `git status` at
a time held this 14-core Mac's load at 18 with 5 cores idle. Every Mako app check holds
one of the builds capacity keeps room for (`BuildSlots`). A build or test run
an agent starts from its own shell goes through the build lane at its call's
gate instead (below). What's shared (the
device's room for Fins, its build slots, a base to land on) speaks one
vocabulary (`contracts/leases.ts`): a holder, a hold limit, release when the
work ends, and a line served by priority class, then round robin across
Apexes (by tree), then age (`inServiceOrder`). The class comes from facts,
never from an agent: Now while the person wrote to that Thread within
`NOW_MS` (ten minutes), Soon for what Now waits on (a Fin whose Apex is Now, a
queued start a Now start names in `after`; one way only), else Background
(`priorityOf`, `Agents.leaseOf`, `servedSpawns`); Now never stops a running
turn, it takes the next free room. A recipe's `exclusiveChecks` waits for every
build slot and holds them all. A wait is a state that names its holder
(`waitWords`: "Waits for a build slot: the full check of Backend has it (since
10:04 UTC)"), and a queued Fin's "N ahead" counts the line as it's served
(`test-leases.ts`). A check that finishes frees its slot once its tree is gone, and its
detached children are left alone: nobody asked for its build daemon to die,
and what such a daemon takes shows only in busy cores. A check that's stopped
frees its slot once its tree and every child its mark finds or a look saw are
gone (`untilGone`, `strays`), and one that outlives SIGKILL keeps the slot
while a waiting check says so. What a stop has seen is kept beside the run's
record (`<key>.stopping`), so the next host counts it and goes on with the stop. A check the last host left holds its slot by
those same two rules, and finding it ends nothing. It's counted before any
slot goes out, and a read of it that fails holds them all (`recoverSlots`).
`FinCapacity` reads the machine on the engine's 10 s tick, which runs only
while a Fin here holds a place or a start waits (`roomNeeded`, a `HostJobs`
demand): an idle host reads no load and no process table. A start that finds
this device full says its number, and when that's lower for now, its usual one
and why (`FinCapacity.lowered`, `placeFull`): "6 Fins are at work on this
device, and it takes 4 at once for now, not its usual 17: little memory left".
The one other
reader is the warm providers' watch, which reads memory pressure alone while
more than two idle providers are warm (`FinCapacity.look`). The cloud, a
machine per Fin, is bounded by the plan and the daily spend ceiling only
(`cloudCapacity`, `AgentsDeps.cloudLimits`), and counted by the account's own
word of the machines running. A cloud Fin whose machine could no longer
confirm it holds none of those places: five asleep since 2026-12-13 had held
five of eight for a week. Until
billing installs a plan, every account with the cloud has the gateway's
default: 8 sandboxes, and a day's spend at the person's ceiling
(`cloud.dailySpendCents`, Settings › Models' "Cloud spend a day", $20 unless they
set one, `CLOUD_SPEND_DEFAULT_CENTS`), which the account reads at each start. What a
tree is still held to is its start rate, not how many it runs, and finished Fins
cost nothing, so nothing counts its starts over its life. The rate
(`TREE_BUDGET`: 48 in any 10 minutes and 120 in any hour, queued starts
counted) only stops an agent starting Fins in a loop, even one paced under
the short window, refused with when it frees
(`startRateWords`). This Mac's load also shows in
the start's answer when it's busy (`macLoad`, `mac`) beside the device's
number (`atOnce`). `MAKO_FIN_SLOTS` fixes the number, as a test's host does.
What waits goes the moment a place frees, by event, never a timer: a Fin
that stops holding one (its turn ended, it stopped, failed, was archived or
waits on its own Fins) or a place whose number rose (`capacityChanged`)
starts the first waiter that fits, first come first started in its place's
line. One that can't go yet, whose `after` isn't done, whose Apex is stopped or
which waits for an answer, is passed over and counts ahead of nobody. As the
host quits, nothing that waits starts: each Fin it closes frees a place, and
until 2026-12-21 a start took it and was cut before its brief
(`test:fin-queue`). Every start is one record per Apex and
client key (`StartRecord`), made before its call awaits anything: the same
key again joins it, and the record alone holds its name, its place and its
stop until it settles; a stop marks it, and `mako:live-start` writes no
edge for a stopped one (`test:start-interleavings` generates schedules of
starts, stops, preparations and crashes against it). Each queued start launches on its own, so
a harness slow to come up holds its place, never the queue; a freed place
is taken within a few milliseconds (`test:background-agents`). One a
Thread's shell ran is followed through its own Session in the catalog and
its process (`agent-runs.ts`, at most `TAIL_READS_PER_SECOND` tail reads
across the host), its end written once. The catalog watches the files that
hold the run's entries (`watchWrites` and `entryPaths`). For example, it
watches a Codex rollout directly, even while the writer holds it open, and
ignores writes to the database of session names. The run reads its tail
on notification. Its row, capture and push keep the ordinary catalog pace
(`WRITE_PACE_MS`). A run stops watching when its end is recorded locally,
when it learns of an end recorded on another host, or when its edge goes
away (`scripts/test-followed-run-writes.ts`).

OpenCode, Devin CLI, Cursor desktop and the Cursor SDK index store many
sessions together. A write used to wake every run watching that store.
Now the catalog asks the provider for stamps by session key (`statShared`)
and wakes the runs whose stamps changed. A missing stamp, a replaced store
or an unreadable one wakes the affected runs too. A stamp as recent as the
start of the query is unsafe to reuse because another write can share its
millisecond. OpenCode's event sequence also distinguishes rewrites with
the same timestamp. Where available, that sequence, the session row and
the newest message number let the reader skip scanning unchanged sessions'
messages. For Cursor SDK 1.7.0 the stamp covers the agent, its run count,
and its latest and active runs with their newest event numbers. Recheck
the run writers when updating the SDK.

The query starts after the watch callback returns so macOS can rearm the
watch first. Writes during a query schedule another pass. Each pass waits
at least `WRITE_TELL_MS` after the last one finished, or `SLOW_LOOK_PACE_MS`
after a slow query. A quiet, settled store needs no queries.

SQLite can write a commit to the WAL before it becomes visible to readers.
Updating the mapped index in `-shm` may produce no file event. Before each
query the catalog checks for a pending commit (`pendingCommit`). If it
finds one, it rechecks the headers with exponential backoff up to two
seconds. A change triggers another query. A commit that stays pending
costs about 300 checks in ten minutes. The last watch ending cancels the
checks. See `packages/sessions/test/pending-commit.mjs` and
`packages/sessions/test/shared-store-moves.mjs`.

Linking it again with another pid
follows it there, and the link's name is its Thread's title. When its
process goes, a process of its Apex's shell holding its Session is the same
run (a chat resumed to hand it a message), and otherwise its end waits until
its Session has been quiet for `END_CONFIRM_MS`. A run whose Session is
written again after its end reads as working while that Session is still
being written, and a digest drops the end the host inferred for it
(`AgentWakes.current`). A stop closes the edge with
its reason (`closedReason`) before it cancels the turn. The cut turn then reports
nothing and wakes no one, and the Fin reads as stopped in those words. A
stop is a pause: a message from its Apex (`agents_send`, the person's
`direct`) or the person writing in its own Thread opens the delegation again
(`ThreadStore.reopenEdge`, `ThreadParent.resumed`) in the same Session, so a
stopped Fin is a Fin still wherever its edge is read, a move to the cloud
included (`treeCut`: no Thread leaves its tree's device apart from it), and
a stopped or failed Fin reads beneath that message when and why it stopped
and what moved since (`finResumedText`): its checkout (`checkoutSince`) and
its branch against the one it goes into, with commits landed there touching
its files (`branchSince`). Git reads the changed paths on standard input so a
large branch can resume within the Windows command line limit. One history
walk finds the ten latest matching commits across the whole branch. Its turns report and wake the Apex again, and a
repeat of the message resumes it once. Archiving its Thread is the one
end: one at work stops in those words, once (`Agents.archived`), and
nothing resumes it until the person restores it (`test:fin-resume`). That
is the archive of its Thread's last Session the person hadn't archived: one
archived while another goes on, as the Session a move into the worktree
forked from, ends nothing. When Mako moves an agent that asked to move
and its Session began a turn while its worktree was made, the move waits
that turn out and keeps the worktree and the branch its agent asked for
(`relocateOnceIdle`), never giving them back to fork (`test:fin-own-move`);
a move made in haste waits no later than its deadline, and the person's
own move from the composer forks at once, as it always did.
A finished Fin's edge closes by itself (`Agents.closeFinished`, `closedFinished`):
six hours after its last report (`FINISHED_CLOSE_MS`), when that report is
`done`, or `failed` asking nothing, and nothing is pending. Until 2026-11-17
only a stop or an archive closed an edge, and the person's store held 113
open Fins, 98 of them done, each in every prompt's note, every list and
every start's read of its journal. A closed edge is passed over by what
looks for open questions and waits, so it closes only with none: no open
question, decision or action (`openReportAsks`, `pendingActionThreads`), no
answer owed either way, no report, answer or pull request's outcome
undelivered, its result taken by its Apex's harness, no queued start or
armed wait naming it, no open Fin of its own, no pull request its report
waits on, and its conversations in memory, idle and empty-handed (no turn,
no message queued, held or being sent, nothing asked, no work its harness
left running, no cut turn, no armed wait). `keptOpen` and
`conversationHolds` read all of it in the same step as the write; a
conversation not in memory is read in first, a slice at a time, and one
this host can't read stays open. A Fin this device placed on another closes
the same way by its device's last word (idle, no stop or start of it owed
there), and its record with the account ends with it; one idle six hours
that still asks keeps its edge and loses its record, which the next thing
that sets it to work keeps again (`placedIdle`). One whose Apex is on
another device is its Apex's device's to close. Closing is bookkeeping: its reason is
`FINISHED_CLOSE`, a stop's reason on the wire, so an older build shows it
as any closed edge and opens it as it opens a stopped one; this build reads
it as done or failed (`childState`), never stopped. Nothing is cancelled,
stopped or reported, and it leaves the front door's note, the Shiver view,
the `apexes` digest, `personAsk`'s walk and the list (counted in `folded`).
It never cuts a Fin off: whatever reaches it opens it again in the same
Session (`reopen`), and the Fin above it with it when that one is closed
the same way: `agents_send` however delivered, `agents_answer`, the
person in its own Thread or by `@`, a pull request's outcome, a digest of
its own Fins, any input its harness takes (`inputDelivered`), any message in
its queue (`moved`) and any report of its (`keepReport`). Only a stop is a
pause Mako's own notes don't lift. Its six hours start over at its next
report, and a stop or an archive of it closes it in those words
(`test:fin-close`). The sweep runs on the job `close finished Fins`, only
while an open Fin has finished, as a turn settles and as a host starts. Its
worktree goes after it: the retention pass (`WorktreeRetention`, Settings ›
Storage), preview-only for every other checkout until the person chooses
removal, retires the checkout of a Fin closed as finished by default, under
every guard a checkout's retirement has (nothing uncommitted, its HEAD on a
fetched remote ref, no private ignored files, no process, terminal, app or
open file in it, not shared, not kept, quiet for the setting's days), and
only one repository's worktree, which Mako can make again. The person turns
it off with one switch, kept in a file of its own
(`worktree-retention-fins.json`) because a build from before it reads the
settings strictly and writes them whole. What the worktree was is kept
(`retired_worktrees`, `ThreadStore.retireWorktree`), its conversations stay
in their folder, and whatever next reaches the Fin makes it again at the
same path before its harness is sent anything
(`ThreadWorktreeService.restoreRetired`, from `Agents.deliver` and from the
live engine's wake and transfer, `restoreRetiredWorktree`): on its branch;
on that branch made again at the commit it was at when it was deleted
since; detached at its tip when another checkout holds it. The Fin reads
which beneath the message, and that installed packages and build output are
gone (`worktreeRemadeText`); its sender reads it in the receipt. When it
can't be made again (its project or its commit gone) the message is
delivered all the same, saying exactly why, and the start goes on as for any
removed worktree (`test-worktree-retention-fins.ts`, in
`test:thread-worktrees`). Any Thread's worktree removed outside Mako, by hand
or by `git worktree prune`, is made again the same way before a start or a wake
(`ThreadWorktreeService.remakeGone`, read from its start's receipt), on its
branch, or from its remote's when the branch was deleted here, with a quiet
line in the transcript saying where and that installed packages and build
output went with the folder. A start that still finds its folder gone sends
nothing: its messages wait for the folder (`FolderHold`, rule 18 of
`docs/delivery-queue.md`) under one line above the composer, on the desk and
in the web app alike (`useFolderHoldNotice`, the phone's `FolderWaitCard`),
offering the one thing that brings it back: nothing for a disk that isn't
mounted, which the host follows and sends by itself once it is; Remake
worktree for a worktree Mako couldn't make; Choose folder for a folder or a
worktree's project that moved (`remakeFrom`, which checks the folder holds the
Thread's branch or commit), its path asked for where there's no folder
chooser (`test-missing-folder.ts`; `test:folder-hold-ui` draws each line on the
mock desk, light and dark). A
stop also pauses what was queued for the Fin (`halt`), and a stop of one
stopped already ends whatever still runs there. A paused message first in
line holds the ones behind it (the person editing it keeps its place), and
nobody presses Resume on a Fin's queue, so a message that reaches a Fin
sends on what its stop or an exit paused behind it (`resumeFin`), its Apex's
messages and Mako's notes, never
one the person paused to edit (`LiveRequest.editing`); a stopped
Fin that is an Apex hears its own Fins' digests only then (`ready`). A Fin
reads working only from `LiveConversations.atWork`: a turn running, a
message being sent, or the next in line (`nextQueued`) about to go, never a
message nothing will send; a stopped Fin never reads working, and only
working Fins hold room against the Mac and the tree (`test:fin-states`). A
Fin's harness asking (`askApex`) wakes its Apex, told whether it may
answer, and so does its agent asking through Mako's tools (an `AgentAsk`, kept
in its conversation and read as a pending approval, `LiveAsks.pending`, which
`agents_answer` and the person answer through `LiveConversations.permission`; its first open ask is on the
conversation's listing line too, as `waitingOn` and `waitingFor` (`askedListing`, read from its control whether it's
loaded or only on disk), so a window that hasn't read the Thread in still lists the ask in its Inbox and marks its row,
and opening it shows the ask whole: a proposal filed before a restart, or by a Thread nobody opened, isn't lost):
an approval under an Apex below full access is the person's at once, and the Apex hears so in the digest's "waits on the person" (`Report.told`).
One the Apex may answer that it leaves for `APEX_ANSWER_MS` (a minute) goes
to the person too (`escalate`), as an Apex mid-turn on a harness that hears
a digest only at its turn's end would leave it; the Apex hears they were
asked, and the first answer is the one the Fin hears. A digest drops an ask
its Fin no longer waits on (`test:orch-answer`). A report says how the work
went and, separately, who must act: a `done` report may ask the question a
`needs-input` one does (its options, the one it recommends, `action`), with
`decides` (`apex`, the default, or `person`). Its Fin reads as done with that
decision open (`ChildState`'s `ended.decision`: its question, `on` and the
same `FinAsk`), never as blocked; `decisionOn` says whose it is: the person's
when the Fin said so, when its Apex left it to them, or when its spawn's
`wake` isn't `decisions`. Its result wakes the Apex as any done report does,
its line in the digest, the front door and the `apexes` digest one
(`decisionWords`: "done; decide: Merge #371? (Merge · Leave open, recommends
Merge)"). One its Apex leaves for `APEX_ANSWER_MS` after hearing it goes to
the person too, as a done report of the same decision (`escalateDecision`, on
`AgentsDeps.later`, which a test fakes). The minute starts when the Apex's
harness takes the digest or the steer that carries it (`decisionHeardAt`: that
request's handoff, or the store's receipt for a steer), never when the Fin
reported: on 2026-11-16 two of three escalations fired while the Apex was
mid-turn on a harness that hears a digest only at its turn's end, and couldn't
have answered. One it still hasn't heard `DECISION_HEARD_BY_MS` after the
report (three minutes: `FOCUS_MS`, as long as Mako lets a working Apex go
before it steers in what waits, and the minute to answer) goes to the person
as before, so none waits behind a long turn; heard just before that, it has
its minute. Both times are read from what's kept (the report, the Apex's
queue, the store), so a restart keeps them. The digest's decision block and
`agents_answer`'s description say the rule where the Apex reads it: answered
with `agents_answer`, closed by a message with `agents_send`, the person's if
left alone (`ORCHESTRATION_INSTRUCTIONS` has no room for it under the 4,096
characters Claude Code shows of a server's instructions,
`test:mako-instructions`). A plain `agents_send` to a Fin sets its open
questions aside once its harness takes it, never answers them
(`docs/access-and-steering.md`, "When a question stops waiting";
`test-fin-decision-window.ts`, in `test:orch-answer`). The person's counts under needs you (`childGroup`) and
reads "Done · needs you: <question>" (`askWords`) wherever asks are answered
(`openAsk`, `personAsks`); the Apex's counts as done. An answer claims the
question before it's delivered, so of two at once (its Apex's and the
person's) one reaches the Fin and the other is refused as answered; a
delivery that fails lets go of it. The claim is the store's
(`agent_answers`, `ThreadStore.claimAnswer`), kept with the request its
message goes as before any delivery, so a restarted host still holds the
decision answered and sends an answer it never delivered once, under that
request (`undeliveredAnswers`), and a repeat of the same answer, in flight
or after, gets that answer's result. An answer settles exactly the ask it
names (`ChildJournal.answered.ask`), never another by the clock: a newer
question is open even in the same millisecond. A delivery that reached the
Fin but couldn't be stamped stays pending, and the next start finds it under
its request and stamps it. The answer is the Fin's next message, and
until its next report its row says who answered (`working.answered`). `test:fin-decisions` holds the matrix,
`scripts/test-fin-asks-view.tsx` the surfaces' words and answers.
"Needs you" is never the whole of it: a Fin's rail row says what it waits on
under its name (`askWords`, else `childLine`), its tab's tip says it, and the
Fin opened from that row draws its ask with its answers above its own composer
(`FinAsks`, read from its Apex's roster and answered through the Apex), or a
line saying on what when nothing there can answer it; an approval its own
conversation holds keeps that conversation's one card. `scripts/test-fin-asks-view.tsx`
holds it.
New explicit report questions carry `retainsQuestion`: later narration,
notice delivery, and reads do not resolve them; an answer, or the Fin going on
past them, does (`AskAside`). `ThreadStore.openReportAsks`
derives pending questions from report IDs, exact answer claims, set-aside
questions and explicit `supersedes` IDs. Legacy rows keep their prior latest-report semantics; never
invent outstanding work from every old unclaimed question. `agents_read`
returns eight pending IDs per page (`afterAsk`), `agents_list` gives counts,
and every Apex dispatch, including autonomous continuations, gets a bounded
pending view. `agents_answer` accepts `ask`, required when several remain;
its receipt names that decision, not completion of the requested review.
`personAsk` also keeps person-owned retained questions reachable after narration.
A Fin may withdraw/replace its own question IDs with `supersedes` and a reason
in summary; progress remains quiet. Existing escalation keeps the question's
original due time across narration/restart and explicitly hands off ownership.
Placed-Fin exact selection is refused until receiver capability is verified.
Ordinary readiness prose still needs an explicit question/action handoff.
`test-fin-obligations.ts`, run by `test:orch-answer`, covers the burst boundary.
A report may name what it waits on outside its tree
(`waitingOn`: a pull request until its checks, review or merge, the person,
or `other` in a few words), carried on the blocked state and the open
decision and said as "waiting on #412 checks" (`waitingWords`) in the digest,
the front door and the strip. A progress report that names it, with the
Fin's turn ended, reads as idle waiting since the report (`ChildState`'s
`idle.waitingOn`, `since`), in the Shiver row, the strip and the front door
as "Waiting on acme/app#371 checks · 12m" (`waitingStateWords`); the
orchestration text tells a Fin to report so and end its turn rather than
poll checks. The report result's `subscriptions` distinguishes a registered
PR watch, an outcome already claimed for delivery, an inactive old wait,
unsupported prose, and a host with no reader. `person` and `other` only
record intent; Actions runs and main-commit CI have no automatic watch here.
An unsupported or unavailable receipt needs a verified external notification
or an explicit outcome owner. Run/job/commit references stay as reported,
including across restarts; no text or artifact is parsed into a watch.
`PullWatch` (`conversations/pull-watch.ts`) reads only the pull
requests open Fins' latest reports name, rebuilt from the stored reports on
each tick and so on start, through `readPull` (the same `gh pr view` and
check normalising `pull_request_status` uses), on the job `read the pull
requests Fins wait on`, which runs only while something is watched: each
read a minute after it's first watched, doubling while unchanged up to
`PULL_WATCH_MAX_MS` (8 min), a minute again once it changes. A reading's
outcome (`pullOutcome`, `contracts/pull-waits.ts`) matched to `until`
(current-head checks settled, or one failed while others run, even before
the report, and only once every check its base branch requires has run
(`required`, read over REST from its rulesets and branch protection by
`RequiredChecks`, kept an hour, settling as before when unreadable); a head
with no checks, or none of what's required, `NO_CHECKS_MS` (15 minutes) after
the later of the report and when the watch first saw that head, said "checks:
none after 15m" or "required checks missing after 15m: ci", so a wait on CI
that never started ends; a review submitted since, by anyone but the author; merged or
closed, which end any wait) is claimed once per Fin, retained dependency and observation
(`ThreadStore.claimPullWake`, `agent_pull_wakes`) and delivered to the Fin,
never its Apex (a conflict with the base goes to the Fin whose branch it is even when another Thread waits, see
[git.md](git.md#keeping-fins-pull-requests-current)), through `deliver` under a named request as Mako's words
(the `pull-watch` service actor): one line, "Mako: PR acme/app#371 checks
settled: 2 failed (lint, e2e). <url>" (`pullWakeNote`). A check GitHub
skipped (path filters, an `if:`, a draft) settles as its merge rules count
it, passed, but ran nothing, so the reader keeps `skipped` and the note
counts it apart: "2 passed, 3 skipped", or "all 3 skipped (none ran)" when
nothing ran. A required check that was skipped is present, so it isn't
missing; one whose workflow a path filter skipped never appears, and is. The
wake is queued after a
working Fin's turn, never steered. The reader also preserves `headRefOid` as
`PullReading.head`; the wake and transcript event name that observed head.
The wait follows the PR's current head when read, rather than pinning a commit.
A failure while others run names what still runs, the first four by name:
"check failed: gate (1), 13 still running (suites (3), gate (7), gate (8),
gate (9), 9 more)". GitHub reruns a failed job only once its whole run has
finished, so a Thread's `wait` on checks that such a failure fires doesn't end
there: its note says "Mako wakes you again once they finish", and Mako arms a
wait of the Thread's own on the rest of that run (`Agents.armSettles`, "Waiting
for the rest of acme/app#371's checks"). It holds the head the failure was on
(`TurnWait.failedOn`): on that head, only every check finishing meets it; a
push starts over, its first failure waking at once. A wait the agent arms on
the same checks replaces it and keeps that head. In one person's Threads on
2026-12-10, 49 waits on checks woke mid-run; after them, 37 agents armed the
same wait again, which the failure already heard woke at once, and 7 set a
timer to let the run finish. 14 of those next waits were for a fix pushed at
once, which is why the first failure still wakes.
A queued note remains an observation of that head; it grants no authority to
merge a later head, which must be verified at the action gate. Consecutive
reports retaining the same PR and condition share their first registration
(`pullWaitReports`), separately from narration timestamps. A head/check
completion cursor keys the existing durable outcome claim, so clarification
reports neither cancel queued outcomes nor re-fire unchanged terminal results.
A changed head or completion cursor can produce a new observation; withdrawal,
a failed report or a changed condition ends the registration. Legacy claims
without a cursor retain their original identity; the receipt explains that
re-arming one requires withdrawing and re-registering. Already retired legacy
claims can regenerate under the current registration. It never reopens, resumes or takes over
a stopped Fin (`deliver`'s automatic send), and goes through the one
admission point every prompt does, the handoff with its Stop latch
(`LiveDispatch`, #391): there `Agents.admits` reads the wait again, the
Fin's newest report still retaining the original dependency and condition,
without an intervening withdrawal, and its delegation open. One that no longer
holds is refused (`HandoffRefused`'s
`withdrawn`, the request canceled) and its claim retired as obsolete
(`retirePullWake`), never sent. The same reading runs before the claim and
before delivery. A host that stopped first sends a claim once on start
(`undeliveredPullWakes`), if its wait still holds. The Fin's transcript
draws it as an event line by its words (`pullWakeWords`, `MakoPrompt`'s
`pull`). A note an exit or a crash left held, proven unsent, is Mako's, so the
next host sends it on through that same handoff, keeping a Stop's mark. "Newest
report" means the store's order of taking them (`rowid`), since `at` can tie.
`test:fin-pull-waits` covers it with a stub reader and a fake clock, and a real
SIGKILL with the note prepared on each harness (`test-fin-pull-wake-crash.ts`).
A Fin's strip, its Shiver
mates' view and the `apexes` digest say how long it has been idle
(`idleFor`, seconds, only while it isn't working) and its open pull requests
(`openPRs`, `finPullRequests`): its worktree branch's as the worktree
summaries last read them (`ThreadWorktreeService.heldPulls`) and those its
reports name, as those same readings hold them (`heldPullState`), so one
merged or closed since is left out, with no read of GitHub of their own. A Fin that reads as
working and does nothing is named to its Apex: the live engine's activity in
its conversation (each stamp of `activityAt`, a turn or a steer its harness
takes, its own report) moves its last moment, a map write, and its tree waits
on one deadline for the earliest of its Fins' (`QuietWatch`,
`conversations/fin-quiet.ts`). A Fin at work on Mako's live driver, waiting on
nothing that explains a pause, that showed nothing for `QUIET_MS` (15 min) is
said once a quiet stretch in its Apex's digest, under "gone quiet while
working", with its last step and whether it still runs (`quietLine`): a
notice kept nowhere, never a state, which leaves an unsent digest once the Fin
moves again (`AgentWakes.current`), and only under the default `wake`. A long
command counts as quiet; the line names it and the Apex decides. A Fin whose
turn ended leaves the watch, and an idle one is never named
(`test:fin-quiet`). Fins share their Apex's folder unless it gives one a
`workspace`, and two that change the same file there are named to it
(`FinCollisions`, `conversations/fin-collisions.ts`): each finished call's
report of what it did (`mako:tool-effects`, what the journal takes as that
call's evidence) stamps the files the tool states it wrote, never one its
harness only saw change (`seen`) nor a command's, for its Thread
(`Agents.wrote`, `statedWrites`), a map write and nothing read or watched. A
file a second open Thread of the Shiver stamps (a Fin of the same Apex, or
the Apex itself) is a collision when the other's last write there is no older
than the later of their starts. Files are absolute paths, so a Fin in its own
worktree collides with nobody until a merge. The Apex hears a pair once,
`COLLIDE_BURST_MS` after its first file so a patch across forty is one
notice ("1 pair changed the same files in one folder", three files and a
count, `collisionLine`): Mako's own notice, never held, under the pair's ID,
whose receipt in the Apex's queue (`carried`) keeps it once across a restart;
the pair's later files ride its next digest and wake nobody, and only under
the default `wake`. Neither Fin is told. Both rows say "Also editing
agents.ts with tests" (`child.sharing`, `sharingWords`) while both are open,
from what this host saw (`test:fin-collisions`). What a shell command wrote
names no file and isn't counted. A Fin that named its `touches` and states a
write inside another open Fin's is said once a pair in its Apex's digest
(`scopeDrift`, `scopeDriftLine`), never stopped; its done report carries the
files it edited outside its touches, from its stated writes and its worktree's
`git status` (`outsideTouches`), one line of the digest. A pull request is its
repository's (`owner/name`, from its URL) and number (`pullRef`, `pullKey`),
never its number alone, since a Thread can hold several repositories; a bare
`#12` is the Fin's one repository's, or stays unqualified when it has several,
and a line names the repository only when two could be confused. A Fin
that ends a turn without `agents_report` while its own Fins work, while a
`worktree_move` it asked for is pending (`movePending`), or while its harness
holds work that wakes it (`pendingWake`: a background command, a subagent, a
Monitor), hasn't finished. Its turn's end writes no report, and it reads as
working with "Waiting for …" (`waitsOn`). Its result is the turn after that
work ends: the one its Fins' reports or the harness's own turn wake, or, with
nothing to wake it, that turn's reply (`checkAwaiting`). A harness process that
ends while it held such work took the work with it: the Fin's end is a failed
report saying so, at once; one whose work ended, or went past the ceiling,
without its harness starting a turn on it ended without a result
(`test:fin-turn-ends`). A turn stopped, or ended on progress, while a message
already waits to start the Fin's next one writes no report either (`goesOn`,
`test-orch-deliver.ts`): its lead sent `interrupt`, or a sibling wrote, and a lead told
the Fin had failed or stopped short sent the same work again. A message to it
(`agents_send`, `takeOver`) stops the run, resumes its Session in the Fin's
Thread on Mako's live driver at no more than its Apex's access, and arrives
with `HANDED_OVER_NOTE` saying its last step may have been cut. From then on
Mako drives it. What a Fin runs on is decided once, at admission
(`resolveFinTuning`, `contracts/fin-tuning.ts`): a `model`, `reasoning` or
`fast` the spawn names is held to its harness's catalog, read leniently, and
refused (`unknown-model`) with the choices it offers; left out, the person's
Settings › Models choice for that harness, else its Apex's model and options on
the Apex's harness (never its plan mode), else the model the person last
started or sent with there, else Mako's pick (`HarnessDefaults.work`), else
the harness's own. A layer whose model the harness stopped listing is passed
over in a note its Apex and its row both show (`ThreadParent.tuned`). Fast is
the model's speed option, or its fast sibling where the harness lists one as
a model (Grok, Devin). The host keeps the choices and what the person used in
`<user root>/fin-defaults.json` (`mako:fin-defaults`), so the web app reads
them through the Mac, and a Fin's row says its model, reasoning and fast lane
(`NativeAgent.runsOn`). When a model runs out, the person can move it with one click.
The only automatic moves are [explicitly approved plan fallbacks](multiple-accounts.md#automatic-moves-at-a-plan-limit).
The following describes the default behavior. A Fin whose harness's account in use is at its
limit (`HarnessAccounts.limited`, read for at most `LIMIT_READ_MS`) starts
there anyway and waits for the reset (`heldStart`): its answer and its row's
note say until when, which other account of that harness has room, and that
the person can move it with one click in its tree's notice. Settings ›
Models' "When a model runs out" (`limits.onRunOut`, `RunOut`; a setting,
never a question, with one control under Your models on the desk and the
web) has two choices, and both hold the work: ask, the default, raises the
tree's notice in Needs you; wait keeps it quiet until the reset (`quiet`).
The schema keeps `continue` only so an older build's value, or the web's,
still parses: it reads as ask (`runOutOf`), and choosing it writes ask
(`chooseRunOut`); a host that finds `continue` writes ask once
(`retireContinue`). Builds before the choice read `fins.moveOnLimit`, which
earlier builds wrote false beside it so an older build on another Mac holds the
work too; it is no longer read or written.
Mid-run, what waits out the limit (#391's held request with its `retry`: the
continuation of a turn the limit cut, or a message the harness refused)
waits, and goes on by itself at the reset on the same account, which is no
switch (`limitMove`, `holdLimit`). Its tree's one notice for the episode says
when the reset is and offers the places the person can click to, best first
(`fallbackOrder`, `contracts/fin-fallback.ts`, read by `FinMoves`): their
other accounts of its harness in their order (`HarnessAccounts.standing`; an
unread one is never offered), keeping harness and model; their model
connections its harness's routes take for its model's family
(`ModelRouteAdapter.model` names the model as the harness lists it); then
their next harness that fits its access and has room. In Needs you it's a row
with Continue on and Wait (`LimitNoticeRow`). A top-level Thread, an Apex or
one with no Fins, waits the same way, whatever waits in it, its person's
message included (`apexLimit`), and its composer line offers the next place
(`Agents.nextPlace`, `limitPlaces`). The person's click (`continueNext` for
a notice's Fins, `continueAt` for a Thread) goes through `continueOn`, which
takes the waiting request over there, first with the move's words on it,
yielding to a Stop (`unlessStopped`), and handOff guards its send as every
send's. What it was decided on (`stillDecided`: the Fin open and not
released, this host's claim on the same wait) is read at admission and again
before commit; when that or the request's state (a Stop's latch, `pause`) no
longer holds, the move is retired in the store and nothing says it moved.
Another account runs only that Fin's launches
(`ProviderStartOptions.pinnedAccount`, from its binding's `account`), never
the person's selection, and admission checks the pin before each input as it
checks a selection. However it ends, the episode leaves one quiet line in the
Thread's transcript and asks nothing more: "Continued on work: you chose it
when personal hit its 5-hour limit" for a move, "Back on …" for the way back,
and "Waited until 3:10 PM PST" once a message held for a reset it knew goes at
that reset (`waitedWords`, written as the held-wakes job releases it, once
however many messages go); the limit's own line gives way to it
(`standingNotes`). Each limit move keeps where it came from (`FinTurn.back`,
`FinBack`: the first place, the place it went, the reset), kept across turns:
once that place has room, between turns, the way back is offered ("Back to
Claude", `useLimitBack`, `goBackNow`), never taken by itself. The offer goes
if the person moved it since or the Fin finished, and waits again if the plan
it left is at its limit again (`test-limit-back.ts`). It goes on in the same
session on another account where its driver declares `accountContinuation`
`resumes`, on another account handed the conversation where it declares
`handoff` (never where `unsupported`; `contracts/several-accounts.ts`), on a
connection's model, or by a hand-off to the next harness, each told where it
stopped and what moved in its checkout since (`finMovedText`). The logical
turn's places, the waits it moved for and the host generation taking a move
are the store's (`fin_moves`, `FinTurn`, cleared when a turn ends without a
limit), so a restart never offers a place it already ran on. A turn the
person sent in the Fin's Thread, or a run Mako doesn't drive, is theirs, and
no notice speaks for it. Its row and strip say "Continued on work: you chose
it when personal hit its 5-hour limit" (`child.moved`, `movedLine`), its
transcript has the line, and its Apex's next digest says it once without
being woken for it (`test:fin-fallback`). The person's rules for Fins (`FinPolicy`,
Settings › Models: their own words, each to a harness and maybe a model, first
fit wins, and where the rest go) reach every Thread's agent ahead of the
person's next message once they change (`finPolicyNote`, `rulesNote`), and
an Apex of its own with its brief. `agents_start`'s `rule` names the one a
Fin follows: its harness and model apply unless the spawn names them (a
model only on the rule's own harness), a spawn with no rule, harness or
model goes to `otherwise`, a missing rule is refused (`unknown-rule`), and
the Fin's row and strip say the rule (`ThreadParent.tuned.rule`). A rule
may be for a role instead of words (`FinRule.role`, one per role): a Fin
started with that role and no rule, harness or model named follows it by
itself (`roleRule`), and one with no role, or a role with none, goes to
`otherwise` as before (the person's decision of 2026-12-04, in place of a
separate routing switch). It keeps words an older build shows and its Apexes
follow (`ROLE_RULE_WHEN`), its edge says `rule` as its source, and a placed
lead carries the rules for roles for its own Fins there (`PlacedRules.roleRules`).
`agents_status` with `detail: true` sums spend by role too (`spend.byRole`). Beside
them the person keeps standing rules in their own words for every Fin and
every Apex (`forFins`, `forApexes`, at most `ROLE_RULES_CHARS`; empty is
none, and then briefs and notes are byte for byte as before). Each is saved
alone (`mako:fin-role-rules-save`), and every save of the Fin-defaults file
keeps what it doesn't name, a newer build's fields included. They're standing
lines of Mako's note (`roleRuleLines`, merged with the host's own in
`LiveDispatch`): a Fin reads the Fin rules, and a top-level Thread, an Apex
or a Fin started as one the Apex rules, each whole on a process's first
prompt, a Fin's being its brief's, then only when they change, whoever's
message starts the turn (`standingLines`). A request keeps which rule lines
its prompt carried (`LiveRequest.ruleLines`), so a conversation that read
rules the person cleared is told they no longer apply, in every later process
too. Settings › Models on the desk and the phone (`web-client/fins.tsx`)
edits both through the same calls and previews only what each adds to the
note, from the same functions (`roleRulesPreview`); `npm run test:person-rules` covers it. A worktree in a project folder of several
repositories can be on a branch it names, adopted in each repository that
has it and made from the newest start in the rest. A report (`agents_report`, else one
implicit report at a turn's end, which a completed turn also writes when its
last report was progress that hands nothing on and names no wait Mako watches:
a pull request the watch reads, an armed turn wait or its own Fins at work,
`progressLeftUnwatched`) sends its Apex a notice. Before Mako writes that
implicit report for a completed turn, the Fin is asked once to make its own:
where its harness asks before a turn ends (Claude Code's Stop hook,
`claudeFinStop`, `ProviderStartOptions.finStop`), `Agents.finStop` sends the
turn back with `FIN_STOP_ASK` as the hook's block reason, unless the hook is
already active or the turn holds a report that stands, work its harness holds
(`pendingWake`, the hook's background tasks and scheduled wakes), its own Fins
at work, a digest on its way or an armed turn wait; elsewhere Mako's note
(`FIN_REPORT_ASK`, as a `turn-wait` service message so it draws as Mako's
words and an older build parses it) is queued as its next turn under one ID
per asked turn (`reportAskId`), in the same step as the turn's end, so the
Fin never reads as finished between them, a restart keeps it and a repeat
joins it. A turn the hook sent back is never asked by the note, nor is a Fin
with a message already queued, a wait armed, or its conversation archived or
gone. Neither ask, nor the reminder of a reply owed (`FinOwed.owedReminder`),
goes to a session whose `mako` listing lacked `agents_report`
(`hasReportTool`, read from what each grant was last listed,
`ConversationMcp.listed`): a harness lists Mako's tools as it launches and
never hears they changed, so a Thread gathered under an Apex after it launched
has none until its next launch. Nor is a turn the person started in a Thread
that was theirs before it joined its Apex (gathered, linked or opened beside a
Fin) asked: it answers the person, and its end is its report to the Apex as
any implicit one is. A turn its Apex sent is asked as any Fin's is. The ask's turn is read with the turn it asked about (`reportAskOf`): a
report in either stands, and with none the implicit report is written then
from that turn's reply, as before. While the ask waits the Fin reads as working,
so a `wait` start and what waits `after` it hold
(`test:fin-turn-ends`; `AgentsDeps.reportAsks`, which `AgentsWorld` leaves
off unless a test passes `reportAsks`, so a script of one turn per Fin keeps
its subject).

### The build lane

Builds several agents start at once are what push a Mac into compression,
swap and jetsam, not the agents: three `tsgo` type checks held 12.3 GB on a
36 GB Mac, and agent commands peaked at 8 GB within an hour. So a build or
test run an agent starts from its shell takes a slot at the call's gate,
before it runs (`BuildLane`, `conversations/build-lane.ts`). A shell line is a
build when any of its commands is one `buildProcess` reads as a build, or a
package's build tool run through its runner (`npx tsc`, `pnpm exec vitest`):
`buildCommand`. On Windows the line may be PowerShell's (`shellLine`):
`cargo.exe`, a backslashed path, a PowerShell block, or the
`powershell.exe -Command …` Codex reports each command inside.

- **With room nothing waits.** The only build goes without a look at the
  machine. Past it, a build goes at once while free memory (`freeMemory`:
  macOS's `kern.memorystatus_level`, Linux's `MemAvailable`, on Windows the
  lesser of free memory and free commit), less what each
  running build may still take before its measured peak
  (`FinCost.buildMemoryBytes`, less what its processes hold now,
  `buildBytes`), less a margin of a sixteenth of memory, still holds one more
  peak (`buildFits`). Builds asking together go in one at a time, each reading
  the room after the one before took its slot. A machine read short of memory in the last half minute
  takes no second build. Where free memory can't be read, capacity's build
  count is the bound. The app checks' slots count as running builds.
- **Without room it waits, bounded.** It waits in line until a slot frees,
  a look every 2 s finds room, or 3 minutes pass (`BUILD_WAIT_MOST_MS`), and
  then runs anyway. Its row says so: "Waiting to run npm run typecheck · for a
  build slot · 2 running" (`build-wait`).
- **One slot per call tree.** A conversation that holds a slot passes again at
  once, so a build that runs a build, a subagent's build or a second call of
  the same turn takes no second slot and never waits on its own.
- **Released when the call ends.** A post hook, or the stream's finished
  command for a harness without one (Codex), frees the slot; a slot whose end
  is never heard frees after 15 minutes. A build sent to the background frees
  its slot when its call returns, and the memory it holds is what the next
  look reads.

The lane knows a build by its name, and a build waits only for other builds.
What once froze a 32 GB Windows PC for minutes was neither: one Thread's
Python script started nine renders of about 3 GB each, and 86 s later
another's started six more. So in front of the lane, `MemoryHold`
(`conversations/memory-hold.ts`) judges by the machine and not the command.
While memory reads critically short (`memoryPressure`) and one conversation's
process tree holds 2 GB or more (`treeBytes`), a shell call of any Thread
waits at its gate, its row saying "Waiting to run python stills.py · until
memory frees".

- **What it doesn't hold.** A command that only reads, tidies or stops
  something (`lightCommand`: `git`, `rg`, `kill`, `Stop-Process`), or that
  carries `MAKO_NATIVE=1`. Nothing is held for the person's own programs:
  waiting on agents would free none of what those hold.
- **It ends in a refusal, not a start.** A call still waiting after 3 minutes
  is refused, with what holds the memory and what to do instead. Those renders
  ran for eight and a half minutes: let through at the bound, as a build is,
  the second script would have joined them.
- **It lets go one at a time**, 10 s apart, so each command's memory shows
  before the next goes.
- **It never touches what runs.** A running command isn't stopped, suspended
  or slowed; it's what gives the memory back.

It can't hold back one command that starts more than the machine has by
itself, heavy work that starts in the moments before memory reads short, what
an agent types into a program already running, or Cursor's shell. The host log
says each call held, let go or refused. `npm run test:memory-hold` replays that
freeze: the scripts want 48 GB at once without the hold and 29 GB with it.

Each harness's way in says how long its hook may be held, so a wait always
ends before the harness gives up on Mako: Claude's in-process PreToolUse
callback (timeout 200 s), Codex's, Devin's and agy's command hooks before a
call (`curl -m 200`, posting to `/calls/<event>?wait=180000`; Codex gives a
PreToolUse hook 600 s by default), OpenCode's plugin (OpenCode sets no timeout
of its own), Grok's `pre_tool_use` client hook over ACP (200 s), and any ACP
agent's permission ask before a command (`kind: "execute"`), whose allowed
answer waits. Cursor's shell runs inside its SDK's child process, which has no
hook that can wait, so its builds aren't gated.

Grok's own description of `use_tool` has the model write a call's arguments to `/tmp/mcp-call.json` and pass the
file. Every Grok session on the computer uses that name, so one session sent what another had just written: a Fin
reported another Fin's result, and its lead acted on it. The call hook refuses a write to a `/tmp` file named for MCP
calls (`SHARED_CALL_FILE` in `harnesses/grok/call-hooks.ts`) and says to pass the arguments in the call itself, or in a
file of the Thread's own scratch folder. A shell command that redirects into one is refused too. A Grok outside Mako isn't covered.
`test-native-calls.ts` holds the refusal.

`npm run test:build-lane` holds the rule and the waits on a fake machine and
clock. `scripts/prove-build-lane-live.ts` runs three real Claude Code CLIs
through Mako's driver against the scripted model, each type checking its own
scratch checkout at once: `alone` measures one check, `room` lets the lane
read this machine, and `short` a stand-in with a given room to spare. On a
36 GB Mac with room, all three started at once and held 10.4 GB together; with
room for two, the third waited 37 s for a slot and the three held 8.6 GB at
most. `scripts/prove-antigravity-hooks-live.ts` holds a build on real agy
through Mako's conversation server while the lane finds no room: its hook
waited 16 s, past the 8 s agy's hooks once had, and the build ran once room
freed.

A wait armed by a Fin records the request that armed it (`originRequest`).
When that turn completes without a report, Mako keeps the wait's description
as quiet progress, even for an empty reply or a wake already queued. This
survives restart. A cancelled wait no longer counts, and a replacement belongs
to the turn that armed the replacement. Explicit reports still stand. The
wake starts a separate turn whose result can release Fins queued `after` it.
A result reported while the Fin is idle or blocked also rechecks the queue
immediately, even when its Apex requested no wake (`test:turn-waits`).

A Fin whose word is progress
(said this turn, or before a turn Mako's note started) that ends a turn with a
reply and no result hasn't said it's done: its end is a report marked
`unfinished` (kept as `failed`, so an older build never reads it as done) that
reads "Ended without a result" in the list, its row, the phone and the digest
(`reportWord`, `endedUnfinished`, its own digest section), wakes its Apex at
once with its last words (`unfinishedSummary`), and asks nobody, so nothing
reaches the person's Inbox; its Apex sends it on (the row's Continue) or takes
the reply as its result. What was to start `after` it waits on (the digest
says so) and starts once it reports done; a stop drops it. An idle Apex hears the
first report at once, not after the burst's two seconds, which a lone report
paid for nothing (`bench:orch-wake-latency`: 2,006 ms to 37). What follows is
ONE digest: at the end of the Apex's turn on the first, or `WAKE_COALESCE_MS`
after the last digest went (`RESULT_COALESCE_MS` for a result it waited on)
when that turn is already over, its provider waking through that wait when it
sleeps (`AgentWakes.start`). Nothing waits longer than that to save a turn:
a result was once held up to five minutes for the other Fins still at work.
Replayed over the 1,033 waking reports of the week to 2026-12-20, that left
185 of 423 results their Apex could act on waiting over a minute, against 96
without it, each of those for a turn the Apex was in. With them going at
once, holding what only informs 30 or 45 seconds saved none of 526 wakes, 60
seconds one and five minutes eleven, so nothing holds it either. The one exception is
what the Apex asked for: a result of a `wait` on all of several Fins that
gives it nothing to act on is held in the unsent digest for the rest of that
wait, `HOLD_RESULTS_MS` (5 minutes) at most, while another of its Fins is
working, starting or queued and the Apex is idle or in a turn its Fins' news
started (`waitsForOthers`). One to act on goes at once and never waits behind
a slow sibling: one with an `action` or `followUp`, or a pull request, commit
or branch among its artifacts (`givesWork`); the wait stays armed for the
rest, whose note says the wait is over. So does one the Apex needs now
(`ResultNeed`, `Agents.resultNeed`), read from what Mako keeps and never from
a reply's words: a turn wait ends with it (one naming the Fin with nothing
else still to come: `returnWhen` any, or the last of an all; or one this very
result met and fired, as when the Apex's conversation had to be read in
before the notice, `noticeOf`), a start is queued `after` its Fin, or the
person watches the Apex's Thread on any client (`ThreadViewers`: a desk
window visible and focused on it, `bindThreadWatched`, or its screen open in
a focused browser or phone, `useThreadWatched`, each saying so through
`mako:thread-watched` at once and each minute, passive, lapsing 150 s after
the last word). Whatever a wait ends with, a failure or a question too, goes
with that wait's note, queued in the same step, which carries it and the held
ones as one turn (`foldQueued`); `RESULT_COALESCE_MS` is only the most it
waits if no note comes. A failure or a question went ahead of its note
before, and the note was a second turn saying it again
(`scripts/test-agents-waited.ts`). What's held goes as one digest when
anything else joins it, with the person's next message (`foldQueued`), when
the person looks, when none of its Fins is at work, when a turn of the Apex's
own ends, or `HOLD_RESULTS_MS` after the first was held; the hold is the
digest's own time in the queue (`RequestWake.since`), so a restart keeps it.
A Fin started `after` another is Mako's to start the moment that one finishes
(`drain`), never the digest's (`test:comms-storm`'s `afterStartMs`). Some wait the window even so: reports a previous
host left unheard (a receipt read back as the Apex is taken up, a steer its
harness had, takes them back rather than the Apex hearing them twice), and a
digest for an Apex moving off a harness that ran out (sent at once, it knocks
on that limit). A result a `wait` start still waits on waits
`RESULT_COALESCE_MS`, for that call's answer to take it back. A busy one is left to
think: only a question or decision it can answer is steered into its running
turn, at its next step where its harness steers there, and what else its
Fins report waits for the turn's end as one digest, unless the turn is still
running `FOCUS_MS` (2 minutes) after the first of it, when that digest is
steered in once (`asksApex`, `armFocus`); at most `WAKES_PER_MINUTE` digests
an Apex (`agent-wakes.ts`): the Apex never polls. What it reads says so
where it reads it: `agents_list` with Fins at work and none waiting on it,
`agents_read` of one at work, a held `wait` that held its window for
nothing, and `pull_request_status` while its head's checks run carry a
`next` (`contracts/poll-words.ts`: their reports wake you; the exact `wait`
on the pull request's checks), and the same read again in the same turn,
within ten minutes, its answer unchanged (`PollAnswers`,
`base/poll-answers.ts`, one per `Agents` and per pull request tool set,
bounded, no timer; a caller with no conversation here is never counted)
says how long since it read the same, whole the first time and only that
(`unchangedSince`, `next`) after, logged as `poll answered unchanged`
(`test-fin-changes.ts`, `test-git-actions.ts`). `npm run test:comms-storm`
holds both ways this can go wrong: a 30-Fin storm around a working Apex
(steers per minute, the share of its turn left uninterrupted, its turns once
free, the longest a result waits), a Fin's backlog after a long turn (the
turns it takes to hear it all), an Apex's inbox (the person's message and a
Fin's result that came during its turn), an idle Apex's paced Fins (the
longest any result waits but the first of an all-wait, and the Apex's turns
over the run), an `after` chain (how soon the next Fin starts, and the Apex
hears the result) and an Apex's second check-in (what a
list and a note cost once one Fin of 30 changed); targets Mako misses are in its
`EXPECTED_FAILING`. A steer the harness doesn't take goes as the Apex's next turn,
never dropped. The digest is an entry in the Apex's own queue
(`LiveRequest.digest`), its reports heard once it's there, so the queue
keeps it through a crash, sends it once and retries it as any message: a
burst's window is a hold until its time (`RequestWake.after` is
`DIGEST_WAITS`), a notice joins the newest digest still unsent
(`LiveConversations.rewriteWaiting`), a stopped Fin's digest is paused for
its resume, and a withdrawn notice or one no longer current leaves whichever
unsent digest has it (`AgentWakes.withdraw`, `refresh`). A digest in the
queue is its notices' receipt (`carried`): a host killed between the
digest, its claim in the store and the store's receipt re-notices the
report on its start and finds it carried, so it's sent once. The minute's
budget is the queue's, kept as it sends (`LiveDispatch.overBudget`, from
`LiveRequest.digest.sentAt`). A journal the timer can't write fails its own
conversation alone, runs storage recovery, and is tried again; the timer
always arms for what's next. Nothing of it lives only in memory but a steer
unanswered (`test:wake-queue`). Each start sets its `mode` and `wake` (on the edge's
`asked`), and `reportRoute` is where its reports go: `background` returns at
once, `wait` holds the call at most `WAIT_LIMIT_MS` (half the 60 s Cursor's
MCP client and the MCP default give a tool call) for the result or a
question, then answers `pending`; a timeout never stops the Fin, and the
result it waited for starts the Apex's next turn, never steered
(`settledOnly`, after `RESULT_COALESCE_MS`), in full. `wake: decisions` (the
default) wakes the Apex for results and questions, `finish` for results
only (taken, but not offered to models, which read it as "wake me when it finishes" and lost their Fins' questions), `never` for none unless it waited; a question its Apex doesn't hear is
the person's, never dropped. A Fin's turn an exit or an update cut short
always continues in the next host (`LeftTurn.always`), and its messages the
exit paused go on: its Apex's, and Mako's own notes (a wait that fired, an ask
to report, a pull request's outcome), which only Mako would send on. A note
the host quit while handing over waited again, paused, and the next host sent
on only the Apex's, so it held every message behind it, the person's too, for
good (2026-12-10, `test:held-note-restart`). An ask to report the Fin answered
since is dropped at its handoff (`Agents.admits`). So does an Apex's own turn while it has open Fins
(`inTree`, `continueCrashed`), under the same loop guard. The next host reads
every journal that resume looks at in first, one at a time and a slice at a
time (`Agents.resumeInSlices`, `LiveConversations.readIn`): read whole, a
day's Fins held its loop 4.8 s as it started (`test:resume-holds`). It
looks at open delegations only: a Fin closed, stopped or finished, isn't
read, nor is its Apex for it, nor an Apex for the reviewer runs its harness
once ran under it (`internalRuns`, each closed as it's classified, and at
the store's next open for rows an older build left, `closeInternalRuns`),
unless the last host left that Apex's own queue unsettled. Reading
one in commits the restart's changes, the first frame into a WAL its last
host closed, whose header SQLite syncs even at `synchronous=NORMAL`: 100 to
300 ms on a busy disk, on the host's thread, until a worker wrote it first
(`WalPrimer`). The same worker checkpoints a journal while a turn of it runs
and no longer (`LiveJournal.checkpointWhile`; held by every conversation in
memory, its 32 places went to the first read in and the ones at work
checkpointed inside their own commits), once its log runs `CHECKPOINT_PAGES`
ahead of the last checkpoint. A crash's
cut reads as `uncertain`. A Fin's cut turn that nothing picks up within
`STRANDED_AFTER_MS` (`strandedTurn`) becomes a question for its Apex
(`reportCut`). That covers the loop guard being spent, a sign-out, a reason
Mako doesn't continue, and a continuation that was dropped. The question says
what cut it (`CUT_BY`), why it isn't going on, and what it had in flight. A
followed run whose process ended unexplained asks the same way, naming a quit,
crash or shutdown when no host saw it alive. The Apex answers with one
`agents_answer`: `Continue` continues the turn, or resumes a run's session
here, through the resume path a stopped Fin takes; `Stop` pauses it; other
words go to the Fin as its next message. Beneath its words, a continuation
Mako sends for a Fin or an Apex carries the account a resumed Fin reads
(`finResumedText` with `how: "cut"`, `cutAccount`). That account says when and
what cut the turn, what moved in its checkout since, and where its branch
stands. `savedContinuation` still reads it as a continuation. A message to
a Fin whose session is reopening waits for that to settle (`switchSettled`).
`test:orch-recovery` kills hosts to show each of these. Fins are roster entries (`childEntry` under
`CHILDREN_BINDING`, `withChildren`) built from the store, never saved in a
journal. `npm run test:background-agents` covers the engine,
`test:agents-doors` the three doors, `test:agents-migrate` migration 6 from
#286's `background_agents`, `test:orch-update` an update mid-tree,
`test:agents-wake` every mode and wake setting, and `bench:agents-follow`,
`bench:orch-wake`, `bench:orch-wake-latency`, `bench:orch-spawn` and
`bench:orch-host` hold the follow, the wakes, a report's way to its Apex, a
spawn's receipt and the host's loop to budgets.

A Fin can run on another of the person's devices: `agents_start` with
`place: device:<name>` (`conversations/agent-places.ts`). The name is
resolved among the account's devices that run Threads, whatever its case;
none or several of that name is refused with the names there are, and this
device's own name pins the start just like `place: "here"`. If this host is full,
the start waits here or returns a budget refusal with `queue: false`. Only
omitting `place` lets Mako choose another host. Both MCP and the host reject
unknown top-level start fields, including `device` alongside a valid `place`,
before admission. A corrected call can reuse its key. The Apex's host asks the device what it offers
(`mako:agents-capabilities`: the version of placement it speaks, its slots
used of how many, its harnesses; a stand-in for the runtime link's
`advertise` frame, whose `slots` these are, until that lands and the probe
carries the harnesses and the version too) and refuses with why when it isn't
connected (`place-unavailable`), when its Mako has no such call or speaks
another version (`unsupported`), or when it lacks the harness. Admission is
a start's here, against that place's room by the device's own word
(`awayFull`): full, it waits (or with `queue: false` is refused with the count)
on the Apex's device and is asked again on the room watch and when a Fin
there reports. Then one call, `mako:agents-place`, settled there by the
Apex's own op (`start:{apexSession}:{clientKey}`), carries the brief, the
harness and model asked, the most access it may have, the Git remote of the
Apex's folder (a folder with none is refused) and the Apex as its parent.
The start is recorded on the Apex's device before the call goes
(`agent_placings`, a table a build from before placement never reads, so
such a build sharing the store neither starts it here nor drops it) and its
row goes once the Apex's record of the Fin is written. A call whose answer
is lost, or a host that dies with it under way, leaves the row: the start
answers `queued`, and is asked again under its op once the device says what
it offers, or at the Fin's first notice, and finds the Fin already there.
The device starts it as it starts its own (`Agents.place`, then `admit`):
at most at the Apex's access and the device's ceiling for Fins started
elsewhere (`PLACED_CEILING`, auto), in a worktree of its checkout of that
remote (`PlacedCheckouts`: a clone under `<user root>/projects` or a folder
its Threads work in, matched by `remoteKey`, cloned when it has none), its
edge naming its Apex there (`ThreadParent.remote`). The Apex's device keeps
where it put it (`ThreadParent.placed`, an edge whose child Thread has no
Session here; `ThreadStore.keepEdge` keeps a row for the far end of either
edge), so the Fin is in its Apex's roster and tree as any. Its reports stay
in its own device's store until the Apex's device takes them: each goes as
`mako:agents-notice` (`notice:{child}:{reportId}`, the report with its
`ownerGeneration`) to that device's runtime, is kept there once by its ID (a
repeat is `deduped`, a stale owner's is refused) and wakes the Apex through
the same digest as a Fin's here (`noticeOf`). One that isn't taken is tried
again after 5 s, doubling to 5 minutes, on a job that runs only while one
waits; it never expires, so a device away for weeks takes them when it's
back. If the sending host shuts down while a notice is in flight, a late reply
leaves the stored report alone. The next host sends it with the same notice ID
so the recipient can recognize a repeat.

The Apex's device tells its places it's back when its runtime's link
opens and when its host starts (`knock`), and a place that hears from it
sends at once; it asks each how its Fins stand then too, which no notice
says of a Fin with nothing to report. A Fin on a cloud machine has no device's sign-in to call its
Apex's device with, so its host posts each report to the account instead
(`accountNotices`, `machineNoticesPath`, on the machine's credential): the
account holds it for the Apex's Session and delivers it as the same
`mako:agents-notice`, saying who sent it (`from`, `tree-notices.ts`).
Admitted there is taken here, as is `gone`; `rate` and `full` are waited
out by that Fin alone, its later reports behind it and every other Fin's
going on (`Waits.fin`): the account's room for an Apex's Session is shared
among the Fins holding notices there, each its equal share and always one
(`treeNoticeFinRoom`), so no Fin's flood refuses a sibling's report. A
device's Fin's record lapses 30 days after the account last knew its Apex's
device was there (`TREE_EDGE_LEASE_MS`); a record that ended or lapsed is
remembered a lease more, and the Fin's own next post brings it back, its
Apex's device on or off (`revive` in the account, `recordHeld` here); one
ended because its Fin was stopped is never brought back (the end says why,
`TreeEdgeEndSchema`). A placed Fin's six hours count from when this device
took its last report (`Placed.heardAt`), never from its device's clock. Past
that its notice goes to that device itself, said as a warning, and that
device asks for the record again (`recordLost`). A tree has at most
`TREE_FINS_OPEN` (872) Fins on record, so a Session holds at most
`TREE_NOTICES_SESSION_BYTES` (278 MiB). `conflict`, `invalid`, `forbidden` and `too-large` end that report
unheard (`agent_notice_refusals`, said in the log alone) and the Fin's later
reports go on; a 401 waits for the machine's renewed credential. A post
under way is the machine's work (`Agents.posting`), so it isn't paused with
one half sent. The Apex's device takes `from` only from the account's own
actor (`gateway:<its Apex's Thread>`, `accountCall`), never from a device's
call, and holds a delivery to the start that made the Fin, its child, its
Apex and its place before it keeps anything (`deliveredAmiss`): one machine
can post another Fin's child under its own start, and only this device knows
which start made which. Its link says it takes them in every advertisement
(`linkAdvertisement`), and its `knock` leaves a cloud machine asleep.
`scripts/test-fins-notices.ts` holds both ends against the protocol's
gateway. A Fin on a device posts to the account too, so the two devices
needn't be on at once, once its Apex's device keeps a record of it there
(`TreeEdgeSchema`, `TREE_EDGES_PATH`: the start, the Apex, the child and
the place, kept by the device that owns the Apex's Session and by no
other). A device's sign-in names no Fin, so the account admits a device's
notice only under a record naming that device, that child and that Apex,
and stamps it with the record's start (`from.op`). The Apex's device keeps
the record as it writes the Fin's edge and says so on the edge once the
account answered (`Placed.recorded`, `Agents.recordPlaced`); it ends it
when the Fin is stopped and keeps it again when the Fin is sent on, and an
ask not done is made again when the device is back and when the Fin is
next heard of. The start tells the Fin's device its Apex's device keeps
records (`AgentsPlaceInput.parent.records`, `RemoteParent.account`): such
a Fin's notices are posted (`AgentPlaces.way`, `deviceTree`) while the
device's link agreed version 30, and every other goes from device to
device as before, so a device or an account from before this changes
nothing. One Fin's notices never travel both ways at once: the outbox
sends one at a time, and a notice goes to the Apex's device after a post
only when the account said it has no record of the Fin (`forbidden`, or an
account with no path), which it says only while it holds nothing of that
Fin's, since a record ended with notices held stands until they're taken
(`decideTreeEdge`). `scripts/test-fins-device-notices.ts` holds it: the
two devices never on at once, each host restarted at each point, the two
ways, each older build, a device posting for a child that isn't its own,
and a record kept once and ended with its edge. `agents_list`, `agents_read`, `agents_send`,
`agents_answer`, `agents_stop` and `agents_move` on a placed Fin are the
same host calls on its device with the Apex as their caller (`ApexCaller`);
a device that can't be reached is said, and list and read fall back to what
it last sent. A Stop always wins. Before a start's call leaves, its row says
so (`QueuedStart.away.sent`): from then whether a Fin runs there is that
device's to say, whatever became of the answer. A Stop of such a start is
kept on the row (`away.stop`) and sent as `mako:agents-cancel`, by the
start's op: the device keeps the stop first (`agent_cancels`), so the start
is refused there whenever it arrives, then stops the Fin if the start made
one and answers it, and only that answer retires the row; the Apex's device
keeps the Fin it then hears of, stopped. A device that can't be reached
leaves the stop where it is: `agents_stop` answers `pending` with why and
never `stopped`. A Stop of a placed Fin that has its edge is kept the same
way on the edge (`Placed.stop`) until its device answers or its Apex sends it
on. Kept stops go again on a job of their own (`STOPS_JOB`), which runs only
while one waits: 30 seconds after a miss, then twice as long after each, to a
minute at most for a device and an hour for the cloud, where each send may
wake a machine; and at once when that place is heard from, this device's link
comes back, or this host starts. A cloud machine that hasn't answered a Fin's
stop within an hour is given up on (`Placed.stop.unanswered`): the stop isn't
sent by the clock again, the Fin holds none of the cloud's places here, and
its Apex is told once that the stop was never confirmed. Its edge stays open,
since nobody knows whether the Fin stopped, and `agents_status` says so. The
stop still goes if that machine is heard from, and `agents_stop` sends it
anew. Before 2026-12-21 one such stop was sent every ten seconds for a week. A
cloud start with no edge needs no such end: the account retires its machine,
and once it says the reservation settled there's nothing left to stop.
`scripts/test-fins-cloud.ts` holds these. Whether a placed Fin is at work is
kept on its Apex's edge too (`Placed.working`), never in memory, so a host
that restarts still counts it against its tree: its start, and each message
and answer that reaches it, set it, with a count (`Placed.epoch`) the Fin's
device records as heard (`RemoteParent.heard`). Every notice says how the
Fin stands as it's sent (`standing`: whether it holds a place, the count it
had heard, and which saying of its host's this is); the Apex's device takes
only the newest, by a mark it keeps on the edge with `working`, written
together (`Placed.said`), so a notice replayed or late changes nothing,
after a restart too, and only one that had heard everything it sent, so a
report from before a message never ends the turn that message started. One
from before a message makes it ask the Fin's place how the Fin stands, a
cloud machine as a device, and take that answer. A message whose answer was
lost and that never arrived used to leave a cloud Fin at work for good:
every notice it sent was dropped, and once its machine slept nothing could
answer (`scripts/test-fins-notices.ts`, `done-after-lost`). A
place's answer to a list carries the same mark on each strip (`said`), so
a notice from before the list changes nothing after it. A
Fin whose standing changes with nothing to report (its turn ended after a
report it made itself, or the person sent it on there) says its last report
again with how it stands now (`restate`). This includes progress that told
the parent about a wait, handoff or answer. Quiet progress stays local.
The machine counts that final post as work until the request settles.
After a parent takes a cloud Fin's report, an account with a receipt for
that exact report can hold its newer standing under the same notice number.
The parent can then learn that work ended while it was disconnected, even
if the machine has since gone to sleep. Taking the same report again
neither wakes the parent a second time nor closes an outstanding question.
Older accounts and device senders can still miss that update.

An account upgrade can split the acknowledgement and the final update.
The optional `POST /v1/tree/evidence` read compares the original device's
record and report digest without sending report text. A saved Session
release identifies a journal. It grants no access and says nothing about
whether the work ended. An older gateway answers 404, so neither the
runtime link nor its version changes.

On reconnect, if a passive list cannot confirm a working cloud Fin,
the original parent can compare the last report it kept with the update.
The parent's mark may have advanced since the report through a passive
list. It must be at least the mark on the report and still older than
the idle update from the same writer on that turn.
A conflicting listing, changed owner, revoked device or missing
report leaves the work unconfirmed. A verified idle update changes the
cached standing once. It cannot answer a question, replay a brief or
start queued work.

Each place is also asked how the tree's Fins stand (`listAway`) with any
start in that tree, when the Apex lists them and when its device is back, so
work the Apex's device never sent is counted. Only a start to the cloud waits
for the answer, of the Fins there: no other place holds up a start here.
A device answers for its Fins together. Each open cloud Thread answers for
its own Fin. Lists and reads from a device use passive calls, so a sleeping
machine stays asleep. If the owner cannot confirm a reading, `unconfirmed`
explains why the state is the last one held here. A failed check of a
working cloud Fin stays unconfirmed across a restart, still shows as working,
and takes none of the cloud's room. Only one direct row for that Fin with a newer mark
can confirm the list. Regaining confirmation counts as a change for a
list's `since` mark.

A passive look that finds a working cloud Fin's machine asleep says so:
`agents_list` marks its row `asleep` and `agents_status` gives it the state
`asleep`, counted apart from `unconfirmed`. Its machine runs no turn while it
sleeps, but whether the turn it was on ended isn't known, so it stays open
and takes none of the cloud's room, as an unconfirmed Fin does. Nothing tells
an Apex's host that a machine woke, so it asks again when it hears that
Thread awake itself: a notice from the Fin, a relink's list, or this device
reading that cloud Thread (`CloudConversations` heard it awake, and
`Agents.cloudThreadAwake` lists each Fin found asleep there). A Thread's
events wake it many times over, so it's asked once at a time, and a wake
heard while a look is still out asks again if that look comes back
saying asleep. Only a Fin last known working is marked asleep; an idle
one isn't, and a stop its machine never answered reads over asleep.

A cloud Fin whose Thread went back to a device, or was archived, is no
passing failure. The gateway refuses every call for that Thread as
`fenced`, and only its title says which (`RETURN_FENCE_TITLES` in
`@mako/protocol/moves`). On either answer, to a list, a read, a message,
an answer or a stop, the Apex's device closes the Fin's edge with the
reason, so no relink or list asks that Thread again
(`PlacedFins.fencedOff`). A stop to an archived Fin reads as stopped. One
to a Fin gone back to a device is refused, since a stop can't reach it
there. Neither keeps a stop to send again. The refusal doesn't name the
device a returned Thread went to, so the edge can't follow it there, not
even when it went back to the Apex's own device, which holds it then. A
fence while a return is still under way isn't final, since that return can
be cancelled, and the Fin stays as it was. `scripts/test-fins-cloud.ts`
covers these.

An Apex on a cloud machine calls its cloud Fins through the account's relay,
which asks the Fin's machine directly. The relay answers a call for a Thread
that a return fences as `fenced`, with the fence's title, as a call straight
to that Thread is refused, and the Apex's host reads it as the same fence
(`ThreadFencedError`), so its Fin's edge closes the same way, at once. An
account from before that relay has no machine to ask for an archived or
returned Thread and answers that its owner is offline, as it answers for a
machine that's asleep. Then each list, relink, read, send, answer and stop
from that Apex waits out the relay's call bound, close to a minute, the Fin
stays unconfirmed, and a stop sent from there is kept until an hour later the
Apex is told the Fin was never confirmed stopped. The relay answers
`fenced` only on a call that says its host reads it (`fenced=1` on the call's
path, `CLOUD_FIN_CALL_READS_FENCED`), and `offline` to the rest, as before. A
host from before the `fenced` answer can't parse it and would read it as a
call whose answer was lost: a message or an answer would mark the Fin at
work, which an idle Fin on an archived Thread would then read as for as long
as its edge stayed open, and a stop would be kept with nothing closed.

A replacement opened from a save without its parent record cannot prove
the relationship. The parent can still read a result it already received.
The replacement grants no transcript access on that basis. Only a newer
standing from the matching owner can reconcile the cached work after a
missed notice. Never replay a start to reconstruct a missing relationship.

For an old save, call `agents_read` with the exact child Thread ID and
`view` set to `saved` from the original parent Session. This also works
offline. The parent reads its original objective and boundaries, saved
reports, pending decisions and follow-ups. Pass a stored report ID in
`report` to put that report first. A passive account check can confirm
the journal and release even if the replacement lost its parent record.
This view cannot direct the child. Agree with the person on any new
work after reviewing outstanding decisions and uncertain effects.

Where it runs, a placed Fin is a Thread of its own in the rail, and the device
running it writes its row to the account's list (`listedUnderApex`), since
its Apex's Thread isn't there. Every other device shows that row under its
Apex, by the Apex's row that names the Fin among its Fins (`listedApexOf`,
the one rule a Mac's host and a browser fold by), never as a Thread of its
own, and opens it from there with the Fin's own device answering: the
desk's rows (`finOpening`: its listed conversation, else its transcript
here; one with neither draws as not openable and sets no view), the
phone's chips and its Needs you, where a placed Fin waiting on the person
is a row of its own that opens on its device (`placedWaiting`). The Fin's
row carries what it asks whatever its Apex's device is doing: a window's
roster of the Apex takes the Fin's own conversation and standing from it
(`placedOver`), the Apex's word standing only while the Fin's device is
quiet. A placed Fin's Thread may hold several Sessions on its device (the
person continued it there), and the Apex's device holds no group of that
Thread, only its device does: so every row a device lists says its Session's
place in its Thread as the owner's store keeps it (`ReportedSession.order`,
link version 22 on, `sessionOrderIn`), and `newestSaid` ranks a Thread it
holds no group of by it, as it ranks one it holds by the group; a row from a
host before the field ranks where it arrived, as every device did before.
So the person answers a placed Fin's approvals in its own Thread, on
that device, on the web or from another device, with the Apex's device off
too. Its Apex never grants them: it calls at no more than the device's
ceiling (`PLACED_CEILING`, `auto`: the person's decision of 2026-11-06,
"Auto edits, Full by choice", kept in one place until the per-device
ceiling's Settings replace it), which is below full access.
`scripts/test-placed-rows.ts` holds the fold, the Apex-off case and what
opens; `scripts/test-apex-row-fins.ts` holds the phone hanging a placed
Fin once under its Apex, never again as an ask row. Not
yet: `place: cloud`, a Thread attached as context, the person's direct
message or answer from the Apex's Thread, and a start from the Apex's
uncommitted work. `npm run test:fins-placed` runs two hosts through the
protocol's gateway (the start, the outbox with the Apex's device off and a
host restarted, a repeat, a stale owner, every refusal, a full place, a
start whose answer is lost and whose host restarts, the routed operations,
a Stop of a start whose answer was lost, with the device reachable and not,
by name and by `all`, a start that arrives after its Stop, and a Fin's
activity through its Apex's restart); naming cases after the script runs
those alone. `scripts/prove-fins-placed.ts` runs two `mako-host`s against a
deployed cloud.

A public API run can run on one of the person's devices
(`conversations/api-runs.ts`, the account's `mako:api-run-start`, allowed
from the gateway and repeatable by its conversation ID). The device refuses
unless its own record in the account says "Accept API runs" is on
(`CloudDevice.apiRuns`, read fresh). It finds or clones its checkout of the
remote as `mako:place-checkout` does, plans the run as an automation's run
(`planAutomationStart`), and starts it in a worktree of that checkout, never
the checkout itself, from the ref asked. Before the harness starts, the
start's `LiveStartOptions.apiRun` binds the Thread to the key in the Thread
store (`thread_api_runs`, `ThreadStore.keepApiRun`; the first binding
stands, and one that can't be read binds the Thread to no place). No model
input sets it. A repeat with the same conversation answers the run that
started. It never starts a second run or makes a second worktree.
A bound tree (the Thread's own binding or its nearest lead's,
`boundTreeOf`) can do anything the person can. One rule holds at placement:
any work it starts, moves, hands or sends lands only on places its key names
(`cloud`, `device:<id>`), on a device only while that device accepts API
runs (`apiRunUnreachable` in `@mako/protocol/device-runs`), and that work
carries the binding. A refusal is `place-unavailable`, naming the switch or
the key. The checks are:
- `agents_start` refuses any other place, with why and the fix
  (`admitAwayNoted`). `placeByFacts` skips those places. A Fin started
  here is bound before its harness runs (`launch`, `LiveStartOptions.apiRun`).
- `mako:agents-place` and a cloud Fin's start carry the binding
  (`AgentsPlaceInput.bound`). The receiving host checks its own record
  (`AgentsDeps.apiRunHere`), keeps the binding by the start's op, and binds
  the Fin itself as it launches.
- `agents_move` holds a bound Fin to the same places, on the lead's host and
  on the Fin's.
- `agents_send` to another Thread or Apex goes only to one on an allowed
  place. The message keeps the binding (`ApexMessage.bound`; remote mail
  carries `Mail.bound`), and while the recipient's turn answers it, that
  turn's starts are held to the key and bound (`Agents.bindingOf`). Its
  Thread stays the person's own. Such a binding is marked `handed` with the
  message it answers: a device asked to start one of that turn's Fins asks the
  account by the run's key and that message (`checkedBound`,
  `ApiRunBoundAsk.handed`). The account answers only for a message it tied to
  the run: mail it admitted from the run's tree (it stamps `Mail.bound` itself),
  or same-device mail the host registered (`apiRunHanded`, accepted only from a
  sender in the run's tree on that device, under a live key), at the run's
  access within the key's current maximum; a revoked key answers null. The
  person's own turns of that Apex stay unbound.
- `apex` create binds the new Apex. `hand` goes only to an Apex on an allowed
  place, and the handed Fin keeps the binding. `demote` keeps it on the
  released Fins. `file` and `unfile` keep it on the Thread
  (`ThreadActToolDeps.pinApiRun`).
- `thread_move` lets an agent move its own Thread only to allowed places
  (`ThreadMoveToolDeps.apiRunRefusal`). The binding travels in the move's
  carry (`notes/api-run.json`, `CarriedNotes.apiRun`) and is kept where the
  Thread lands, whoever moved it. The person may move it anywhere.
- An automation's run started by a bound Thread (`run_now`, cause `agent`)
  is a Thread of its own here, bound before its harness runs. Its standing
  Thread or the cloud is refused. Proposals are the person's to approve.
- `control.device` refuses a device the tree can't reach
  (`RemoteControlDeps.apiRunRefusal`).
- A bound shell may call only its own Session's doors and harmless reads
  (`peerRefusal`).
`test:fins-placed api-run` and `test:automations`
(`test-api-run-access.ts`) hold these rules.
The run's tree's live batches go into the run's log in the account, the
Thread the account makes for it before the start (`apiRunLog`), as a cloud
machine's do into its Thread (`conversations/run-logs.ts`, `RunLogs`, fed
from the host's `emit` beside `SessionPublisher.own`). Only that tree's
batches go: the run's conversations and its Fins' here, never the person's
other Threads. Its numbers and unacknowledged events are on disk
(`RunLogStore`, an `OwedEventStore` for `RuntimeThreads`), and the device's
`RuntimeThreads` outlives its links, so a dropped link or a restarted host
loses nothing and sends nothing twice (`test-api-run-logs.ts`).

What an Apex and its Fins tell each other is kept short without dropping
what the reader needs. Every `agents_*` answer is its JSON on one line
(`agentToolText`). What a model reads of `agents_list` and `agents_move` is cut where it repeats itself
(`compactAnswer`, `agent-tool-compact.ts`; the engine, host callers and `--json` keep every field): a row's
`idleFor` and `report.at` become ages in words (`idle: "3h"`, `report.ago`), `startedAt`, `changedAt`, `origin:
started`, `model` beside `runsOn` and a title other rows share go, and a Shiver mate's topic is cut at 80 characters; every
question, decision, wait and pull request stays. `agents_move { all }` says what its Fins share (harness, state, the
sentence each hears) once under `each`. `agents_list` lists what an Apex can act on (`foldList`, and `foldShiver` for a
Fin's `scope: shiver`): a Fin that ended or sat idle over a day ago with nothing open, or was closed as finished, is
counted in `folded`, not listed, an ended or closed one's row never built (`Agents.unlisted`); past
`LIST_BUDGET_CHARS` (16 KB) idle and ended rows lose their pull requests, then fold, oldest first. A Fin needing
attention (a question, an action, a decision, at work, waiting or blocked) is never folded, past the budget if it
must be; `ended: true` (or `scope: all`) lists every one. An Apex's 130 Fins were once 105 KB, about 26,000 tokens,
a call; 40 Fins of a week (5 at work, 2 waiting) read 1,802 tokens, a Shiver of them 1,524
(`test-agents-list-fold.ts`). Neither a list nor a prompt reads a Fin's
reports again while none is new: the engine keeps, by Fin, what a row takes
from them (`Agents.reportsOf`: the pull requests they name and each one's
mark for `owesApex`), added to as each report is kept (`reportKept`) and read
again only when its newest isn't the store's, and the store keeps which
reports ask while a Fin's reports are the same rows (`openReportAsks`).
Before, each read every report of every Fin, 11 MB parsed a call for an Apex
whose Fins held 6,520 (`test-fin-reports-held.ts`). Each Fin has a change mark the host keeps
(`FinChanges`): when its state, report, open questions or pull requests last
changed as the host read them, a working Fin's step and a queued one's place in
line not counting, on the host's own clock (a tick never earlier than the
last). Each row holds it (`changedAt`, left out of the model's text) and each list answers a `mark` naming this
host life and a tick; with `since: <mark>` only the Fins that changed since are
listed and the rest counted in `unchanged`, but a Fin waiting on its Apex (a
question, an action, a decision, a block) is always listed, and a mark this
host can't read (another host's, an earlier life's, one ahead) lists every Fin. The front door's note names a Fin unchanged since
the last note it gave that Apex on one line instead of describing it again,
always describing one that waits on an answer or a decision; a process that
hasn't heard the note (a new one, one a compaction emptied, one a failed send
left unsure) hears every Fin described. After its harness compacts or rewinds
its history (`ConversationControl.rosterForgotten`, kept in its journal, so a
restart or an unload between keeps it), the roster rides its next prompt
whatever it is, a digest's too, and the handoff that sends it clears the flag in
the same write; a send that's refused or fails leaves it for the next. So an
Apex woken by a digest after a compaction still knows its Fins; its open
questions and actions go with every prompt already. The marks live for
the host's life, so after a restart every Fin reads as changed once
(`test-fin-changes.ts`). An Apex of 30 Fins checking in again after one
reported read 5% of its first list and 29% of its first note (`test:comms-storm`'s
check-in). A digest carries every report whole, with
what acting on it takes, so its Apex acts on the wake alone: every artifact by
its ref with its label beside it; each pull request as this host last read it
for a wait, with the time of that reading (`PullFacts`; a wake never waits on
GitHub, and one nobody waited on isn't said); the action left to do; and the
whole `agents_settle` call that settles it once it's done, its disposition
written out (`settleCall`), since a model told only to add one sent a bare word (the first in a wake; the rest
point back to it). One report has up to `RESULT_CHARS` (8,000; the longest of 1,033 in
a week was 7,386) and a digest `NOTE_CHARS` (24,000), which long reports share
equally once the short ones are in (`roomEach`); a cut one says how much more
`agents_read` gives. In that week Apexes read back a Fin the wake had just
named 284 times, each a model call on some 180,000 tokens of context whose
answer averaged 3,900 characters; whole reports add about 1,000 to a wake. The
note is the same on every harness, mid-turn or as the next turn. A supplied SHA-256 accompanies the file in the wake
and in `agents_read`. Paths refer to the host that reported them. Verify
the bytes of an independently authorized copy against the reported hash.
A report grants no access to a file. If the references would crowd out the
report, a short read gives whole hashes by artifact position. Increase
`maxChars` for more detail.
`agents_status` is an Apex's work in one read (`AgentsStatus`, `Agents.status`,
`conversations/agent-status.ts`), so it paces itself on numbers, not on a
list it reads row by row: its Fins counted as every surface counts them
(`rollup`), except that one waiting out its harness's usage limit is queued,
and why each queued one waits (`StatusWait`: a slot, the limit, its device,
Fins it starts after, or a start held for it to decide); the Fins that aren't
idle or done named, at most `STATUS_LISTED`, with location, age, quiet time,
questions and failures. It includes how many of its tree's
Fins run and this device's Fins at once (`room`); once Fins may start in the cloud, the
account's machines running of how many its plan and spend ceiling allow, as
the account's last reading says (`room.machines`, `CloudFinLimits.running`);
what the Shiver spent by model and
billing route (`BillingRoute`: subscription, API key, or unknown); each
harness it runs on with what's left of the window that runs out first, its
reset and how old the reading is; and its own context, with what is left before its harness compacts it once Mako has seen where that is (`ContextRoom`).

Every count of Fins at work counts one thing (`DeviceRoom`, `Agents.occupies`): a Fin whose turn runs now
(launching, sent, running, or a retry Mako sends itself) and that isn't waiting on the person. Only those hold a
place. `room.tree.running` counts them under the caller at any depth and place, as `agents_list`'s tree does;
`room.here` (and a start's `atOnce`) counts every Thread's on this device with what it runs for another place
(`others`, `lent`), against the number read once for that answer (`Agents.deviceRoom`). A Fin that shows as
working with no turn running, a lead waiting on its own Fins, a wait it armed, a command it left running, its move,
holds no place, or a lead's Fins would wait for it: `room.tree.waiting` counts those apart. `fins` is only the
caller's own Fins, by state. The number moves while Fins run (pressure lowers it a step at a time, and the
harnesses at work set what a Fin costs), while Fins at work keep going and a Fin given new work goes on without
waiting for room, so `working` can pass `of`: `room.here.why` then says so, in the words a refused or queued start
says (`deviceRoomWords`, `test:fin-counts`). On 2026-12-20 a lead read 3, 8 and "9 of 5" from one status and "8 of
the 7" from a refusal a minute apart: its own Fins by state, its tree, every Thread's Fins with lent work, and a
number that had dropped, none of which said so.

Both MCP servers leave account labels out of status. The default skips
routine progress and completion reports, PRs, per-Fin models and spend by
role. Pass `detail: true` for those fields, every Fin, each Fin's spend
and PR links. For one report use `agents_read` with the Fin's name.
The host result and `mako agents status --json` keep their original fields.

Status makes no call to a Fin. It counts a cloud Fin as `unconfirmed`
when its cached working flag conflicts with a reading of zero running
machines or a check could not reach its owner, and as `asleep` when a
passive look found its machine asleep. When several listed Fins in one
of those states share the same explanation and none listed in that state
differs, compact MCP status gives it once, in `unconfirmedWhy` or
`asleepWhy`. Otherwise each has its own `why`. Detailed status keeps each reason and last report on its row.
A report can arrive before its turn ends, and a machine count identifies
no particular turn. Neither releases a slot in `room.tree`. A passive
`agents_list` can confirm work or its end once the owner is available.
A fresh message supersedes an earlier failed check.

In both compact and detailed status, `actions.total` counts open follow-ups
from its Fins and those entrusted to it, even after a Fin finishes. Each
report counts once. Pass `actions.oldest.agents_read` to `agents_read` to see
the oldest one. The source can read the exact report. A custodian sees the
action in its own inbox without gaining access to the source conversation.
With no open follow-ups the `actions` field is absent.

Spend and usage come from what
memory holds: a conversation's measured turns (`conversationBuckets`, the
composer meter's sums by model) or, out of memory, its harness's own session
totals, else it's counted `unread` and never read in; an account's last good
reading (`HarnessAccounts.heldStanding`, which reads the selection's file and no
usage). A figure is at API prices (`STATUS_SPEND_BASIS`). The person reads
the same sums in the composer meter's popover, on the desk and the laptop
browser alike: a Thread with Fins gets "With its Fins" under its own spend,
its own and each Fin's with the Fins under it, the total and the total by
model, ≈ where Mako estimated, and "N Fins not counted yet" for those memory
holds no spend of (`Agents.threadSpend`, `threadSpendOf`,
`mako:agents-thread-spend`, asked of the host running the Thread while the
popover is open). Its tool description
and the server's instructions say when to call it: before planning more Fins
and when asked how it's going, never to poll. `test:agents-status` holds the
parts and an Apex on the scripted model with a Fin in every state reading it
through its `mako` server: its compact answer for 8 Fins is about 520 tokens (1.7 KB), `detail` about 610, and `prove-agents-status.ts` does it on a real host with OpenCode on the scripted model in a scratch home. What a lead's issues would be (things that need the person, per Apex) are the Overview's Needs you (its Fins' asks, answered in place) and On your list (the plan's Waiting on you lines), and the Inbox has every Apex's: there is no separate Issues tab.
A Fin reads its Shiver, its Apex and the other open Fins it started, with `agents_list`
`scope: shiver` (`AgentsShiver`): the Apex's title, harness, whether it works and
its last step, what it was asked when it is a Fin too, and each other Fin as
the front door's note names it (name, harness, state, what it was asked, its
branch and last report). The person's direct words to a Fin stay out. It
reads typed state, never a transcript, and its brief's first line says it's
there. A sibling send reaches the sibling as information
(`docs/access-and-steering.md`, "Fin to Fin"). A progress report that says it hands work to
another Fin of its Apex (`agents_report`'s `handoff: {to}`, or `fin:<name>` in
its summary) is a handoff too and wakes the Apex; a Fin merely mentioned by
its name or Thread, or as `fin:<name>` it waits for, is progress, and stays quiet. So is progress whose
`waitingOn` first names a pull request's review or the person
(`awaitedAnew`, `Report.awaits`): it wakes the Apex once, under "waits on
someone else to act", since only the Apex or the person can bring that
about, and the same wait narrated again stays quiet (`test:orch-comms`). `npm run test:orch-comms` covers all three, and `test:orch-deliver` the
refusal.
A Thread reads the person's Apexes with `agents_list` `scope: apexes` (`AgentsApexes`): those here outside its own
tree with a conversation here, not archived and not run from another device (`topThreads`, read from the listing and
the store, so one this host hasn't read in since it started counts too), then the account's elsewhere. Each is listed
whole: its name, handle, title, what it handles, harness, whether it works and its last step, folder and branch, its
Fins' `rollup`, and a digest of its open Fins' last reports and its own last reply's first paragraph (that last only
while it's in memory). A Thread that only leads Fins isn't listed, nor is any other: no ordinary Thread is advertised
as a peer (`test-leads-across-harnesses.ts`). Reading wakes no one. `agents_send` `to: apex:<name, handle or Thread>`
messages an Apex, and `thread:<handle>` another top-level Thread the person or a message named (`apex:` takes one too,
as transcripts from before say it); a refusal names the Apexes here, never other Threads,
and a Fin is refused as a target, pointed at its lead: Mako's
words (`fromApex`, `apexNote`, "the Thread "…""), never the person's, after its turn unless steered, and one idle takes
it as its next turn; the transcript draws it as a card from the Thread that sent it. The target's conversation is read
in first, so a repeat of the key after a restart finds the message it sent. Only a top-level Thread sends one: a Fin,
a lead too, reads the list and is refused the send (`access`), since whether to ask is its own lead's call. The turn
that answers it sends its reply back once, as the sender's wake (`Notice.reply`), and that wake sends nothing on. At
most three go from one Thread to another an hour (`rate-limited`). The store keeps each message before it's sent and
its reply before that wake (`apex_messages`, `ApexMessage`), settled once the wake is in the sender's queue, so a host
that stops anywhere between still sends one reply and counts the hour's three; a turn its stop or a crash cut replies
as its continuation ends. That turn goes on even when the person turned off continuing their own after a restart
(`answersAnotherThread`): nobody watches it, and left for Continue its reply could wait out the week a message is kept. Rows go once answered and an hour old, with an
archived Thread, or after a week unanswered. The rule for when to message is
in `ORCHESTRATION_INSTRUCTIONS`; `test:orch-comms` covers it too.

A message has a kind (`AgentsSendInput.kind`): `ask` (the default) is owed its reply as above; `handoff` gives the
other Apex work its description covers, with the `task` reference it was given, and its reply is what it did; `fyi`
wakes nobody: it's kept (`apex_messages`, `ApexMessage.mail.kind`) and rides the recipient's next turn's note once,
whoever starts that turn (`fyiNote`, `unreadFyis`). Each carries a chain (`ApexMailChain`: the message that started
it, how many Apexes the task has passed through, and their Sessions): what an Apex sends while its turn answers a
message, or with `re` naming one, follows that message's chain. A task past three Apexes is refused (`loop`), and a
handoff to one it already passed through needs the person (`handback`); an answer can't be answered (`answered`).
An Apex on another host is mail through the account (`@mako/protocol/apex-mail`, `conversations/apex-mail.ts`):
`agents_send to: apex:<name or handle>` finds it on the account's list (`AgentsDeps.accountApexes`, the listed rows'
`apex`) when no Thread here has the name, keeps the message (`apex_mail_out`) and posts it on this device's sign-in
(`APEX_MAIL_PATH`, `deviceMail`) or a machine's credential (`machineMailPath`, `machineMail`) once its link agreed
version 35. The account holds the sender to the Session it writes from, numbers each message among the recipient's,
refuses what the guardrails do (a pair's three an hour and twelve a day, replies uncounted; twenty an hour from one
sender; three asks a pair a chain; the hop and handback rules; a fair share of the recipient's 200), and delivers it
as `mako:apex-mail` (`APEX_MAIL_OP`), from its own actor only (`accountCall`), to whoever owns that Session, one at a
time and in order, to a host that advertises `APEX_MAIL_CAPABILITY`. The sender's answer says where it waits ("its
device is off or asleep (2h). The account holds it"), never "delivered". The recipient keeps it by its ID before it
acknowledges, so a second delivery is `deduped`; an ask or a handoff is its next message under Mako's header
(`mailHeader`), and its reply goes back the same way (`mailReply`, an `answer` or a handoff's `fyi`) and wakes the
asker once (`Notice.reply`). A post with no answer stays kept and goes again, 5 s doubling to 5 minutes, and at once
when the link opens (`ApexMailOutbox.flush`); `rate` refuses the send itself, with when it frees, and `full` waits.
Mail nobody takes for seven days goes back to its sender, which reads "Not delivered" in its next turn
(`returned`). `test:apex-mail` holds it on two hosts through the protocol's gateway.

An Apex in the cloud is served as one on a device is (`@mako/protocol/apex-cloud`, `conversations/apex-cloud.ts`, link
version 37, `APEX_CLOUD_CONTROL_LINK_VERSION`). A machine has no device's sign-in, so the account does for it on its
credential what a device does for itself. It reads the account's deliberate Apexes (`MachinePeers`,
`machineApexesPath`, kept `PEERS_FRESH_MS` and read again before a send or a list that needs them), so `agents_send to:
apex:<name>`, `scope: apexes` and the briefing's peers read the same facts a device's list gives. The Apex's operations
on a Fin it placed on a device (a list, a read, a message, an answer, a stop) go to the account (`machinePlaceLink`,
`machineFinCallPath`, `PlaceLink.relays`), which holds each to that Apex's own tree (the caller's Session runs on that
machine's cloud Thread, and a record names that Fin on that device under that Apex, `apexFinCallScoped`) and relays it
to the device as `mako:apex-fin-call` (`APEX_FIN_CALL_OP`) under its own actor for the Apex's Thread, to a device whose
link agreed 37 only. The device takes it from the account alone (`accountCall`), reads it by that operation's own
schema, and resolves the Fin by its edge's Apex Thread and Session rather than its device (`Agents.relayed`,
`relayedCallers`), so the same settled-by-key operation answers as it would from the Apex's old device. The machine
ends and keeps those Fins' records on its credential (`machineTree`, `machineTreeEdgesPath`), and a stop or a record's
ask that waited goes when its link comes back (`accountLinked`). An account without these paths (404) leaves the
machine as before. `test-fins-device-notices` (`cloud-apex`) and `test:apex-mail` hold both ends.

`scope: apexes` lists every deliberate Apex the person has, here and on the account's list for their other devices
and the cloud (`AgentsDeps.accountApexes`), before the Threads here that lead Fins: each with its name, what it
handles split as its peers read it (`line`, `covers`, `not`, from the description's first line and its `Covers:` and
`Not:` lines, `peerLines`), where it runs (`place`, and `quiet` while its device is), and what of the caller's it holds
unread (`held`: fyis, or mail not yet posted) or hasn't answered (`owes`). One elsewhere has no Fins or digest here;
its own row there says them. The briefing (`apexSystem`) names those elsewhere too, with where each runs. A message
asks nobody whoever it's to (`asksNobody`): it's agents talking, bounded by its own limits, and no access mode is
about it. Claude's permission callback answers those calls the same as its PreToolUse hook (`ClaudePermissions.tool`):
plan mode asks for every tool that isn't read-only past the hook's allow, and an automation's run at chat access,
which nobody watches, otherwise waited on its `memory_save` until its timeout. An Apex never rewrites its own description: `apex describe` (and an agent's `apex update` with a
description) keeps a proposal on its profile (`ApexProfile.proposed`, with why and the description it was made
against), which the person uses or dismisses (`mako:apex-describe-use`, `mako:apex-describe-dismiss`); a dismissal is
told to the Apex once, as an fyi of Mako's own (`tellApex`), and a proposal goes stale when the description changes.

Apexes (`contracts/apexes.ts`, `conversations/apexes.ts`): an Apex is made on purpose, never by starting a Fin (the
Glossary above). It owns an ongoing area (Mobile app, Billing, Releases); a one-off task is a Thread, which leads Fins
as well as an Apex does. It's a top-level Thread with a profile in the Thread store (`apexes`, added without a number, kept
whole as JSON over what a newer build added, a field this build knows and left out cleared; `ApexProfile`: a name, a
description of what it handles (a first line of at most 140 characters, then at most 600 of what it covers and
doesn't, `descriptionParts`), its first line again as `purpose` for builds before descriptions (one that changed it
wins, `apexDescription`), `from: new|thread`, `seenAt`, and `needsSaid`) and its files in
`<user root>/apexes/<thread>/` (`PLAN.md`, `RULES.md`, `FIN-RULES.md`, and the `NOTES.md` Mako writes), which every window and the phone read through
this host (`mako:apex-*`). A profile from before descriptions takes its line as its description once, as the host
opens (`Apexes.migrate`). There are no kinds: what it's for is its description, read whole in its role line, and every
device's list carries it (`ListedApex.description`, link version 34; before it, the line alone). The profile holds no
harness, model or place for its Fins: an earlier build's Fins' defaults became lines of the Apex's own rules
(`finDefaultsAsRules`), which it reads since it's the one that starts them, and the field is dropped once migrated. Making one runs no
turn: its first is the first task it gets, which is told it's new and to write the lasting parts of its description
into its rules and plan first. Made from the New Apex form or the palette (`mako:apex-create`,
its profile written with its Session before its harness starts, `LiveStartOptions.apex`), from any Thread's menu
(Make this an Apex, `mako:apex-promote`, keeping history, branch and Fins), or by an agent when the person asks
(`apex` tool, `create`). Back to a Thread (`demote`) drops the profile and keeps its files and the Fins it started;
the Threads moved into it are their own again (`ThreadStore.releaseEdge`, `origin: attached` only).
Move into Apex (`gather`, a Thread's menu, a drag onto the Apex's row, `apex gather`) writes an `attached` edge for
an existing top-level Thread: one Apex per Thread, and each refusal said in Mako's words (`gatherWords`: a Fin of a
Fin, an Apex itself, archived, another Apex's, another device, not yet run here). The host also files a Thread under
a top-level Thread that leads Fins, named by its title, as "Part of" does; any Apex row of this device's is a drop target
(`data-apex-drop`, `tab-drag.ts`), lit `--fill-selected` while a Thread that can move (not an Apex, not archived) is
over it, and Esc puts the drag back. Only what changes who reads the Thread asks the person (`gatherNeedsConfirm`): a
Thread of another project (`other-folder`), which once confirmed keeps working in its own folder while its Apex and
that Apex's Fins read it. Wider access than the Apex's is lowered to it (`asked.access`): the person's move goes in at
once and its toast says so; an agent's `gather` or `hand` names it and passes `confirm` once the person agreed. The
Apex hears who joined, once per move (keyed by the edge's time, so a Thread taken out and moved in again is news
again), as Mako's note after its turn (the `apex` service actor, `joinedNote`), and from then on the Thread's turns
report to it as any Fin's do. `hand` gives one of its Fins to another Apex the same way. Remove from Apex
(`mako:apex-release`, `Apexes.release`, the right-click menu of a Fin's row under its Apex in the rail and in its
Overview, `FinContextMenu`) lets a Fin go: one moved in, filed, linked or started; never a harness's own subagent
(`discovered`, its Apex's process) nor one placed on or led from another device, whose record it is there. Its edge
goes (`ThreadStore.releaseEdge`), so it's a Thread of its own in every device's list again (the host's rows drop a
child, `childThread`, and the Apex's row its Fin), its Apex hears it left (`releasedNote`) and its turns no longer
reach it; the router doesn't offer it as Part of that Apex again, and the toast's Undo moves it back.
`test-apexes.ts` holds the rules, and `prove-apex-adopt.ts` all of it on a real host in a scratch home, OpenCode answered by the scripted model.
Rules come in layers (`RULE_LAYERS`): you everywhere, you in this folder, the folder (the current [rule file](agent-abilities.md#5-rules-and-memory-follow-the-account)),
the Apex's own and its Fins' (a Fin reads its Apex's Fin rules each turn, never the Apex's own); the person's rules
for every Fin, every Thread that starts Fins and every Apex stay their own lines. Each layer is a standing line of Mako's note (`ruleLayerLines`,
merged in `Agents.ruleLines`), said whole once and again only when it changes, within `RULES_BUDGET_CHARS`, the most
general cut first (`ruleParts`, which the Overview's context preview shows with what was cut or left out). Past the
budget the turn's own words choose first (the request about to go, `lessonsForTurn` in `Apexes.standing`): lessons whose topics they
name stay, and the rest go, the most general layer's and the least recently confirmed first, before any layer's
words are cut; within the budget nothing changes. Lessons an agent saves (`memory_save`,
scoped you, you-folder or folder, by topic, a repeat confirming it) ride their scope's layer. Each keeps where it came
from (`Memory`, `contracts/memory.ts`, apart from `apexes.ts` so a window's first paint carries no schema of it): the
Thread whose agent saved it (`by`), the person's own words when they said it (`quote`, then
`saidBy: person`, else `agent`), and whether it's a `decision` (read as "decided"). `replaces` names an older one's
topic: that one is kept with `supersededBy`, never read, and comes back if the newer is forgotten. Provenance stays on
the Mac that knows it: the account's lessons keep their shape (`AccountMemory`, strict, so a cloud from before reads
them), a lesson from the account in the same words keeps this Mac's provenance, and a replaced one leaves the account
as removed while this Mac keeps it (`RulesAccount`). Settings › Rules & memory (`memory-section.tsx`) lists all of it in one place, by who reads it: the account rules
(`fins.forFins`, `fins.forLeads`, `fins.forApexes`), the person's layers everywhere and in
every folder, every lesson with the Thread whose agent saved it (`Memory.by`) and when it was saved or confirmed, and
each notes keeper's RULES.md (its rules, then each line under "## Learned" on its own, `learnedItems`) and
FIN-RULES.md. It reads the files the notes are made of (`mako:remembered`, `Apexes.remembered`, which lists only
Threads that still keep notes, since nobody reads the others' files), never a copy, and writes each edit and Forget
back where it's kept: a lesson by its id (`mako:memory-put`, which is also Forget's Undo; a topic that meets another
in its scope replaces it, as a save would), a layer or a notes file whole (`mako:apex-rule-save`, `withLearned`,
`withRulesAbove`), the account's through the preference store, so a Forget there reaches every device. Each layer
keeps when it was saved (`youAt`, `sharedAt` in `rule-layers.json`, which an older build keeps as fields it doesn't
know); a file's time is its own, a role's its preference edit's (`FinChoicesReading.roleRulesAt`). What's forgotten
leaves every agent's next note, and an agent that read a layer now empty is told it no longer applies. The harnesses'
own memory files (CLAUDE.md, a harness's memories folder) stay the person's: Mako never edits them, so they aren't
listed. The person's layers and lessons follow the account (`RulesAccount`, `tools/rules-account.ts`, on the
account's `rules-changed`, soon after an edit here, and a ten-minute look, never on a turn's path): a project is named
by its repository (`RulesProjects`, `@mako/protocol/account-rules`, `projectKey`), or a project folder by one of its
repositories (`<repository>/..`), so a clone at another path or on another device reads the same; each entry the
later edit wins, a removal stays one, and a folder that is neither keeps its own here, which Settings says
(`rules-account.json` keeps what this Mac and the account last agreed on, and each folder's project).
Each time the host checks those bindings, `Apexes.ruleFolders` keeps every path named by a rule or lesson. It
looks up local Sessions in the worktree index and adds the first path to each remaining project folder. It resolves
each distinct spelling once per check, so many Fins can share a project without repeating filesystem calls. The
next check reads the worktrees, folder identities and Git remotes afresh in case a folder changed hands.

The person's own instruction files (each harness's for every project, `HarnessConcepts.instructions.user`) reach cloud Threads only once
they turn on Settings › Rules & memory's "Your instruction files in the cloud": a move or a Fin carries them (`home/`), and the
account keeps the same set, sealed under a key of the account, for Threads started in the cloud
(`@mako/protocol/account-home`, `CloudGlobalInstructions.sync`). The Mac sends it only when its digest changed, at a
cloud start or prepare, a move, and an edit its watch pool hears; turned off, the account's copy is deleted and the
answer confirms it. A machine reads it with its rules (`home` on `MachineRules`' answer) and writes each file only where
`globalInstructionPath` allows, the later of a carry and the account's copy winning. `npm run
test:remembered` covers the reading and each write; `node scripts/memory-ui-screenshots.mjs <out>`
checks the page on the mock bridge (`?mock&app=apex&memory`) and shoots it light and dark. A deliberate Apex reads its plan (`PLAN_SECTIONS`, at most `PLAN_TURN_CHARS`) and what needs the person at
every turn's start (`Apexes.turnLines`, in `frontDoor`), with whether that changed since its last turn: it speaks to
the person only when it did. The same note names its Fins the plan says nothing of, those at work and those that ended
since its last turn (`planGaps`): a fact it reads, never a refusal. Its files are its memory, as its role line says
(`apexRole`): the plan kept short, the person's lasting instructions in RULES.md, a correction written under
"## Learned" there in the same turn and folded into one rule once it repeats, a Fin's repeatable mistake in
FIN-RULES.md; it isn't sent to `memory_save`. Its briefing is a standing line of its own (`apex-system`, `apexSystem`):
the person's other Apexes here by name, handle and line, the account's other devices it can place Fins on (read in the
background, at most every few minutes), and when work is proven (`PROOF_OF_DONE`, which every brief carries too). The digest (`apexDigest`) is computed from the roster and the plan's "Waiting on you"
lines, never written, so an ask answered, a Fin stopped or a line checked leaves it at once. Within an Apex's Shiver,
Fins message each other directly (`sendToSibling`: queue or steer, at most three an hour to one, counted in
`fin_messages`); the Fins of a Thread that only leads hand work through it (`relayed`). A Fin isn't listed `apex`.
`npm run test:apexes` covers the contract, the store and the service, and the engine's Shiver.

How big an Apex is, said where one is made (`lib/apex-sizing.ts`): every New Apex form (the desk's, the phone's)
says an Apex owns an ongoing area, with three examples, the person's own projects first, and that a one-off task is
just a Thread; its description field asks "What area does this own?". Promote folder to Apex, a rail folder's menu,
opens the same form named for the folder (editable): the new Apex is made, the folder's Threads move in as its Fins
(`gather`, which says what stayed out), and the Apex stands where the folder stood (`promoteFolder`). The Inbox's
Proposed suggests, never acts (`Apexes.suggestions`, `mako:apex-suggestions`, read from the edges here): "Make
<Thread> an Apex?" for a top-level Thread, not an Apex, that started Fins on two or more days of the last two weeks,
its card carrying the description the utility model drafts for it (the same one Make this an Apex fills in), else its
newest Fins; and "An Apex for <project>?" when an Apex's Fins of the last two weeks worked in two or more projects,
three or more in each, with New Apex for the second. × quiets either for good (`RoutingRecords.quiet`, kept with the
clusters' mutes), and making the Apex does too. `test-apex-suggestions.ts` (in `test:apexes`) holds both, and `test-apex-suggestion-words.ts` the
cards' words.

Which Apex a new Thread's draft belongs to is judged by the person's utility model, never by waking an Apex
(`contracts/routing.ts`, `conversations/routing.ts`, `mako:apex-route`): one short call on the connection Settings ›
Git's commit messages use, its spend under "Mako: Routing" in Settings › Usage. Code keeps the guards: a draft under
six words, Apexes with no description or in another folder, none left (no call), an answer for the same words kept ten
minutes, a slow answer (four seconds), a malformed one or a handle it wasn't offered read as no answer. The model reads
each Apex's description, folder, whether it's working and its last three Fins' titles, and answers a level: `clear`
addresses the draft to that Apex (its "To" chip with why beside it; × keeps it a Thread, not offered again for that
draft), `likely` offers "Send to" with the second Apex it may be, `unsure` and `none` show nothing. The composer asks
once a draft has been still 1.5 s (`ROUTE_STILL_MS` in `src/lib/apex-route-chip.ts`). At 600 ms, a pause between
clauses asked again; at 1.5 s a hesitant typist's draft makes about 3.3 calls instead of 5.5, and the chip for new
words comes about 0.9 s later (`scripts/bench-apex-route-pause.ts`). Words already answered `clear` or `likely` in
the same folder show their chip at once: the composer keeps its last 50 answers for as long as the host would. The phone asks its
Mac's router as it sends and offers the Apexes it names. `test-apex-routing.ts` (in `test:apexes`) holds the guards
and the reading of answers, `test-apex-route-note.ts` what an answer does to the draft's "To" chip and offer, and `eval-orch-tools/route-replay.ts` replays the
prompt on recorded tasks, by hand.

Where a Thread of its own belongs, and where an Apex's work went (`contracts/apex-belonging.ts`,
`conversations/apex-belonging.ts`). On 2026-11-28 the person's phone showed their Apex as it was, last written to ten
days before, while all their work on it had gone to a terminal's Claude Code session that Mako listed as a Thread of its
own, nothing linking the two. Now the router judges a Thread of its own by its name once (`mako:apex-belongs`, three
words enough, kept in `routing/belongs.json` until the name changes; a doubt, no model or a slow one is never kept),
against deliberate Apexes and the Threads that lead Fins, which their Fins' titles describe (`ledApexes`, offered only
here, never to a draft's composer). Only `clear` is offered: "Part of <Apex>?" over the Thread's composer on every
client, File it there making it one of the Apex's Fins with its history (a conversation moved in as `gather` does, a
terminal's session linked by the person, which `releaseEdge` lets go again), Undo in the toast, × dismissing it for good.
An Apex says when it was last worked (`apexWorkedAt`: the person's last message to it or a Fin of it starting, never a
Fin's report waking it; now while a Fin works), on its row on every rail and, once it's been quiet a day, in its
Overview, which also says "Latest work on this is in <Thread>" for a Thread the router places under it that was worked
since (`mako:apex-elsewhere`, a few judged a look), with Open and File it here. The phone's Apexes are the ones the
person made, as the desk's are. The browser and the phone ask the Thread's own Mac (`BELONGING_CALLS`, through the gateway).

A reference isn't belonging. A first message that points at another Thread (a chip of it, "look at X") names the Thread
after those words, and a router that read only names matched it to the Thread it pointed at, which leads Fins and so is
offered as an Apex. The offer now skips an Apex the Thread's title names, whole or cut short, or one of its latest Fins
it names (`pointsAt`): the Thread refers to that work, which says nothing of where its own belongs. The rule is read at
each ask, so a verdict an earlier build kept as `clear` is no offer either.

Filing never happens by accident. The line isn't there while a turn runs, nor for the rest of a visit in which the
person sent (`offerShown`), since it would stand where their next click on the composer lands, and its button files
only once it has stood on screen a moment (`OFFER_ARM_MS`). The toast says where the Thread went and how to find it,
with Undo. Filing, Undo and every other edge an Apex move changes (`gather`, `release`, `hand`, `demote`) say where
each Thread shows now in one event (`thread-parents`): the desk's list and the open conversation's Fin view follow it at
once, the account's list relists, and the Thread index reads the row's parent again, rather than waiting for a restart
or its ten-minute resync. `test-apex-filing.ts`, `test-apexes.ts` and `test-thread-index.ts` hold those.
`test-apex-belonging.ts` (in `test:apexes`) holds it; `?mock&app=apex&apexes=none&apex=quiet` and
`scripts/phone-apex.html?apex=quiet` draw it.

A Thread has a handle, `mako-7f3k`, to say and type where its title is too long or changes
(`contracts/thread-handles.ts`). It's worked out from the Thread's ID and never kept, so every device, the cloud and
a saved transcript say the same one with nothing to sync: twelve characters of a 31-letter alphabet (no 0/o or
1/l/i) from the ID's SHA-256 are its code, and the handle shows the first four after its project's folder name. The
word is only read: a lookup drops it, so a renamed project or a bare `7f3k` finds the same Thread. Four characters
are 923,521 handles, so one of 5,300 Threads shares its four with another 0.6% of the time; as with a short commit
hash, a lookup that finds several names each a character or more longer, and that finds one. The Thread store holds
the one resolver (`ThreadStore.threadByHandle`, `ThreadHandles`): codes filed by their first three characters, the
fewest a lookup takes, each Thread hashed once and the Threads made since read at the next lookup after a commit
(5,300 Threads build in 25 ms; a lookup is under 20 µs). A person finds it in a rail row's tip and its menu's Copy
handle, a Session tab's tooltip, and the `@` menu, where a typed handle finds its Thread and picks the token any
mention writes; a row never draws it. An agent reads it beside each title in `scope: apexes`, at as many characters
as name the Thread alone here, and writes it as `apex:<handle>`, in `context` and as `scope: threads`' query;
`mako thread … --conversation` takes it too. `test-thread-handles.ts` (in `test:orch-comms`) holds the rule and the
resolver, and `test-rail-calm.ts` the window's handle, the tip's line for it and a typed handle finding its Thread.

The person's message in an Apex's conversation goes to the Apex, which
passes it on (`agents_send`, drawn as a routing line). Nothing goes where
the last one went. To skip the Apex's turn, the person presses Reply on a
routing line or picks a Fin from `@` in the Apex's composer
(`addresseeStore`, cleared once sent): `mako:agents-direct` delivers it to
that Fin as the person's own words through the same `deliver` as
`agents_send`, settled by the composer's request ID so a retry delivers
once, and records it in the Apex's conversation as a stream-only event
(`DirectRoute`, `recordDirect`) that the harness never sees, so no Apex turn
runs. It is drawn as the same routing line, marked direct, and the Apex
hears of it in its next front-door note. A roster entry's `child.name` says
its host takes direct messages; one without it offers no Reply or `@`.
`test:orch-front-door` covers both ways (`addressedFromTheApex`: no Apex
turn, dedupe, steer and queue, refusals), and `bench:orch-route` times a
message in a Fin's tab, addressed, and routed through a scripted Apex.

How a message reaches a working Fin is its sender's choice, `agents_send`'s
`deliver`: `queue` (the default) after its turn, for more to do; `steer` into
the turn it runs, for a correction to what it's doing now; `interrupt`, which
stops that turn (`LiveConversations.interrupt`) and starts the next with the
message, ahead of what was queued, which still follows in order. An idle Fin
takes any as its next turn. A direct message, a redirect and an answer steer.
When a queued message goes, what waits right behind it goes with it as one
turn (`foldQueued`, `docs/delivery-queue.md` rule 16): one agent's plain
messages, Mako's notes (a pull request's outcome, a wait that fired,
`FOLDED_SERVICES`), one message from the person, and Fins' news, a digest
never sent before waiting for the turn or its window (one tried before goes
again alone, `freshNews`), each under a line saying who and when.
The person's message carries the turn, its words first, and is never folded
into another's; Fins' news never carries one. A note `admits` refuses goes
alone, to be refused there, so a Fin back from a long turn, or an Apex the
person wrote to while its Fins reported, reads all of it at once; each row
stays the person's to edit until it goes, and one folded is canceled with
`joinedInto`, its ID kept in the carrier's `joined` for a repeat or a
handoff. Fins' news a folded turn carried keeps a digest's guarantees: a turn
that fails before its model answers sends it again as its own digest
(`carryFoldedNews`), held with that turn's retry when it waits for a limit's
reset, and one a crash cuts after its handoff hears rule 15's
discovery hint. A steer that arrives as a turn is handed over waits for its
run rather than queueing.
A steer queues the message first and steers that request (`steer-queued`), so
one the harness refuses, then or when its turn ends (Cursor's `answersOnEnd`),
stays where it was queued and nothing sent after it overtakes it; the call
waits `STEER_WAIT_MS` and `STEER_ANSWER_MS` at most, so a steer Cursor holds
while its subagent runs answers before it's taken. The result's `hears` says,
in one sentence, when the Fin hears it on its own harness, never the
sender's: the driver's `SteerCapability.hears`, seen on a real run
(`scripts/probe-steer-semantics.ts`). `test:orch-deliver` covers each choice
across harnesses, and `eval:orch-tools`' `deliver` cases
(`cases-deliver.ndjson`) whether an agent picks the right one.
A request keeps its `admissionOrder` in the journal, independent of queue
priority and wall clocks. If a queued agent message follows newer instructions
already handed over (including accepted steers), its handoff note restates
those instructions with request IDs, original admission times/orders and
accepted steer receipts (`agent-message-order.ts`).
Older journals use their saved admission times when available. This conveys
instruction order; it does not enforce a hold on external operations. Prose
in `agents_answer` does not invoke Stop; admission order and host ownership
are not a permission generation. Only explicit newer instructions may release
a newer prose restriction; queue delivery is no release.
A question an Apex sends a Fin with `agents_send`'s `expects: "answer"` is owed
an answer once the Fin's harness takes it (`Agents.owedOf`,
`docs/delivery-queue.md` rule 17); a task's answer is its result, so a plain
message owes nothing more. Any later report settles it but progress, which does
only when it hands work on, waits on someone else, or names it in
`agents_report`'s `answers` (and then wakes the Apex). A turn that
ends owing one hears one reminder on the next, naming the request; a second
tells the Apex once in its digest ("hasn't answered your message",
`Notice.unanswered`). From then its list row says so (`AgentStrip.owes`): it's
part of its change mark and lists it under `since` whatever changed, as a Fin
waiting on its Apex is, read from what its Apex was told (the digests in its own
queue) and the Fin's reports in the store, so a Fin unloaded since still counts
and nothing of it is read in. It's worked out
from the journal and the store, never kept (`test-fin-owed.ts`, in
`test:orch-comms`).
`agents_send` with `reply: "none"` marks an informational message durably. A
successful notification synthesizes no result and preserves an existing wait;
failures, questions and explicit reports still report. A completed task turn
without a report or final response is failed, never a successful result.

A turn a provider starts itself (`provider-turn`) carries what settled
(`TurnCause`: name, outcome, exit code, duration, a monitor's output, a
goal's objective) and what the work left to read as its `body` (an agent's
report, the end of a command's output, a monitor's event, a goal's spend),
from the harness's own record, never invented; the line words itself from
the cause and opens onto the body, never onto the provider's sentence. The
live engine stamps `at` where the host receives it (`stamped` in
`live-engine.ts`) and dispatch stamps each prompt, so the reducer and the
window only carry the time. Claude's SDK notification leaves out an
agent's report and a monitor's event (it sends nothing for a monitor's
event), so its driver reads the lines Claude writes for them, the same
lines saved history reads: the `<task-notification>` a turn it starts
runs on (waiting up to 1.5 s for it to be flushed), and, while background
work runs, the `queued_command` line it writes for one it takes into a
running turn, read as each model request starts (`requesting`) and drawn
there, citing its line. `ClaudeTranscriptTail` reads only what was appended
since its last read and parses only lines that name the queue or a
notification; reads are recorded in the capture (`{ transcript }`) for
`ClaudeDecoder.transcript`. A foreground command's own task notification
is never an event. An ACP agent that announces a turn while another runs
either says it `wakes` on it (Grok's `will_wake`: the turn opens after the
running one) or declares `midTurn: "marker"` (Devin writes it into the
running turn). From 3000.18.13 Devin also runs a turn of its own when a shell
it moved to the background exits, a steer during a command included: the
shell's call completing with `terminal_exit` announces it
(`devinProviderTurns`), and saved history opens it on the "Background shell …
exited" system message Devin's CLI store keeps, which its `session/load`
replay leaves out. An agent that announces nothing of a turn it starts
itself, nor its end, but keeps both in its store declares `stored` (agy:
`antigravityOwnTurns`): output while no turn runs waits, in wire order, for
the store to name the run it came from, and a run its own message opened
(a standing schedule firing, its restart) is a turn that ends, its spend
counted, when the store writes that run's row. A command's output is read only from the task's own
file under the harness's own folder (`claudeTaskOutput`,
`cursorTerminalEnd`), at most its last 8 KB, and what was read is kept in
`~/.mako/archive/outputs.sqlite` (`KeptOutputs`: keyed by harness, session
and task, the body's tail only, 4,096 copies or 16 MB, oldest first) and
read from there once the file is gone. Each marker's `source` says which
record it cites, `via: "wire"` when no record could be read, and `body`
when the body came from that file or its copy; `npm run decode -- --events`
lists them for a capture, a store or a pair.

Live native messages are decoded by a pure decoder per harness, declared as
the `decoder` family of its `HarnessDefinition` (or `absent` with a reason).
A decoder turns one native message into the shared `Decoded` events in
`packages/host/src/contracts/native-decoding.ts` and touches no process, clock or host,
so recorded messages always decode the same way. An empty list means "known,
deliberately silent"; `unknown` carries the raw record, which the engine
keeps (first of each kind and harness version per host life, with the version
the launch's handshake reported and the stream line it came in) in
`native-unknown.jsonl` beside the host log. Every harness is on this contract, and `test-harness-definitions.ts`
requires a decoder and fixtures of each, so a new harness ships with both
(build order: `docs/adding-a-harness.md`). A driver keeps
what is not the message's own meaning: binding turns, answering requests,
reading native state back, ordering content behind an async lookup. What it
must act on comes out of the decoder as an `effect` (OpenCode's `turn`,
`request`, `catalog`, `mcp`, `model` and `agent-call`; Cursor's `agent`).
ACP harnesses share `AcpDecoder` (`packages/host/src/harnesses/acp-decoder.ts`), which the live
client and the fixtures both run. What differs per harness is declared on
`ProviderAcpSource`: `plans()` (plan cards and which permission approves
them), `requests` (extension requests the agent sends the client; any other
gets "method not found") and `permissionTitle`. `acpDecoderSource(source)`
registers the recorded-message decoder from the same hooks. Every launch
keeps its stream, each frame the driver received from its harness, under
`~/.mako/records/streams/<harness>/<native id>@<launch>.jsonl`
(`packages/host/src/harnesses/native-stream.ts`), and the record store
captures it with the session (`tsx scripts/records.ts streams` shows each
beside what the store holds). `npm run test:session-flows` ends with
`scripts/check-streams.ts`: each session's streams took the id the catalog
reads, are held whole and restorable, and replay what Mako showed (a call
field past the wire's 64,000-character preview compared whole, from the
attachment its preview names); where the store draws otherwise it notes the
lines. Then it removes the run's sessions from their harnesses (`--keep`
keeps them). `npm run bench:streams` measures
what streams cost the drivers and the store. To change a decoder, inspect a stream with
`npm run decode -- <stream>`, turn the case into a fixture with `--fixture`,
then run `npm run test:decoders`. Streams hold conversation content whole; a
fixture is scrubbed of bearer tokens and `token=` values, but read it before
committing it. A fixture written from wire strings rather than
captured says so in its `source`, until a capture confirms it, as Devin's
captured `plan-approved.json` corrected the request shape `plan-mode.json` had
assumed.

Everything Mako keeps per user (the record store and the streams its
drivers write, decoded views, session memory, the Thread store, kept
outputs, model catalogs, installed readings, transcripts, staged
attachments, saved keys, the accounts Mako keeps with their selection,
leases and removals, and Cursor's SDK agents) is in the host's user root (`HostEnvironment.userRoot`):
`~/.mako` for the installed app, every profile and a cloud machine, and the
data root itself for a host isolated outside the application-data folder (a
test's, a proof's). An isolated host (`HostEnvironment.isolated`) reads its
catalog in its own worker, takes into its record store only sessions
written while it runs (never a backfill of the person's rail), and never
installs or changes the login sync. Nothing sets it but the root's place: a
cloud machine's agent starts its host on its user's `~/.mako`, so a machine
is never isolated, and `test:host-linux` starts its host the same way; a
proof that wants the shared reader with a private `HOME` puts its profile in
that home's application-data folder (`test-packaged-reader-recovery.mjs`).
What it would still share with the person is
what it runs as: their harness logins and stores (the Keychain items and
`~/.claude`, `~/.codex` and the like), so a test's or a proof's host runs as
a home of its own (`scratchHostHome`, below), never the person's. Accounts are `AccountRoot`
(`<user root>/accounts`), which `createProviderHost` makes from the
context's user root and every harness's account capability is handed; no
path to them is built from the home folder. So an isolated host starts with
no account chosen and runs each harness on its default login, the one a
terminal uses, and its launch lease never waits on the person's Mako. It
never reads the person's selections: they name folders under their root
that hold credentials, which a proof would refresh into and which the
person's Mako could remove under it, since holds are per root too. A proof
that needs a Mako-kept account signs one in on its own host. A script
acting for the person (`export-cloud-sign-ins.ts`) passes `makoUserRoot()`
to `detachedHarnessContext`. `node scripts/test-isolated-host.mjs` (in
`test:application`, after `npx tsgo -b packages/host`) starts a built host
on a scratch home holding an account layout and root and a Cursor SDK store,
with a Cursor agent of its own in its data root; it chooses an account,
reads its catalog, a Cursor thread and usage, and checks that its catalog
lists its own agent and not the person's, and that nothing at all in the
home's `.mako` changed, `cursor-sdk` included (SQLite's `-shm` and `-wal`
too, which any non-strict reader of a WAL store leaves);
`scripts/test-account-root.ts` (in `test:accounts`) checks that the
installed app and a profile read an existing `~/.mako/accounts` as earlier
builds wrote it, and that the lease is per root.

The person's environment variables (`@mako/protocol/variables`) a host holds
are hidden in everything Mako keeps or shows of a session, never only in what
it draws live (`held-redaction.ts` in `@mako/sessions`). A host keeps no value
anywhere: it writes the prints of what it holds (`VariableValues`,
`HeldPrintsWriter`: each form of a value, as it is and JSON-escaped once and
twice, by its length, a salted SHA-256 and 20 bits of a keyed rolling hash of
its first `REDACT_MIN_CHARS` bytes) to a file of its own in
`<records>/held/`, before any process it starts is given the value
(`ProjectVariables.prepare` waits on `settled`), and a value the person types
in Settings is printed at once (`saw`). A value it stops holding (changed,
deleted, its Thread done) keeps its prints, `RETIRED_PER_NAME` a name, so what
an agent printed of it before stays hidden in every later capture of the same
file. A cloud machine's placed values are read where they are
(`/run/mako/secrets/borrow/vars`) by every reader (`HeldPrints`). One pass
over the bytes finds any number of values (a rolling hash, a bitmap of the
prefixes, the digest checked where one matches), and with nothing held there
is no pass at all. The record store masks each value as it captures
(`RecordStore.capture`): a file streamed through `HeldRedaction.stream`, a
transcript taken to its last whole line, so a value its harness is still
writing is never taken in part, rows and lines and the rail's row. A mask is
the value's own length (`[DATABASE_URL hidden***]`, `maskFor`), so every size,
tail and offset the store keeps is the harness's file's: a capture appends
from where the file was, and a restore compares a destination's file with
what's held after masking it the same way, so a Mac whose transcript kept the
value takes a Thread back by appending, never a fork. The harness's own file
keeps what its agent printed, since it resumes from it, and stays where the
value already is: what syncs, moves (`sendRecords` sends the store's
chunks), is restored on another machine or read back is masked, and the
history there reads the mask while the variable is in its processes'
environment where that machine holds it; nothing puts a value back. What a
host reads of a session from its reader (`hiddenLink` on the daemon's and
the worker's wire: pages, entries, originals, followed writes, titles) and
what a reading copy writes (`hiddenView`) hide each value as its name
(`[NAME hidden]`), as `LiveEvents` does for every event a harness sends, and
so do agents' tool inputs (briefs, reports, messages, answers), a pull
request's title and body, and an Apex's carried notes. A value shorter than
`REDACT_MIN_CHARS` is never hidden. Records captured before a value was held
keep what they held. `packages/sessions/test/held-redaction.mjs` and
`scripts/test-project-variables.ts` cover it, and
`scripts/prove-held-values.ts` runs an agent on the scripted model printing
one in a scratch home.

An agent that needs a value only the person has asks for it by name
(`environment_variables` `request {names, why, scope}`, `VariableAsks`), and only
after looking itself: the tool's words and the primer send it to its environment,
the list, config and `.env` files it may read, CLIs already signed in (`gh auth
token`, `aws`, `gcloud`, `op`) and the keychain first, and never to chat. One
`variables` ask a set of names (`AgentAskGate`, a repeat joins it), the
person's alone whatever the agent's access (`personOnlyAsk`, so an Apex never
answers a Fin's). The ask names the project's repository, so its card, over the
composer, in the Inbox, on a Fin's row (`FinAsk.provide`), in a browser and on the
phone, has a secure field a name (`VariablesAsk`, the web's `WebVariablesFields`)
and Provide writes each straight to the account by that repository or the Thread
(`VariablePut`, sealed in its vault as Settings' are): the desk through its host
(`mako:variables-put`, which prints the value at once), a browser and the phone
under their own sign-in (`setVariablesWriter`, the gateway's `PUT /variables`).
Only then is the ask allowed. Its answer carries no value. The host checks the original
repository and each name. The permission to use project variables on a device
stays as the person set it in Settings. If enabled, the conversation's
provider starts again on the Thread's values before its next message
(`LiveConversations.refreshEnvironment`: an idle provider closes and wakes for the
note, never on the values its last start kept for a quick wake; one holding a
background task or a subagent, or a harness that can't reopen its session, keeps
running and its agent hears its shell waits for the next start). The agent hears
"Provided STRIPE_KEY. Your shell has it from this message on" through Mako's note;
Not now tells it plainly not to ask again in chat or any other way, to go on
without it and say what it would have unblocked. An MCP server's values stay on the
Mac that runs it, so the phone and a browser say where to type those. A cloud
machine's agent asks the same way (`MachineVariableAsks`): its ask is the
project's (`machine`), the card writes to the account, which places the value on
the machine where every new shell exports it, and the allow waits up to 20 s
until it's there before the agent hears so (`test-project-variables.ts`,
`test-fresh-environment.ts`, `test-agent-ask-cards.tsx`).

What the host writes beside its records masks the values it holds as they're
written, each as long as it was (`maskWritten`, `base/written-mask.ts`): each
launch's stream under `~/.mako/records/streams`, the native records no decoder
reads, and every line the host log keeps. So a value an agent echoes is in no file
Mako writes, not only in what the record store captures. Each host keeps its own
mask (`HostStopping.masked`), read through the work it owns, never a module's.

An ask other Threads may wait on too has a cause (`contracts/ask-causes.ts`,
worked out from what the ask carries, never kept): `variables:<project>:<NAMES>`
for a project's values, read from a Fin's ask by what its card takes
(`FinAsk.provide`); a Thread's own variable has none. The Inbox makes every ask
of one cause a single row (`inbox-causes.ts`, in the Inbox's own chunk, so
nothing of it loads before first paint; its count still says each Thread),
whose one answer goes to each Thread's ask in turn, its own way (`answerCause`:
the card's call, or a Fin's through its Apex); values are typed and written
once. A Fin's person-only ask whose cause a sibling Fin of the same Apex already
told it is kept delivered (`causeTold`), so twelve Fins blocked on one key wake
their Apex once (`test:orch-answer`, `test:inbox-count`, `test-agent-ask-cards.tsx`).
A server's values (a `variables` ask naming its `server`, below) join as
`secrets:<server>` when the server is on Mako's list; a Thread's own server's are
its alone. Kinds that join name their cause there: `device:<device>`.

The record store (`~/.mako/records`) holds every session in the rail, not
only those written since Mako started. Each capture keeps the session's
stamp (the catalog's bytes, mtime and revision of its records, plus its
streams' names and sizes) in its last transaction. The catalog worker's
backfill (`record-backfill.ts`; never in the daemon's 128 MB heap, never in
a read-only catalog) walks the rail newest first, one session at a time. It
passes a session held at its stamp by a stat, waits while a live capture or
a decode runs, and refuses a session the disk can't take with 2 GiB to
spare. A pass cut short goes on where it stopped. It runs at start, then
every ten minutes, under a kernel-held lock (`record-locks.ts`), and logs
each pass under `records`. On Linux that lock is an abstract socket, which
is per network namespace: `npm run test:linux-locks` (also in the Linux x64
workflow) runs the lock-touching tests in `node:24` containers, as they are,
with no /proc, and with no `AF_UNIX`, where a lock is refused
(`LockUnavailableError`) and the backfill says so once and doesn't run. Two
containers sharing one store through a mount don't exclude each other; that
is left so, since each container keeps its own `~/.mako`. A stream file goes once the store holds it whole
(`record-stream-prune.ts`) and its launch is over: its last line is `ended`,
which each driver writes when its launch's process or SDK stream ends
(`NativeStream.ended`), or else its writer's process is gone. Without an end marker the reader checks
the first 4 KiB for the writer, reading up to 256 KiB if the header continues.
An incomplete header cannot establish that the writer is gone. Pruning
restamps the session, so no capture follows (a removed stream file is no
write to the catalog's watch, which on Linux heard the prune's own removals),
and `readStreamOriginal` reads
pruned lines from the store. Pruning uses the same slash-separated key as capture
on every platform. The first pass after a Windows upgrade can verify older streams
that earlier builds skipped when looking them up by their native paths.

Each automatic pass admits up to 256 MiB of loose streams for full comparison.
A file larger than that gets a pass of its own. The reader hashes both copies,
and a mismatch spends the same allowance as a match. It yields to captures
and decodes in its own process between files. It finishes a comparison it
already started. This limits the work per pass without limiting CPU use
during one file or changing the ten-minute interval between passes.

The next pass starts with the first deferred file. Only a hash of its path
goes in the existing `backfill.json` progress report. A lost position starts
another sweep. Every comparison still needs fresh evidence before removal.
The pass logs `streamBytesCompared` for loose bytes admitted and
`streamsDeferred` when work remains. `streamFiles` counts the whole listing.

A session the person deletes
(`SessionCatalog.remove`) goes with the agents it started (a child is never
a row, so nothing would list or remove it once its parent is gone; Grok and
Codex keep their subagents' sessions apart, Codex its reviews too, Claude
Code beside the transcript) and with every path the catalog folds onto it (a
Cursor agent imported from a `cursor-agent` chat, a Claude session under two
account roots), and leaves the store too; one its harness deletes stays, and
the person's delete of that one forgets it with its children (below). The pass
ends with a repack (`record-repack.ts`): it drops the chunks no version
names and overwrites them in place with zeros (`record-orphans.ts`): those
only deleted sessions named, those a capture stored and never named because
it failed or its process died, and, at most daily, any other found unnamed
and left so for an hour (an older build's carry no intent). A capture's
first chunk registers an intent in the same transaction
(`record-intents.ts`); every chunk it stores carries it, its last
transaction deletes it with the stamp, a failure or a close marks it ended,
and its owner (one open store) holds a kernel lock from its first intent
until it closes. An intent's chunks go once it ended or its owner is
provably gone: its lock is free and, on Linux, its pid is no longer the
process that started then. A capture still running, in this process or
another, keeps its chunks; one that finds a held chunk such an intent
stored, or a sweep found unnamed, claims it in the transaction that finds
it. A capture that found a chunk held earlier checks the drop generation
before continuing (`RecordStore.slice`).

The repack checks up to 1,024 candidates at a time. It reads versions
and stages each page outside the write lock. Under the lock, it checks
SQLite's `data_version` and judges the page again if another connection
committed a change, including a new claim. Each drop records where to
scrub the deleted bytes and raises the generation in the same commit.
Between pages it releases the writer and yields to
captures. An import can name a held chunk without claiming it, so a new
version makes the repack read the versions again once. Further changes
or a new capture still writing between pages leave the rest for the
next pass. Only a completed pass clears abandoned intents and records
the sweep time. After an interruption the next pass can finish the
remaining drops and scrub the entries already committed. It clears the
scrub list in pages after syncing the packs.

`tsx scripts/records.ts orphans` shows, read only, each unnamed chunk's bytes,
intent and why the next repack drops it or not, each intent's owner, and
the packs' dead space; `records.ts repack` says what it dropped (`--sweep`
sweeps now). Then it trims the newest pack, which compaction never
reaches, to the end of its last indexed entry: a write killed before its
commit leaves bytes past it. Only under the store's write lock and while no
intent runs or can't be judged (another namespace's); the length goes into
`trim.json`, synced, before the truncate, and a repack killed between
finishes it the next time. `test/record-orphans.mjs` kills captures (SIGKILL, in
processes of their own) at each step of their writes and repacks at each
of theirs (the trim included), and `npm run bench:orphans -- --store <a bench:backfill --keep
store>` measures it: on 380,000 chunks (840 MiB of packs) a sweep reads
every version in 1.2 s without the lock. Before paging, dropping 3,300 chunks
a killed capture and deleted sessions left held the store's turn 42 ms.
It lays out quiet sessions that live capture scattered, several to a pack. It
compacts packs under half live. Copies go to temporary files and the index
switches in short turns, so a crash at any step loses nothing. `tsx
scripts/records.ts backfill` compares the rail with the store's stamps and
prints the last pass, and `records.ts repack` runs one by hand. `npm run
bench:backfill` measures it all on this Mac's newest sessions in a scratch
store (`--no-writers` leaves out the version rules below, to see what they cost).
A session read back from the store is read a page at a time, and each page asks
the store only by its keys: whether it holds the session (`holdsSession`, the
first version found, where `units` read a Cursor agent's 450 thousand units a
page) and its newest capture (`lastCaptureAt`, by `captures_by_session`, which a
backfill pass's process makes once: `indexCaptures`), never every capture of
every session. As a host started on 2026-12-02 those two held the sync daemon's
loop for up to 20 s a page and retired it for its memory
(`packages/sessions/test/restored-reads.mjs`).

Every version the store captures says which build of its harness wrote it
(`@mako/sessions/record-writers`; the `writer` and `writer_source` columns,
and a per-session `writers` mark the store reads in one query). It comes
from one of two places and says which, and is never guessed. `record`: the
harness's records state it, where each provider declares (`SessionRecords.writer`):
Claude Code's `version` on every transcript line, Codex's `cli_version` in
`session_meta` and its `threads` row, OpenCode's session row. `observed`:
the records say nothing (Grok, Devin, Cursor), so it's what ran the session
as it was captured: the `runtime` line each driver writes into its launch's
stream once its handshake reports a version (`NativeStream.runtime`), or,
for a write heard as it lands (never the backfill), the version the host
read off the installed binary (`observedInstall` over
`~/.mako/runtime-updates.json`), only while every installation of that
harness agrees and the binary is unchanged since it was read. A provider
opts in with `writer.installed`; Cursor doesn't, because Mako's Cursor
sessions are written by the SDK it bundles, not by `cursor-agent`. Capture
finds versions by searching the bytes it takes (`fieldScan`, about as fast
as the chunk hash beside it), never by parsing them. A session updated
mid-conversation keeps every version. `tsx scripts/records.ts writers
<harness> <native id>` lists them with their source and any range;
`sessions`, `versions` and `capture` show them too.

A session written outside Mako whose records state no version (Devin CLI,
Devin.app, `cursor-agent`, Cursor's editor, Grok run in its own TUI) gets
what its harness leaves beside its store (`WriterEvidence`,
`record-evidence.ts`, declared per store as `SessionProvider.writerEvidence`),
read by the backfill's pass once every session is taken (`fillWriters`),
never guessed: `log`, a log line naming the session and the version of its
process (Devin CLI's per-launch `cli/logs/devin_*.log[.gz]`, whose gzipped
files are indexed once into `records/evidence/devin-logs.json`; Grok's
`logs/unified.jsonl`, a short rolling window); `install`, when every install
of the harness, on PATH and in its own folders (Grok's `bin/grok-<v>` and its
npm package, `cursor-agent`'s `versions/<v>/`, Devin.app's CLI by the host's
reading), is known over the whole time the session was written and all held
one version, or when every launch over the writes names one build (Cursor's
editor's `logs/<launch>/main.log`; Devin.app's `Devin ACP.log`, which names
the CLI it spawned); a `range` whose `bound` says what sets it: `build-day`
(`cursor-agent` names builds by their day), `releases` (the newest release
npm had published by a day after the last write, from
`records/evidence/releases.json`, which `ReleaseTimelines` reads at most
daily for each harness declaring `HarnessVersions.releases`, through the same
bounded fetch as the public version, `registry-fetch.ts`), or `pins` (Mako's
own SDK agents: the newest `@cursor/sdk` the repository pinned by then,
`record-pins.ts`, which `test-restore-versions.ts` holds to `git log --all`;
history, not proof); else `unknown`. Cursor publishes no dated list of its
editor's versions, so editor chats from before the oldest launch log stay
`unknown`; none resumes natively. The same pass reads versions a session's
records state from what the store holds (`rescanWriters`), for captures
taken before a harness's rule, and looks again at evidence from older rules
(`EVIDENCE_RULES`) and at `unknown` once newer release dates land. Records
of another program of the harness (`WriterEvidence.line`) are compared in
that program's numbering with what reads them here (`RestoreRuntime.lines`):
the Cursor SDK imports `cursor-agent`'s stores, so a store is weighed
against the day npm published the SDK Mako ships (`bundled.released`,
`imports`), while `cursor-agent` still holds it too (`restoringResume`,
`restorePlan`), with the reader named ("Mako's @cursor/sdk 1.0.31, published
2026.09.03, may not read it") and no Update. That "newer" is a build made
after the SDK's publication day is evidence, not assumption:
`scripts/cursor-store-fields.ts` compares the fields of the store's messages
in each build's and each SDK release's generated code, and no build made by
an SDK's day writes a field that SDK lacks (but ones later builds dropped);
`test/fixtures/cursor-store-fields.json` keeps the comparison for
`record-evidence.mjs`. The gate's policy (`restoreGate`): a known writer, the
install must be at least as new; a range, at least its upper bound; nothing
known, only the only install there is, put there before the session's first
write and unchanged since (`InstalledReading.since`, `sole`); anything else
is `unproven` and gated, and the offer says so ("Mako can't tell which Devin
version wrote this session…"), with Update only where it could settle it.
On this Mac (2026-10-17, 1,183 sessions in the rail): Claude Code 59, Codex
178 and OpenCode 80 `record`; Devin 80 `log`, 4 `install` (Devin.app); Grok
27 `install`, 26 `releases`; Cursor 207 `build-day`, 64 `pins`, 458
`unknown` (457 editor chats, 1 SDK agent from before the first pin). `npx
tsx scripts/writer-evidence.ts` counts them read-only (`--list` names each,
`--store <dir>` fills a scratch store); `packages/sessions/test/record-evidence.mjs`
covers every path on recorded shapes. Devin's log index costs 4.1 s cold
and 0.3 s warm; a pass over 72 sessions took 8.1 s cold, one with nothing
left 3 ms, and a release timeline 153 ms to read (Grok's, 610 releases).

The store's own format is two numbers in `meta`, as SQLite keeps its own:
`schema`, the format a build must know to write it, and `reads`, the oldest
format whose builds can still read it. A change older builds can live with
(a column or table they never read, such as the writers) bumps neither and
is named in `additions`. A build older than `schema` but not `reads` opens
the store read-only (`RecordStore.access`): it lists and restores, captures
nothing; older still, it leaves the store and serves without it. The
archive reads a newer format's rows it knows and shows an entry it doesn't
as an unread one, raw, never refusing.

Every store more than one build opens follows that rule, through
`@mako/sessions/store-format`, because the installed app, the `dev`
profile and every sandbox and review profile share `~/.mako`: when a
development build migrated the Thread store, the installed app refused it
and lost its Threads, Sessions and remembered settings. `schema` is
`writableBy`, `reads` is `readableBy`, and the build that raises either
stamps its version beside it (`schema_by`, `reads_by`, `storeWriter`;
a checkout's reads `0.0.1+development`), which is how an older build names
it. At or above `writableBy` a build reads and writes; between the two it
reads everything it knows and writes nothing (`storeAccess`), saying so in
one line: "A newer Mako (0.163.0) updated your Threads; this one can show
them but not change them. Update Mako to edit." (`NewerStoreReadOnlyError`,
still a `ReadOnlyStoreError`); below `readableBy` it refuses with
`NewerStoreError`, naming the Mako that reads the store. Each writing
connection declares its format to SQLite (`declareStoreFormat`), and a
build that raises `writableBy` leaves `guardStoreWrites` triggers in the
same transaction, so an older build that opened the store before the raise,
or one from before this rule, is stopped inside SQLite. Inserts name their
columns and nothing writes with `INSERT OR REPLACE`, so a column a newer
build added keeps its values through an older build's writes. Every
SQLite store rereads its format after any other build's commit (`PRAGMA
data_version`; the host's Thread store looks once in each turn of the event
loop for its reads and inside every write, `versionPerTurn`, since read at
every read the pragma was a third of the thread with 30 Fins at work), so one
raised under a running host turns read-only there:
the Thread store and the session ledger; the record store's `access`, so
capture and the backfill stop, said once (`RecordCapture.declined`); the
unread index (still counted by diagnostics) and the kept outputs
(`outputs.sqlite`, its own `meta` now), which note and keep nothing more.
`followOtherHosts` reads every store's standing and sends `store-formats`
to the windows when one changes. The catalog worker, the in-process
catalog and the sync daemon (`MAKO_STORE_WRITER`) stamp formats with the
host's `storeWriter`. A view in a newer format is neither removed nor
written over, and this build keeps its own in memory; JSON files keep
`version` (and `reads` once a newer build sets it, `jsonStoreAccess`):
`runtime-updates.json`, `provider-profiles.json` and `mcp-listings.json`
aren't written by an older build, and every rewrite of
`runtime-updates.json`, `mcp-listings.json`, `worktree-origins.json`,
`utility-work.json` and `provider-profiles.json` writes back the fields and
entries it doesn't name (`unknownFields`, or a loose schema); an account lease whose accounts
an older build can't read holds them. `mako:store-formats` reports every
store's standing; the rail shows the Thread store's line above its footer
and Settings › Maintenance one per store, each with Update, which installs
a ready update, checks on a release build and otherwise opens Updates
(`store-format-line.tsx`). `packages/sessions/test/store-formats.mjs`,
`scripts/test-store-formats.ts` and `test-store-formats-hosts.ts` (a
newer build in a process of its own migrating both stores under a running
host) cover it, `test-store-format-words.ts` the lines and Update's steps, and `npm run
bench:store-formats` measures the check: about 13 µs on an open
connection, against 300 µs to open the Thread store.

The archive (`~/.mako/archive/archive.sqlite`, `archive.ts`) holds Mako's
translations of sessions as earlier builds read them, with no decoder stamp,
and takes no new ones. A pass that took every session ends by migrating it
(`archive-migration.ts`), one row at a time, newest first: a row goes once
its session's harness still has it (by path or by its own id), a capture of
it finished in the record store and this build decodes it; or once its
harness deleted it and this build decodes it back from the record store,
whose kept row (`RecordStore.keepListing`) lists it in the rail from then
on. A failure keeps the row; each drop and its reason commit together in
`archive_migration`, and the row is marked deleted for older builds, which
never capture it again. What nothing else holds stays, served with
`ThreadRef.copyOnly` (the rail tip, the history's first line and the
composer say "Mako's copy"; a reply continues from the transcript). Copies
stay in the archive, not the view store, because views are a cache that
evicts. Child agents' copies stay: a child is read through its parent. The
pass then gives the space back with a `VACUUM` in a thread of its own, once
32 MiB or more is free and the disk has room (incremental vacuuming held the
worker 566 ms a step and made each drop 20 times slower). Every capture keeps the
rail's row of its session (`CaptureInput.listing`, as the catalog lists it when
the capture commits), so a session its harness deletes stays listed, read back
from the store. A path its harness stops listing is matched to that row by the
session, not by the path a capture last read: unless a harness lists the
session elsewhere (a move), the catalog first makes the kept row the one it
last listed (`SessionCatalog.unlist`), so a session moved before a capture
followed it (Codex archiving a rollout, Claude Code entering a worktree) and
then deleted stays where it was, reads back from wherever its records hold it,
and restores there. A capture that finds the session's own file gone takes
nothing: its harness deleted or moved it. `test/native-archive.mjs` and
`test/record-capture.mjs` set those orders up. Every resume verdict goes
through `restoringResume` (`conversations/kept-resume.ts`), so a reply to
such a session, a reconnect or a wake first writes it back into the
harness's own store (`SessionCatalog.restoreKept`; only when nothing holds
it; idempotent; a copy that went on without Mako gets the fork rule), and
the harness resumes the same session. `scripts/test-kept-resume.ts` covers
it, and `scripts/prove-kept-resume.ts` runs it against the real CLIs in a
scratch home. Records go only into the version of their harness that wrote
them or a newer one: every restore takes the version installed where it
goes (`RestoreInput.installed`) and writes nothing when that's older than
the newest writer (`restoreGate`, the one rule; an install whose version
can't be read blocks nothing, and a writer nothing names is gated unless the
install is provably newer, below). `restoringResume` passes it the version the
host reads (`RuntimeUpdates.restoreRuntime`: the session runtime's reading,
or for Claude Code and Cursor, whose sessions run the SDK build Mako ships,
that build), and an `outdated` restore becomes a `closed` verdict carrying
the update offer (Mako's npm, bun, pnpm, Homebrew or self update; the
owning app, Mako itself for a bundled SDK; or the command for a manual
install), so a reply goes on from the transcript and its "Continued from"
line says why (`ContextManifest.outdated`). Before any reply the composer
asks the same rule (`mako:thread-restore-plan`, `restorePlan` in
`kept-resume.ts`) and shows the offer above itself
(`restore-version-notice.tsx`); Update runs the runtime's update and the
plan turns native once the reading lands. `scripts/test-restore-versions.ts`
covers the readings, the gate and the words, `test-kept-session-words.ts` the
offer above the composer (`restoreNoticeView`), and `scripts/prove-restore-versions.ts` installs an older and a
newer Codex, OpenCode, Grok and Claude Code into scratch npm prefixes:
the newer writes a session, the older refuses it and offers the update,
and after the update the session resumes natively. A proof installs only
through `scratchInstall` (`scripts/scratch-harness-home.ts`), which refuses,
before spawning, an environment whose `HOME`, or any folder a harness or npm
writes under, is the person's own: run with their home, Grok's npm
postinstall once put a build in their `~/.grok/bin`, repointed their `grok`
and rewrote their `config.toml`. `scripts/test-scratch-home.ts` covers the
refusals and holds every `prove-*.ts` to it. Devin (one CLI, inside
Devin.app) and Cursor (the bundled SDK) are proven on recorded stores
(`packages/sessions/test/restore-gate-fixtures.mjs`). Cloud machines never
install a laptop's versions: every machine starts from one image, whose
harnesses are exactly the `tested` of the Mako revision it was built from,
and the cloud says which (`GET /v1/cloud/harnesses`,
`CloudAccount.cloudHarnesses`). No move weighs a Session's version
against it, either way or to another device: a Session the destination's
build can't read goes on there from Mako's transcript, and the chips offer
no update and no second choice before a move or a way back
(`docs/pinned-harness-builds.md`). The Mac only logs, beside a move to the
cloud and never waited on, each harness whose build here isn't the image's
(`HarnessSkewLog`). `scripts/test-harness-skew.ts` covers the log,
`scripts/test-cloud-moves.ts` and `scripts/test-device-moves.ts` a Thread
on older and newer builds moving with nothing in its way, and
`test:moves-ui` the window. `tsx scripts/records.ts
archive` shows migrated, kept and pending (`--migrate` runs a pass), and
`npm run bench:archive-migration` measures it on a clone of this Mac's
archive.

A session's child agents are part of its records. Each harness's `records()`
takes their files and rows with the session (Claude Code's `subagents/`;
Codex's spawned threads, and its reviews, threads of their own that only their
meta's `parent_thread_id` names; Grok's subagent sessions, whether
`subagents/` or only the updates name them; a Cursor Task's store and an SDK
agent's plain transcripts; OpenCode's sessions under it by `parent_id`;
Devin's chains and journal) and names the path each child is read at
(`SessionRecords.children`). The store keeps those paths with the session
(`child_paths`, `RecordStore.parentAt`). Once its harness deletes the
session, its children are read as it is: `SessionCatalog.children` lists
them with the same reader over the records read back (`keptChildren`), at
the paths they had, and a child's path opens from its parent's records
(`restored`). So a child's transcript, a bundle (`ChildSidecars` stamps a
child it can't stat by what its records hold) and Show original draw as they
did live, and a link to a child resolves. A home a session is read back
into (`RecordReads`) takes its children's transcripts last: each is there
by its first line, which is what a listing reads (a rollout's meta), and is
written whole the first time it's read (`RestoreInput.files`,
`writeChild`), so the parent and its list never wait on dozens of
subagents. Captures from before captures named children are linked once
per session by the backfill's pass (`linkChildren`, the `children linked`
mark), and by listing the parent before that. Every restore writes the
children with the parent, since they're its units, under the same fork
rule (where a child's units are shared), then tells the reader its store
changed (`SessionProvider.storeWritten`: Codex's rollout listing, Cursor's
child index and Claude Code's account roots are read again), so a child is
there the moment the restore returns. The person's delete of a kept
session (`removeKept`) forgets its records, its children's paths and every
home it was read back into, and removes any child its harness still keeps.
`packages/sessions/test/kept-children.mjs` runs all of it on every harness's
recorded store; `scripts/prove-kept-children.ts` runs it against the real
CLIs in a scratch home, with a Claude Code Agent, a Codex spawn and a `codex
exec review`, a Cursor Task, an OpenCode task, a Devin subagent and a Grok
subagent; and `npm run bench:kept-children` measures it on this Mac's newest
parents. On 2026-10-18, children added 0.80 s to capturing a Claude Code
session with 49 subagents (0.13 s without them) and a few ms elsewhere.
That kept parent opened in 0.76 s (1.18 s when its home took every
transcript; 0.44 s to read it back with no children at all), and a kept
child in 60 to 80 ms cold, as live, and under 16 ms warm. Linking took 4 ms
a session over the rail's newest 200, and 13 ms a kept parent.

Mako's attachment files go once no reader on the machine names them
(`attachment-sweep.ts`). There are three kinds: the archive's `assets/`
(saved beside its copies until 2026-10-18, and still by older builds),
each profile's `LiveAssets` (`<data root>/conversations/assets`), and the
staged `~/.mako/attachments` (`<time>-<random>-<name>`, or an earlier
translation's `<sha256>-<name>`, which harness records name and so is
kept). The sweep runs right after the archive's migration, in the same
worker and under the same lock. A pass marks every store a reader can name
one in, for every build and profile sharing `~/.mako`: the archive's rows
(read a row at a time by the capture token its triggers move, so an older
build's new copy costs one row), its legacy folders, the stores beside it,
the view store, and each profile's journals, native requests, own stores
and renderer localStorage. It also marks the localStorage of every browser
a development desk may have opened in. That is every Chromium-family
profile (`base/chromium-profiles.ts`), whose loopback origins it reads,
since Vite's port moves and the registrations go when a launcher exits;
Firefox's per-origin stores; and Safari's, when its container can be read.
`attachmentReaders` (`threads/attachment-readers.ts`) finds them all: every
`<appData>/mako*`, and each host the session ledger lists outside
`appData`. `leveldb-text.ts` reads a LevelDB folder in place, file by
file, and lists it again until the listing holds still through a
compaction. A name is a path's tail (`archive/assets/`,
`conversations/assets/`, `.mako/attachments/`, in any spelling) followed
by the head of a name (a hash, a UUID, a staging time), and it marks every
file with that head.

What can't be read names everything: a source, or a root that can't be
listed, stops the pass, and the trash comes back. A browser a desk is known
to have run in whose storage can't be read holds every file that existed at
its last run. Which browsers a desk opened in is recorded by the web
launchers' proxy in `~/.mako/desk-clients.json` (`base/desk-clients.ts`),
by user-agent family. Before that record began nobody can say, so every
staged file from before then is held; drafts have no retention. A file no
mark or hold names, whose newest time is more than an hour old, moves into
`<folder>-trash`. The stores are then marked again, and anything named since
comes back. A pass a day later deletes it if it's still named by nothing.
`LiveAssets` restarts a reused file's times, so a prompt that reuses an old
file by its hash keeps it through the grace. A build that does says so on
its launch in the session ledger (`liveAssetsTouch`). While a profile's
host holds its data root's lock (`hostLockHolder`, read without taking it)
and its launch doesn't say so, or the ledger has no launch for it, that
profile's `LiveAssets` is held for the pass, and the readout and the log
say which host. A source is read again only
when its stamp moves, and a pass with nothing changed costs a stat of each.
Cold reads run in a child process (`attachment-names-main.ts`, under the
decode's executable) with `MallocLargeCache=0` and `--expose-gc`. SQLite
holds a large value whole while it searches it, and the allocator keeps
what it freed, so the memory goes with the child, which is replaced once it
holds over 128 MiB. Values come over in 4 MiB pieces. A file the record
store holds the bytes of is kept while anything names its path, since no
reader of these paths reads the store; once nothing names it, it goes, and
a restore writes the session's own copy back. Harness records aren't read:
every prompt Mako sent with a file is in a journal or the native requests,
which aren't deleted, and a transcript carries its own copies.
`~/.mako/attachment-sweep.json` keeps the marks and the trash's times. A
newer build that marks a reader this one doesn't know raises its
`version`, and this build then sweeps nothing.

`tsx scripts/records.ts attachments` is a dry run showing each folder,
what's named or held and by whom, what a sweep takes, what the store also
holds, and the trash; `--sweep` runs a pass and `--restore-trash` undoes
one. `npm run test:attachment-sweep` covers it
(`packages/sessions/test/attachment-sweep.mjs`, in the sessions `npm test`,
and `scripts/test-attachment-readers.ts`). `npm run
bench:attachment-sweep` runs the dry run on this Mac's stores (`--here`
reads in-process, to compare) and the sweep on a clone. On 2026-10-18
there were 1,422 MiB in 13,272 files. The archive's 984 MiB had 583 named
and 401 reclaimable, and 867 MiB goes once the whole migration has run.
`LiveAssets` held 393 MiB in four profiles, all but 0.3 MiB named by their
journals. The staged files came to 45 MiB, with 33 MiB named, 5 MiB held
for drafts from before the record, 6 MiB kept by hash and none
reclaimable. A cold pass took 11.9 s and added 68 MiB to the worker's RSS,
with a 177 MiB child; read in-process it took 10.6 s and added 679 MiB. A
warm pass took 0.7 s, and one with nothing changed 62 ms.

What the saved readers couldn't read is counted where views are written:
each view, in memory or on disk, notes its `unread` entries (kind, reason,
id, the record they name, never their content) in
`~/.mako/views/unread.sqlite` (`@mako/sessions/unread-index`), replaced
with every decode. `unreadCounts` adds them up by harness, the version that
wrote each record's bytes (`RecordWriterLookup`: a session one version wrote
takes it whole; one several wrote, the version that captured the record's
first offset) and reason. Settings › Maintenance shows them beside this
host's live unknown kinds (`mako:unread-records`, `unread-records.tsx`),
each row opening the newest one's bytes as Show original does (a live one
from its stream line, `mako:stream-original`); `npm run harness:doctor`
prints the same under `unread` and `live`; the day's totals go with the
heartbeat as `records.unread`, and live kinds as `native.unknown` with
their version. `scripts/bench-unread.ts` measures it. Once a pass of the
backfill has taken every session, it decodes again every view and every
unread record an earlier decoder build made (`rebuildStaleViews`, newest use
first, yielding to the person), so a decoder that learns a kind brings its
count to zero in every past session without each being opened. A decoder
build is per harness (`translatorBuild(harness)` in
`packages/sessions/src/translator.ts`): the harness's readers and every
module they import, without the other harnesses' vocabularies and
`mako-tools.ts`, whose words no entry holds. An update that changed the
record store, sync or another harness's decoder keeps every view; one hash
over the package had each update decode every Thread again
(`test/translator-scope.mjs`). Those rebuilds are background decodes: a
large record's decode aside that someone waits on (a Thread opening) runs
before them and stops the one running (`DecodeAside`,
`test/decode-aside-order.mjs`). When a
harness ships a release: run it (capture and the counts go on), re-record
the fixtures (`bump-harness-versions.ts`), fix the decoder, and run `npm
run decode-diff -- --base HEAD`: it builds `HEAD`'s `@mako/sessions` in a
temporary worktree, decodes the newest 100 sessions with both builds, and
lists every entry that draws differently (by id, with the fields that
changed), entries added or gone, and the unread kinds now read
(`--show <path>` prints both builds' JSON; `--save`/`--against` keep a run).

What Mako itself did in a conversation is its log, a `log` table in the
conversation's journal (`packages/host/src/conversations/mako-log.ts`):
requests and their states, permissions, control's lists and fields, the goal.
`LiveJournal.commit` appends the events in the transaction that writes the
rows, which are the log's cache; opening a journal folds the log, takes in
whatever the rows hold that it lacks (`origin: journal`) and warns when the
log had begun. A new fact of Mako's goes in the snapshot's requests, control
or goal and is logged with no extra code; give a new control list its key in
`LISTS`. `MAKO_LOG_CHECK=1` makes every commit fold the log afresh and fail on
any difference; run the live and conversation-control suites with it after
changing either. `npm run mako-log -- <conversation id>` prints the timeline
without writing the journal, and `npm run bench:mako-log -- <conversations
folder>` measures it on clones of real journals. A call Mako closes when a
turn stops keeps what it had produced (`closeCutOffCalls`), and the request
names it in `interruption.closed`.

A journal names the session its history came from (`baseSource`) instead of
copying it, once the record store holds that session and the session covers
every live turn (`packages/host/src/conversations/base-source.ts`). The
history is read back when the conversation loads, and everything that needs
it waits for the read (`baseUnread`), but a window opening it: that is
answered with the newest page (`LiveSources.windowSnapshot`, as a cold view
is) while the rest is read, and reads again when the next revision says the
history changed (`scripts/test-window-first-page.ts`). A conversation a
window shows stays in memory (`LiveHistoryReader.shown`, pinned). The host's
sweep (`LiveSources.settleBases`) moves existing journals' copies onto their
sessions' records, named as host work (`SETTLE_WORK`), and reads none in
while a window reads a conversation. It waits for a turn at work to end at
most `SETTLE_WAIT_MS` before each journal, then ends and leaves the rest to
the next sweep (`deferred`); a conversation waiting only on the person (an
approval) doesn't hold it (`hasActiveWork`). A journal it found keeping its copy
is skipped until it changes, an empty write-ahead log (which a read-only
reader leaves) being no change (`journalStamp`). `npm run conversations:doctor` shows each journal's
history source, why a copy is kept and what would compact, from local files
only. `npm run benchmark:base-source` measures the sweep and the opens on
clones of real journals. A conversation that went on in several sessions
names a span of its first (`BaseSource.span`: its record entries' count, a
hash of their ids, when the store held them), proven at the hold to merge to
the same turns (`sameTurns`), and read back from the session while it still
begins so, else from the record store as it was then
(`RecordStore.restoreAsOf`, `ThreadPageOptions.asOf`, which the sync daemon's
page request carries too). Read back through an
earlier build's view (`staleHistory`), that span is read again by this
build in the background once the session's current view names another
decoder of its harness (`LiveSources.refreshSpan`); a span its harness's
current decoder read is not (`scripts/test-multi-harness-views.ts`). A native fork's
inherited turns merge with its parent's history as the parent shows it
(`forkHistory`, `mergedBase`'s `inherited`): the copy it began from, then the
reading it holds, or the parent's journal when read back from its session;
`baseSupplied` counts what that added before `baseLiveStart`. Coverage is
taken when a turn ends, failed or closed included (`settled`), and the merge
keeps what a cut-off turn streamed where its harness declares its record
never keeps it (`cutOffTurn`; a turn holding a call that never returned, or
one Mako's log has stopped, failed or uncertain, `cutOffRequests`).
A copy the journal keeps is a row per entry (`base_entries`), written by
identity: a history read again keeps the objects of the entries that say the
same (`sharedEntries`), so a turn writes, weighs and holds only what it
added. Reading a covered history back from its source still advances the view
and checks the record. It leaves no new rows to reclaim on close. A queued
turn or switch starts writing the rows in slices (`stageBase`, `writeAhead`)
so the turn can name them without writing them all at once. A native refresh
that needs a new copy does the same and checks that the conversation
hasn't changed during the write. Existing rows stay available while the
journal is open. Compaction drops the ones no longer named once it closes.
The base row's header (its page's fields, its size, how many rows it names) is
kept as columns in `base_header`, written by triggers with the row whichever
build writes it, so the sweep and the inspector never parse a copy an earlier
build kept whole in the row: `json_extract` parsed all of one of 140 MB at each
read, 1.3 s cold. A journal from before the table gets it at its first writable
opening, with the header of a page's row; a whole copy's header comes with its
next write, and until then it is measured by its size alone (`octet_length`,
which reads the record without loading the row).
`npm run bench:live-read` fails if reading a huge conversation holds the
event loop. A journal read in a slice at a time (`LiveRecords.loadSliced`, as a
window or a notice reads a conversation not in memory) has its rows read
and parsed on a reader (`JournalReaders`: up to four worker threads, each
opening the file read-only, its rows handed over a part at a time,
`journalRowSteps`) and its snapshot made on the loop from them; a reader
that fails leaves the journal read on the loop as before. On a 60MB
journal it held the loop 42–91 ms in all against 108–477 ms read on it
(`bench:live-read`'s `journalRead*`). A window's read of a conversation not in
memory isn't one: it reads the journal where it lies (`ColdJournal`, a
cold view), under one read transaction pinned on a read-only connection
until the view is let go, so its pages read the rows as they were when it
opened. It parses the metadata and requests, a slice at a time, and the
blocks a page shows, by index; SQLite counts the turns and requests before
a page. The conversation is read in only when something acts on it, which
lets its cold views go (`historyLoaded`), and what they hold counts in the
conversations' memory budget (`historyHeld`). A journal left running or
sending, or one that keeps its own copy of the history, needs a resident
(`LiveRecords.cold`). A passive reader can also read a settled Session whose
single native record covers the entire stream. The owner merges the complete
record with the covered blocks in slices, keeping the result in the existing
view budget. Concurrent readers share the opening. Each repeat checks the
journal and its write-ahead log, asks for the current record and roster,
and checks the placement. A new native checkpoint or decoder takes the
normal refresh path. Without a checkpoint the owner compares a fresh merge.
A foreground open, recovery, fork or hand-off still gets the resident it
needs. This avoids staging rows just to delete them and compact the file on
each passive read (`test-merged-history.ts`).

On copies of ten Fins' journals (22 to
122 MB) the first reads took 2.4 s in all against 7.8 s, a 122 MB one's
0.6 s against 1.8 s, and the host's RSS peaked at 0.9 GB against 1.6 GB
(`test-cold-history.ts`). A history read from its session whose
merge was overtaken is merged again on the next drain, not read again
(`LiveSources.pagesRead`). `agents_report` never reads a journal: a
notice for an Apex not in memory reads it in first (`readIn`), and the
wake's queue reads memory before it would load one. The roster and the
list read the Thread store's per-Fin rows in one query per commit
(`ThreadStore.threadConversations`, `thread`, `openReportAsks`,
`answerOf`, each kept until the store moves), `edges()` keeps its object
through a commit that changed no edge, and `Agents.sync` takes reports and
answers since its last mark rather than rebuilding every Fin
(`keptSince`). `npm run bench:agents-report -- --foreign-writes` runs the
person's day (226 Fins, 3,400 reports, another Mako committing between
reports) on a scratch host.

The host doesn't hold a conversation's history whole, running or not: its
finished entries are paged (`packages/host/src/conversations/paged-entries.ts`).
The journal holds every live block as a row and each entry of a history
it needs to keep (`base_entries`, kept or written ahead). For a restored
history with no rows, only a sweep that reaches long fields opens an
anonymous SQLite database with a small page cache. Those entries read from
it until the journal commits their rows or the last paged entry goes. This
keeps the same memory budget without expanding the journal on a read.
A paged entry keeps its short fields (type, id, request, status, a call's
name, a stream's or record's place) and reads its long ones back from its
row when something reads them. It is still an entry: JSON, spreads, deep
equality and every reader see what they saw, so nothing that reads history
needs to know, but a pass that reads all of it at once (a merge) reads it
back first, a slice at a time (`readBack`). `LiveRecords`' sweep pages each
conversation in memory but its turn under way and its newest `WARM_CHARS`,
then weighs what is left; a block only while the journal's rows hold the
blocks as memory does, a history entry once its row holds it (by identity,
`LiveJournal.pageBase`). A row is never written over or dropped under a
paged entry: the journal gives the entry its content back first (`detach`).
A closed journal's paged entries read through a connection of their own,
and its rows written ahead stay, and the file isn't compacted, until the last
is collected (`LiveJournal.released`); a window's views hold the paged copies
(`LiveHistoryReader.paged`) and go with their conversation. A finished
request is paged the same way, by its row in `requests` (`pageRequest`): its
words (`text`, `displayText`) are read back, its newest 16 stay warm, and the
first 64 characters of its text stay for the passes over every request that
read only how each begins (`textStartsWith`); the Mako log's state holds the
paged copy too (`MakoLogState.replaced`), so the warm one goes. On close the
journal drops that in-memory log state before waiting for the last paged
request to be collected. A reader can still use the request through the
pager's connection. In a long Apex's conversation its requests were over
half of what it weighed. What a pager parses back stays only until the
sweep's next pass (`forgetReads`), and
a pager watches for its last paged entry with one token every entry holds,
not a registration each: with tens of thousands of entries a conversation,
the per-entry cells and a parse cache kept by every conversation in memory
weighed more than many of the entries. `scripts/measure-conversation-memory.ts`
reads copies of journals in as the host does and says what each holds: four
large ones went from 168 MB to 139 MB of heap. A batch carries a changed
base only while it's short (`carriesBase`); a long one is the notice
that the history changed. A journal has one writer, the host holding it: an
entry paged from a row reads what that row holds now. On 2026-10-30 a running
conversation of 30,845 blocks and a 157MB history held 422MB here; `npm run
bench:running-memory` holds one of 150MB to under 72MB while it streams, a
window reads it back whole, its turn ends and a new host reopens it, and
fails on a host that keeps it whole, or on any of those (or the sweep's
measure of a copy) holding the event loop past 50ms. A pass over a whole
history (a merge, a journal's read, that measure) is written once as `Steps`
(`@mako/sessions/slices`) and run `inSlices` wherever the host, or the sync
daemon, can wait. One that outlives its host's stop takes a `stopping` check
and ends at its next step (`StepsStopped`, thrown into the steps so a read
transaction rolls back): a resume read cut by a stop resumes nothing and is
the next host's, and a count or pass the journal's close cuts ends quietly
(`test:resume-holds`, `test:attribution-holds`); a turn starts once the history's rows are written ahead
(`LiveJournal.writtenAhead`), so its first commit writes none of them. `MAKO_PAGING_CHECK=1` pages every field
of every entry as soon as a commit writes it, the turn running included; run
the live, transcript and conversation-control suites with it after changing
paging or anything that reads history (test-live-conversations' crash fixture
runs two hosts on one journal at once, which breaks that one-writer rule).
`scripts/test-paged-entries.ts` (in `test:performance`) covers paging.

A Thread goes on on another harness through one operation, `continueOn`
(`conversations/continue-on.ts`), whoever asks, with `actor` saying who: the
person's switch (`mako:live-transfer`) and a reply to a dormant binding, a
Fin's relaunch, `agents_move` and Mako's automatic moves.
`test:fin-move` fails on a caller that goes around it. A move (`ThreadMove`)
is a quiet switch: no message of its own and no row, so every waiting message
stays a row, goes on the target at commit in its order and carries the
transcript with the first (a pending merge), and a target of the same harness
that keeps the session only pins its binding (`ProviderBinding.account`,
`LiveConversations.pinnedAccount`, a Fin's and an Apex's alike). It asks nothing
of the harness it leaves, so it works on a Fin stopped, ended, failed or out of
usage, keeping its Thread, name, edge, worktree, branch and reports. Its rules
beside a Stop and a hold are in `docs/delivery-queue.md`, rules 10 to 12.
A same-harness target that names a model, reasoning or fast retunes the
session: its binding and settings take it, and the next message naming none
carries it into the running process (`Resident.retuned`); `agents_move` to
the harness a Fin is on does this when it names one, held to that catalog as
a start is, and says "already" only when it names nothing. Onto another
harness, the selection goes only as far as the target lists it
(`HarnessProfiles.carried`, `carriedTuning`): another harness's encoding
(Cursor's `claude-opus-5-5[context=1m,fast=false]`) goes as the model it
names, a model the target doesn't list goes as nothing, so the target runs
its own default. A message to a Fin whose session's records were never
located (`ResumeVerdict` `unavailable` with `lost`) goes on in a new session
of that harness with the whole conversation, as a record kept closed does,
and `agents_send` answers only once the session opened: a reopening that
fails is refused with why, one waiting to go again says so, never "takes it
now" (`Agents.reopening`). A hibernated session whose record is closed or
lost goes on the same way when a message wakes it: its own reconnect transfer
(`reconnectQueued`, `ContextTransfer.reconnects`), which weighs the record again
as a resend's does, with the queue as it stands and every row's ID kept, never
"Send the message again" (`test-unresumable-wake.ts`). A session Mako started that never ran a turn
(`neverRan`: not resumed or seeded, never located or checkpointed, no request
run on it) has no record to find, since Claude writes a session's file with
its first turn: it starts in its own binding with the whole conversation, not
as a lost one. A conversation started again after its first start failed
(`relaunch`) starts under its active binding's ID, which its messages are
sent to: under the conversation's, a Fin a move had put on Claude failed
every message "The agent execution owner is unavailable" (2026-11-11).
A reopening whose ownership check couldn't answer goes on; only a holder the
check sees holds it ([delivery-queue.md](delivery-queue.md), "Who has a
session open"). A harness that refuses a second writer itself declares it on
its driver's native resume (`refusesSecondWriter`, with the refusal it relies
on and the run that verified it), and its refusal is raised as
`SessionBusyError` in its own folder. That declaration is also what lets a
wake after Mako's own clean close skip the probe.
`npm run test:fin-reopen` reproduces each on a scratch host, with a Fin moved
from Codex to Claude and a restart before its first turn there.
`agents_start` and `agents_send` attach another Thread as a person's `@` chip
does (`context: [{ thread }]`, a ref, a Thread ID or a Fin's name; `agents_list`
`scope: threads` finds a ref). What can be attached can be read and exported, so
one check bounds it and that search (`Agents.reachOf`): the Apex the person talks
to reaches what their picker offers, every attach a chip in its Thread, and a Fin
below reaches its own tree and what it holds by reference, so a Thread comes down
only as an Apex hands it on. What a Thread holds is a stored fact: a person's chips,
and each message's `LiveRequest.grants`, never items an agent's text spells out
(`heldReferences`). This scopes what agents are offered and can ask Mako for; it
isn't a sandbox. A Fin's shell runs as the person, so `mako send` from it reaches the
host as them, and whatever it reads on disk it reads as them.
`@mako/sessions/thread-references` resolves and
writes both, and `thread_read` and `thread_search` read the caller's referenced threads and
its own tree (`thread-tree.ts`): its Fins, its Apex and the Fins beside it, each
by Thread ID or a Fin's name. `thread_search` with `thread: "tree"` searches all of them, and `thread_read`'s `export`
writes a Thread out through the bundle a switch and a chip hand over.
`thread: "project"` searches every Thread of the caller's project on this
device, newest worked first: a Thread with a conversation here, not archived
nor run elsewhere, whose folder's project (`projectFolder` over the store's
worktrees) is the caller's or inside it, read from the listing alone. Each hit
names its Thread's title and ID, which `thread_read` then opens; another project's
Thread stays unreadable. One `SEARCH_CHARS` covers them all, and the Threads
past it aren't opened, only counted (`test-thread-history.ts`).
`agents_read`'s transcript is a quick tail, and says where the whole is. Its
`view: "outcome"` is the Fin's latest result (done, failed, blocked or
needs-input) and how it stands, without the progress after it, and its `search`
finds words in the Fin's whole history through `thread_search` of its
Thread, a page at a time (`AgentsDeps.history`, `test-agents-read-views.ts`).
A search, `thread_search`'s own too, reads no journal in: a conversation no
host holds in memory is read where it lies (`ThreadHistoryDeps.cold`, a
`ColdJournal` closed once read, one still being let go of included), a
session's record paged newest first as its viewer pages it (`recordWindow`),
never read whole, its turns counted once a page at a time into a tiny index kept
per record (`RECORD_INDEXES`, one number a page and what `opensTurn` reads of
its last prompt, with the view it was counted from: counted on only where an
append extends that view, again after a rewrite, `extendsView`),
so a later search parses its window and two pages more; the cache of records read
whole keeps none past `OPENED_RECORD_CHARS`, and none no call read for three minutes
(`OPENED_IDLE_MS`, `test-history-opened-idle.ts`): kept for the host's life, four read once
held up to 256M characters, about 400 MB of heap. At most `SEARCH_CHARS`
(4M characters) a call, newest turns first and whole, numbered as `read`
numbers them (`ColdJournal.turnOpeners`); what it left is named as a `turns`
range that reaches it. It gives way to the host every 64 turns and between
Sessions. On 420 turns (4.6M characters) the newest took 45 ms, the loop held
15 ms at most, nothing read in (`test-history-search-cold.ts`).

A conversation chip or a Fin's `context` may travel to another computer.
Each names the reference to pass as `thread` to `thread_read`. Its
index shows the Sessions available there and `export` requests a bundle
there. The preparing host's absolute bundle path stays out of the item.
The composer resolves a draft against the catalog again when it sends.
An old prefetch cannot attach a record that disappeared or resolve a
prefix that has become ambiguous.

At read time `thread_read` checks the exact reference against the catalog
past the rail's limit and the conversations' current and earlier bindings.
A provider's distinct store identity takes precedence over a bare native ID.
Conflicting Sessions, a missing tab and a record replaced at the same path
do not select another history. A resume path alone grants no history.

A live tool input or output may end in a marker naming an attachment.
`thread_read` pages just the retained preview, labels it partial and
points to the surrounding turn. A marker and a filename cannot prove
ownership of the original bytes. A shortened native page can still be
expanded by the catalog when the record, entry and output head agree.

A transcript note gives the Session's position among the Thread's tabs
when known. The preparing host checks its own store even when it reuses
the same transcript file. It reports its record of the owner, whether it
has a worktree registered for the Thread, and up to three completed
handoffs that included that Session, in generation order. A host may have
seen only part of the moves. Those facts neither place an individual turn
nor establish that a checkout, a retained artifact or scratch still exists.
The latest working directory is omitted from the handoff transcript header.

For newer requests, `thread_read` with `turns` can also show the dispatch host.
At the driver’s send gate the journal records the executing host’s kind
and system alongside the delivery attempt’s Session and owner generation.
Submission proves only that the host reached that gate. Acceptance is a
separate receipt. Neither identifies the producer of a file. A fresh attempt
gets its own evidence. Steers share the opening turn’s heading.

A read joins a unique prompt to its retained block and request in that
Session, including blocks merged into a native checkpoint. Inherited turns,
older journals and arrivals carrying native records alone have unknown
dispatch. Explicitly reading one accepted device turn can match this
signed-in device using a Session-scoped digest. For a different device
the host checks only matching file grants through the project history
permission reader, under the caller’s Thread or Apex. It drops the hint
if pairing, account, trust or caller ownership changes during the check.
The hint identifies a possible place to investigate. It grants no file
access. The lookup never lists, contacts or wakes devices. Default reads,
ranges, searches and turns without a verifiable reference skip the check.

The optional journal field `nativeDelivery.origin` needs no protocol version
change. Older readers can discard it and new readers tolerate its absence.
The move protocol still carries no dispatch history with native records.

Mako never writes a session a harness didn't. A conversation goes on in
another harness as a new real session of that harness, whose first turn
carries a short note (`transcriptNote`) pointing at the conversation's
transcript, then the person's message; the operation decides, and there is
no setting. A switch back resumes the harness's own session with the turns
since; a fork into the same harness is that harness's own fork, and a
harness without one declares `fork: { kind: "transcript" }`.

A session can go on in a folder of another system. Each harness that
resumes elsewhere names the run that showed it going on, outside Windows,
with a session recorded in a Windows folder (`resume.elsewhere.fromWindows`,
`scripts/prove-windows-records.ts`), and a machine getting ready for a move
names those harnesses (`mako:move-ready`'s `foreignFolder`). One that comes back
opens here with every turn (`scripts/prove-cloud-return.ts` runs each harness
there and back); Grok finds a session only under its folder, so its records are
filed under this device's as they land (`resume.refile`). What the first
turns said and did keeps the Windows paths, and each harness tells the model
the folder it is in now. Grok says its folder once, so Mako rewrites what it
replays (`harnesses/moved-folder.ts`): every whole path under the first
folder, in each spelling Windows, Git Bash and links use, becomes the same
path in the new folder's style, and what a line says after a path stays as it
was. A name with a space in it is part of the path only where quotes, or a
call's argument that is one path, say where the path ends; backticks don't,
since they mostly hold a command. JSON a command printed is read as JSON, so
its `\n` ends a line and it's still JSON on the way back. A Thread's file history moves the same way
(`movedPath`).

Antigravity goes on in another folder too, on every system: a Thread that
moves into its worktree, to another device or to the cloud keeps its session.
agy keeps the folder a conversation was made in and, opened in another,
lists both to its model as the workspaces to write files in; builds up to
1.5.32 also ran its commands in the first. So before `session/load` Mako
puts the new folder in place of the first in agy's own metadata
(`trajectory_metadata_blob`), in the conversation's and in those of its
subagents and its workflows' agents, which work on in the first folder
otherwise (`moveAgyConversation`, `scripts/test-antigravity-move-folder.ts`,
and against the real agy `scripts/test-antigravity-relocate-live.ts`). One
started in a folder of its own keeps it. Folders are compared by path, never
by URI: agy writes `(`, `!` and `~` in one as Node doesn't.

All of them move or none does. Each is read before any is written, what is
being written is kept beside the conversation until all of it is
(`<id>.db.mako-move`), and a failure, or the next opening after a crash, puts
it back. One host does so at a time, under a lock in Mako's folder beside
agy's (`mako-antigravity-runs/.moves`), since a second would take the first
one's move for one cut short. A conversation that can't be moved isn't
loaded, so the Thread's move forks instead of going on with the folder it
left still listed. A damaged one, a subagent's or what a cut move left
included, is reported as a session agy no longer has (`session-lost`): a
Thread that has to open elsewhere, as its worktree is gone, goes on in a new
session with the whole conversation. A locked one isn't, and goes again.

A folder added to the session is listed while it exists on this machine. agy
tells its model of a listed folder that isn't there, so Mako sets one aside in
a field of its own, which agy skips, and lists it again where it exists: a
Thread that goes to the cloud and back has its added folders again.

A fork into another folder, as a move into a Thread's worktree makes when
the conversation can't go there as itself, is also the harness's own fork
where the harness goes on with a session in another folder
(`resume.elsewhere`): the fork opens in the new folder from the source's
session (`live-forks.ts`), and a fork that hasn't launched yet keeps that
source when it moves (`LiveRelocations.relocate`). Each harness opens its
fork in the folder it starts in: Claude's `forkSession`, Codex's
`thread/fork` with its `cwd`, Cursor's forked agent filed under it,
OpenCode's fork moved there with `session.move`, Devin's `forkFromStep`
loaded there, Grok's fork copied there (`newCwd`). Any other harness starts
the fork there from the transcript. A native fork the harness fails to open
goes again at once from the transcript, in the same folder, rather than
failing the fork's first message (`LiveTransfers`,
`scripts/test-fork-into-folder.ts`).

For a switch, transcript fork or merge back, `prepareLiveContext` writes a
chronological excerpt of at most 24 KiB. It gives the first and latest
requests, the latest steer and answer, decisions, plans and recent tool
outcomes priority. Selection uses the captured history, including the
replacement base after a rewind. A return to a binding counts earlier
entries for numbering alone. Drafts and waiting rows stay separate.
When a crash leaves a submitted prompt without a receipt, the excerpt
labels its delivery unknown. The destination receives its new message once,
with its own attachments. The target's catalog determines which model
options carry over, and its modes are checked before the switch commits.

The excerpt marks gaps, clipped fields and incomplete captures. It omits
thinking, raw records, tool inputs, attached context and attachment bytes.
It masks held values and screens selected text for credentials before
clipping. It never opens other histories or child files. To check a source,
use `thread_read` with the source Session and turn where access permits.
An incomplete capture may have different numbering, so search by the quoted
words first. `scripts/test-handoff-transcript.ts` covers selection and limits.

Explicit exports and `@thread` references keep the full transcript. Both
formats use the same digest and writer in `@mako/sessions/transcript-builder`.
The full file has an index of every turn (each message
sent into a turn while the agent worked listed under it, by ref and line,
the latest 24), then the turns newest first, a payload past `PAYLOAD_LIMITS` moved whole to
`payloads/` with its size and first lines in its place. Nothing is cut. The
folder is noted for the session that was given it (`noteCarried`,
`@mako/sessions/record-carried`) and captured with its records, so a
restore writes it back where the first turn names it. A running agent reads
the rest with the `thread_read` and `thread_search` tools on the `mako` server
(`conversations/thread-history.ts`), in the transcript's numbering
(`12.3/output`), from views, never from the transcript's files. The
transcript draws as "Continued from Codex · 12 turns" above the prompt it
went with. `npm run check:transcripts` reads real sessions back from their
transcripts losslessly, `npm run bench:transcript` and `npm run
bench:history-tool` measure them, and `test-conversation-transfers.ts`,
`test-thread-history.ts` and `test-transcript-events.tsx` cover the route,
the tool and the line. On the real CLIs, `npm run test:session-flows` runs
each harness as the destination of the next selected one
(`scripts/session-flows-continuations.mjs`: `switch`, `switch-back`,
`fork-other`, `reference`, `history-tool`, each recording whether the agent
read the transcript, a payload file or the history tools), and `--carry
<dir>` measures recall against the old pointer (`session-flows-carry.mjs`,
fed by the audit's `carry-prepare.mts`). A switch back resumes a session only
if its record hasn't moved, so a harness that writes bookkeeping after the
conversation checkpoints the conversation's lines alone
(`conversation-checkpoint.ts`): Claude Code appends `cost-state` and
`last-prompt` as Mako closes its process, Grok its Stop and SessionEnd hook
runs (`claude/` and `grok/session-checkpoint.ts`).

The live decoder and the history reader must draw a session the same way.
`npm run decode -- <capture> --compare <store file>` draws both, aligned, as
the window pairs them (`scripts/decode-compare.ts`). Pairs under
`fixtures/native-decoding/<harness>/pairs/` hold a capture, the store the
same session wrote, and each known difference with its reason;
`test:decoders` fails on any other. `npm run harness:decode-pairs -- grok
--write` records them from the real CLI, sealed against
`scripts/scripted-model.ts`, so no account is used. Before keeping a pair,
the recorder replaces its temporary paths in both filenames and contents.
This includes Claude Code's project folders, where every non-alphanumeric
character in the path becomes a dash. What only the harness's
own model drives (a turn it starts after its background work settles) is
recorded from a real session (`scripts/probe-provider-turn.mjs`, with
`--scratch <dir>` in a scratch home holding the harness's sign-in without
what renews it, the build to record first on `PATH`) and kept with
`--capture <capture> --store <store> --project <folder> --home <dir>/home
--version <cli>`, which keeps only that session's records, and its child
agents' sessions where the harness keeps them beside it, and leaves out the
person's setup (MCP servers, hooks, commands). A scenario that needs the
harness's model and leaves nothing behind (Grok's `subagent`) runs with the
probe's `--prompt`, `--files` and `--foreground`. A difference is fixed on
whichever side is wrong; one is listed only when the harness itself stores
something other than what it streamed. ACP captures mark where Mako sent a
prompt (`prompted`), because the wire doesn't echo it and the reducer scopes
plans and tool ids to the turn; a turn the harness opened carries the cause
the host drew for it (`prompted` with `turn`), and a marker the host drew
from its observers is `drawn`, so a replay draws both where live did.
The recorder checks for an unanswered `session/prompt` at each ACP line.
Antigravity can send a subagent's answer and the prompt reply in one read.
Output before that reply still belongs to the prompt. Only output after it
can ask the store whether the harness started another turn. Where
Mako closed the session is `closed`: what the harness sends as it shuts down
reaches no view, so a replay stops there. When the wire leaves out what the store
keeps, the driver reads the store at a point the wire is known complete and
records the read in the capture, and the decoder draws only what the wire
never named. Codex goes further: its transcript is its rollout's records,
live and saved, through one decoder (`@mako/sessions/codex-records`). The
driver reads what Codex appended (`CodexRolloutTail`) before it handles each
app-server notification, since Codex writes an item's record a millisecond
or two before it notifies, and whenever the file changes; a capture keeps
each read as `{ records }` with its byte range (`npm run decode -- --records`).
The app-server's streamed text, reasoning and output draw under the id the
record will have until it lands; its notifications keep only what no record
holds: status, errors, usage, notices, approvals and the driver's effects. A
command its sandbox refused (no item in 0.159.3) and a code cell's MCP
calls (no response item) draw from their records like any call
(`refused-command.json`, `code-mode.json`).

A marker about the harness's setup rather than the current turn (an MCP
server that didn't start, a configuration warning, an imported setting, a
failed start hook) is `setup: true`; build MCP failures with
`mcpServerFailedEvent`. Harnesses repeat these on every thread load or turn
(Claude's `system/init`), and every wake or restart opens a new live session,
so the shared reducer in `packages/sessions/src/live-content.ts` keeps one per
conversation (`sameSetupEvent`). Don't deduplicate them per decoder instead,
and leave `setup` off turn facts such as failures, model changes and
compaction.

Each harness reports MCP servers that didn't start in its own way; every
report becomes one `mcpServerFailedEvent` per server, with the reason in the
same words ("could not be launched", "sign-in required"). Codex and Claude
decode it in their decoders. An ACP source declares `mcpStartup`
(`grok/mcp-startup.ts`, `devin/mcp-startup.ts`), consulted before
`decodeNotification`, which may keep per-launch state: Grok gives no status
for a server it could not launch, so it is named once the first response
completes, and Devin says each failure twice. Both report while the session
is still opening, and the ACP SDK does not order vendor notifications
against the `session/new` response, so `acp.ts` holds notices said before
the session has an id and treats a startup notice naming no session (Devin
sends `""`) as the connection's. The Cursor SDK (1.0.31) reports no MCP
startup at all; a failed server shows only when a tool call to it fails.
`test:provider-turns` replays both harnesses' recorded startup through the
host.

Tool calls are identified once, in `@mako/sessions/tool-identity`. Each
harness declares its native tool names, wrappers (Grok's `use_tool`, Cursor's
`CallDynamicTool`, the code-mode scripts of Codex's `exec` and OpenCode's
`execute`) and argument keys there; `identifyTool` resolves a call to a shared
kind, label and target, and unwraps a wrapper to the tool it ran. Producers
send the harness's own name (`name` on live tool updates, the history block's
`name`); ACP's `toolKind` stays ACP's own kind. The transcript row, glyph,
views (`registerToolKindView` by kind), work summary and activity line read the
identity and never branch on a native name. A tool that resolves to `other`
needs a line in that table: `npm run audit:tools` lists those in this machine's
stores (names and keys only), `scripts/test-tool-identity.ts` pins samples, and
the transcript fixture page's "Harness tools" tab renders them.

A tool row is one line of fixed height (`ToolWords`), and a view's `summary`
is inline words in it: a flex or block element there breaks the line in two,
and the second line draws over the row below (`FileTarget` once did, on every
file row). `scripts/test-tool-row-words.tsx` (in
`test:transcript-events`) renders every harness sample's row, settled and
running, and refuses a box among its words, and renders the fixture turn of
every tool of Mako's own server and the row facts (`src/dev/tool-words-fixture.ts`),
each row saying what the call did.

Mako's own `mako` server speaks in its own words, from one table
(`packages/sessions/src/mako-tools.ts`, `makoToolWords`): each tool's name
("Start fin:x on Codex", a failed call's words), its running words and its
settled ones, read from its arguments and, once it answers, its answer
("Opened PR #374"). The desk's row, the phone's steps, the activity line and
a Fin's last step all read it; its rows carry no server tag and their glyph
says what the tool is about. A new tool of the server needs a line there, and
`scripts/test-tool-words.ts` fails until it has one and a row on the fixture
page (`src/dev/tool-words-fixture.ts`, which `scripts/test-tool-row-words.tsx` draws). A row's
facts sit in its label face: a failed command's exit code (its command
effect's, else the text its shell declares as `exitText`), a read's range
(":120–180") and an edit's lines ("+12 −3"), read by `toolFacts` only for a
row that draws them: `identifyTool` runs for every call a decoder reads, and
counting a patch's lines there slowed every harness's decoding. A turn's folded summary counts a
failure only while no later call of the same kind with the same normalized
arguments (a command's in the same folder) succeeded, by the exit facts its
row shows (`unfixedFailures`); the failed row still says failed.

A row opens only onto what its one line can't say (`toolOpens` in
`src/lib/tools.ts`): a command's output, a diff, what a search or a page gave
back, words handed to someone, a program's steps, an unknown tool's arguments
and answer, a picture. A search, a listing, a fetched page and a web search
say what was asked in the row, so their body is the result alone, with no
arguments above it (`bodyIsResult`). A read (its file opens from the row's
end), a tool search, a mode change and a stopped shell say all they have in
the row, so they draw no chevron and mount no body; one that failed, or that
carries a detail or an attachment, opens. Every row keeps its glyph: a command's row
is its command alone, so the glyph is what says it is one, and the column the
glyphs share is where a fold's chevron and an event's mark stand. A stretch's
summary is generated from its counts (`workHeadline`): what failed and stayed
failed first, in the failure's hue ("2 commands failed (exit 1)"), then one
phrase a kind of work, three phrases at most ("made 3 edits · 9 more steps").

A turn is drawn from rows made in the data (`turnRows` in
`src/lib/turn-rows.ts`, the desk and the phone alike): between two messages,
everything that isn't one stands behind ONE line worded from its parts
("Docs pass finished · worked for 48s", "4 Fins finished · Context
compacted · worked for 2m 10s"): a wake's reports, Mako's and the provider's
lines where a prompt would stand, notices, a compaction, an Apex's own
messages to its Fins, the work and the words on the way to the answer.
Opened, each member draws as it does on its own, and the open state is kept
per turn (`turn-folds.ts`). Never folded: a report that asks or waits on the
person, failed, ended without a result or whose decision the roster still
holds open (`reportStays`), drawn as a block in the answer's column held to
four lines (`ReportBlock`); and what `stillDrawn` names (a failure, a
warning, a usage limit, a stop, what the agent showed or made, where the
person's own message went), drawn under the closed line. The line stands out
only while a call behind it failed and it hasn't been opened. A running turn
folds only what opened it (`mode: "head"`), under the id its settled fold
keeps, so settling adds the work to a row that is already there. Reports that
arrive inside another message (a steer, a joined prompt) take the same two
forms (`FinReports`), their open state kept in the same store. A stretch of
Mako's own tools alone is worded from what they did (`FoldRow.did`:
"Messaged Sheet motion on iPad"), never counted as other tools. `scripts/test-turn-rows.ts` holds the rules;
`scripts/test-incremental-projection.ts` that a settled turn stays the same object while a later one streams, so
its memoized `Exchange` and fold render nothing again.

An Apex's transcript ends, once its turn has, on what it waits on by name
(`WaitingLine`: "Waiting on Docs pass, Token sweep, and 4 other Fins", the
first two past three, each opening its Fin; "Queued since 3:42 PM" for a
message a minute unsent), above the Shiver card; a Thread with no Fins says its
background work on `BackgroundWorkLine` and a turn's own wait on
`TurnWaitLineView`. Beside "Jump to latest", which counts what arrived below
a reader who left the end ("· 3 new"), a pill counts what is at work and
opens onto a row each (`ActivityPill`). Both read `src/state/waiting.ts`
through the rail's store, kept by the roster they were read from, so no
streamed batch builds them again (`scripts/test-waiting.ts`).

What a call did to the machine is read once too, in
`@mako/sessions/tool-effect-reading`: its `ToolEffect`s
(`@mako/sessions/tool-effects`: files created, modified with a patch or an
edit's strings, written, deleted, renamed or read, and commands with their
folder, exit and the paths they name). Each harness declares per tool where
its arguments and result state the change (`NativeTool.effects`, refusal
wording in `refusals`), and the projections live decoders and history
readers share (`ClaudeProjection`, `CursorSdkProjection`, `AcpUpdateDecoder`,
`OpenCodeContent`) put a finished call's effects on the update that ends it,
so live and saved say the same; Codex's come from its own decoder. The live
engine hands each finished call to `LiveEngineHooks.effects` (by default the
`mako:tool-effects` topic) and `savedToolEffects` reads a saved session's.
`scripts/test-tool-effects.ts` (in `test:decoders`) holds every pair's live
and saved effects equal, `npm run attribution:effects -- <harness> <session>`
prints a session's, and `npm run audit:effects` counts how exactly this
machine's recent calls state their changes. A command names a file its own
text spells out, and so does what it ran (`scriptRuns`: the script of
`python3 draw.py`, `npm run gen`'s package script, `make`'s rules), each read
by the tracker as it was when the command started and never when something
touched it since (`attribution/scripts.ts`).

`@mako/sessions` remains the pure native-store layer. Its `SessionProvider`
contract owns discovery, translation, and following without importing Electron
or any provider host capability.

Exact external activity is also provider-owned. A process probe returns a typed
`available` or `unavailable` snapshot keyed by native session ID or canonical
store path; an error is never interpreted as zero active sessions. The activity
engine polls each provider independently, prevents overlap, bounds stale data,
and emits narrow activity events instead of resending or re-sorting the catalog.
A harness with nothing open is looked at every 30 s (`idlePollMs`), not at its
3–5 s cadence; a provider process Mako starts or sees end looks at once
(`onProviderChildChange`, `nudge`), and one started in a terminal shows within
the half minute.

The engine looks only while someone reads its answer (`NeededActivity`,
`ThreadCatalogDeps.activityNeeds`): a client is subscribed, agents work here, an
agent's run is followed, a session some other app runs or holds open is listed
(other devices show it so), or a store was written within `WRITE_ACTIVE_MS`,
which is how a harness started in a terminal is first heard of with no window
open. Otherwise it rests with what it last read, and a host nobody uses asks
about no harness: on a Mac those asks alone kept the probes' child running.
What decides whose a session is to answer asks `ThreadCatalog.activityNow`,
which looks once for the ask when the engine rests (a reply's plan,
`mako:threads` for a caller that hears no events); `activity()` is what was
last read. A harness with no process is answered without `lsof` or `pgrep`
from the processes' names (`HostProbes.commands`): read from /proc on Linux,
and on a Mac by one `ps -Axo ucomm=,args=` for every harness asking within two
seconds. `ps` prints a name's first 16 bytes where `lsof -c` matches the whole,
so a name that fills them counts as any longer one it could begin
(`RunningCommand.cut`). The probes' child waits 45 s without an ask before it
goes (`PROBES_IDLE_MS`), longer than the half minute between those looks: at
the same half minute it went a moment before each look, which started another.
A demand set on from a turn of the loop that is no host's (a window's
connection sets `subscribed`) still starts the host's own work: `HostJobs`
runs each job and each demand's listener as its host (`within`,
`HostStopping.run`), so what they read of the machine goes through the probes'
child. Without it the engine a window woke, and fseventsd's health read every
minute a window was open, spawned `lsof`, `pgrep` and `ps` from the host's
thread (`test-host-jobs.ts`).
`test-providers.ts` holds the resting and
`test-probe-names.ts` the names; `test-idle-helpers.mjs` holds a real host
with no window to no helper process at all, on a Mac, Linux and Windows, and
`measure-idle-processes.mjs` prints every process a host keeps and what each
holds, idle, with a window, after a turn and with the window closed again,
and how many processes it starts in two idle minutes. The idle test holds
that to none: every start is written as it happens by a preload
(`scripts/fixtures/process-starts-preload.cjs`), since a listing misses a
process that runs for twenty milliseconds.

`bench:host-headless` measures a host started as a Linux device or a cloud
machine starts it, with no window, no account and no harness: spawn to
`/health`, every module each of its threads reads (and which domain of the host
it's in), what woke its loop while idle and where each timer was made, its own
memory, its open files and the processes under it (`--runtime helper` runs it
under Electron's Helper as a Mac does; `--program` an installed `mako-host`).
A preload records it (`scripts/lib/host-start-recorder.mjs`), so the host runs
as built. `check:host-headless`, in the PR gate, holds that start to its
budgets: what one change added to the JavaScript read once it settles (150 KB
fails; `scripts/lib/start-growth.mjs` reads the start before the change from
the imports this start followed and the changed files' old source, so a lazy
import made static or a package's index imported for one helper shows, and
small features piling up never do), its start, its idle timers,
which come only from `HostJobs` and the loop's watch while a job runs (a timer
of its own that fires again and again is a poll outside them), how long its
named work stays open while idle (`WORKING_S`), the file
events its threads hear while idle (`--fs-sites` also names where each file
system request was asked), its open descriptors and its own memory once idle
(`OPEN_FILES`, `FOOTPRINT_MB`: a Mac's physical footprint, Linux's PSS), and
each worker entry's JavaScript (`WORKER_BYTES`). In an empty home only the host writes, so a watch
that hears anything hears the host's own files: the catalog's worker waited
for a missing store Mako places (`cursor-sdk`, the record store's `streams`) by
watching the user root above it, and every write to the files there woke it:
37 times in its first 75 s, most as the host started, and the catalog's own
cache saves after. A missing root in Mako's own user root is made, not
waited for (`makeOwnRoot`); one in a harness's folder is waited for there, and
a write that isn't the root rests that watch 5 s (`AWAIT_REST_MS`), so a
harness's logs beside a sessions folder it hasn't made yet wake the catalog
once every few seconds, not once a write.

The idle window starts `--settle` seconds after the domains a start loads have
loaded, not after `/health`: on a slow runner the core once took 10 s to load,
its Thread store 9 s of it, and the jobs it schedules as it loads ran inside
the window. Idle timers are counted by source (`scripts/lib/idle-timers.mjs`).
The loop's watch is the exception: while named work is open it checks the loop
every 20 ms, so its re-arms (`EventLoopWatch.check`) measure how long a job
ran, not something polling. Counted as timers, one job's half second on a slow
runner read as 26 and failed the gate on pull requests that didn't touch the
host. They count as time worked instead, from the host's own count of the
watch's checks (`/health`'s `eventLoop`), and a job that never settles still
fails, as 30 s of a 30 s window. The bench prints which jobs ran in the window,
from `/health`'s `jobs` either side of it. A job whose work is done ends
itself rather than wake the host every minute to find nothing to do (naming
Threads that read like the one they came from runs once a start).
`bench:host-wake` times what a woken cloud machine's first message waits
for: the same host, spawned, sent a Claude Code message the moment `/health`
answers, to the call accepted and to the scripted model hearing it.

The harnesses' sign-ins are read for Mako Cloud (`CloudSignInSync`) on a
minute's timer only while there is somewhere to send them: signed in to an
account with the cloud, sharing on. A harness refreshes its sign-in in place
and says nothing, so that much is polled. Signed out, or with no cloud, the
timer isn't held and no harness's store is read, the Keychain's `security`
process included; the account's own change checks again
(`declareCloudAccountMethods`'s `onChange`), and Settings, which a person
opened, reads them then (`state`). A host isolated from the person's Mako
that runs in their own home shares none: it would read their sign-ins for an
account that isn't theirs. One in a home of its own (`scratchHostHome`) reads
that home's keychain alone, which is all `security` searches there.
A sign-in or key another device gave the account, once written here, has its
harness's models read again (`arrived`, `HarnessProfiles.refresh`): a harness
that serves several providers can gain models with it while nothing its model
list is cached by moves. OpenCode 2 keeps its logins in its database, not the
`auth.json` its list is keyed by, so a provider signed in on another device
stayed out of the picker and Settings until the list went stale hours later.
A harness that hasn't made the store it keeps sign-ins in (OpenCode's database,
made the first time it runs) has the sign-in wait (`SignInStoreNotMade`): the
row reads waiting, the log says so once, and the first check after the harness
has run writes it. It once failed every minute in the log and told the person
in Settings to run OpenCode.

**OpenCode device accounts.** A person can save an OpenCode Zen API key in Mako and select it independently on
each enrolled device. Device sync carries just the saved key. Mako supplies it as `OPENCODE_API_KEY` for
`opencode/` models. OpenCode checks database credentials before environment keys, so Zen keys share a session
database under Mako’s account root, separate from the terminal. A login in that store blocks the launch. Removing
a key leaves session history in place. Switching accounts hands the visible history to a new session.

The terminal is one choice because OpenCode picks its login by model. A sole login can supply plan usage.
With several providers a limit on one says nothing about the others. Device account sync never imports the terminal’s
`auth.json`, database, provider configuration or OAuth grants. OpenCode renews its own OAuth grants during use.
There is no exclusive refresh operation for Mako to schedule against that store. Zen keys have no refresh token. They require explicit selection because they cannot run every terminal model.
The machine sign-in path above is separate.

A stopping host takes away what it made and nothing else
(`removeRuntimeDirectory`): its socket, its published pipe, the leases of
launchers that are gone, and its runtime folder only when that is the
profile's own (`runtimeLocation`) or one it made as it started, and only once
empty. Nothing there deletes a folder's contents: a host whose socket was
named in a folder of someone's (`MAKO_WEB_SOCKET=/tmp/h.sock`) once removed
the folder whole (`test-host-socket-folder.mjs`, `test-host-idle.ts`).

A probe sees a process, not a turn: Cursor's `cursor-agent` and another Mako
host hold their stores open whether or not anything is running, so a reopened
client once showed a streaming session as merely "open" and lost its working
mark. `packages/host/src/threads/activity.ts` derives what the probe cannot say: a store
whose bytes or activity stamp moved within `WRITE_ACTIVE_MS` (45 s, long
enough to outlast a tool call that writes nothing) while a probe reports it
`open` or another host's hold names it is `active` with `evidence: "writes"`.
The renderer never treats that evidence settling as a finished answer; only a
process's own word on a turn notifies. `cursor-agent` is a shell wrapper, so
its open files are listed under `node`. Store writes are seeded from
`updatedAt` at boot so the first paint after a restart is right.
`scripts/test-thread-activity.ts` covers the promotion, settle, and identity
rules.

## Where a harness's model is, and a sealed host

Each harness's definition says where its model's requests go (`modelEndpoint`, the harness contract's "Sealed
launches"): it reads the launch's environment, command line, folder and home as the harness itself reads them, and
names a hosted service in words or a URL. Beside it, `runsAs` says what the harness runs as: its commands' names, the
real files of installs not named as its command, the script it is when Node runs it, the variables that name its
folders (and which of them a launch must name, as Codex's `CODEX_HOME`) and those that sign it in. A harness joins one
list, `harnesses/harness-list.ts`, which holds what each runs as; where each reads its model is a table keyed by that
list's ids (`harnesses/model-endpoints.ts`), as is the host's install of each. `installHarness` holds each definition to
them, so a script's launch guard reads each harness the one way the host does without loading the host.

Only a sealed host reads them: one started with `MAKO_SEALED=1`, as every test, bench, throwaway host and
packaged-app proof starts one. `HarnessAccounts.launch` refuses any launch (a session's, a run's, a utility call's, a
sign-in's, a model list's, a profile's) whose model isn't on this computer or whose home is the user's own, but not an
account read that starts nothing (`readOnly`, Tools reading MCP or skill config, which a Thread's prompt waits on), and
`spawnProviderProcess` checks every harness process the host starts by what it runs as (`harnesses/sealed-spawn.ts`),
so a usage reading or a prefetch on an account's environment is held too. The host is where this holds, rather than
the command that started it, because only the host knows which harness it starts and where that harness's model
points, and the variable reaches it through any wrapper, shell, Electron or packaged app. The person's host isn't
sealed, reads no endpoint, and pays one field test per launch and per request, and one variable read per harness
process. A sealed host's own requests take no credential to another computer (`base/host-fetch.ts`).
`docs/development.md` ("Real models and the person's accounts") has the rest, and `npm run test:real-model-guard`
holds it for every harness.

## What a harness started ends with it

A harness's process leads a process group that ends with it, but most of what it starts isn't in that group. Measured
on Mako's pinned builds with an MCP server that ignores SIGTERM and outlives its input
(`scripts/prove-leftover-processes.ts`), before this was handled every harness but Antigravity left something running
each time its session closed: Codex the server and the server's helper process, Claude Code the helper and a command
started with `nohup … &`. They ran until the machine restarted.

`spawnFollowed` (`base/followed-child.ts`) starts every harness process and every stdio server the host starts itself.
Mako knows what such a process started in two ways, and signals nothing it can't show to be one or the other:

- **By descent.** `ProviderGroups` (`base/command-groups.ts`) reads the process table for the groups a provider's
  descendants lead and notes their members by pid and start time. One reading, about 30 ms of a processor, serves every
  provider. It's taken after a provider starts, after providers report something (every 5 s at most) and before one is
  asked to go. A host whose agents are idle reads nothing.
- **By mark.** Each provider starts with a random `MAKO_STARTED_BY`, which what it starts inherits. A shell that ran
  `nohup x &` is often gone before any reading, and then only the mark says where `x` came from. It's looked for once a
  provider has exited, among processes init holds.

Once the provider exits, each group found gets SIGTERM, and SIGKILL 2 s later. A host's stop waits for that. The notes
and the mark are kept in `runtime/command-groups/` while the provider runs, so when a host is killed the next one ends
what it left (`CommandGroupLedger.sweep`). On Windows a job object does all of this.

OpenCode's shared server runs on when one of its conversations leaves. Each conversation's shells carry the server's
mark with a part of their own, so its commands end as it leaves, the server unloads the folder with the person's MCP
servers for it, and what those servers left behind ends a few seconds later (`endPart`).

One thing goes on: a server its agent left running by hand, such as `nohup npm run dev &`. Mako closes an idle harness
minutes after a turn, so before 2026-12-21 a server left for the person to open was gone when they did. As a provider
goes, `KeptServers` (`workspaces/kept-servers.ts`) is asked about each process the provider no longer held in its last
reading (an MCP server and what it runs are still held, so they never count). What a process the provider held has
started since counts as held too: the host can die before its last reading's record lands, and the record then names
an MCP server but not the helper it started after, which only the mark finds and which listens on a port of its own,
so the helper ends with its server rather than being kept. It keeps one that listens on a port below
those the system hands out, with the script it runs under and all that started. A port the system picked is a tool's
daemon or a test's leftover, and one with `--remote-debugging-…` is a tool's browser: those end. Each is a file in
`~/.mako/kept-servers/`, so it outlives the host too, and a host that starts reads the ledger the same way for one that
was killed. A provider that exits before any reading keeps nothing, and neither does a server started in the last five
seconds before a crash. On OpenCode's shared server each conversation's part of the mark says whose a server is, also
when that shared server crashes (`share`). A stopping host has closed its Thread store by then and keeps the server; the
next one's idle look ends it if its Thread was archived. Codex has nothing to keep: it ends such a command itself with
the shell that started it, before its turn is over.

It ends when its Thread is closed, archived or moved to another device, when its Fin is stopped, when the worktree it
works in is removed, or once nobody has connected to it and its Thread has been idle for six hours. Until then
the strip shows it beside the app with Stop, the Room and the phone list it, and `app_status` names it for `app_stop`
(an agent stops only its own Thread's). On Windows a server still ends with its harness: the job object that ends the
rest can't let one process go.

What stays out of reach: macOS doesn't show the environment of its own programs (`/bin/sleep`, `/bin/bash`), so one of
those left by a shell that was gone before a reading runs on, unless something it started carries the mark. A process
that both left the harness's tree and dropped its environment does too. An app that macOS opened is never ended, though its opener's environment, mark included, may
have been handed to it. An installed Mako starts its host without the mark for the same reason (`hostCommand`); a
checkout's host that an agent started for a test keeps it and ends with that agent.

`scripts/test-provider-tree.ts` covers each ending with a stand-in harness and `scripts/test-kept-servers.ts` what is
kept; `scripts/prove-leftover-processes.ts` runs the real ones, with `--serves` for a command that is a server.

## Processes a conversation runs

Each harness's own process is most of what a conversation costs in memory, so a launch starts no more of them than
the harness needs. `npx tsx scripts/bench-harness-sessions.ts <harness> <N>` measures N conversations of one harness
at once through its live driver, each in a sealed home against the scripted model: the process tree's footprint
(macOS's `phys_footprint`, which counts a binary's shared text once where RSS counts it in every process) and CPU at
rest, its peak during a turn, where it rests after ten turns, and how long opening, a turn and a resume take.

**Antigravity** runs one `agy acp --app-data-dir <folder>` per conversation and nothing beside it. Until 2026-12-20
it also passed `--process-per-session`, with which agy started two `acp --worker` processes for each session beside
the one Mako runs anyway. Measured on agy 1.5.32, 2026-12-20, on a loaded machine (load average 25–40 on 14 cores):

| Conversations | Footprint at rest | After 10 turns | Processes | CPU seconds to open | Open, median | Resume |
|---|---|---|---|---|---|---|
| 4, with the flag | 1,182 MB | 1,408 MB | 12 | | 949 ms | 466 ms |
| 4, without | 447 MB | 648 MB | 4 | | 481 ms | 217 ms |
| 8, with the flag | 2,349–2,367 MB | 2,810–2,830 MB | 24 | 4.8 | 0.87–1.30 s | 384–438 ms |
| 8, without | 880–889 MB | 1,311–1,382 MB | 8 | 1.6–2.4 | 0.47–1.50 s | 193–837 ms |

Turn medians were 0.40 s at 4 either way and 0.46–0.55 s with the flag against 0.60–1.24 s without at 8, with
the run-to-run spread larger than the difference. The work agy does is the same: a session's log is the server's
(`AgyLiveFiles` reads it when no worker log names the session), its commands lead their own process groups under
`agy acp` instead of under a worker, and a process's life is still its conversation's, so the Agent Platform
process-age limit (`AGENT_PLATFORM_LIFETIME`) is unchanged.

**OpenCode** from 2.5.1 runs a person's conversations on shared `opencode serve --stdio` servers (`OpenCodePool`):
one per build and account settings (the environment left once the conversation's own values are taken out), one
conversation per folder on each, at most 8 folders. A second conversation in a folder a server already hosts, a resume
moved into one, or another account or tier gets a server of its own, so two conversations never share a folder's
plugin or MCP state. Everything that is one conversation's stays outside the server's environment: its grant, tier
gate, primer, Thread values and shell environment live in the host's relay (`opencode/relay.ts`), a loopback listener
the plugin each folder loads (`opencode/pool-plugin.ts`) asks before a turn's context is built (the folder's
instruction files and the primer), before a shell starts (the server's environment is replaced by the
conversation's) and before and after each tool (forwarded to that conversation's own gate with its own token, a
shell's call held as long as a build may wait for room, as its own server's plugin lets it). The
relay answers a plugin only with that server's token and only for the folder it registered, and only about the
session the conversation opened there or one of its subagents, found through the session's parents; a session from
another folder is refused. The token goes to the plugin through a file only the person's user can read, in a
private temporary folder, which the plugin reads once and deletes; it is never in the server's arguments or
environment. OpenCode's own server password is still in its environment, as it is with a server per conversation,
because OpenCode reads it from nowhere else: any process of the same user can read it with `ps -E` either way, and
it opens OpenCode's API, not the relay. The plugin fails closed: a tool call it can't check is refused, and a folder
whose plugin doesn't report all three hooks within 30 s, or an older build, gets one server per conversation as
before. One event stream per server is routed to each conversation by its session tree and folder
(`OpenCodeEventRoute`). Leaving interrupts the conversation's turn, removes the MCP servers it added, has the server
unload the folder with the person's own MCP servers in it (`debug.location.evict`), ends what its shells left running
and frees the folder; a server nobody runs on stays 30 s for the next one, and ends with the host. A conversation whose stream or
stop can't be trusted leaves, and its server takes nobody new and closes once the rest have left. A crash ends every
conversation on it, and each resumes on a new server. `npx tsx scripts/prove-opencode-pool-live.ts --opencode
<opencode>` proves this on the real build against the scripted model, with a person's stdio MCP server configured:
an agent's shell, its subagent and a Code Mode call each read the server's environment and process list, look for the
token file and call the relay as the other folder's conversation, and all of it fails; values, instructions and
events stay each conversation's; a subagent is asked at the parent's tier; a resume into a hosted folder gets its own
server; a crash resumes both conversations on one new server; and a plugin too slow to report falls back.

`--one-home` runs the bench's conversations as one person's are, in one home and one folder each. On 2.5.1,
2026-12-20, on a loaded machine (load average 12–24 on 14 cores):

| Conversations | Footprint at rest | After 10 turns | RSS at rest | Processes | CPU seconds to open | Open, median | Resume |
|---|---|---|---|---|---|---|---|
| 4, a server each | 659 MB | 702 MB | 1,295 MB | 4 | 4.0 | 2.02 s | 1.11 s |
| 4, shared | 233 MB | 264 MB | 410–423 MB | 1 | 1.5–1.6 | 1.64–2.09 s | 0.29–0.46 s |
| 8, a server each | 1,359 MB | 1,488 MB | 1,895 MB | 8 | 8.6 | 3.44 s | 1.11 s |
| 8, shared | 272–290 MB | 323–337 MB | 507–543 MB | 1 | 2.4–2.5 | 3.30–3.58 s | 0.42–0.55 s |

Turn medians were 0.35 s against 0.29–0.41 s shared at 4, and 0.49 s against 0.53 s at 8. Opening isn't faster:
each conversation still waits for its folder's plugin to load and report.

OpenCode migrates its database as a server starts,
without a lock, so servers started at once against a database that doesn't exist yet fail: 8 at once in a new home
lost 2 to 6 of them in every run on 2.5.1 (2026-12-20), each exiting with code 1 on "table `account_state` already
exists". Once one server had started there, 8 at once started every time. So the first start of a build against a
database in a host's life goes alone and the rest wait for it to be ready (`OpenCodeFirstStarts`), then start
together; `npx tsx scripts/prove-opencode-first-starts-live.ts --opencode <opencode>` starts 8 at once in a new home.

## Starting a Fin only with evidence

Use `agents_start.after` for finish order. Add `requires` when a specific
receipt must also exist. Every requirement must hold together. A named
test run can release a step while its Fin still works. All other requirements
wait for successful completion. Both fields work in the same start. This
example starts the release notes once the reviewer's exact question has been
answered with “Ship” by the person and the publisher's change has merged.

```json
{
  "name": "release-notes",
  "brief": { "objective": "Write the release notes for this change." },
  "clientKey": "notes-14",
  "requires": [
    { "fin": "review", "kind": "decision", "report": "report:<child>:release", "option": "Ship", "by": "person" },
    { "fin": "publish", "kind": "merge", "url": "https://github.com/example/repo/pull/14", "head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
  ]
}
```

Use the real report ID and option label from `agents_read`. The decision
maker is `person` or `apex`. Mako keeps a selected option on its exact answer
receipt and waits for delivery. The person picks the option in the desk.
The Apex passes the exact `ask` ID and option label to `agents_answer`.
Free text in the desk (even when it repeats the label),
a different question, a superseded report or an old receipt without a
recorded selection cannot release the start.

For example, a Fin running tests can give up the simulator before it writes
its review. Queue the next Fin with this requirement.

```json
{ "requires": [{ "kind": "test-run", "fin": "layout", "clientKey": "release-7", "ref": "simulator-7" }] }
```

Once it has released the simulator, layout calls `agents_report` with
`clientKey: "release-7"`, status `progress` or `done`, and a `test-run` artifact
whose ref is `simulator-7`. Use a fresh pair for each run. A later report
doesn't erase the receipt, so a step added later can use the same evidence.
The next brief carries only that artifact's kind, ref, label and producer
from the release. A report is a declaration. Mako checks neither test
success nor resource availability. It doesn't run a script, reserve a device
or grant access. Each matching start is independent, so queue one successor
per exclusive slot. Keep the existing `after` requirement as well if the
producer needs to finish before that successor starts.

If the next Fin has already started, it can arm its own `wait` instead.
For the same example it calls the following before ending its turn.

```json
{
  "description": "Wait for the simulator handoff",
  "clientKey": "wait-for-layout-7",
  "on": [{ "sibling": "layout", "clientKey": "release-7", "testRun": "simulator-7" }]
}
```

Use the sibling item alone. The inner key identifies the report, the outer
key identifies the wait. Only `reported` confirms the match. A matching
receipt already on disk returns immediately. Otherwise the existing wait
delivers one notice to this Fin, including after a restart. A timeout,
a mismatch or an end without the receipt does not release the slot.
The notice carries no report text, file paths or labels from the producer.
The host checks the original local siblings and parent again before delivery.
Cancel or replace this wait like any other. Ordinary `{fin}` waits still
watch only the caller's own children. This mechanism neither sends a sibling
message nor changes message limits.

For artifacts, use `{"fin":"build","kind":"commit","revision":"<40 lowercase hex digits>"}`
or `{"fin":"build","kind":"file","ref":"summary.json","sha256":"<64 lowercase hex digits>"}`.
The producing Fin must include the matching commit ref or file ref and digest
on one artifact in its final explicit done report. These are the producer's
structured declarations. The scheduler never opens a reported path or reads
a checkout to verify its bytes. For a merge, that report must include a
`pull-request` artifact with the exact canonical public GitHub URL. The
existing GitHub watcher shares one read per repository and pull number. It
checks URL, head and merged state together, and checks again after restart.
A passing check, a commit on the base branch or a message saying “merged”
doesn't count.

Each requirement names an existing local child by name or Thread ID. Mako
binds the ID at admission, so a replacement with the same name can't qualify.
Queued placeholders, guessed future names and other devices are unavailable
as evidence sources. This prevents a start depending on itself or forming a
cycle. The consumer also starts locally. Use up to eight requirements and at
most twenty entries including `after`.

The queued row in Overview, `agents_status` and `agents_read` tells you what
is missing. A local `agents_read` of the queued start returns its full
`requires` list, including the exact question ID. Use `agents_stop` on the queued Fin to cancel. Repeat a start with
the same key for the same receipt. To change the requirements, stop that
queued start and use a fresh key. A failed or stopped prerequisite, an
incompatible result, a closed pull request or exhausted read retries give
the Thread that started it the reason to review and retry. A normal
unfinished turn still waits for a result. The queue rereads evidence before
launch, including after workspace preparation. See
`scripts/test-fin-requirements.ts` and `scripts/test-shiver-requirements.ts` in `npm run test:turn-waits`.

The MCP client prefixes the requested place with `requires:v1:` for a gated start.
Only a host that retains the requirements removes the prefix. A host that drops
unknown fields refuses the unrecognized place before it starts a Fin.
