# Automations

This page holds prompt-driven recurring work run as Threads. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## Automations

An automation is a stored `agents_start` plus triggers (`contracts/automations.ts`): its brief, start (harness,
model, access, place, worktree with a branch template), `thread: new|standing`, triggers (`schedule` with a
timezone, `commit`, `manual` here; GitHub, Slack, Linear, Sentry and webhook ones the cloud fires once it registers
them), an optional gate (a command whose exit 1 skips and whose JSON `key` dedupes), limits and a result kind.
Definitions are the project's `.mako/automations.json` (the reader takes the first shape too and keeps what it can't
read word for word); on/off, next runs, run records and agents' proposals are the host's, in
`<dataRoot>/automations/state.json` (`AutomationStore`), keyed by project and id. `Automations`
(`workspaces/automations.ts`) serves every project a window has open and every one with an automation on, ticked by
`AutomationScheduler` (`HostJobs` here, the cloud account's Durable Object later). A run is recorded before its
Thread starts, under `automation:<id>:<occurrence>` (a schedule's occurrence is `scheduleOccurrence(slot)`), whose
conversation id is fixed by that key, so a repeat or a restart reaches the same Thread; it completes when that
Thread's turn ends (`turnEnded`, read back on each tick). One run at a time, one catch-up within
`AUTOMATION_CATCH_UP_GRACE_MS`, a pause after `AUTOMATION_PAUSE_AFTER_FAILURES` failures in a row, and a pause when
the definition changes after the person turned it on (a pull can't change what runs). An agent's create, update,
delete or enable through the `automation` tool is a config proposal, the first kind of `ConfigProposals`
(`base/config-proposals.ts`, `contracts/config-proposals.ts`), which keeps every kind's one lifecycle: saved
pending, carried to the person by a `proposal` ask (person-only: an Apex can't answer it; an `automation-proposal` ask
kept before reads as one), decided from the card or Automations, its agent told by Mako's note; stale and expired ones
apply nothing. A kind supplies only `current` (its target's fingerprint now), `apply` and its note. `runWhen` asks the person's utility model
(`UtilityRunWhen`). The cloud account's half is `AutomationCloud` (`workspaces/automation-cloud.ts`, wire in
`@mako/protocol/automations-cloud`): each automation that's on with a trigger the account holds is registered under its
project's stable key (`github.com/<owner>/<name>[/<folder>]`, never a path; `cloudRegistered`, or `cloudIssue` on a
409), the account's runs are read every half minute while one is registered, on the account's `automations-changed`
event and when its link opens, and kept as runs marked `cloud`, which only the account settles. An offered run is held to
this Mac's cap, overlap and gate, then claimed (`POST /claim`) or declined; a registered schedule's slot or event is
claimed before it runs here, and a 409 or an unreachable account means it doesn't. A cloud run's agent's proposals stay
on its machine's host (`relaysProposals`) until the Mac reads them (`mako:automations-forwarded`), applies the
person's decision to the project's file here, and says how it went (`mako:automations-forward-settle`).
A cloud run starts on its cloud Thread's host through `mako:automations-cloud-start`, which settles its harness,
rule, model, reasoning and mode with the same planner as a run here (`planAutomationStart`, `workspaces/automation-start.ts`):
its mode is the harness's own at its access or the strictest below, and anything it can't apply fails the run, never a
looser start. A rule a registered automation follows goes with it as what the person's rule names (`ruled`); one they
don't have isn't registered. A cloud run past its limit is stopped on its Thread (`mako:live-cancel`), not only failed.
`mako:automations-run-of` names the run a Thread is, from an index of every kept run by conversation.
Nothing runs a definition the person didn't approve, by one rule (`isApproved`, `contracts/automations.ts`, the
same in the host and every window): `AutomationLocal.approvedDefinition` is kept and its SHA-256 fingerprint is the
file's now. No kept definition is never approved. Every run (schedule, commit, event, offer, Run now, `run_now`, a queued
or recovered run) is of the approved definition, and only an approved one is registered with the cloud. A file that
says something else pauses it; turning it on (the first time too), Run now, an enable proposal or an editor save shows
all it says, or its change from what was approved, and approves only with the reviewed fingerprint (`approve`).
Approving a create or update approves what it wrote, and a create starts off and afresh; an id that leaves its file
keeps nothing. A proposal is approved only from its card in Automations or the Inbox (`decide`): its ask, wherever it's
drawn (its Thread, a Fin's row, a phone), only declines and points there, and an allow sent through it is refused.
A run's agent reads an event's words, a commit's subject and the gate's output only fenced as untrusted after the
brief. A cloud machine's report of a decision is never one: the Mac decides. The state file is read record by record,
a bad one passed over and the file copied aside first.
`npm run test:automations` holds all of it.

Where a run goes is its definition's `to`, decided when the person approves it (`AutomationToSchema`): `new` (the
default, left out of the file and the fingerprint so every older definition keeps its approval), `apex:<handle>` or
`route`. `AutomationRoutes` (`conversations/automation-routes.ts`) applies it as a run starts, before its own Thread
would: `apex:` with `thread: standing` is a task in that Apex's own Thread under Mako's actor (`Apexes.deliver`, the
header `automationTaskHeader` writes), with `thread: new` a Fin started for the Apex through `Agents.start` under the
run's client key; `route` asks the router at receipt with the event's words and gives a `clear` or `likely` run to that
Apex, anything less a Thread of its own. An Apex elsewhere, archived or gone leaves the run a Thread of its own, its
`run.to.missed` saying why. Each routed task keeps a record (`RoutingRecords`, `<dataRoot>/routing/records.json`,
`contracts/routing.ts`) under its source's key with every owner since the router's; the router reads a source's newest
five as `recent`, a person's correction included; three `none` records sharing a cluster in 14 days propose a new Apex
in the Inbox's Proposed (`ClusterRow`, Make it opens New Apex named and described, × mutes it 30 days), never one. A
routed message's transcript line says why (`AutomationTaskLine`, `RoutedHereLine`) and offers the person's moves
(`mako:routing-move`): Send to the other Apex instead, Move to a Thread, or for an unsure Thread Send to either; a moved
run follows its new message (`Automations.follow`, `own`). An Apex's proposed automation is its own (`to:
apex:<handle>`, `AutomationToolDeps.apexOf`), Automations shows each one's owner and filters by it, and an Apex's turn
note names its paused ones (`Automations.pausedFor`). `test-automation-routes.ts` and
`test-routing-lines.ts` hold it.

A run's agent ends it with a result through the `automation` tool (`action: "result"`, `AutomationRunReportSchema`):
`decision` notify or silent, `outcome` findings, no-findings, changed or needs-you, a 4-8 word `title` and a 6-14 word
`summary` saying the next step. The run's message tells it how (`RESULT_GUIDE`). A silent result makes the run quiet
(`runQuiet`): it never raises a notice or counts in the Inbox (`quietRun` in `acp-live.ts`), and a run in a new Thread of
its own has that Thread archived when it settles (`run.archived`); a standing Thread keeps the exchange, since the
run's message is already in it. A run the person opened and left, that ended done in a Thread of its own nobody wrote in
after, is archived as they leave it (`archiveOnceRead`). Only a failed run counts in the Inbox's badge.

Each automation keeps a memory of at most 8 KB (`AUTOMATION_MEMORY_MAX`, `local.memory`), written by its runs with
`action: "memory"` and given to the next run at its start, fenced as untrusted data with when the last run started, so
an automation can say "already reported" without the person's help. A run records what its turns spent from the usage
ledger once it settles (`automationUsageOf`, `run.usage`); an automation's view carries `week` (`automationWeek`): a mark
a day for the last seven of done, quiet, failed or missed, the mean tokens of its newest runs and how many ran this
week, which the row and page draw (`WeekStrip`, `WeekLine`). A schedule's slot this device was away for past the grace
window is recorded once as a missed run (`run.missed`), drawn amber with why, never a failure; a run waiting on this
device or the run before it is drawn amber too.

The person's own automations live in no project: the project `user:` (`USER_AUTOMATIONS`), read and written through
`UserAutomations` (`workspaces/user-automations.ts`, `<dataRoot>/automations/user.json`) and run in a Chats folder of
their own (`Automations` under the chats root). Automations shows them first, as Yours, each with its switch on the row.
Mako ships two there, defined in code (`automation-defaults.ts`) and on for every person: **Loose ends**, weekdays at
08:30 in the person's timezone moved up to five minutes by a fixed per-install jitter, and **Agent friction**, Mondays
at 09:00. Each is chat access, a standing Thread, a token budget (150k, 300k: a run's first call writes the harness's instructions to its cache, which counts) and a timeout (15, 30 minutes), and waits
for this device when it was away. The file keeps only what the person changed: the install's salt, which defaults it
has turned on once (`seen`, so one the person turned off stays off), their edits and any of their own. The release's
definition is approved as shipped; a later release whose definition reads or does more (`shippedWidens`: access,
budget, timeout, runs a day, place, workspace, gate, triggers' kinds, result, thread or route) pauses it for the person
to approve, and any other change is approved with the release. Deleting one turns it off. The first run's message says
what it is, what it reads and spends, and how to turn it off, and the run line over its Thread offers Turn off.

Both gates read this device's store and nothing else, so a morning with nothing to say costs no model call. `mako
diagnostics loose-ends --json` (`readLooseEnds`, `workspaces/loose-ends.ts`) opens the Thread store, journals, archive
and worktree summaries read-only and lists Threads quiet a day with uncommitted or unpushed work, Fins whose last report
was failed or blocked with nothing after, asks and proposals unanswered a day, Threads whose last turn failed, pull
requests three days old with failing checks (as the worktree summaries last cached them; Mako polls nothing new for
this), and worktrees whose branch merged; it leaves out automations' own Threads, archived ones and whatever the Loose
ends memory already names, keys the reading by a hash of its items, and exits 1 when nothing is left. A run's row lists
the items with Open Thread, Archive and Remove worktree where Mako has the action (`LooseEndItems`). `mako diagnostics
friction --since 7d --json` (`readFriction`, `workspaces/agent-friction.ts`) adds to the refused tool calls the person's
corrections (`correctionsIn`): a steer in a turn's first three minutes, or a message starting no, don't, I said, again or
wrong; it exits 1 below 5 refusals and 3 corrections. `mako diagnostics corrections` prints the corrections alone.
Each gate prints only what a run reads (`printedLooseEnds`), and names each Thread by the ref `thread_history` reads it
by. The person's own automations work outside any project, where `thread_history` reads another Thread only by grant,
so a run of theirs is granted the Threads its gate's `items` or `threads` name (`gateGrants`), on its first message or
its goal's (`goalGrants`); a project's automation reads its project's Threads already, and its gate grants nothing. A
budgeted run starts as a goal, whose objective holds 4,000 characters: when memory and gate output don't fit, the
message says so and the run reads them through the automation tool's memory action, and a brief too long to fit at all
refuses the start. Result and memory change only Mako's record, never a file, so a run calls them in any mode, plan
mode included; Claude Code runs the automation tool without its own ask (`docs/access-and-steering.md`). Two
more starting points, Security advisories and Weekly review, are templates, off until the person turns one on.
`test-automation-defaults.ts` holds this part.
