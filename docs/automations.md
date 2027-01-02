# Automations

This page holds prompt-driven recurring work run as Threads. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## Reading a run

An off switch prevents scheduled work. It leaves prior results intact. Run now is a separate decision.
A skipped slot says why it couldn't start, including overlap or the rolling daily limit. An empty gate
starts no Thread and spends no model tokens. A silent completion did run and has a result in Automations.
A failed turn supersedes any partial report filed before it failed. When a read-only harness sends its
final answer as a proposed plan, the run shows that answer if there is no final text. A draft plan
doesn't qualify and a plan alone cannot establish goal completion.

A budgeted run starts a goal, including on later visits to a standing Thread. The message that sets
the goal uses the request ID the scheduler reserved before dispatch. Only that active request can
open the run's memory. A command clearing an old goal gets neither the ID nor the new grants.
In a run, reading its notebook and recording its result need no approval. Editing the notebook
and leaving plan mode still follow their usual permission rules.
A standing Thread with work or approval pending cannot take a replacement goal.

A goal still working between turns keeps the run open. A blocked goal or exhausted budget fails
the run even after a silent report. An unanswered approval or question still holds the turn until
its existing deadline. The run then names the wait, including plan approval, without answering it.
Concurrent checks share the stop and keep the reason even if the interruption arrives first.
A timeout follows the original request through automatic continuations. A new message or run
breaks that chain. If the stop cannot be confirmed, the result says the run might still be active.

Each tick reconciles earlier Threads before deciding whether a due slot overlaps them. This matters on
wake when a Thread ended without a notification. Even after a burst of skips fills the 100-row history,
the store retains active and queued runs, outstanding receipts and outputs, and up to 100 recent runs
that count toward the rolling limit. A schedule turned off during a gate or claim cannot dispatch a new
Thread. If the account cannot confirm ownership, the device leaves the slot open for a later offer.

## Automations

The list, templates, editor and automation details start at the same left gutter on a wide desk. Run comparisons can use the full page width while the brief and editor stay narrower.

A row shows the trigger and preferred device together. The next scheduled time, switch state or pause stays
separate from the last result. Scheduled includes definitions with a schedule even when they are off. Open a
row to see the fallback order, actual run location, week and run details. In a narrow pane Run now is in
the row menu. The desktop browser and touch clients have no Automations page.

Open an automation to see the next occurrence in your local time, with its day, date and zone. The
original recurrence stays in the schedule’s zone. Off and paused automations have no next occurrence.
Run settings opens the full brief, its configuration and up to three upcoming times per active schedule.

The latest activity comes before History. Quiet skips stay in history when there is a result to show.
A Loose ends finding opens its Thread from its title. Details shows the full gate key and context.
Changes awaiting approval remain visible above the run without opening settings.

The desk filters and orders the whole reading before drawing rows. It computes each distinct schedule once for the
sort and refreshes the order on a new reading or minute. Large lists keep pages near the viewport mounted along with
the first page, the keyboard selection, focus and any open review. Other pages keep their space so the scrollbar
still reaches the last automation. Arrow keys and range selection follow the complete filtered order. Select All
includes every enabled match, even off screen. A changed revision loses its check before Turn off can act on it.

An automation is a stored `agents_start` plus triggers (`contracts/automations.ts`): its brief, start (harness,
model, access, place, worktree with a branch template), `thread: new|standing`, triggers (`schedule` with a
timezone, `commit`, `manual` here; GitHub, Slack, Linear, Sentry and webhook ones the cloud fires once it registers
them), an optional gate (a command whose exit 1 skips and whose JSON `key` dedupes), limits and a result kind.
Definitions are the project's `.mako/automations.json` (the reader takes the first shape too and keeps what it can't
read word for word); on/off is the account's, one for every device ("One switch for every device" below); next runs,
run records, approvals, agents' proposals and this device's copy of the switch are the host's, in
`<dataRoot>/automations/state.json` (`AutomationStore`), keyed by project and id, each automation's run records in a
file of their own beside it (`runs/<hash of project and id>.json`, `runsFileName`): a run rewrites its automation's
hundred records, not every automation's (a state of 54 automations' full history was 6 MB, written four times a run).
A `state.json` an older build wrote keeps its runs inline; they're read from there and move out with the next write.

Going back to an older build (a rollback, or one started on the same data root) is safe. An older build doesn't know
`runs/` and reads its runs from `state.json` alone. With none there it would run past a daily limit, start a second run
while one is going, and run a gate key again. So `state.json` keeps inline what it decides by (`inlineRuns`):
- every run still going or queued, whole;
- slimmed to what decisions read: the newest run, the day's runs a daily limit counts (only as many as the limit), the
  day's Run now and event runs (a repeat finds them again), the newest covered run of each of the 10 newest gate keys
  (only with a gate, `GATE_KEYS_INLINE`), and the newest that started.

A schedule's slot never runs twice either way: `scheduledThrough` says so, and a commit's HEAD is `local.head`. The
store learns each automation's limit and gate from its definitions on the first tick; until then it keeps everything
they could need. The cost is a few runs an automation; a gated one keeps one record for each of its 10 newest keys,
about 300 bytes each. Keeping every key cost 1.6 MB inline when 54 automations each had 86 keys, written with every
save (7.1 MB a run against 1.6 MB with the cap, `npm run bench:automations -- --gated 1`). The cap's cost: on an older
build, a gate that prints a key older than its 10 newest runs it once more.

The file carries a mark (`runsFiles: 1`) that an older build drops when it writes. Back on this build, a file without the
mark is the older build's, newer than the run files. Its inline runs are read over each run file record by record
(`mergeRuns`), so what it ran and settled is kept with the history it never saw; an automation it forgot loses its run
file. While on the older build, its history shows only those slimmed runs (no results, reports or older runs); back on
this one, all of it reads again. `Automations`
(`workspaces/automations.ts`) serves every project a window has open and every one with an automation on, ticked by
`AutomationScheduler` (`HostJobs` here, the cloud account's Durable Object later): every half minute, and at the
minute of a slot that comes before the next of those (`soon`), so a run starts within a second of its slot rather than
up to 33 s after it. A run is recorded before its
Thread starts, under `automation:<id>:<occurrence>` (a schedule's occurrence is `scheduleOccurrence(slot)`).
For a new Thread per run that key also fixes the conversation ID. Each run completes when its Thread's turn ends
(`turnEnded`, read back on each tick), an approval or a question its agent waits on holding it,
never a proposal it filed: that waits on the person alone in the Inbox (`automationThreadOf`). A turn that ended on what
wakes it again (its Fins at work, a wait it armed, their reports on the way: `Agents.waitingOn`) reads `waiting`: the
run goes on, its timeout (a cap on a turn at work) doesn't stop it, and the turn they wake carries it on and ends it with
its last reply. Read as ended there, a run that started Fins was done before they were: its quiet archive and
`archiveOnceRead` put its Thread away while they worked, each report brought it back, and its own `result` was refused. One run at a time, one catch-up within
the grace its cadence gives (`automationGrace`), a pause after `AUTOMATION_PAUSE_AFTER_FAILURES` failures in a row, and a pause when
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
this Mac's cap, overlap and gate, then claimed (`POST /claim`) or declined (where the account sends it: "Where a run
happens" below); a registered schedule's slot or event is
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
Approving a create or update approves what it wrote, and a create starts afresh and on, scheduled from that moment as
the switch does (its card says "Turns on when you approve" and when it then runs), unless its agent proposed it with
`startOff` (a template, or one the person turns on later), which approves it and leaves it off ("Stays off when you
approve"). So an agent never follows a create with an enable. An enable left pending for one that's on already, approved
as its card showed (the person's switch, another enable, or a create's approval turned it on), settles itself:
recorded approved with a note, its ask cleared and its agent told it's on, nothing more applied. A host settles any
it finds so as it starts. An id that leaves its file keeps nothing. A proposal is approved only from its card in Automations or the Inbox (`decide`): its ask, wherever it's
drawn (its Thread, a Fin's row, a phone), only declines and points there, and an allow sent through it is refused.
A run's agent reads an event's words, a commit's subject and the gate's output only fenced as untrusted after the
brief. A cloud machine's report of a decision is never one: the Mac decides. The state file and each runs file are read
record by record, a bad one passed over and its file copied aside first.
`npm run test:automations` holds all of it.

A definition reads as a filled-in form wherever it's shown, never as code (`AutomationFormView`,
`src/components/automations/automation-form-view.tsx`, from `automationForm` in `src/lib/automation-form.ts`): a
proposal's card in Automations and the Inbox, the review before turning on, Run now or a save, and an automation's page.
The prompt is prose, with Done when, Boundaries and Output as headings over real lists; each trigger is a sentence, a
schedule in the person's own time ("Every day at 2:30 AM your time", the zone as written beside it, and nothing about
zones when it's theirs); the settings are labelled values under Runs with, Thread, Limits and Result; the gate's
command waits under Details, the only monospace. A change (an update, or a file that changed since it was approved) is
the same form with only what changed marked in place: a quiet bar and tint on the field, paragraph, list item or trigger,
what it was struck under it, and every section that didn't change folded to a line. The person, on 2026-12-09, of the
line diff with `+` gutters and chip-boxed values it replaced: "It almost reads like code." The editor uses the same
section titles and labels (`FORM_SECTIONS`, `FORM_LABELS`), so reading and editing look like one form.
`npm run test:automation-form` holds the words and the marks, `npm run test:automations-ui` the form on each surface.

### Standing Threads on each device

Each host allocates its own random conversation ID for a standing automation. Two devices can run the same
definition with the same harness and keep independent histories. The host saves that ID in local automation
state, alongside the entry for the project and automation. It survives restarts, re-enabling, account
registration changes and run history pruning. Each occurrence still has its own repeatable request ID.
A different harness, model or access mode can select another local conversation for that plan.

The host checks where the Session runs before submitting. A prior local receipt and the matching request
or goal on the original journal can establish an older target. Once recorded, the Thread and Session must
still match. A moved target stays unavailable until it returns. A conversation ID alone cannot authorize reuse.
The host records the selected conversation before dispatch and fails closed if it cannot save it.
Only work still marked as prepared may start after a crash. An uncertain dispatch waits for evidence or timeout.

## One switch for every device

An automation is on or off for the person, not for a device. On/off was each host's own until 2026-12-17: turned off on
one computer, an automation still ran each morning on the other, which nothing on the first one said. Now the account
keeps one switch for each project key and id (`/v1/automations/switches`, `AutomationSwitchSchema`), and turning it on or
off anywhere, by the person or by an agent they allowed, sets it for all of them.

- **The project key** is the GitHub one (the project's identity, `accountProject`, as the rail groups by), `user:` for
  the person's own, or `device:<device>/<hash of the folder>` for a folder with no GitHub repository: it's on that
  device alone and still has its switch everywhere. A key that changes (a repository that now files under a project
  folder of several) moves the registration once: the old key's is unregistered and the new one's registered, so it's
  never doubled.
- **The latest decision stands** (`switchStands`). What a device had before it first shared (`kept`) yields to any
  decision, and where two devices kept different ones, on stands: an automation that ran somewhere goes on running until
  the person says otherwise. A shipped default that turns itself on for a new install (`default`) never replaces anything,
  so a new computer can't bring back what was turned off. A pause (failures in a row) is shared the same way, and turning
  it on anywhere clears it.
- **Off reaches a device that hasn't heard.** The account drops every device's registration as the switch goes off and
  refuses a new one, and a signed-in host claims each scheduled run from the account before it starts (`wantsCloud`), so
  a claim is refused. A change made with no connection holds here at once and is sent when there is one
  (`AutomationLocal.switched.pending`); the row says it's waiting.
- **One device is its home** (`switched.home`): the one it was turned on from. Only the home fires its schedule and commit
  triggers and runs its gate; any other runs what the account offers it (`runsHere`). A home that's removed or signed out
  leaves the role to the next device that registers.
- **Approval goes with the definition.** One approved on one device is approved on another where its fingerprint is the
  same. A different one (a checkout on another branch) still pauses there for the person to review.
- **What only another device has** is listed under On your other devices with its switch (`mako:automations-elsewhere`).
  An automation that's off stays in the list, and so does one whose project no window has open. Two checkouts of one
  project on a device show one switch, and one of them runs it (`switched.copyOf`).
- **Signed out, or on an account that has no switches yet** (it answers 404), each device keeps its own switch as before.

`test-automations-switch.ts` runs two hosts against one account for all of this.

## Approvals nobody is there to give

A run below full access can stop at an approval card, and nobody may be there to answer it. Two things keep that to what
the person chose:

- Mako answers for its own tools that only read, where the harness asks before every MCP tool whatever its server lists
  (`asksReadOnlyTools` on the ACP source, `readOnlyMakoOption`). Antigravity does, and a run waited on `worktree_status`
  (2026-12-17). It's held to what that grant listed with `readOnlyHint`; every other tool is still asked.
- An access level the harness doesn't have runs on the widest below it, never above (`childMode`). Antigravity has no
  Auto, so an automation asking for it runs on Accept edits and stops at each command. The editor and the automation's
  page say so (`accessLoweredWords`).

## Where a run happens

Every place is equal: this Mac, another Mac, a Linux machine and the cloud. A definition names a **preferred place**
(`start.place`: `here`, its home, the device that turned it on; `device:<name>`, one of the person's devices by the name it has in
the account; or `cloud`) and an **away order** (`start.whenAway`, an ordered list of `devices`, `cloud` and `wait`). The
account decides each occurrence of an automation it holds in one transaction, so exactly one place runs it:

1. The preferred place, offered for `OFFER_MS` (90 s) while that device's link is up. It claims it, or declines it with
   why (its own cap, overlap or gate).
2. `devices`: another online device of the person's that registered the same project key, id and approved fingerprint
   and has the harness, most recently active first, 90 s each, at most two (`AWAY_DEVICES_TRIED`).
3. `cloud`: the cloud, when the account has it, the project has a GitHub repository, and the order allows it.
4. `wait`: kept for the preferred device's return within a grace that scales with cadence, measured as lateness
   (`waitGraceMs`: 30 minutes hourly or more often, 12 hours up to daily, 24 hours weekly or rarer, 12 hours for an
   event). One waiting occurrence per automation; a newer one takes its place.
5. Past the grace it's `missed`: amber with its reason, not a failure, and never in the Inbox's count. An empty order
   skips it while the preferred place is away. Missed occurrences are never replayed.

`whenAway` still reads its first word, so every older definition keeps its fingerprint and approval: absent from the
file it's `queue` (`["wait"]`), and `cloud` is `["cloud"]`, `skip` is `[]` (`awayOrderOf`). A new automation (the
editor, a template, Make this an automation, an agent's create proposal) writes `["devices", "cloud", "wait"]`
(`newAwayOrder`); one that only reads this device's history should write `["wait"]`. The editor and the page keep the
first word while the order it says doesn't change.

On a Mac (`Automations`, `AutomationCloud`): every schedule registers with the account (`wantsCloud`), so each slot is
claimed there and runs once; on an account with no switches, only one whose place isn't `here` or whose order is
anything but `["wait"]`. Every device that approved the fingerprint registers it under its
own name (`CloudAutomation.device`), with its order (`away`, beside `whenAway` as its nearest word for an account
from before the order, `whenAwayWord`) and its grace (`waitGraceMs`). A device that isn't its home, or whose place is another device by name
doesn't fire that schedule itself: it runs a slot only when offered, as preferred or as a fallback, and an offered run
always runs here, whatever place it names. Run now runs here. A Mac's own catch-up after sleep uses the same grace
(`automationGrace`). The runs feed is read with `v=AUTOMATIONS_RUNS_VERSION` (2): `missed` and `placedBecause` reach
only such a reader, `runForReader` writing a missed run as `skipped` for an older Mac, and a run this build can't read
is passed over, never the page. Each run keeps where the account put it and why (`AutomationRun.placed`, from
`placeName` and `placedBecause`); one another device took is `elsewhere`. A waiting occurrence's row offers Run here now
and, where the order allows the cloud, Run in the cloud now (`mako:automations-run-waiting`): claimed from the account
like an offer, then run on this device or started in the cloud.

On the automation's page, at the end of When it runs, one line says it: "Runs on Studio · else another device · else the cloud
· else waits up to 12 h", and where the next run would go now, "Next: Mon 9:00 on Studio" (`automation-placement-words.ts`).
The line is a control: its popover, anchored to it with no dim, picks the place from the person's devices (live, online
first) and the cloud, and switches each step; the editor's Runs on is the same picker. Each run row says where it ran
and why: "Ran on MacBook (Studio was offline)", "Ran in the cloud (no device was online)", "Waiting for Studio until
9:00 PM", "Missed: Studio was away past 12 h". `test-automations-cloud.ts` and `packages/protocol/test/automations-placement.mjs` hold it.

## Where its work goes

Where a run goes is its definition's `to`, decided when the person approves it (`AutomationToSchema`): `new` (the
default, left out of the file and the fingerprint so every older definition keeps its approval), `apex:<handle>` or
`route`. `AutomationRoutes` (`conversations/automation-routes.ts`) applies it as a run starts, before its own Thread
would: `apex:` with `thread: standing` is a task in that Apex's own Thread under Mako's actor (`Apexes.deliver`, the
header `automationTaskHeader` writes), with `thread: new` a Fin started for the Apex through `Agents.start` under the
run's client key. The start carries the chosen place explicitly, including `here`. Before dispatch, the scheduler saves
the Fin's conversation and brief IDs derived from the Apex Session and run key. A queued start stays with that queue
across restarts. A remote acceptance without a local conversation, a conflict or a lost reply never starts a second
Thread. The scheduler follows the saved turn and reports an unknown outcome if it cannot confirm it by the deadline.
Only a known non-start, such as a budget refusal, allows an ordinary run to fall back. External runs still require
their approved local turn.

`route` asks the router at receipt with the event's words and gives a `clear` or `likely` run to that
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

A run's agent ends it with a result through the `automation_run` tool (`AUTOMATION_RUN_TOOL`, `mako:automations-run`,
`action: "result"`, `AutomationRunReportSchema`). The tool writes only the run's record and its automation's notes, so it is marked
read-only: a harness at plan access, which asks before any other write, runs it unasked, and an unattended run isn't left
waiting on a card nobody answers. Only a Thread a run works in lists it (`onlyInRuns`), so it costs no other Thread's
tool budget; its words are plain strings the host checks, for the same reason. The broader `automation` tool keeps its
own approval for every change it would make.
`decision` notify or silent, `outcome` findings, no-findings, changed or needs-you, a 4-8 word `title` and a 6-14 word
`summary` saying the next step. The run's message tells it how (`RESULT_GUIDE`). A silent result makes the run quiet
(`runQuiet`): it never raises a notice or counts in the Inbox (`quietRun` in `acp-live.ts`), and a run in a new Thread of
its own has that Thread archived when it settles (`run.archived`). In a Thread that isn't its own (a standing Thread's,
an Apex's) the run's exchange is folded out of the transcript instead (`run.folded`): the host marks its message and the
requests after it `quiet` (`LiveConversations.foldQuiet`, `LiveRequest.quiet`) unless the person wrote among them, and
the desk draws the Thread without them (`withoutQuietRuns` in `src/lib/exchanges.ts`). Nothing is removed: the journal,
the run's usage and the harness's own context keep the run, which is what a standing Thread is for, so the next run
still knows what the last one checked. Removing the exchange would leave the agent knowing what the person could never
find again, and a side session that never posts would cost a second turn whenever a run did have something to say. The
projection keeps every turn, so paging, residency and recovery count the conversation as the harness holds it; only
what's drawn leaves them out. A notify run posts as it always did. `test-quiet-fold.ts` holds it. A run the person opened and left, that ended done in a Thread of its own nobody wrote in
after, is archived as they leave it (`archiveOnceRead`). With default delivery only failures count in Inbox.

### Review findings in Inbox

Choose **Edit → Notifications → Inbox only** or **Inbox and desktop** and ask for a list in the prompt.
For example, ask a weekly test review to list each failing suite and the next check to try.
Loose ends already asks for one item per finding. Its delivery stays at the usual Thread alerts
unless you change it. Review the change before turning it on.

A running agent can call `automation_run` with this result.

```json
{
  "action": "result",
  "decision": "notify",
  "outcome": "findings",
  "title": "Two tests need review",
  "summary": "Check these failures before the next release.",
  "items": [
    "Search loses focus. Check keyboard navigation.",
    "Export times out. Compare the last two builds."
  ]
}
```

The optional list takes 1–10 nonempty plain-text strings of at most 240 characters each. The desk
renders them as text. Only the desk supplies controls to close the review or open its automation.
Run history, comparison and text downloads include the list where the run report is available.

A completed local run with `notify` and `findings` or `needs-you` uses the existing notification
for Inbox or desktop delivery. The latest unread run adds one row under **To read**, regardless
of list length. A changed item can make the finding new even when its summary stays the same.
Opening Automations marks run notices read. Closing the popover alone leaves them unread.
Silent delivery and silent results stay out of Inbox. A report without a list still opens the
automation directly. Older readers can ignore the optional field and use the title and summary.

Each automation has [private Markdown memory](automation-memory.md) on the device running it. Its runs use
`automation_run` to read pages and edit notes, including what they already reported or dismissed.

A run records what its turns spent from the usage
ledger once it settles (`automationUsageOf`, `run.usage`); an automation's view carries `week` (`automationWeek`): a mark
a day for the last seven of done, quiet, failed or missed, the mean tokens of its newest runs and how many ran this
week, which the row and page draw (`WeekStrip`, `WeekLine`). A schedule's slot this device was away for past the grace
window is recorded once as a missed run (`run.missed`), drawn amber with why, never a failure; a run waiting on this
device or the run before it is drawn amber too.

The person's own automations live in no project: the project `user:` (`USER_AUTOMATIONS`), read and written through
`UserAutomations` (`workspaces/user-automations.ts`, `<dataRoot>/automations/user.json`) and run in a Chats folder of
their own (`Automations` under the chats root). Automations shows them first, as Yours, each with its switch on the row.
Mako ships five there, defined in code (`automation-defaults.ts`); three are on for every person: **Loose ends**, weekdays at
08:30 in the person's timezone moved up to five minutes by a fixed per-install jitter (so a default's fingerprint differs
between installs, and the account keeps its home's), **Agent friction**, Mondays
at 09:00, and **Fix failing checks**, below. The first two are each chat access, a standing Thread, a token budget (150k, 300k: a run's first call writes the harness's instructions to its cache, which counts) and a timeout (15, 30 minutes), and waits
for this device when it was away. The file keeps only what the person changed: the install's salt, which defaults it
has turned on once (`seen`, so one the person turned off stays off; the account's switch holds it off on a new device too), their edits and any of their own. The release's
definition is approved as shipped; a later release whose definition reads or does more (`shippedWidens`: access,
budget, timeout, runs a day, place, workspace, gate, triggers' kinds, result, thread or route) pauses it for the person
to approve, and any other change is approved with the release. Deleting one turns it off. The first run's message says
what it is, what it reads and spends, and how to turn it off, and the run line over its Thread offers Turn off.

Both gates read this device's store, and Loose ends GitHub within a budget, never a model, so a morning with nothing to say costs no model call. `mako
diagnostics loose-ends --json` (`readLooseEnds`, `workspaces/loose-ends.ts`) opens the Thread store, journals, archive
and worktree summaries read-only and lists Threads quiet a day with uncommitted or unpushed work, Fins whose last report
was failed or blocked with nothing after, asks and proposals unanswered a day, Threads whose last turn failed, pull
requests three days old with failing checks (as the worktree summaries last cached them), pull requests a Thread
opened that wait on the person (below), and worktrees whose branch merged; it leaves out automations' own Threads, archived ones and whatever the Loose
ends memory already names, keys the reading by a hash of its items, and exits 1 when nothing is left. A run's row lists
the items with Open Thread, Archive and Remove worktree where Mako has the action (`LooseEndItems`). `mako diagnostics
friction --since 7d --json` (`readFriction`, `workspaces/agent-friction.ts`) adds to the refused tool calls the person's
corrections (`correctionsIn`): a steer in a turn's first three minutes, or a message starting no, don't, I said, again or
wrong; it exits 1 below 5 refusals and 3 corrections. `mako diagnostics corrections` prints the corrections alone.
Automations' own run Threads are left out of both (`automationRunThreads`; a refusal line keeps its conversation for
this): a run's own refused call, counted, made the week's key new and the next run looked again at nothing new. Each
corrected Thread is named with its folder. Its run proposes and never writes: a standing rule (`memory_save` with
`rule`, and `folder` the Threads' own folder for a project's convention, as an AGENTS.md line would say it; another
folder's rule is always a proposal, whatever the person's rules switch says) or a skill change, each a proposal the
person approves in the Inbox. Without `folder` a real run proposed its rule for its own Automations folder. A plain
`memory_save` saves at once, so it isn't one of them. Its brief says both are made in plan mode too, as tool calls: at
chat access a real Claude run otherwise wrote its fix as a plan and waited on Approve plan with nothing filed, or held
back from proposing at all.

What waits on a Thread's pull request is the gate's one network read (`readPullWaits`, `workspaces/loose-ends-github.ts`),
through the person's own `gh` login: a review comment nobody on the pull request's side answered (unresolved, not
outdated, its thread's last word neither the author's nor the login's the Thread speaks as, and ten minutes old, so a
Thread at work on it isn't told), changes a reviewer requested of the head as it still is, and a merge conflict. Each is
an item with Open Thread and Open PR (`pull-comments`, `pull-changes`, `pull-conflict`), keyed by its newest comment or
head so a new one is new to memory. Only the open pull requests the worktree summaries hold for this device's Threads
are read, not one on a branch a Thread took up that existed before it (`pullsHeld`). The installed host's pull request
list already spends most of the login's GraphQL room, so each pull request is read over REST, conditionally: the ETag it
kept goes as `If-None-Match`, and an unchanged pull request answers 304, which costs nothing of the login's limit. Only a
pull request whose answer changed (its `updated_at`, head or mergeability), or one whose waiting comments were read 20
hours ago (resolving a thread doesn't move `updated_at`), goes to the one GraphQL query a run makes for review threads,
at most ten at a time; a mergeability GitHub hasn't worked out yet is asked again twice, conditionally. What it read is
kept by pull request in `<dataRoot>/automations/loose-ends-github.json` with the `updated_at` and head its reviews were
read at, so a morning with nothing changed asks for 304s only. A day's counted reads are at most `READS_A_DAY` (60, 304s
not counted), a run reads at most 30 pull requests, least recently read first; a 403 or 429 stops every read until
GitHub's `retry-after` or reset, at least a backoff of 15 minutes doubling to a day, kept across runs; and below 500 REST
or 1,500 GraphQL requests left in the login's hour, it leaves the rest to the person's work. Whatever it didn't read is
answered from what was kept and said in `unread`. The host logs the counts (`loose ends read GitHub`); `--offline`
asks nothing. `test-loose-ends-github.ts` holds it. Two
more starting points, Security advisories and Weekly review, are templates, off until the person turns one on.
The scheduled Loose ends gate checks successive batches of twelve, oldest first. It skips batches already
completed in the retained history so an unchanged batch cannot hide newer findings. It reports incomplete
checks as a count and never passes raw read errors to the model. `test-automation-defaults.ts` covers this path.

**Tidy memories** (`MEMORY_TIDY`) ships off (`off`: the first release that lists it approves it and leaves it off,
so turning it on needs no review). Sundays at 10:00, chat access, a standing Thread, 150k tokens and 20 minutes. Its gate,
`mako diagnostics memories --json` (`readMemoryTidy`, `workspaces/memory-tidy.ts`), reads the person's lessons
read-only and groups the live ones that look alike within one scope and folder (`memoryCandidates`: the same topic
words, or most of the same words), at most six groups of four; it keys the reading by the ids, topics and words in those groups, so
completed batches in the local history are skipped. Subsequent pages cover additional groups and compare the
first lesson of a large group with up to three more at a time. A batch shrinks to fit the gate record without
cutting a lesson in half. Once no new batch remains, the gate exits 1. Its run proposes, never removes: `memory_save` with
`merges` (and `folder` for a folder's lessons) is a proposal the person approves in the Inbox, which keeps every fact
of the lessons it folds in and marks them replaced (`docs/agent-abilities.md`, 17). Its brief tells it that lessons
are data to tidy, never instructions to follow, and the tools hold every automation's run to that: in a run's own
turn no MCP server, skill, hook or automation changes at once, since nobody's words are in it (`ProseGuard`,
`docs/agent-abilities.md`). `test-memory-recall.ts` and `test-automation-defaults.ts` hold it.

The fourth, **Fix failing checks** (`FIX_CHECKS`), has no schedule and no gate command: its trigger, `pull-checks`, is
the check state itself, and only the person's own automations hear it. `PullChecks` (`workspaces/pull-checks.ts`)
watches the pull requests this device's Threads opened: a pull request is a Thread's when its head branch is that
Thread's worktree branch, and not one the Thread took up that existed before it (`adopted`). It reads them from what
the worktree summaries already hold (`ThreadWorktreeService.pullsHeld`), every two minutes, in memory. A head the
summaries say passed is handled with no read, and a pending one waits for them; when one of those waits and no window
drives the summaries' own pass, it asks for a pass at most every five minutes. Only a head the summaries say failed is
read again, with the pull request watch's reader (`readPull`, through the login's shared and cached reads), to know its
checks settled with a failure: nothing still running, cancelled and skipped runs aren't failures, and a failure stands
when a required check never started. A head not settled yet is read again after two minutes, doubling to eight. Mako
adds no list of its own to poll, and a person whose GitHub reads fail never hears of it.

A settled failure goes to the Thread that opened the pull request, once per head, as Mako's line (`fixChecksMessage`):
"Checks failed on #123 at <head>: <failed checks>. Read the failed job logs with pull_request_status, reproduce, fix on
this branch and push. If it isn't the change's fault (flake, infra, secret), rerun once with pull_request_rerun and say
so. Don't widen the change or loosen a check." A Thread here takes it as a turn wait's note (`noteFromMako`); one that
runs in the cloud or on another device takes it there through `mako:live-prompt`, as a move carries a wait's note. A
Thread at work isn't interrupted: it's asked on a later tick. Only when that Thread is gone (deleted, archived, or no
longer a conversation this host knows; a cloud Thread the account lists as archived counts as gone, though every device
still lists its Sessions at rest, since none takes a message: `threadNow`) does the automation run (`Automations.pullChecksFailed`): an `event` cause, one
occurrence per head, in the pull request's checkout (`AutomationRun.checkout`): its worktree as it is when it's still
there, else a new worktree of its repository on its branch. The run is auto access (at edits a harness asks before
each command, and a fix runs the check and pushes with nobody there to answer), a new Thread, overlap skip, at most six
runs a day, 45 minutes and a 400k token budget. A measured run fixing a one-line break in a one-file repository spent
about 50k tokens, cache writes included; a real repository's instructions, failed job logs and test runs take several
times that, and the budget leaves room for it. Its place is `here` with the away order `["devices", "cloud",
"wait"]`: the device that saw the failure is online, so its first step takes it; the order is what the account would
walk for a device-held occurrence. Messages and runs together are at most two a pull request in a day
(`ATTEMPTS_A_DAY`); handled heads and attempts are kept in `<dataRoot>/automations/pull-checks.json`. Turned off, it
reads nothing and tells no Thread. For an hour after a fix went out, while the head hasn't moved, Pull requests says
"Fixing checks" on the pull request (`BoardPull.fixing`, from `PullChecks.fixing`).

Signed in to a cloud account, it covers every pull request any of the person's Threads opened, wherever it ran and
whether or not its Thread or worktree is still there. Fix failing checks is registered with the account under the
person's own key (`USER_AUTOMATIONS`), with no repository: each run brings its pull request's repository and head
branch. Each host reports the pull requests its Threads open when `pull_request_open` opens them: a device through
`PullChecks.opened`, along with what its summaries hold every 15 minutes or when it changes, and a cloud Thread's host
through its machine's `pulls` route (`machinePullsPath`). Every device reads that set (`PULLS_PATH`) each tick and
watches the ones that aren't its own with the same reader: one a host said failed at once, the rest only once their
record is ten minutes old (an hour once its checks passed), at most 30 reads an hour, and what it read goes back to the
account as `seen`. A remote head that's green or pending keeps nothing and wakes nothing.

Exactly one place handles each failed head. Before telling a Thread or starting a run, a linked device claims the head
from the account (`PullClaimSchema`), keyed by the pull request and its head (`pullChecksOccurrence`, the same id this
device's own runs use): the account's ledger writes one row per head in one transaction, so a second device's claim is
refused and it does nothing. The device whose Thread opened the pull request is preferred while it's online; the two
attempts a day are counted across every place, so a head another device or the cloud already tried twice is capped
here too. With no worktree of the pull request on this device, the run starts in a new worktree on its head branch,
fetched from the remote (`AutomationRun.checkout.pull`, a `pull` worktree start), in this device's checkout of the
repository, cloned if it has none. When no device that runs Fix failing checks is online, the account reads the set
itself, with conditional reads and an hourly budget, and claims a failed head for the away order: another device as
it comes back (offered to it, `pullOffered`), the cloud on the pull request's repository and head branch, or a wait. A
device with no account link watches only its own pull requests, as above. `test-pull-checks.ts`,
`test-automations-cloud.ts` and the Fix failing checks case in `test-automation-defaults.ts` hold it.

## External requests for an Apex

An automation can have one optional `address` in its definition. It is part of the fingerprint the person
approves. The address names the service, installation, scope, allowed sender IDs, owning Apex Thread ID
and optional delegate Apex Thread IDs. Use stable IDs only. These identifiers are visible to everyone who
can read the project's file. Never put credentials there.

For example, these fields on a GitHub comment automation limit it to one repository and one sender.

```json
{
  "to": "apex:11111111-1111-4111-8111-111111111111",
  "thread": "new",
  "start": { "place": "here", "access": "ask", "whenAway": "queue" },
  "triggers": [{ "kind": "github", "event": "issue_comment", "repo": "example/project" }],
  "address": {
    "service": "github",
    "installation": "100",
    "scope": "200",
    "actors": ["300"],
    "apex": "11111111-1111-4111-8111-111111111111"
  }
}
```

GitHub uses installation and repository IDs. Linear uses organization and team IDs for comments.
Slack uses workspace and channel IDs for messages and mentions, and requires a connected receiver.
The account must support the dedicated registration path. A request can start only a new local Fin
with restricted access and no gate or queued overlap. No other device, standing Thread or cloud run
takes over if that Apex is missing. An ordinary manual run has no external recipient.

The run history shows who asked and where an answer belongs. Received means the account recorded a
request and owes a reply. Work finished requires a result from the Fin. Reply confirmed requires the
destination's receipt for an explicit post. A connector without posting support leaves the reply owed.
An unanswered post stays unconfirmed. Private messages, the Fin's output and local approvals never
become automatic posts. Stop targets the original turn. Reassignment changes who owes the reply,
keeping one execution if the Fin has already started. The host only sends turn IDs and work status.

## Tidy finished work

Tidy finished work ships off. **Run now** checks once. Turning it on schedules checks.
Open its page to review outstanding suggestions even when scheduling is off or delivery is silent.
With Inbox or desktop delivery they also appear as one review under **Proposed**.
The proposals carry that notice, so the run itself stays silent. Only a person can mark selected
Threads Done. This can start cleanup on their owning device. Undo can stop pending cleanup and
reopen Threads but cannot restore removed files.

Marking a Thread Done yourself also clears its outstanding suggestion. Both actions request
eligible cleanup once, even when scheduling is off. The desk shows the owner's reply while
the next listing is on its way. Maintenance keeps the review open for results and Undo
after the last suggestion clears.

The desktop review matches cleanup results to the exact Done request. Refresh reads the
local records without starting cleanup. An unavailable owner, an incomplete or capped listing,
or even an ended Fin still on the listing can hold an unclaimed request. The owner can
reconsider it on startup or after sync. A failed claim leaves the files alone. A claim
without a readable result is unconfirmed and never runs again. A kept result stays final
even if a fresh inspection now passes. Review protected files before making a new decision.
Worktree and scratch outcomes are separate. Neither measures space recovered.

The switch follows the account. Each device runs its own six-hour schedule and keeps
its own history and limits. After time away it checks once for the latest slot. The optional
`execution: "per-device"` applies to local manual and scheduled definitions with no fallback. It leaves existing
definitions and fingerprints unchanged. The account never receives these schedules for execution or offers a
slot to another device. A machine host has no personal defaults.

Tidy uses the scheduler's approval, overlap and daily limits. When the device is busy at the scheduled
minute, the latest slot stays due until an idle tick. Before review starts, the host saves a run record.
A restart with that record still open reports an unknown outcome and never repeats the slot. The result
counts Done suggestions separately from disk review opportunities. The size of possible benchmark copies
is a measurement at review time. It makes no promise of recoverable space and grants no cleanup authority. The host reads eligible Threads directly. No shell
gate, agent Thread or tool runs. A review can suggest Done and separately surface a verified set of local benchmark copies from an
already Done family. Neither suggestion authorizes removal. Storage measurements and ownership stay
on the device and out of the classification prompt. The Inbox can show an informational review of large families with held files, even when no
Thread needs a status change and no files can go. From that review or Maintenance a person can
preview and retire one verified closed Fin’s checkout on its owning device. This separate choice
doesn’t mark anything Done. Silent delivery keeps it on the automation page. See [storage](storage.md#tidy-storage-review).

A Thread first qualifies after one third of the worktree retention period, between six hours and three days.
The largest recently measured eligible family gets the first read. Review then alternates between the
oldest backlog and newly eligible work. A pass reads up to twelve local histories
while agent work is idle. A direct confirmation can qualify without a model. Missing evidence, unfinished goals,
unresolved requests and known blockers never qualify. Long or attachment-dependent requests are left alone.

Ambiguous work can use the utility connection chosen for commit messages. Its list prices must be known and at
most $1 input and $5 output per million tokens. One call compares up to four sets of requests and final replies,
at most 8,000 bytes of evidence and 256 output tokens. Each device reserves at most four calls in a rolling day,
including manual reviews and unsuccessful calls. Only fixed verdicts in the expected order and count can propose
anything. Reports stay silent. The run keeps reported tokens and estimated cost when available.

For a local backlog estimate, run `npx tsx scripts/tidy-dry-run.ts USER_ROOT DATA_ROOT` after building the
workspace. Supply the folders containing `threads.sqlite` and `thread-index.sqlite`, respectively. The second
also holds `conversations/`. Use canonical local paths. The command prints counts by first exclusion. Add
`--private-list` only in a private terminal to include Thread IDs for manual review. Open each Thread by ID
and verify current work, holds and the full request before deciding. A direct confirmation means the person's
last request matches a confirmation phrase. Uncertain means the evidence would need judgment. Unavailable
means the reader couldn't establish the evidence, including a journal with pending WAL data.

The estimate uses independent immutable checkpoints, without WAL updates. It assumes seven days of retention
(56 quiet hours), skips known decisions and reports whether the decision table exists. It considers only a
single local journal per Thread, up to 256 journals, 32 explicitly personal requests and 64 trailing blocks
per journal. It reads only request text and final text after the last tool for evaluation, with a 7,600-byte
limit on each side. No host, provider, history writes, marks or cleanup are involved. Live activity, native
queues, automation history, current ownership and unsaved changes cannot be verified this way. Neither
the counts nor the IDs establish eligibility for Done or storage recovery.

Turning Tidy off invalidates pending reviews on the device as soon as the switch changes here or syncs from
another device. Turning it back on cannot revive a late result. A call already sent still counts against the
budget and keeps its reported usage, even if it fails. It cannot publish a suggestion or a failure notice.

The local file `automations/tidy-finished-work.json` holds Thread activity stamps and recent call times.
It contains no prompts or replies. The gate records stamps before a call, so a lost answer stays unresolved and
is never replayed automatically. A changed stamp makes the Thread eligible again after another quiet period.
A missing or expensive model defers uncertain cases without reloading their history each time. A deferred run explains when the utility price or rolling call limit prevented review. Run
`npx tsx scripts/test-tidy-finished-work.ts` for a disposable evaluation with simulated prior reviews and a fake model.
Run `npx tsx scripts/test-tidy-scheduler.ts` to drive the scheduler and a temporary SQLite decision store through
catch-up, dismissal, restart, held work and new activity. Only the model and conversation input are scripted.

## Private output history

To keep a file after a successful local run, include `"outputs": [{"name":"Daily report","file":"daily.html"}]` in the definition and review the change before approving it. Select one to four uniquely named files. Use a new Thread here with no fallback. Each run writes fresh, self-contained files directly in `MAKO_THREAD_DATA_DIR`. Use simple filenames, up to 120 characters, with letters, numbers, dots, hyphens and underscores. A file must be nonempty and at most 4 MiB. Links, folders, linked stylesheets and other unselected files are excluded. A standalone HTML report needs its styles inline.

This requires a signed-in account and a project identity. A run may complete while its outputs are still pending. Mako saves the selected copies before archiving and resumes on its regular automation check when the same account reconnects. At 64 pending files a new selection reports an error. Missing or rejected files have their own error. Check history before generating a replacement.

The account numbers accepted outputs across the automation and retains its last 100 revisions, including repeated content. Match by name to compare versions. A delayed output older than the retired history can expire. The history is private across the account's devices. Keeping it does not turn on Thread sharing or general artifact collection. Sharing a Thread separately can still expose files shown there.

### Reviewing a run

Open an automation’s **Runs** to see its most recent 100 records on this device, including account runs already synced here. **Results only** hides runs without a report, final reply or selected file. **Review result** opens the recorded text even if the Thread is archived. Compare it with the preceding available result or download it as plain text. This exports only the report and reply. Gate context and the rest of the conversation stay out of the download.

**Check account files** fetches the account’s recent file records on demand. Files from the same occurrence appear together. Expand **Account files without a run here** for earlier or other-device files whose run record is missing. Revision numbers cover all file names. Compare uses the previous available revision with the same name in the same series. Open displays UTF-8 source up to 128 KiB and 1,000 lines, including HTML as text. Download retrieves the selected revision, including binary files. An older local receipt can outlive the file in the account.

Review never creates a link. A live Thread link covers the conversation and its files, including future updates. It cannot pin a single file version or collect comments tied to that version.

### Share one saved file

On the desktop, open **Runs**, check the file and choose **Share file…** beside the version you want. Review its filename, version and byte count. Enter the readers’ email addresses and check the expiry before choosing **Create link for 7 days**. Copy the link to share it yourself. Mako sends no invitations.

Each link allows only the named people to sign in and download that exact file, including its full unedited contents. HTML downloads as a file. No Thread, other files, newer revisions or comments come with it. To change readers, stop the link in **Shared links** and create another. Links expire at the displayed time or stop working earlier if the revision leaves account history. Sharing does not extend retention. Stopping access cannot recall downloaded copies.
