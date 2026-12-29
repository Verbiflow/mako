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
under its own grants. A missing or stale source remains unverified. The fixture checks the
round trip of a synthetic pointer only. It has no transcript reader.

## Desktop consent

Open **Thread messaging** from a local project in the desktop app. Choose the sending and receiving
Threads and allow that direction. To allow replies, add the opposite direction too. Opening a project,
reading its memory, claiming a path or starting another Thread gives no one permission to send.
The collapsed section makes no enrollment calls. Only an enrolled Thread gets the peer tools when
its harness lists them. Calls require full access on the local Sessions. A harness that caches its tool list takes
changes on the next message when safe to resume. A provider with background work, or one that
cannot resume, takes them at its next launch. Revocation blocks calls immediately.

For another desktop, first pair it in Settings and allow its Threads there. Select the same sender
and recipient in the same direction on both desktops. Each list starts with the account's existing
published placements and the local project roster. A different account, Session or generation
cannot inherit an approval. A folder without a portable identity can still use local messaging.

**Revoke all for this project** withdraws this desktop's consent immediately, including for open tool
connections. It needs no remote listing or acknowledgment. The other desktop can remove its own
permission independently. Re-enabling starts a fresh local mailbox. Old messages stay in the
previous mailbox and cannot be read under the new approval. Move a Thread or change its Session
by revoking the old grants and choosing the new placements on the affected desktops.

## Host interface

Bind one MCP connection to one authenticated Thread. Supply `registerProjectPeers` with the mailbox
and an authority whose `caller()` returns the current account, project ID, enrollment generation and
Thread ID, or nothing after revocation. Its `read(threadId)` takes the same snapshot as
`projectCoordination.read(threadId)`. Its synchronous `canContact(from, to)` checks the direction of
contact against current permissions. The registrar checks the original grant before and after the
asynchronous read. Discovery and sending check outgoing permission. Reading checks incoming
permission. The mailbox separates mail, retry records and checkpoints by account, project and
enrollment. Each host gives a new enrollment its own random generation. A directed grant matches by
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
- Read `project_inbox` at a work boundary. Pass its cursor as `after` while `more` is true, even on an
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

The desktop stores grants under its own data root in `project-mail.json`. A revision guards edits
against stale windows, including an approval arriving after revocation. The local desk method
`mako:project-mail` is unavailable through the gateway and never replayed. The mailbox opens on
demand and closes with the profile. API runs, machines and fixture hosts receive no grants.
Each sender can use 4,096 distinct keys per enrollment on each host.
When every message is unread, further keys return `full` and existing keys still settle.
Direct mail observes the same byte limits and backpressure as local mail.

## Paired desktops

The account list grants no contact by itself. Both hosts must allow the
direction, have a full-access local Session and see both current placements on the account.
Each sender signs the request for its target. Discovery asks the target before sharing its
title and joins the answer to the existing claims. Neither a new project nor an unpublished
Session is published by this process.

Only the route lookup goes through the gateway. The peer call needs a direct connection,
because a gateway queue can retain request bodies. A disconnected device cannot accept new
mail. Reading a page checks its senders again and gives no cursor on a failed connection.
An empty page contacts no other desktop. There is no background delivery or automatic wake.
A move leaves existing mail on its original device. Cloud machines and local-only scopes
have no cross-device grant. Older hosts without this call cannot accept a delivery.

Run `node_modules/.bin/tsx --tsconfig tsconfig.scripts.json scripts/test-project-peer-link.ts`
for two isolated host method tables with simulated account placement and trust. The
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
