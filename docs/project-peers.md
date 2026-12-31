# Direct project mail proof

Run `node_modules/.bin/tsx --tsconfig tsconfig.scripts.json scripts/test-project-peers.ts`.
The focused test starts an in-memory client and server and opens
a disposable SQLite database. No model runs, no provider selection changes and no real account is required.

An image tester searches `project_peers` for the renderer's claimed path before starting duplicate work.
Results match the Thread ID, title or claimed path. Pass `next` as `after` for more matches.
The tester sends the failing case to that one owner with `project_send`. A useful message names the
source and revision so the owner can verify the evidence with its own access. Both Threads can have
different parents or no parent. The sender cannot steer, forward the person's words, answer a question,
delegate work or grant access. Each Fin still owes its own parent the result. Small tasks stay solo.

Where project retrieval is available, send the exact JSON serialization of a search hit’s
`source` as the evidence text. It names the project, optional Thread, artifact, revision and
kind. The recipient can request a range with `thread_read({sources: [{...source, start: 0, end: 120}]})`
under its own grants. A missing or stale source remains unverified. The history test in `scripts/lib/project-history.ts` carries a pointer through a notice and
checks retrieval after a change of project, loss of connectivity and revocation.

## Desktop permissions

Full-access Threads in the same project can exchange messages in either direction by default.
A new Thread needs no setup. Project memory works independently. Opening a project and listing
tools make no peer requests. A normal prompt checks the recipient index before looking up members.
A desktop without a mailbox creates none for a prompt.

Open **Thread messaging** in the desktop project view to turn messaging off for this project,
account and desktop. This takes effect on open connections and survives restart. Turning it
back on starts a fresh local mailbox. Saved one-way restrictions still apply to the original
Sessions and placements, even after switching off and on. A previously revoked project stays off.

A paired desktop also needs the same account, a portable project identity, current published
placements and existing device permissions for the Threads. Both desktops check their own
permissions on each exchange. Neither can enable messaging on the other. A project with only
a local folder identity can use local mail. Direct messages never wake a Thread.

## Quiet mail at the next turn

A project Apex works in its own conversation. No router or extra turn is involved. Use
`project_send` once for evidence, a blocker or a resolution another Thread needs when it next
works. Keep progress in the inbox. Use `agents_send` when the current turn needs steering
and `agents_report` for the result owed to a parent. Avoid sending the same finding twice.

A prompt carrying Mako’s note can include up to three addressed local excerpts.
Progress stays in the inbox. A line names its sender and topic and includes up to
512 bytes of the message before an ellipsis. Peer claims give no instructions or permissions.
A sender can include a short source reference. A stopped
or idle recipient waits until its own next prompt. No notification or wake is scheduled.

A remote sender requires current permission on both desktops. Ordinary prompts make no
network request for mail. The host groups pending entries from outside the local roster into
one reminder to use `project_inbox`. This signals that mail may need checking without sharing
a sender, topic, count or excerpt. A local blocker can still appear alongside it. Only the
explicit read checks both desktops and returns available messages.

When a disconnected peer prevents that read, the mailbox marks one pending remote entry
after the requested cursor. The mark survives restart and compaction. The account link
opening or the affected desktop coming back online makes one generic reminder eligible
on the next ordinary prompt. A successful read of the entry or an explicit checkpoint
through it cancels the reminder. Reconnect events never fetch mail, wake a Thread or
advance a checkpoint. The host schedules no retry and caches no remote permission.

Local excerpts use the same access checks as an inbox read. At submission the host rechecks local
access and reserves the whole batch in the existing mailbox before the provider can receive
it. A stale batch is rebuilt. A preflight refusal consumes nothing. If the host stops after
reservation or delivery is uncertain, the excerpts are never sent automatically again.
The reservation survives compaction and restart. It does not advance the inbox checkpoint.
The full messages remain available for explicit recovery and count toward unread limits
until the recipient records the facts and checkpoints.

Run `node_modules/.bin/tsx --tsconfig tsconfig.scripts.json scripts/test-project-notice.ts`
for an isolated project conversation and a Fin in another tree. It reports excerpt bytes,
local preparation time with a fixture roster, unrelated index lookup time and extra wakes.

## Host interface

Bind one MCP connection to one authenticated Thread. Supply `registerProjectPeers` with the mailbox
and an authority whose `caller()` returns the current account, project ID, enrollment generation and
Thread ID, or nothing after revocation. Its `read(threadId)` takes the same snapshot as
`projectCoordination.read(threadId)`. Its synchronous `canContact(from, to)` checks the direction of
contact against current permissions. The registrar checks the original grant before and after the
asynchronous read. Discovery and sending check outgoing permission. Reading checks incoming
permission. The mailbox separates mail, retry records and checkpoints by account, project and
enrollment. The default generation is stable across restarts. Every permission edit rotates it. A directed grant matches by
project and both exact placements. The signed send also carries the recipient generation returned
by discovery, so an intervening revocation and reapproval cannot accept a delayed message.

## What a receipt means

- The host supplies the caller and eligible peers on every call. Credentials and membership never
  come from tool arguments. A claim by an absent Thread cannot add it to discovery.
- A stored message waits for a read. It starts no turn, sends no notification and changes no parent
  report, approval or pending wait. An offline recipient can catch up later. The sender needs the
  authority online to write. If a reply is lost, report the outcome as unknown. Never retry automatically.
  An explicitly authorized retry uses the same client key and exact inputs on the same mailbox.
  Changing the destination or contents conflicts. The journal records each key and message together.
- Consecutive identical progress for one sender, recipient and topic shares one entry. A changed
  report, blocker, resolution or evidence breaks the run. A resolution is only the sender's assertion.
- Read `project_inbox` for full details or recovery. Pass its cursor as `after` while `more` is true, even on an
  empty page if access changed. Every message has a stable ID for deduplication across rereads. The cursor belongs to one recipient in one project. After recording
  relevant facts and open blockers, save the cursor with `project_checkpoint`. After compaction
  the default read resumes there. Use `after: "start"` to recover earlier mail. Reading alone never
  acknowledges anything.

## Backpressure and retention

The mailbox accepts up to 1,024 unread messages for a recipient in one enrollment and
32 distinct retry keys for a single progress entry. Progress stops at 1,000 unread entries,
4,072 sender receipts or 62 MiB. The remaining capacity is for evidence, blockers and resolutions. A sender should reuse its original key
for a retry. A new send returns `full` if either limit would be exceeded or the resulting
SQLite database, including indexes, would exceed 64 MiB. The last limit counts occupied pages across enrollments.
A checkpoint frees unread capacity. It keeps replay history and may grow the database
beyond the admission threshold. Temporary SQLite journal files are separate.

A new operation returns `too_large` for a body over 8 KiB, a topic over 512 bytes, a key
or Thread ID over 256 bytes, or an encoded project scope over 4 KiB. Both refusal results
leave the operation unaccepted. Stop sending on backpressure. Use the existing reporting
path for a blocker. Exact retries and conflicts still resolve at capacity.

When the profile or sender runs out of space, or an acknowledged progress entry exhausts
its retry keys, the recipient host can reclaim acknowledged messages and their receipts.
It rotates a random profile-wide prefix in the same transaction. Unread messages and their
receipts survive. An earlier writer cannot insert retired keys. SQLite reuses released pages.
A profile full of unread messages stays closed until recipients advance their checkpoints.

A response of `retired:<prefix>` means the current request made no delivery. It cannot
tell whether an earlier attempt succeeded. Never rekey and resend an uncertain operation.
For a genuinely new message, start the client key with that prefix and a colon. An older
desktop that cannot decode the reply sees an unknown outcome. No automatic retry occurs.
After a cursor is reclaimed, resume from the default inbox. Explicit replay from `start`
covers retained history only.

## Measurements and limits

In one local run, 186, 471 and 1,000 senders each submitted the same progress twice under distinct
keys. The recipient read 186, 471 and 1,000 entries in 23,809, 60,448 and 128,371 bytes respectively,
including page metadata. Each subsequent empty page cost 76 bytes. These are serialized JSON bytes
before MCP wrapping. The test also pages through 1,000 matches using the MCP client.

The desktop stores permission changes under its own data root in `project-mail.json`. A revision guards edits
against stale windows, including an approval arriving after revocation. The local desk method
`mako:project-mail` is unavailable through the gateway and never replayed. The host reopens an existing mailbox at startup and closes it with the profile. API runs, machines and fixture hosts receive no grants.
Each sender can use 4,096 distinct keys per enrollment on each host.
When every message is unread, further keys return `full` and existing keys still settle.
Direct mail observes the same byte limits and backpressure as local mail.

## Paired desktops

The account list grants no contact by itself. Both hosts must allow the
direction, have a full-access local Session and see both current placements on the account.
Each sender signs the request for its target. Discovery filters by the published title, Thread ID and claims before asking the target
to confirm its current title. A renamed Thread may need a listing refresh to match its new title.
Inbox reads and sends skip the queue and project memory exchange. Neither a new project nor an unpublished
Session is published by this process.

Only the route lookup goes through the gateway. The peer call needs a direct connection,
because a gateway queue can retain request bodies. A disconnected device cannot accept new
mail. Reading a page checks its senders again and gives no cursor on a failed connection.
An empty page contacts no other desktop. There is no background delivery or automatic wake.
A move leaves existing mail on its original device. Cloud machines and local-only scopes
have no cross-device grant. Older hosts without this call cannot accept a delivery.

Run `node_modules/.bin/tsx --tsconfig tsconfig.scripts.json scripts/test-project-peer-link.ts`
for two isolated host method tables with simulated account placement, transport and trust.
The test holds a direct call open and simulates disconnection. Both ordinary prompts must make
zero direct calls and zero listing requests. It also measures CPU time and retained rows for a
synthetic backlog of 1,000 remote messages followed by a local blocker. The
`mako:project-peer` method uses the existing host operation envelope. No new link frame
is needed. The optional recipient generation is inside the existing signed JSON body.
A peer unable to confirm it cannot receive a send. An unknown method fails closed and its replay policy is `never`.

Run `node_modules/.bin/tsx --tsconfig tsconfig.scripts.json scripts/test-project-enrollment.ts`
for stale approvals, independent desktops and multiple projects. The corresponding
`scripts/test-project-mail-limits.ts` checks progress saturation and receipt retention.

After the host build, run `PROJECT_PROOF_PORT=30000 node scripts/prove-project-host.mjs`
with OpenCode available and six consecutive loopback ports reserved, replacing 30000 with the first.
The sealed process uses a local scripted model and a disposable Git destination. It checks the desk
read during dispatch, agent discovery, delivery, project search and revocation.

## Project chat on the desktop

Click a local project name to talk to its Apex. Opening it sends nothing. The first message starts
a normal Thread with an Apex profile. The plus beside the project still starts a separate Thread.
Neither path calls the draft router. Claims, other Apexes and historical matches never choose the
recipient. An explicit address or a direct Thread reply keeps its own destination.

A local draft belongs to the current principal, account and canonical folder. For a signed-in
project with an account project key, the draft also includes that key. The first send reserves it
before launch. An account listing with the new Session lets the owner confirm the reservation.
Two first sends cannot both start it. A competing message stays unsent. Reopen the project and choose **Restore** to append it to the
current draft without replacing newer words. When another device wins, choose **Open local draft**
and then **Restore**. If the owner is offline, **Project details → Project Apex → Open local draft**
uses only this device’s verified account, project and folder key. The composer keeps the words
and files here with sending disabled.
**Back to project** returns to the other device’s conversation without sending anything or changing
its reply draft. The normal outbox checks a lost reply by
request ID. If the original Thread is unavailable, check project details before continuing. The
project does not restore old Sessions, promote existing Threads or change parents.

A folder without an account key stays local. For a shared project the same repository identity
opens the same Thread across devices, even with different local paths. **Link Apex** explicitly
links a preexisting local project Apex without changing its Thread or Session. If two existing
bindings disagree, open them directly from project details. Neither replaces the other.

Opening a shared project reads the account once. Replies check the held binding and the existing
Session route on this device. A remote project reply carries the binding generation through the
normal outbox. The receiving host checks it against the current placement before preparing the
prompt and again before accepting it. Release invalidates that check even while the Session stays
listed. This adds no account call per message. An offline copy cannot queue a project reply. After
an owner restart or cache eviction, reopen the project on its device to restore that check. Open
the Thread directly for steering or changing harness. A changed placement requires
reopening on the new owner after the same Thread and Session have a higher placement generation.
To stop sharing the binding, open **Project details → Project Apex** on the current owner while
its Session is still listed. Choose **Release Apex**, then **Confirm release**. The Thread remains
available directly. This does not stop work, move files or start a replacement.

After release or archive, open the project and choose **New Apex**. This opens the local draft.
Check the text and attachments before sending. Only that send can reserve a replacement, against
the exact release you saw. A later release or another device winning the reservation leaves your
message unsent. Reopen the project to inspect the current owner. The former Thread keeps its own
history. A reservation with an uncertain launch outcome never offers replacement.

When a replacement moves, its original reserving device and release generation stay with the
account binding. The host verifies those values against the conversation ID before accepting
a replacement beside a previous local journal. The current device and placement still decide
who can accept messages. Missing or conflicting evidence never overrides a local journal.

A changed owner or placement invalidates the confirmation. After a lost reply, **Check current owner again** only reads
the current state. Only a confirmed release or archive of the bound Thread frees the binding. Moving or unlisting alone never does. A missing listing, offline owner, older service without
the exchange or uncertain reservation cannot authorize a replacement launch. Only a matching
local journal can finish an outstanding reservation. A reservation without a journal stays held.

Run `node_modules/.bin/tsx --tsconfig tsconfig.scripts.json scripts/test-project-owners.ts` for two
scripted hosts, the account exchange fixture and host timing samples.

The latest decision opens above the input. You can add it and up to three cited findings to an editable
brief for a new conversation. These references grant no file access. Delegation guidance in a brief
is an instruction to the harness. Host budgets, access and stop controls still apply. Project records
and each coordinator's shared notes stay separate.

**Project details** puts requests first, followed by the queue, work in progress, failed runs
and recent Threads. A running Session takes priority over an older failure in the same Thread.
Times show last activity. Open a row to review the request or the run. The three most recent
failures are visible until you expand the list.

Project controls and context sit beside the work on wide screens and below it on narrow ones.
**Saved instructions and memory** shows folder instructions, decisions and lessons on the desk.
**Shared by threads** shows decisions and findings from the project record, with their sources.
Either can be empty while the other has entries.

The host resolves membership
from local Sessions. A historical row alone cannot represent a project for memory or permissions.
A failed memory read leaves the composer available. Permissions load only on opening Thread messaging.

Run `node_modules/.bin/tsx --tsconfig tsconfig.scripts.json scripts/test-project-request.ts` for
the scripted host check and `MAKO_PROJECT_REQUEST_TEST=1 npm run test:workspace-ui` for the mock desk.

### Independent work from the project Apex

The Apex can do the work directly. Use `agents_start` for a Fin it leads. For a separate coordinator
with its own history and Fins, the project Apex can call `apex` with action `coordinate`, the assignment
in `text`, and a stable `clientKey`. Give an exact ordinary Thread ID in `to` to reuse it. Give a
`name` only to create a separate root. The new Thread uses the Apex's harness and launch mode.
It receives the assignment through the usual handoff mechanism. Its reply follows the existing
cross-Thread channel. It keeps its own notes. Only include evidence the recipient can use.

This operation is local. It checks the project, account and access, and refuses archived, stopped,
cold, ambiguous or nested recipients. An older Thread with multiple Sessions remains available
through its direct conversation. No Thread is moved or promoted. A binding change or an uncertain
response never triggers a second send or a replacement Thread. Repeat the same inputs and key to inspect the
receipt after a lost reply, even after restart. The original Session and current access must still
match. A launch identifies the new Thread. Acceptance identifies its request and does not promise
that the work finished. An unconfirmed send requires checking the recipient before any further
action. Inspection never wakes a Thread, resends the assignment or deletes an empty launch.

Run `node_modules/.bin/tsx --tsconfig tsconfig.scripts.json scripts/test-project-delegation.ts` for the
scripted project Apex, an existing Thread, a new independent Thread and its Fin.
