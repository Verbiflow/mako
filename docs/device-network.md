# One device network

Status: design, 2026-12-06, at the person's word the same day: "our device network should be really good regardless
of the device: whether it's cloud, which is basically another device, whether it's remote, whether it's our laptop… I
should be able to launch and move stuff to my remote device from my mobile as well or my Mac." This page says what a
place is, how a Thread starts on any place and moves between any two, what each client shows, and what agents can do.
Each section has a **Today** line and a **Built** line; the PRs that build it are listed at the end and update those
lines.

The account's half of devices (joining, the runtime link, the list) is the service's own design; a Linux machine's setup is [linux-device.md](linux-device.md); what a
move to the cloud carries is [cloud-experience.md](cloud-experience.md). This page names only what changes.

## Words

- **Place**: where a Thread runs. This Mac, another of the person's Macs, a Linux machine of theirs, or the cloud. A
  cloud machine is a device Mako hosts: one place among the others, listed last.
- **Device**: a place the person enrolled (`desktop` or `runtime` in the account's list). A browser, a phone and the
  CLI are clients: nothing runs on them, so they're never places.
- **Owner**: the one place that runs a Thread's Sessions, at a generation (`ExecutionOwner`, `SessionExecution`).
- **Move**: the owner releases the Thread, the destination claims it one generation on. The checkout travels as a
  checkpoint (`MoveCheckpoint`), what's outside it as a carry (`MoveCarry`), each Session as its native records.
- **Keeper**: what records a move's answer, a claim or a refusal, whichever comes first, and gives the same answer to
  every later ask. For the cloud it's the cloud Thread's object in the account. For a device it's the device's own
  Thread store (`ThreadStore.claim` and `refuse`, built since moves were, never used until now).

## 1. Every place is equal

The account lists Sessions. Desktop calls name a conversation, and two independent journals can have the
same conversation ID. The desktop checks its journal's Thread and Session before routing. A matching move
still follows its owner. A conflicting device's listing cannot replace a local journal or direct that device's
forwarded call into it. Each remote desktop Session with a conflicting ID has its own viewer address,
bound to the account, device, generation, Thread, Session, harness and journal. Both desktops need to
recognize these addresses. The owner checks its current listing and sharing permission before dispatch.
A viewer remembers a digest of the conflict so a relist or restart cannot redirect an old tab or attach an
ambiguous draft. It leaves the old draft in place. Display pages, subscriptions and waiting messages still
use the original journal and owner. Two conflicting Sessions on the same publishing device cannot be
distinguished on its event stream and are withheld. A transfer in progress cannot authorize a new address.

On the desktop, opening a listed Thread uses its conversation ID. A project's **+** opens a fresh composer tab.
The destination under the message starts on this computer for a local or prepared project.
When there’s no verified checkout here, the composer waits for a choice before sending. A disconnected
owner keeps its place. Starting on a different device is always explicit.
Only the composer shows the selected model for a project draft, since a local tab can hold a draft
for another device.

The **Drafts** list can reopen several unsent messages in one project, even after their tabs close or
the desk restarts. Each has its own key and remembers the account, project and chosen destination.
Reopening checks the account. Sending checks the selected owner again. A draft saved by the previous
device picker has no verified owner generation, so the person must choose the device again. A pending
start stays with its receipt. Only a definite refusal returns its contents to the original draft.

The desk indexes the rail and local catalog already in memory. At idle it prepares projects at
work first, then those active in the last seven days, newest first. A newer prompt or snapshot counts
even when the last listing is older. Once work stops, the entry expires just after seven days of inactivity. Expiry
only clears that shortcut. All folders, files and drafts stay where they are. Changes to the listing,
account or local catalog discard the index. A click can always read the current listing directly.
This index is independent of checkout preparation. A listed project and a local checkout with the
same path are still separate places. A branch name cannot identify a repository or reproduce unsent edits.

A new Thread on the original device starts in the project the account lists there, even if it has no Git
remote. The desk waits for the owner to confirm its checkout before displaying the workspace. It checks the
account, device, Thread, Session, generation and project again at send. An offline device leaves the local folder
choice available. Only **Choose a local folder** opens the system picker.
A new worktree’s owner includes its project and branch with the start reply so the rail can group it with the
existing Thread immediately. If the account has already listed that Session, the listing takes precedence.
Only a listing supplies a source for another project start. Equal folder names alone never group Threads.

A harness can announce a native session before the device finishes starting it. The device lists the new
journal under its original Thread and Session, adding the native ID once the binding is recorded. This keeps
the selected conversation open through startup. An actual withdrawal still clears it immediately. The
notice says only that the conversation is no longer listed here, since it can still be running on its owner.

While a returning computer is still answering, a panel can refresh the selected Thread even when the
composer is out of view. A failed history request offers a refresh. Only a desk without a history reader
asks for an update.

Signing in lets the account show shared projects and transcripts. Preparing a local checkout
does not give the new computer control of the original. If a private checkout stops because
this computer still needs verification, **Review trusted devices** opens its row under
**Settings → Devices & sync**. Opening the row changes no permissions.

A paired desktop reads Files and Changes on the Session’s current computer, including on Free.
Both computers must be on the verified device list, even when grant protection is off.
The owner checks the published project, Session generation, journal, worktree and device file access.
A transcript or a saved page alone grants no workspace access. If the viewer remembered an earlier
refusal, a fresh confirmation from the same owner reopens Files and Changes even at the same revision.
The owner checks file access again. **Refresh Thread** checks the selected Thread if access is still in doubt.
While access is refused, stream activity and window focus do not retry Git.
If the owner reports a changed workspace, activity stops requesting status for that opening.
A failed window read also waits through focus changes. **Refresh changes** reopens the selected
Thread’s folder so a stale repository selection cannot carry over. A successful explicit status
or repository selection also restores automatic reads. Each call still checks the owner and grant.
Overlapping status reads in one view share the pending answer for the same grant and repository.
Activity during a read schedules one fresh check after it finishes. The viewer drops queued folder
reads when the pane closes. Even a quick return to the same path rechecks the selected owner.
Selecting a repository affects only this view. Make edits and Git changes on the owner.
Worktree diffs use a checked file handle. On Windows, repository selections and previews use the
same path separators as the owner's folder list, even when Git prints forward slashes.
Open large patches and linked files on the owner too.
If the Thread moves, reopen it from the sidebar. An older owner needs an update before it can answer
the optional `host.peer-workspace` read. The operation name is additive on the existing host link.
Unknown calls fail closed. The viewer never retries against a default folder.

### Recent worktree copies

The worktree owner and viewer use the later of the listed activity and prompt times. They include
the exact seven-day boundary and tolerate future times only within the signed request clock allowance.
A paired desktop can prepare a read-only snapshot of a published Thread worktree during the rolling
168 hours since activity. Listing and trust changes drive a single queue, newest first. An unchanged
listing needs no Git or transfer work. A quiet owner stays asleep. Both desktops must allow device
access and have live keys. Only a signed, unexpired files grant for this Thread serves the read.
A missing grant skips the work without asking. A shared place, a move, an unpublished journal or a
project excluded on its owner cannot supply a snapshot.
A shared place or a checkout a copy can't carry is refused in words of their own (`PEER_COPY_REFUSED`): new
activity can't change that answer, so the viewer stops asking for that placement. A new placement (another
folder, branch or generation) is a new entry and is asked again, and a held refusal is asked once more each
hour in case the owner's registered worktrees changed under the same folder. Every other refusal is asked
again with the next activity. `test-worktree-copies.ts` checks both.

The optional inner operation `mako:peer-worktree-snapshot-v1` uses the existing signed
`host.peer-workspace` JSON envelope. Older readers reject the unknown inner operation. No host
method or required wire field changes. The owner checks placement, registered slots, origins and
worktree links, and compares two whole captures. A mismatch defers the revision. HEAD, index and
working file versions remain separate, including deletions and eligible untracked text. Ignored files
are excluded. The copy counts withheld paths without sending their names or bytes. Secret screening
uses the checkpoint rules and held values. Unsupported links, sparse entries and ambiguous paths defer
the copy. At most eight repositories share a budget of 1,000 transferred paths, 256 KiB per file,
1 MiB of distinct content and 1 MiB of manifest per revision.

With a verified local link the owner first proposes each exact HEAD as a base. A Git inventory
uses the optional inner phase `git:<mask>` and the matching second request appends its digest.
An older peer can refuse this phase. Each set bit asks the owner to try the common ancestor
of the Thread and its original checkout in that slot. The viewer cannot choose an arbitrary commit.
A missing base falls back to a bounded full inventory. Every negotiation checks the same HEAD,
slot, origin and live edits. Only changed paths count against the transfer budget with a base,
including unpublished changes and tombstones for committed deletions. Any screened-out edit
defers that revision so a reader cannot mistake older base content for the withheld change.

Git checks its index and working metadata on first use. This includes an untracked-file search
and a bounded 16 MiB index listing. The host opens only the paths Git reports changed. For up
to 16 recent placements, the existing filesystem history can prove that a repository is still quiet.
The host also compares HEAD, the base, origin, index, settings and exclude files. Lost events,
unknown coverage or changed metadata require another Git scan. At most 64 changed names per
slot can be reused this way. Every capture still reads and screens those edits.

The destination verifies every hash before one SQLite transaction publishes the revision. Identical
content occupies one row. A linked project can contribute objects from its approved local repository slots. Both endpoints
check their project settings. Only the project's exact saved receipt and current destination origins
can choose a repository for reuse. A remap or settings change invalidates outstanding reads. The first capture sends
an inventory of eligible Git blob IDs and SHA-256 digests. The receiver verifies every slot and origin,
then checks the requested blobs in those object databases with lazy fetching and transports disabled.
The exact commit can be absent locally. Identical blobs can still serve a new branch or an unpublished
commit. Local edits, the index and branch refs stay untouched. Only hashes from the authorized
placement or matching verified local objects go back to that owner. The second capture must match
the inventory before the owner sends missing content. Without a linked project, both captures run
on the owner in a single request.

The cache keeps up to 16 snapshots with a 16 MiB content budget and a 128 MiB free-space
floor. Each process admits at most 16 preparations per hour. The next listing after
the budget renews admits deferred work without repeating failed requests.
Readers pin the version and recheck
access on each read. A move, changed identity, revoked grant or expired window blocks use. An
incomplete response cannot replace a verified snapshot. Reopening offline requires current local
account, grant and placement evidence. When a member has a base, its paths list only the edits. The asynchronous readFile(slot, path, layer) checks the overlay first and
reads unchanged eligible text from the exact local commit. The synchronous read handles only
listed paths. A null version means deletion. A missing object, denied path or revoked lease fails
the read. The base remains a dependency on local Git objects and does not guarantee a full
offline checkout. A caller must close the reader and report withheld counts or unavailable files.
When a paired computer is offline, the desktop viewing its saved transcript can show the worktree
in Files and Changes. Files lists saved differences from the verified Git base and can open an
unchanged file by its exact repository path. A standalone copy lists only the included paths.
Changes shows the staged, unstaged and untracked edits. Select a file to compare HEAD, the index
and the working tree. Each view labels its source, reports omissions and shows text only.
The original computer remains the live owner. Reading never creates a checkout, moves a Thread,
opens a terminal or starts a second Session.

The desk-only `mako:saved-worktree` read binds each selection to the displayed placement and
catalog digest. A live owner, refusal or invalid permission precludes a saved answer. The additive
`saved-worktree-changed` notification clears open previews on policy and receipt changes and
allows an early reader to retry after local verification. The remote protocol is unchanged.
Older desks ignore the notification and an older host leaves the offline panel unavailable.

#### Diagnosing a missing project, worktree or file

Look for `workspace decision` in the host logs. Where a call carries a `correlationId`,
match it to the transport log for that call. Background preparation can have no caller.
The host folds the same operation, stage, outcome and reason for a minute. The next
matching line reports the number suppressed. Counts and elapsed time describe the
current decision. No path, grant, file contents or snapshot digest is needed.

- `project-sync` separates an opt-out, a pending publication and a disconnected owner
  from local checkout reuse, cloning and saving the project mapping. An unconfirmed
  read leaves no proof that the owner received it.
- On the owner, `worktree-snapshot` distinguishes a shared place, an ineligible journal,
  a stale placement, missing permission, a busy capture and an unsupported checkout.
  A successful capture can include a count of withheld items. With a Git base, a
  withheld edit stops the capture.
- On the viewer, `worktree-copy` reports queue limits and offline owners. An inventory
  can verify successfully before the transfer fails. Only `install` with `outcome=ok`
  confirms publication. `reused` counts blobs already available locally. A later
  `reuse` records a verified saved copy opening.
- `file-open` distinguishes a signed read, a retained transcript attachment, a workspace
  read, saved text and an unchanged file from the local Git base. A withheld answer
  can be a successful transport call.

A definite refusal keeps the first message editable for that account, device and project. If the reply was
lost, the desktop checks the original receipt, including after restart, before offering another send.

For a new draft, if several Sessions list the same project on one device, the desk prefers a live
answer to a listing alone. An existing draft stays bound to its chosen Session.
**Start here** asks that device for the relative paths and GitHub origins of the published project’s repositories.
A project can itself be a linked Git worktree. The owner checks its common repository and registration
back to that exact folder. A Thread inside the project does not select its own branch for a new Thread.
If a checkout still needs approval, the person reviews the repositories before **Open here**
uses an existing checkout as it is or clones the default branch. A fresh clone must have a commit in every slot before it appears. The desk
checks the project again before placement and checks every local origin before opening a blank composer.
The original draft stays in its own tab with its chosen destination. Local edits stay intact and work in
progress stays on the original device. Use Move to bring an existing Thread and its worktree. The blank local
tab drops the previous device’s workspace when the person was reading a remote Thread. Opening a row or
listing projects never asks Git to prepare a checkout. If sharing is withdrawn, the check stops at that
Session. A second attempt requires an explicit choice. On Windows, new clones enable long paths in their
own repository before checkout, including clones made with read-only GitHub access. Filling a managed
worktree uses the same option for that command without editing an existing repository’s settings.

On Free as well as paid plans, the desktop remembers up to 1,024 checkout locations from its own current
Session list. Active work comes first, then the most recent week. It uses only HEAD and repository readings
already in memory. A different list or device enrollment invalidates these hints. They expire without
touching project files. A foreground request never waits for this preparation.

When looking for a checkout, Mako tries its own clones first, then the folders its Threads use, in order.
A registered multi-repository worktree also names the project folder containing its repositories,
so a restart does not require another clone. A positive hint can send a folder straight to Git. Otherwise Mako skips Git only when the folder and its
physical parents have no `.git` marker. Sibling folders share parent checks during that lookup only.
Git still verifies the common directory, origin and committed HEAD before reuse. A matching origin does
not mean two checkouts have the same branch or edits. Opening the project never pulls or switches
branches. A new worktree uses the usual local starting point per repository, including a newer
upstream when the local branch is strictly behind; the start fetches that upstream first when its last fetch is a
minute old, waiting two seconds at most (`WorktreeStarts.forStart`). A project folder start uses the
files already there. Neither guarantees the latest remote commit.

Two simultaneous approvals for the same Session, placement and reviewed repositories share one checkout.
A desktop read is available only to the matching account on this device. The host checks the placement after
looking for a local checkout, before each clone or signed read and again before publishing the project.
A move can use a grant for a fresh clone. If an existing checkout lacks a commit its own Git cannot fetch,
the sending device supplies the missing history.

Project sync starts on for paired desktops, including on Free. The desktop host checks recent
published projects in the background without waiting for the sidebar to open. On startup and
reconnect, changes arriving during the list read count only if they cover the entire interval
after the snapshot. Missing membership or a gap keeps preparation paused. The desktop can reuse a
verified checkout or prepare a new managed folder after a fresh reply from a synced owner.
Home and drive roots stay on the original computer. The owner checks its physical home before
looking for repositories, including when the Session reached it through a link. Receiving desktops
skip the Home paths recognized by the rail even if an older peer lists repositories inside them.
Home and folders without Git still support starting a Thread on their owner without a local checkout.

A private repository needs the linked account’s read access. The first automatic checkout
checks the live GitHub identity even when the desktop sign-in lacks a GitHub ID. The identity
must match any recorded ID and stay the same across private repositories in that checkout.
A prior **Open here** approval applies only to the same account, linked GitHub
identity, source project, computers and repository set. An existing checkout keeps its branch and
edits. Sync never pulls into it or moves a Thread. Right-click a project and choose **Turn off project
sync** to stop automatic preparation for that project here. The choice persists across restarts
and applies to this account and device. Re-enable it from the same menu. Neither action deletes files,
withdraws an existing conversation share or grants new access.

A private checkout can also use GitHub approval verified on this computer, without
pairing it for device control. A GitHub identity on another computer alone cannot
authorize this read. Signing in with GitHub on this computer or approving GitHub
access here can supply that proof. An already verified computer needs no second sign-in.

Background setup waits in memory only for a known missing proof on the first
repository, before signing or spending a grant and after cleaning up private files.
A new GitHub verification or a verified key list containing this computer can wake
the same Session once. Setup rechecks sharing, placement, device, sync setting,
GitHub identity and all repository slots. A partial checkout, unknown result or
other denial cannot schedule a retry. There is no polling or automatic pairing.

When a listed Thread is no longer shared, another recently active Session can independently
confirm the same project for setup, **Start here** and grouping. It must be on the same account
and device at the exact published project folder. The desktop skips known refusals locally.
During automatic preparation it stops after three distinct owner refusals for the current
placements. Only a definitive refusal before any checkout work can advance to another Session.
This never opens the refused Thread or redirects its messages, Files, Changes or worktree.

**By project** groups a published project and its verified local checkout under the local heading.
One available Session can confirm the heading for the same device and project folder.
The desk prefers a Session that completed setup, then one with a live answer. Reordering
the list keeps an equally eligible choice. Removing an unrelated placement does not
repeat an earlier comparison. Each replacement still needs its own owner confirmation.
Listed Threads with a saved page or a sharing refusal keep that heading but cannot confirm
the link or use a sibling's permissions. Each Thread keeps its device badge, worktree and
destination for Files and Changes. **+** starts a
local draft and still offers the other device.

A connected desktop starts checking headings as soon as it has scanned the current listing
for ambiguous roots. It shares that scan with the idle project index. It checks up to two
candidates at a time, starting with visible local matches. A confirmed heading can appear
while a different owner or a local receipt lookup is still pending. Until each match is
verified, the separate headings retain their own Threads and controls. A folder name
can narrow the search but cannot establish a match. Both desktops must confirm the current account,
placement and the complete set of relative repository paths and origins. **Open here** saves a local
private mapping to the local folder and a digest of the account, both devices and roots, and that set.
The receipt also works when the local folder has a different name or has no Threads yet.
If the local list arrives later, the window keeps the current comparison only for the
exact checkout the owner check confirmed. Each new window still checks the owner.
Earlier versions had no receipt. For those
openings only a unique matching pair with one checkout in Mako’s managed projects folder qualifies.
An ambiguous match, unavailable source or older peer leaves separate headings. Linking does not
prepare a checkout, transfer files or change a Thread’s permissions.

Personal automation runs have a separate rule. A link to the personal runs folder also
stays out of repository discovery. Each desktop checks its own
`~/Mako/Chats/Automations` against the published folder, including the physical path and
absence of a Git marker. A live owner can confirm its built-in location in the existing
candidate reply. Older readers reject this reply as an unknown project proof. An older
owner, unavailable proof or unrelated folder leaves the headings separate with device
labels. This display grouping keeps every Thread on its owner and creates no Git checkout,
file transfer, grant or saved mapping. A new Thread can still use either original folder.

For headings, Windows can report the same local drive folder with an extended prefix
or its ordinary spelling. The rail compares those aliases for Home and project grouping
and keeps the original paths for Thread actions. Shares, device namespaces and names
that Windows could resolve differently stay distinct. File access, checkout receipts
and permission checks still use their original path rules.

The desk-only `mako:project-sync` reads or changes automatic preparation. `mako:project-hints`
filters local receipts. The additive `project-sync-changed` notification invalidates matching
lookups. Older desks can ignore it. Automatic preparation requires an explicit sync response
from the owner, so older responses cannot authorize it.
The desk-only `mako:project-link` uses an optional form of the published project read to compare digests.
An unsupported reply cannot confirm a match. The original one-argument request is unchanged.
The desk-only `mako:project-here` and peer read `mako:project-source` use the existing host-call envelope.
An older owner can still take the ordinary start. An unsupported preview leaves the folder choice available.
The optional listed source stays on the requesting desktop and is removed from the ordinary start sent over the link.

Opening the rail menu for a Thread on another device reads its controls from the owner. The account
list keeps supplying status and attention for an unopened Session. Opening the conversation starts
its live stream. While that stream is active, the host marks sidebar updates so changes to a
Thread’s title or list of Fins leave the confirmed transcript in place. Repeated listings can
still indicate new queued messages. The open view checks those in the background, combining
changes during a read into one follow-up. A reconnect or a change of owner requires a fresh read. Switching away releases the focus lease used for Fin results while the stream keeps
delivering background updates.

After a move, a desktop can still ask the previous owner for history or prompt versions. The previous
owner forwards that read with its original correlation ID and a fresh operation ID. A desktop refuses
to send the read straight back to its caller or forward the same outstanding read from that caller twice.
This ends cycles in stale listings without marking a device offline. Independent requests can still reach
the new owner. The router forgets the check as soon as the forward settles.

Overview reads the newest Session’s roster even when you open an older Session or select a Fin in place.
It stays available on an offline copy without opening the project folder. The account lists up to 100 Fins.
When the owner supplies a larger count, Overview shows that total and says how many rows have details.
A full roster replaces the compact list, including questions and answer choices. A copy keeps the last
reported questions readable. If activity changes which 100 Fins fit in the listing, the live roster
still supplies their details. A changed membership that the live roster cannot explain leaves just the
listed rows until the owner sends its next roster.

The Overview, Shiver card, composer and Inbox check which Session supplied a question or stop before
acting. A disconnected Session or a copy cannot approve a request. The project’s Setup asks remain
available separately in the Inbox. The local checkout chip and workspace picker ignore remote paths,
even when a local project has the same folder name.

### Opening a Fin from another device

A Fin running beside its parent appears in the parent's roster. Listing that roster reads no transcripts.
When you select the Fin on another desktop, the desk sends its parent’s conversation ID and the Fin’s
Thread ID. The owner looks up that one Fin in its roster and returns its current Session and conversation,
without reading either journal. The compact roster names only the Fin’s Thread, so opening it again asks the
owner for the current Session even when an older one is still on the desk. A Fin placed separately opens
through its own account listing.

The lookup is passive. Only an explicit open that finds a cloud machine asleep can wake it. A personal
device can read another device’s [reading copy](peer-reading.md) without a compute plan. The first click can work offline, even
after restart, if the desk already has both a verified route and readable history. A complete owner
snapshot of the parent can establish all its same-device routes at once. The desk never looks up each
Fin to populate the roster.

The route index stores up to 2,048 owner confirmations for seven days. It holds the account, device,
generation, parent and child identities, harness bindings and timestamps. It stores no transcript or
native path. It checks these identities against the account again after restart and when a copy read
finishes. A refusal, withdrawal, change of owner or new binding retires the old route. A separately
listed Session retains its own authority. An older Session on the same device can coexist with the
one the parent names. A history page that contradicts the selected Session cannot replace it.

The compact list names at most 100 Fins. A child beyond the cap needs explicit owner proof tied to
the current listing. After that listing changes, another owner answer must establish the omitted
child again. An incomplete snapshot cannot establish or withdraw membership. A parent’s revision
can stand still while children change. For equal revisions in one epoch, only a later issued read
can replace the roster. Each Fin’s own work times and state determine its refresh. Working and
waiting Fins stay eligible even when their last activity predates the week. A plain idle or settled
Fin ages from its last work. Reading the parent never advances that clock.

On the owner, a history token confirms the roster as well as the transcript. A roster change
rotates the token even when the transcript revision stays the same. A second viewer with the old
token receives the new roster too. The three previous tokens can still page through the same
pinned history. This keeps one copy of the blocks, base and any open journal for that revision.
A Fin’s own journal names the parent Session that started it. A lookup names the Session whose
roster the person opened. Two tabs in one Thread can legitimately give different parent Sessions.

If identity is missing, the desk offers a retry. A verified Fin without history can keep a draft. An outstanding selection follows
the owner’s return until the person navigates away. An ordinary roster update cannot trigger a retry.
The desktop’s existing listing event can mark that return with `ownerBack`. Older windows ignore
the optional hint. Neither the account list nor the device operation format changes.

The desk’s local call (`mako:remote-fin`) uses a narrow owner read (`mako:live-fin`) over the existing host
link. This is additive. Only an owner that explicitly reports the new call missing needs the compatibility
read of the parent’s newest history page. An empty answer, a refusal or a dropped connection never triggers
that larger read.

Run `npx tsx --test scripts/test-remote-fin-{open,router}.ts scripts/test-fin-history-roster.ts` for synthetic
owner, gateway and reader checks. The switch test measures selection through the next event loop turn
in memory. It requires zero owner calls and zero repeated copy reads across 128 retained selections.

### Following a conversation

A desktop follows another device's conversation once the account's list names it. On a slow link that list reaches
it seconds after the owner reported the conversation, so a read made before then goes to this host, which has none,
and the desk reads it again when it's listed only if it's still the one on screen. A read of the list that fails is
read again on a sign that what it lacked may be back, never on a timer of its own (`#cure` in `cloud-conversations.ts`,
`usage/cloud-failure.ts`). There are three signs:
- the cloud answering the account's link's heartbeat, for no answer or a busy cloud;
- the cloud answering another of this Mac's calls begun after the read it's heard against began: one heard while a read
  is out must have begun after that read did. The read's own calls (the list, the devices beside it and their token)
  never count;
- the account relaying a change on its stream.

Each gives one read for each way the list fails in a row. A read a sign gave that fails the same way says the sign
wasn't what it lacked, so a cloud that answers everything but the list is read a few times, not on every answer. Only
when the list's last read failed while the cloud failed other calls the same way (no answer, busy, or its server
failing) does the cloud answering again give each sign its read back, once, and only a call begun after the list's
read says it answers again. The read's own calls neither mark the cloud down nor say it's back: the devices' read
failing with the list would make every other answer give the signs back, and answering would wipe an outage another
call is still in. That's a known choice with one cost: the token refresh (`devices.token`) serves every call, so an
outage that begins once the token is stale shows only as its failures and marks nothing, and the cloud answering again
gives no sign back. The list is still read on the next sign, and once none is left Diagnostics offers Read the list
again. An on-demand devices read outside a list read isn't a sign either; any other call answering is, and so is the pong
for a list that went unanswered or found the cloud busy. A call heard answering as its answer began whose body then
stalled or broke off (`cloud.answer`) marks the cloud unreachable, as no answer does, so the call that answers after
it gives the signs back to a list that failed with it; the list's own calls stalling say nothing of the rest. A
refusal, an answer this build can't read, or a list that failed while the rest answered is the list's own, so another
route failing and answering again, as a polled one may every 45 s, never reads it. A busy cloud that says when to ask
again (`Retry-After`) is read again then: its own time, not a guess. That time is one more sign, spent like the
others, so a cloud that keeps saying "now" is read once more, not back to back. It holds to a wait of ten minutes at
most (`LONGEST_LIST_WAIT_MS`): within them the row offers nothing, since the list reads itself soon and a read now
would ask a busy cloud inside the wait it asked for; a longer time is taken as none. A read sooner (the person's, or
another sign's) that is busy again and names no time leaves the promised read standing; one that names a time moves
it, and no older timer is left to read a later run. Failing another way starts a new run with its own reads, and
another account's list starts afresh. A change reads the list too, whatever the kind: a new link, a wake, the network
changing, a gap, another account or a relist. A read the heartbeat alone repeated would go every 5 s while this Mac's
ownership waits, and one on every answer would go as often as the host calls the cloud.

Meanwhile the `thread-list` sync area stands as failing, in words for each kind. Reads that fail the same way again
write no line: Diagnostics counts them. There's a line when it starts failing, each time how it fails changes, and when
it's read whole again, saying how many reads failed (`docs/tracing.md`). While a sign may still come, the words say what
reads it; once every sign has had its read, they say the cloud answers the rest but not the list, and Diagnostics offers
Read the list again, its one fix, rather than promise a read that won't come; a refusal offers nothing, since the cloud
would refuse that read too. A busy cloud's time to ask again isn't said as a number, which would be wrong a second
later. An answer this build can't read is fixed
only by another build: Diagnostics offers Restart to update when one is ready, a check where none is known yet and what
it found, and nothing on a build that's already the newest or doesn't update. Signed out, the list waits on a sign-in.
A snapshot older than a gap's repair isn't the list read whole, so
the area stands as it did until a later link brings the missing range. The list's calls are reads, so one that a kept
HTTP connection lost is first sent once more on a new connection (`docs/cloud-experience.md`, section 4).

When a device stream has lost updates that the gateway can no longer replay, the desktop host tells its
windows which conversation missed them. Each open view checks its history with the owner, who can confirm
that nothing changed or return the current page with its roster and wait. A check already underway finishes
before one more check covers the gap. This local host event adds no device or gateway operation. Older windows
ignore the event and still refresh on open. A history check never resends a message.

While its stream is whole, a followed conversation's batches say its state, and the account's row, which comes
later, changes only its name, project and Fins. After a gap the stream can't replay, a turn that ended in the gap
sends no batch to say so. Until the owner's next batch, the desk takes the status, what the conversation waits on
and its Fins from the account's row instead, so the rail doesn't show a stale Working.

The desktop asks the current owner for app status, even when the window opened the folder before a move.
A device answers on its runtime connection. The viewer shows the processes and checks, and replaces the device's
loopback addresses, which would point at the viewing computer, with its own `<thread>.device.localhost` address for
each port: its port tunnel or the gateway reaches the device's port (`docs/direct-routes.md`, "A device's ports").
Cloud machines use the preview route.
While the device isn't connected, the viewer says its app is offline (`asleep` with `away`), with the processes it
last saw running there, and offers nothing to run: no call from here brings that device back. It looks again once a
minute, as after a failed look, rather than dropping the control from the strip until the device returns
(`scripts/test-cloud-conversations.ts`, "another device's app … is said as away").

**Today.** A Mac's Thread moves to the cloud and comes back; it moves to a Linux machine only as a cloud Thread run in
that machine's slots ("Run cloud Threads here", `placeOn`), and comes back only to the Mac it left. A Thread a Linux
machine or another Mac runs shows its place on the desk (`DeviceRunPlace`) and offers nothing. A Thread can't go
Mac → second Mac, Linux → Mac, or Linux → cloud from any client. The phone and the laptop browser start Threads on a
Mac or the cloud, never on a Linux machine (`places()` keeps `desktop` devices only), and their move sheet offers the
cloud and back.

The rule from here: **any place starts a Thread, and any Thread moves from its owner to any other place, asked from any
client or by the Thread's own agent.** There is one move. What differs between destinations is only who keeps the
answer and how the bytes travel:

| | To the cloud | To a device |
| --- | --- | --- |
| Asked of | the owner's host (`mako:thread-move`) | the same |
| Weighed first | tree (`treeCut`), harnesses (`checkHarnesses`), access (`checkMoveAccess`) | the same, against the device's harnesses |
| Destination made ready | a cloud Thread and its machine (`mako:move-ready` through the Thread) | the device clones the remote or finds its checkout, makes the Thread's worktree (`mako:move-ready` on the device) |
| Bytes | the cloud Thread's records | private temporary files over the runtime link, or the owner's originals for older devices |
| Keeper | the cloud Thread's object | the destination's Thread store |
| Hand-over | the account runs the operations (`MoveHandOverRequest`) | the destination runs the same request itself (`mako:move-hand-over`) |
| The owner after | follows it as the cloud's | follows it as the device's, as any other device's Thread |

A move to a device is never a cloud Thread. It arrives as the device's own Thread, in its own store and rail, on its
own sign-ins, and from there moves on like any other: to the cloud, to a third device, or back. "Bring back" is a move
to the place the person is at; from a phone or a browser, the place they choose.

A cloud Thread goes back to a device by the return that exists (`cloud-returns.ts`), and to any device of the account:
the return names its destination, and the device that takes it is the one whose host asks for it. A Thread in the
cloud that never came from a device lands on the device that asks, cloned there as a move to it would be.

The slots path stays for what the account places on a person's machine by itself. The composer no longer offers
"Move to <machine>" through it: that machine is a place in the picker, and a move there is a move to the device.

**Built:** the host's half (PR 1): `mako:thread-move` with `to: {device}` moves a Thread to that device as its own,
from any device to any other, through the steps of section 2. A cloud Thread goes to any device of the account by that
device's own `mako:thread-return`: on the device it came from it's the return that exists; on any other it's a take
(`CloudReturns.#planTake`), built from the account alone, with the device it came from absent. The take reads the cloud
Thread's rows and the gateway's `GET /v1/threads/<id>/taking` (its repository and folder, and the moving device's
handoff the cloud kept, `ThreadTakingSchema`; the list alone against an older gateway), clones or finds the repository
(`PlacedCheckouts`) and makes a worktree in it before the cloud is asked, then runs the return's steps toward itself:
the machine releases to it, its checkout is laid in that worktree, the records are taken and the Thread is claimed in
its store past every generation the cloud knew, under the same IDs. A Thread begun in the cloud lands the same way.
What it carried from outside its folder waits apart, since none of it left that device. A project of several
repositories, which the carry names once the machine packs, comes as a move to a device brings one: the project cloned
whole (`PlacedCheckouts.findProject`), a folder mirroring the machine's with each repository's worktree at its place,
kept as one, and the worktree the plan made first goes. The device it came from hears the account list it on
the other device and records it so (`ThreadStore.movedOn`), so its windows, rail and `thread_move` treat it as that
device's (`test-cloud-takes.ts`, `test-cloud-conversations.ts`).

A return and a follow check each registered worktree against its repository, Git directory and backlink.
A missing worktree can reconnect to its original branch and index. A replacement clone at that path cannot
stand in for it. When taking a project from the cloud, repository slots stay relative to the carried project
folder, including shared subdirectories. Older carries that named only the first repository use the common parent.

Before changing files, the host imports every bundle and checks each local snapshot. It plans any three-way
merge from the saved copies and checks the member again before writing it. A take leaves an existing branch
at another commit alone. A return records the exact result it expects before each write. After a restart
it accepts only a verified result. Before rollback, the host records that the project may be partly updated.
If a late edit or an interruption prevents verified rollback, the warning and original copies stay with the
return plan. Restarting reconciles ownership without repeating the checkout or rollback. A failed take removes
only disposable worktrees that still match what it created or applied.

## 2. A move to a device

The owner's host runs it, the same `CloudMoves` with its destination named (`MoveDestination`, `@mako/protocol/moves`).
Each step is the cloud's, in order:

1. **Weighed.** The tree rule, then the destination's word on what it runs (`mako:agents-capabilities`, which gains
   `moves`: the version of device moves it speaks, and each harness with whether it's signed in and resumes a session
   in another folder). A Session on a harness the device lacks, hasn't signed in, or can't resume in another folder
   refuses the move here, before anything changes, with its fix (section 4).
2. **Ahead.** Device moves version 3 sends required bytes over the same direct or relayed runtime link
   as the other calls. Neither an archive nor a cloud machine is needed. Older devices keep reading the
   owner's originals. A Windows sender requires version 3 so drive and UNC paths can be mapped
   under the destination checkout. The destination is asked to get ready
   (`mako:move-ready`, with `from`, this device's ID): it finds its checkout of the Thread's remote, or clones it
   (`PlacedCheckouts`). It reserves an exclusive detached worktree for each repository and records its identity,
   HEAD and original checkout state. A return uses the last departure's recorded state. When it retries a project it compares the resolved project folder with
   Git's checkout paths so a symlink above the folder doesn't cause another clone. The sender binds the
   temporary files to the account, both devices, project, Thread, Session generations and move. The receiver
   checks the calling device, access switch and grant before taking files and again before claiming the move.
   The checkpoint and records must stage successfully (`mako:move-stage`) before a version 3 release.
   If any required part fails, the Thread stays here.
3. **Released.** As for the cloud: only once nothing in it works, or with its turns paused for a handoff.
   The provider has a short grace period to stop. The move waits separately for outstanding workspace saves,
   up to five minutes or the earlier shutdown deadline. It checks every Session again before release. While the
   move owns the pause, its progress strip explains that the turn continues automatically. Manual continuation
   stays unavailable until the move settles. A failure before release resumes locally without waiting for the
   destination to come online. The saved move records any outstanding cleanup for the next host startup.
4. **Handed over.** What changed since goes the same way, then the owner sends the destination the hand-over
   (`mako:move-hand-over`: a `MoveHandOverRequest`, its arrival first, then each start, each paused turn's
   continuation and each waiting message, all encoded as for the cloud). Each start names its Session's title here,
   since a harness whose own session keeps none (Codex's) would go on untitled there; the Thread's own name, which
   every device's list reads, comes with the hand-over's Thread. The destination:
   - applies the checkpoint and the carry, writes each Session's records into its harness's store, reading them from
     the move's local record link or the owner's originals through the same `MoveArrival` code.
   - reads Git at the destination after applying the checkpoint. It registers the whole checkout, claims each
     Session one generation on and records the answer in one transaction (`ThreadStore.claim`). A sender that
     sees the claim can move the Thread on immediately with every repository. A restart after that commit can
     use the receipt without registering the checkout or opening the Sessions again.
   - sets up a multi-repository mirror before opening a Session. Every slot must match the destination project's
     complete repository layout and Git worktree registrations. The destination writes its own
     `.mako-project.json` exclusively and uses its approved recipe and local instructions under the checkout's
     existing grants. Sender-side project files, home files and files outside the project stay out of the mirror.
     A conflicting marker or a change to existing instructions stops the move. A carry never overwrites a local file.
   - records the recipe fingerprint and pending setup before claiming. After a restart, a claimed, pending
     setup can finish locally after checking ownership, access, the recipe and each checkout again. If placement
     or opening was interrupted, access changed or a revoked file cannot be removed, the Thread stays on the
     destination. Check its project there before continuing. Mako does not replay an uncertain operation.
   - then runs the rest in order, each once by its operation's ID. One that fails after the claim leaves the Thread
     the device's, as after a cloud claim. The next message starts it again. Before resuming or retrying an
     operation, the destination checks that it still owns the exact Session generations it claimed. A receipt
     from an earlier visit cannot start the Thread after it moves on.
   A failure before the claim, including a missing repository head, refuses the move with the reason and
   leaves no partial registration. Repeating a finished or refused hand-over returns its status without running it.
5. **Answered.** The owner asks the destination for the move's answer by its ID (`mako:move-answer`, held open up to
   `MOVE_ANSWER_WAIT_MS`). Claimed, it confirms in its own store and follows the Thread as the device's. Refused, it
   takes the Thread back (`reclaim`) and any paused turn goes on here. An answer lost on the way is asked for again;
   until one comes the Thread runs nowhere (`unsettled`), said with the device's name and state. A refusal the owner
   asks for itself goes through `mako:move-refuse`. For a device transfer, the sender saves its intent
   before dispatch. If it restarts there or loses confirmation, it never repeats the handover.
   The receiver handles refusal and acceptance in order. It can refuse an unaccepted move for good,
   even if the original request arrives later. Once accepted, the handover runs through to its stored
   outcome. A timeout alone never returns ownership to the sender.

The required set includes every repository checkpoint, the carry and each moving Session's native records.
The catalog uses `RecordSync` with immutable pages and packed chunks. The receiver only accepts those files
under its private move directory. Each Thread can stage up to 512 MiB of encoded records and Git bundles
across 32,768 files, including the existing 96 MiB limit per checkpoint. This bounds a disconnected
move's disk use and the memory and inode cost of many small records. It allows five full checkpoints
with 32 MiB left for records and the carry. An over-limit set found during preparation stops the move
before any turns pause. Push large commits first or keep the Thread on the source device.

Space is checked separately. The scratch copy driver verifies existing ranges and estimates all required
files before sending. It checks free blocks and any reported quota again while writing, leaving a 64 MiB
reserve. Restoring Git and native records may need additional space. A failed restore prevents the claim.
Move calls carry up to 2 MiB at once so base64 and metadata fit the direct route's 4 MiB frame. After
a disconnect the sender can recheck and resume the files. After dispatch it asks for the ownership
receipt by move ID. A claim or refusal retires the temporary files.

A move offers up to 64 first-parent commits per repository. The receiver selects the newest one it
can prove it holds. If it lacks a published base it tries ordinary Git without updating any branch,
tag or tracking ref. A signed, explicit desktop move with a current device grant may also ask for a
read-only GitHub operation scoped to that account, destination and repository. A confirmed project
start can supply its own scoped access. Checking the offer, listing projects and placing agents never
activate that access. An older device keeps its original checkout path.

If Git cannot reach the remote, a device can start with an empty repository. The move sends the
screened history the recipient lacks, the staged tree and the working tree including untracked files.
No branch is pushed. A large number of source files cannot make a directory optional. An untracked
source file larger than the 8 MiB screening limit stops the move until it is handled separately.
Non-Git folders, conflicting names and submodules require a different checkout.
The destination checks every repository, ignored-file collision and project instruction before writing
the first checkout. A returning linked worktree must still share Git’s common directory with the
registered repository and point back to its original path. A separate clone with identical contents
cannot take its place. The device checks again under the index lock before writing. It verifies
the resulting trees, ownership and access again before claiming the
Thread. Another Thread sharing the checkout prevents a move. If the host stops during a write, only
a matching recorded result can complete that step.

Version 3 leaves files outside the project on their original device and lists them in the move result.
Optional scratch stays separate. Use `scratchList` to page through a folder, then preview and copy just
the files or subfolders needed with `scratch`. This selection can be smaller than the folder and can wait
until after the move. It never replaces a required checkpoint or authorizes credentials. Each device
resolves repository paths under its own project root, including Windows drive and share roots.

The destination's folder isn't the owner's: `/Users/ada/app` on one Mac is `/home/ada/projects/app` on a Linux
machine. Each Session opens there resumed in a folder other than its own, as its harness declares it can
(`live.resume.elsewhere`), the way a slot's Thread does (`slot-folders.ts`, whose mapping moves into the arrival). Where
the paths match (two Macs of one user, the same projects folder) nothing is mapped. Older devices also accept files outside the
folder where the same path can be written. The rest stay and are named (`MoveLeft`, `elsewhere`).

Each ready device names where the worktree and sessions go and whether the device can use the project’s variables.
During the move the location button names the destination, including for screen readers.
Keep both devices online until the destination answers. The owner carries the move through.

### A continue joined on the way back

This device sent nothing for a continue, so as it joins one it works out what a move of its own would have written
down (`continued-checkout.ts`): every repository the Thread works in here, and the checkpoint the cloud began each
from, which the account names (`applied`; `start` for a clone) and whose bundle it reads. From then each repository
follows the cloud's and comes back merged from that checkpoint. One the cloud never had, since a clone brings the first
repository alone, stays as it is here (`apart`).

A checkpoint is matched to its repository by what it is, never by its place in the list, since the person may have
added or taken away a repository meanwhile. This device's record of the going-away note says which repository each was
of (`CloudReadiness.gave`), else the commits the bundle builds on do. What the Thread works in here is worked out again
until all of it is known, so a repository put back, a disk connected again or a folder the person chose for a project
that moved counts the next time. While one the cloud has is missing here, the Thread stays there and the reason names it.

Where the account can't say what the cloud began from, that same record does: a machine handed checkpoints applies
every one of them or takes nothing. With no record either, the machine says which repositories it has, and the two
sides are weighed from the last commit they share. That base is a guess, so a file one side deleted may be back. What
was here is then kept whole on a branch beside the Thread's, and the person and the agent are told to check
(`ReturnLanded.guessed`).

A Thread continued from the main checkout has no worktree here until it comes back. Then its worktrees are made on its
own branch, reading as the cloud began them, before the machine is asked to let it go (`CloudMoves.home`); the cloud's
work is laid there, and its conversations go on there. None of this writes the main checkout's files. If its folder or
branch was taken meanwhile it gets the next free name. A conversation that can't go on in another folder stays in the
main checkout, and it and the person are told where its work is (`ReturnLanded.apart`).

The plan says where those worktrees will be before the first is made (`making`), and Git keeps each locked under words
that name the return. So a try that failed, or a host that stopped, leaves nothing stray: the next one keeps them if
they were whole, and takes them away otherwise. Taking one away never trusts an earlier check. It's checked, moved
aside, checked again and only then removed, and one that something wrote in is kept and named (`discardWorktree`).

The machine keeps a list of the repositories a continue brought (`mako-carry.json`), which a follow, a save and the way
back read. One that arrived by an older Mako has none, so its host finds them around the first repository, leaving out
any cloned since. A device whose Mako takes back only the first repository is refused while another holds work of the
cloud's, because the return ends the machine.

### A folder with another path in the cloud

A cloud machine makes the Thread's folder at this device's own path when that is under `/Users/<name>` or
`/home/<name>` (`CloudFinFolderSchema`). It can't make a Windows folder, or one on another disk of a Mac's or outside
home on Linux, so such a checkout goes where its repository's name says: `/home/mako/repos/<owner>/<repository>`, or
`/home/mako/projects/<owner>/<first repository>` around a project's repositories, each at its place in the project
(`cloudRootOf` in `contracts/cloud-folder.ts`).

Only the device knows both places. A move's plan names this device's folders and keeps the other root beside them
(`MovePlan.cloudRoot`); `conversations/cloud-place.ts` goes between the two. What's sent names the machine's folders: the
cloud Thread kept ready or made, every call of the move, the carry and the file history in it (`historyFor`). A Session
in a folder inside goes by that folder's name as the disk spells it, since Windows and most Macs open `SRC` for `src`
and the machine doesn't. What comes back is read into this device's: a follow and a return ask the machine for its
folder and lay each repository in the worktree it left, and the history takes the paths here. A device that takes the
Thread without having moved it there reads the history into its own folders the same way (`takenPlaces`). A harness that
files its Sessions by folder has each filed under the one here (`NativeResume.refile`), or it couldn't open it again.
Opening or revealing one of its files opens the copy here (`CloudFollow.here`).

- Files outside the folder go only where both ends keep them at one path, so a Windows device's all stay. The move
  names them.
- The cloud must go on with each harness's Sessions from another folder. The record of the image it makes machines from
  says so (`foreignFolder` in `GET /v1/cloud/harnesses`), and the device reads it before anything changes: a Thread it
  can't take isn't put on its own branch, no cloud Thread is made or kept ready for it, and a quit doesn't pause it. The
  popover says so in place of its offer, and offers the move by itself once the image does. The machine says it again as
  it gets ready (`mako:move-ready`), which stops a move to one made from an older image before anything is released.
- A going-away's note and a cloud checkpoint name both places: `project` is where the machine holds the folder the
  Thread works in, and `projectFrom` that folder here, in this device's own spelling, by which the account places each
  Session. Each Session also names the folder the machine opens it in (`sessionFoldersThere`): Windows and most Macs open
  a folder in any case, the machine only as Git spells it, and only this device can read how its disk does. One opened
  since its note or checkpoint names none, and is placed by its path from `projectFrom`. A continue is made at the machine's, and this device joins it as its own move: its worktree here, or the one
  the Thread's branch would have (`continuedPlace` in `continued-checkout.ts`). They go only to an account whose gateway
  says it continues from them as this device's runtime links (`cloudPlace` in `enrolled`, on a link that agreed
  `CLOUD_PLACE_LINK_VERSION`). The version alone isn't enough: a gateway built on the newer package agrees it without
  the code, and would open a Session in the wrong folder. To any other a note names nothing to continue such a Thread
  from, so it waits for this device, and a project's checkpoint on Windows isn't kept. Nor is any kept for a Thread with
  a harness the image can't open from there.
- A continue took the Thread while this device was away, so the device gives it up even when it can't name the folder it
  comes back to, its disk not connected say. The move's plan keeps the machine's folder until then (`unplaced`), and
  bringing the Thread back, or following it, names this device's (`CloudMoves.placed`).
- A project moved while its Thread was away comes back once the person chooses where it is (`workspaces/return-ready.ts`).
  A project of several repositories moves whole: the folder chosen is the project's or one of its repositories', and every
  worktree goes to its own repository in it, or none does and it says which isn't there. A rename undone needs no choice.
- A worktree whose folder was deleted while its Thread was away is made again. What it held in no commit went with the
  folder, which isn't the person deleting each of those files, so the way back and the follow weigh what's here from the
  worktree as it's made (`CloudFollow.relaid`), and the cloud's work is laid whole. Mako's folder of worktrees itself
  deleted is made again too. On a disk that's away (`away` in `base/present.ts`: a link to nowhere, or nothing around
  it), nothing is made and it says so.
- A worktree a host was taking away when it was killed is taken away by the next: the dead host's lock on its index is
  taken over, by its process, and the folder it was moved into goes too. A lock nobody can say is dead is left alone. The
  Thread then comes back under another name, and that worktree goes once a host finds it free (`ContinuedHome.busy`): no start or return waits for it, one on a disk
  that's away is kept in mind until it's back, and one on another branch than Mako gave it is someone's, and stays.
- When neither the account nor this device's record says what the cloud began a project's repositories from, the machine
  is asked which it has before it's asked to let the Thread go (`heldThere`). One on an older Mako names the first
  whatever it has, and doesn't say those are `all`, so the Thread stays there until its machine starts again.
- A checkout in a Windows folder takes no name the cloud added that its disk can't hold: one that differs only by case
  from another, a reserved one (`aux.ts`), one ending in a dot or space, or one with a character Windows refuses
  (`newNames` in `workspaces/shared-names.ts`). It's read before anything is written, the merge with the person's own
  changes too, so a follow lays nothing and a return gives the Thread back to the cloud. The window then offers to ask
  the agent there to rename the file, and to bring the Thread back. When the other file is the person's own, the agent
  hears so: its machine has only one of the two.
- A name the checkout had already stops nothing. Git on Windows, and on a Mac's usual disk, keeps both `A.txt` and
  `a.txt` in its index and one of them on disk. A capture reads such a pair as Git has it while the disk holds either,
  and a lay writes the one that changed: the one in no commit or index when there is one, since Git keeps the others.
  With two such texts, uncommitted there or left by the merge with the person's own changes, nothing is written
  (`sharedLays`). The Thread stays in the cloud, and the window offers to ask the agent there to commit its changes.
- What the disk's one file is can't be read from the index once its text is in no commit, so a lay keeps it beside the
  worktree's index (`mako-shared-names.json`, `beginLay`): each shared name as it was laid, and whose the file is. A
  capture reads it, so a later move out carries the cloud's uncommitted edit, and what's typed over it here, under the
  name the cloud used. It decides only while the checkout is still what it describes. Once the index has changed one of
  the names, the file was put back or renamed, or one of two folders held as one is gone, that part is over for good
  (`mako-shared-names-retired.json`), and what's typed next goes under the name Git's own `add --all` gives it, which
  may be the other one of the pair (a `git restore A.txt`, then an edit, leaves as `a.txt`). A restore, reset, stash or
  switch shows without a capture to see it: Git writes beside an index entry when it last found the disk holding its
  text. Only a file put back by hand and edited again with neither Git nor a capture between can't be told from an edit.
  The texts it names are held from Git's clean-up by a ref of the worktree's own.
- Three names for one file are refused even on a Mac's disk (`checkShared`): `git add --all` fails in a checkout that
  tracks them, and so would one that committed the two texts it can't hold beside a third name. Nothing is written, and
  the window offers to ask the agent there to rename all but one.

An older host writes such a plan back without its other root. The next one works it out again (`placedInCloud`); a root
that is recorded goes first, since a repository can be renamed.

### Moving selected Fins

Choose individual local Fins in the Thread’s picker. The selection names exact child IDs in
`withFins`. For Mako Cloud the picker shows a rate for the parent and one machine per selected Fin.
The device checks that rate again when it reserves the machines. Each Fin needs its own worktree, a
compatible native Session, sign-in and access to its repository. Finish pending approvals and waits
first. A Fin with open Fins of its own stays on the device. An older destination without group support
can still take the parent alone. Cloud placement uses a separate reservation per move attempt. The
original start still identifies the Fin’s reports. The parent carries the route back to the source
device while the Fin carries the route to its parent. The parent checks the account for the exact
claim before sending work to the new machine. A missing answer leaves work on hold.

Pausing the parent for handoff leaves its turn open to continue. Mako waits until that turn ends
before scheduling its next automatic Shiver check-in. Existing waits still block the move.

Before reserving any machines, the source checks that each named account is available for the right
harness and has not expired. Sessions using the default login rely on the destination’s sign-in check.
The source keeps each Session’s exact account binding through launch, including an explicit default.
Changing that binding during preparation stops the move.

Once the parent’s machine passes its readiness checks and receives the checkout and Session records,
it can apply them while up to three selected Fins prepare on their own machines. Only the first
batch can start before the parent finishes staging. A partial batch goes first, so for four Fins
only one machine starts early. Time on those machines can count even if the parent fails. All
machines must finish staging before the first pause. Each Thread sends its final changes after
its own release.

The source records each reservation intent before dispatch and waits for outstanding transfers
before cancelling unused reservations. A timeout, disconnect or incomplete answer after a reserve
or start can leave the outcome unknown even when another Fin was refused first. If that happens,
or the host stops during admission, the move stays here for recovery. The source cancels outstanding
reservations by ID without repeating a reserve or start or automatically refusing the parent.

For another device the selection goes in `MoveTarget.withFins`. Without it, moving a parent leaves the Fins running where they are. Each selected
worktree needs a distinct folder and a harness that can resume there. Before the first pause, the host
checks the whole selection and confirms every report route. It transfers up to three Fin worktrees at
once and applies their checkpoints in turn because sibling worktrees share Git’s temporary refs.
Version 3 releases each receiver slot as soon as its batch commits. The receiver keeps at most eight open file transfers.
Before sending a Fin's files, the source records that an unused destination needs cleanup. Only a Fin
about to move replaces that record with its move plan. If preparation fails, the parent stays here or
a sibling's receipt is missing, the source discards unstarted Fins' temporary files and asks the receiver
to refuse those probes. A restarted host retries outstanding cleanup without starting a Fin. A dispatched
move keeps its own state until the destination answers.
`mako:move-ready` takes an optional `from.following` with the parent, its move ID and the original start operation. Only a receiver
that accepts Fin worktrees answers `following: true`. An older receiver refuses the extra field or omits
the answer. This leaves ordinary device moves compatible without a new minimum link version.

The parent moves first. Until it claims the Thread, the destination cannot claim any selected Fin.
Then each Fin uses its own move ID, journal, release and claim. Claiming the Fin and changing its
report route to local happen in one transaction. The destination checks the parent Session, the original
start, the source device and its own consent again. A refusal leaves the Fin on the original device,
reporting to the moved Thread. Confirmed moves stand. An unknown answer stops the remaining departures.
After a restart, the host checks the same receipts and leaves unstarted Fins in place. The summary lists
which Fins moved, stayed or still need confirmation. Keep the original device online for work left there.
Only when all the work has arrived can that device go offline. `scripts/test-device-moves.ts` covers
three Fins, changed access during staging, partial arrival and a lost confirmation.

**A Mac going to sleep hands off to the cloud only** (decided 2026-12-06; Settings has no "Hand off to: cloud /
build-box"). A sleep moves nothing today: each turn is paused and parked, the account is told what it may continue
(`goingAway`, the quiet note), and the Thread goes on in the cloud only if the Mac stays quiet two minutes with the
person's switch on, or someone presses Continue in the cloud; back sooner, it goes on here. An always-on device as
that destination would need the same shape, and the device move can't give it:

- A device move is the owner's to carry until the destination has the hand-over. Made inside the sleep's hold
  (`SLEEP_HOLD_MS`, 25 s), it would move every working Thread at every lid close, for good, where the cloud's continue
  leaves a short sleep alone. A first clone or a fetch on the device often takes longer than the hold, and keeping a
  standby worktree there the whole time agents work (as `CloudReadiness` keeps a cloud machine) sends every change to
  two places.
- Made after the Mac went quiet, it's a continue the account makes for the Mac, as the cloud's is
  (`continues.ts` in the gateway): the account would deliver `mako:move-ready` and the hand-over to the device's
  runtime, the device would read the Mac's sealed checkpoint and originals, keep the answer in its own store, and the
  Mac back would hear its Sessions departed to a device rather than a cloud Thread. That is Continue on a device, the
  same piece a phone needs to send a sleeping Mac's Thread to build-box. Once it exists, the setting is a choice of
  its destination and nothing more, for sleep and for "when this Mac goes offline" alike; before it, neither has a
  way to reach a device.

Meanwhile work meant to outlive the lid starts on the device, or moves there before the lid closes (section 5's
picker, `thread_move`), and then nothing of it depends on the Mac.

**Built:** PR 1, both ends: `CloudMoves` with a device destination, `DeviceArrivals` on the device
(`conversations/device-moves.ts`), `mako:move-hand-over`, `mako:move-answer` and `mako:move-refuse`, and
`AgentsCapabilities.moves`. `scripts/test-device-moves.ts` moves a Thread both ways between two stores and two clones
through the generated wire schemas: uncommitted work and new commits arrive, each end's store names one owner, and a
failed arrival, a missing harness, an older Mako and a device that isn't connected each leave the Thread where it was.
PR 7: a project folder of several repositories moves too (`DEVICE_MOVES_VERSION` 2, `from.project`): the device finds
or clones the whole project (`PlacedCheckouts.findProject`), mirrors the Thread's folder in it with each repository's
worktree at its place inside, maps the carry's paths into it (`MoveArrivalDeps.here`) and keeps it as one checkout, as
a start there would; a device that says 1 reads "takes a Thread of one repository only. Update Mako there". The
device's ready refuses a harness installed and not signed in there, before anything is released.
`test-device-moves.ts` moves a project of two repositories there and back. Not yet: the carry's home files.

PR 7, the live proof (`scripts/prove-device-moves.ts`; `prove-device-moves-linux.ts` with a container of the Linux
device image; the cloud's proof driver, `linux-device-proof.ts --proof moves`, runs either on a throwaway staging account): two real
hosts joined to one account move a Thread with an uncommitted change, an untracked file and an unpushed commit there
and back, a turn on each side hearing every earlier one. It found the hand-over refused by the device it went to: the
Thread's record names its unset fields as undefined, which the destination's JSON read of a host call's arguments
refused, so every move ended unsettled. Arguments to another device are now read as the wire carries them
(`deviceCallArgs`, which `test-device-moves.ts` uses too). An Apex whose Fins report through the account goes with
them at work (`Agents.carried`; the release held it before, though the plan let it go), and one that moves to the
device its Fin runs on makes that Fin the device's own again (`keepReunited`), so its reports wake it there. One run's
Apex moved 0.9 s after it started a Fin on the Linux device, before the account had answered the Fin's record, and
was refused as if the Fin's reports reached it only on the Mac; a move now waits, at most `RECORD_SETTLE_MS`, for the
account's word on the records of its Thread's Fins (`Agents.treeSettled`). On a
Linux machine that had never run OpenCode, the first move there failed now and then: its records were written into
OpenCode's store while OpenCode's first launch, read ahead as the device got ready, was still making it. The arrival
now waits for that read first (`MoveArrivalDeps.launching`, at most a minute). The container is for Docker's own
system (`lib/device-image.ts`; `--platform` picks the other), so on Apple silicon it runs natively as arm64. Early runs
of the amd64 container under Rosetta lost the Linux host to SIGTRAP (signal 5) in 3 of 5 runs, at the last step, as
OpenCode resumed the Thread an agent had moved there, while the proof was being built. Built from main it didn't come back: 0 in
15 runs of the amd64 image under Rosetta, with and without core dumps on, and 0 in 10 native arm64 runs that reached
that step (2026-12-06), so which process trapped was never caught.

PR 11, the proof widened to the newest pieces, between the Mac's host and a native arm64 Linux container on staging
(31 steps, 2026-12-06): each move asked as the place picker asks it, weighed first (`mako:thread-move-check`, 0.6 to
1 s) and the way back asked of the Mac, which relays both to the device running it; a Codex Thread refused with
Install there, installed from the Mac (5 s), then weighed "isn't signed in" with Sign in, the device running Codex's
own sign-in at the Mac's ask and its page (auth.openai.com) coming back in 0.2 s; a project folder of two
repositories there and back (5.6 s there, 5.1 s back), both devices' work in each; Move to… on the phone (3.3 s from
the press to "Moved to"); the phone carrying a Thread on the Linux host from Codex onto OpenCode from its composer's
chip; and a cloud Thread taken straight by the Linux host, which never ran it (5.2 s). The one thing stood in for is
the person finishing Codex's page at OpenAI: the proof cancels that sign-in and writes the key sign-in Codex's
`login --with-api-key` would. It found Codex with no login there read ready (Codex lists its models whatever its
login; its own login with no credentials now reads signed out, and a device refuses a harness whose active account
does). It also found a Thread started on Codex with a title listed as "Codex session" on the phone before and after it
moved (and "OpenCode session" once the phone switched it to OpenCode): a start's title named only its Session, never
the Thread, so the Thread had no name of its own for the list to say or a move to carry, and the list fell back to
whatever title the row's Session had there, which a Codex session doesn't keep. A title a new Thread is started under
is now the Thread's own name in its store (`startNamesThread`), for every harness, and the move carries it; the
driver finds both phone Threads by their title again.

## 3. Starting anywhere

On the phone and in a browser, **New Thread** lists each device and project folder separately. A common
GitHub origin groups the choices for display. A listed folder starts directly on its device, including folders
without a remote. Only typing a repository asks the device to find or clone it. Devices need no cloud subscription.
When a listing omits the project, the chosen device must resolve its worktrees before its folders appear.
Changing the destination clears the project. A remembered choice applies only to that account, device and folder.

The composer pins the Session that named the project. It checks the account, device, Thread, conversation,
Session and generation again after asking which Apex covers a message. The owner checks its own listing after
preparing the start. A Thread’s **+** uses the exact Session folder, including a shared worktree. The store
commits the sibling or Apex handover only after its first journal is written. Refusal leaves the draft in place.

The optional `webSource` on `mako:live-start` uses the existing host call. Existing callers omit it. Older owners
can still take a listed project start with the browser’s checks. A **+** carries a fresh Session ID, so an owner
without this support refuses the unknown Session before starting. There is no second placement request.

A new Thread starts on the place the composer's picker names. On a device it's `mako:live-start` on that device's
host with the project's folder there: the device's checkout of the project's remote, cloned when it has none
(`mako:move-ready`'s preparation without a move), started as a placed Fin's is. A start on a device that's off or
asleep isn't offered (section 4).

**Built:** PR 2. `mako:live-start` takes `options.device`; the desk's host (`CloudConversations`, `#startOn`) reads
the folder's `origin`, asks the device for its checkout of it with `mako:place-checkout` (gateway-allowed,
`PlacedCheckouts.find`, so a clone under way for a placed Fin is the start's too) rather than a move's preparation,
starts there in that folder, and follows the conversation as that device's from its first batch. A device that’s quiet, has never connected or needs an update cannot take a start.

PR 4: a device has one checkout finder (`Conversations.checkouts`), which a start there, a Thread moved there and a Fin
placed there all ask. Only requests for the same repositories under the same authorization and with
the same fallback can share a clone in progress. With a device chosen, the desk's harness and model chip lists that device's harnesses, each one's
models and accounts there, read from it (`mako:device-harnesses`, relayed to the device's `mako:place-harnesses`), and
the start carries the model and account chosen there, nothing of this Mac's. The web app and the phone already list a
Mac's harnesses from that Mac (`macCatalog`). A harness is signed in there when its profile doesn't refuse for want of
a login and its active account isn't read signed out (`HarnessAccount.signedOut`): Codex lists its models whatever its
login, so its own login with no credentials and no other provider in its config is read signed out. A key in the
host's environment doesn't count, since no launch passes it on (docs/multiple-accounts.md, rule 5). The live proof found a Codex with no login there read ready.

The desktop checks the chosen device again on Send. If it cannot answer, or a model or account chosen there is
gone or signed out, the message stays in the composer. Choosing a replacement or accepting that device’s default
for the missing choice keeps the other choice. The destination checks explicit choices again before starting.
A paired device needs no cloud subscription for these checks.

An open Thread takes its model and tuning from its owner. A matching local folder or native session ID says
nothing about that remote Session. A move carries the running model and its options ahead of older saved settings.
The source checks each tab’s settings and account again when it releases ownership. The move plan keeps the
live access mode separately from the grant it sends. A harness reporting no mode can use the saved grant.
If the tab and the saved grant disagree, either may be newer. Open the tab on its device and choose its
access level again before moving. The source also checks a recovered release before sending a handoff
that has no answer yet. After restart or eviction, the host
reads the pin from the active binding in the journal listing, without opening the transcript. The pin stays
on the host. A missing binding stops the move until the tab reconnects.

A named account is local to one device. Switch the Thread to the harness’s default account before moving
between devices. An explicit default requires the destination’s own default login, even when a named account
is active. The destination reports a missing login as it prepares and checks again before claiming the Thread.
An unpinned tab can use the destination’s active account. Cloud moves use their own provisioned sign-ins.

## 4. What stops a place, and the one action for each

| What | Said in the picker | The action |
| --- | --- | --- |
| The device is asleep | "Asleep since 2:14 PM" | None needed to choose it later: a message waits for it in the account as today. A move or a start isn't offered until it's back; the row says "Wakes when you open the lid", and the list moves it there once it's back. |
| The device is off | "Off since Tuesday" | The same; a Thread there offers Continue in the cloud, as today |
| It lacks the harness | "Codex isn't installed on build-box" | **Install Codex there** (`mako:harness-install` on that device), then the move goes on |
| The harness isn't signed in there | "Codex isn't signed in on build-box" | **Sign in on build-box**: the harness's own sign-in runs there, its page opens here and any code it shows goes back (`mako:place-sign-in`). A harness that doesn't sign in from elsewhere, or a cloud machine: **Move it on Claude Code**, the nearest harness signed in there, taken by the next message as the cloud's `instead` is |
| The harness can't resume in another folder | "Devin can't go on in another folder" | The same switch |
| The repository isn't cloned there | nothing: the device clones it from the remote as the move begins | none needed |
| The project has no remote the device can clone | "This project has no remote build-box can clone" | **Push it** once its remote is set, through the Git panel's publish |
| The device runs an older Mako | "Needs Mako's update" | **Update build-box**: a machine this Mac set up over SSH is set up again from this build (`mako:machine-setup-again`); a Mac, a machine joined by hand and the device container are asked over the account (`mako:place-update`), which checks for its update and installs it once its turns end (a Linux machine from the rolling host-linux release, docs/linux-device.md); a host no launcher runs, or one reached from a browser, says what updates it there |

**Built:** bringing devices along by themselves (`DeviceFollow`, `application/device-follow.ts`). Nobody has to press
Update: each person's Mac (and any host that isn't a cloud machine) looks at the account's other devices as it starts
(so as it starts on a new build, which is how a new release's pinned harness builds arrive too), as the account says a
device is back online (`device-quiet` with no `since`), when its link to the account opens again, and every half hour
as a backstop. One rule for every device kind:

- a machine this Mac set up over SSH (`machines.json`) whose host build (`packedBuild`'s ID, read over SSH by the
  setup's own `probe`) isn't the one this Mac would send is set up again from here (`MachineSetups.again`, marked
  `auto`, so an approval page is never opened unasked); only the Mac that set it up does this. A machine whose host
  lays the build out beside the running one and moves to it once no turn runs (docs/linux-device.md) says so in the
  same probe (`staged`): it stays Updating… until it runs that build, and the build isn't sent again meanwhile;
- any other device is asked over the account (`mako:place-update`), which checks for its update and installs it once
  its turns end. Before asking, the device's own word on what it runs is read (`mako:place-version`, gateway-allowed:
  its version, its build ID, and its updater's state, read without starting anything), since the account keeps only
  the version a device joined with. A device on the same build, or on a release at least as new, is left alone. A
  checkout's 0.0.1 can't be ordered against a release, so such a device is asked once per build of this Mac and its
  own updater decides (a build that doesn't update itself answers `unsupported`, and is left alone). A locally signed
  Mac with its automatic update on answers from that: it builds `origin/main` in a clean copy now and installs it
  once quiet (docs/updates-and-exit.md, "Building and installing by itself").

Nothing storms: one device at a time; each device is brought to, or asked for, each build of this Mac once (`target`,
kept in `device-follow.json` so a restart on the same build asks nothing again); one that says its update is under way
is looked at each minute and not asked again (after two hours with nothing changing it's asked once more); a failed
try is tried again by itself after 5 minutes, 15, an hour, then every six hours; a device asleep or off is left until
it's back. Two Macs ask each other once per build each, and a device only ever installs what its own updater has, so
neither loops. Every try lands in the host log under `device-follow`.

Settings › Devices on a Mac reads this host's follower (`mako:device-follow`), and lists each device's Mako as the
device said it (`mako:cloud-devices` puts it in place of the account's record): **Updating…** while a setup runs or
the device downloads or waits for its turns, with the step or the device's word under it; **Up to date** once it runs
this build or says it has nothing newer; and where a try didn't land, "Needs Mako's update" with when it's tried again
(`followedRow`). The web app asks each awake device `mako:place-version` as it reads the list, and says Updating… and Up
to date by the device's own word (`versionRow`). A place picker's "Needs Mako's update" row reads Updating… while the
follower brings that device along, the same line as an Update pressed there (`followedUpdating`, `usePlaceFixes`).

This Mac's own update isn't changed by any of this: a signed Mac downloads its update by itself and installs only when
the person asks (Settings › Maintenance's Install once agents finish), or another device asks it.

`npm run test:device-follow` holds these rules; `scripts/prove-device-follow.ts` proves them live against a cloud: a
Mac on an older release, its turn held at work, brought along by one on a newer release, installing only once the turn
ends; and with `--ssh`, a Linux container this Mac set up, set up again by itself once this Mac's host build changes.

Asleep and off are the account's word: a device's runtime link says why it goes quiet (`going-quiet` with `sleep`,
`quit` or `sign-out`), the account keeps it, and `device-quiet` and `/v1/devices` carry it. Quiet without a word (a
crash, a pulled cable, a lost network) reads as off.

A wake checks both the account link and the device runtime link, even when the last reply was recent. A network
change can strand both sockets without closing either. Each open link gets one ping and the same 1.5 seconds to
answer as a machine wake. Repeated wakes and watched sends share that check without extending the deadline.
Only an unanswered link reconnects. An ordinary request to reach the account still trusts a recent frame. One that
finds the account's link open but quiet, as after a pause, asks it rather than replacing it at once: a turn's owner
check that reaches the account just after a resume would otherwise drop a connection whose answer had already
arrived, with whatever the cloud was sending on it. It sends its own ping and dials a spare connection beside it, as a
cloud machine's wake does (`reconnect`), and the link is replaced only if that ping goes unanswered. Where such a
wake is already asking the connection, the reach waits for it instead. A desktop's resume asks with a network change's
ping, which the reach doesn't wait on: it asks again beside it, and whichever deadline finds the connection
unanswered replaces it, once. The runtime link, which that request wakes too, is held to the same rule, and is left
to a network change's ping already out.

While signed in, a device host listens for address and default route changes even with direct routes off. On
macOS the bundled helper watches System Configuration. On Windows the host helper listens to IP Helper. Linux
uses `ip monitor` where installed. A burst shares a single 200 ms window starting at the first notification.
The host checks the account and runtime links as above. Each viewer session also runs its existing wake check.
Watches on the same connection share one ping. If the connection stays silent, the watches end so their readers
can subscribe again. A call that lost its answer stays unknown and is never replayed by this check. Healthy
connections and the HTTP pool stay open.
If the links need a new token after the switch, the next refresh uses a fresh HTTP connection. Going to sleep
cancels pending notifications and holds off new ones until wake or the end of the runtime's quiet period.

A missing or failed listener falls back to address changes seen by the direct listener's existing check, where
enabled. Without a signal, an otherwise idle link still checks for over 60 seconds of silence at each 25-second
heartbeat. A switch that keeps the same addresses can still be heard through a default route change.

When an owner sends an update to a gateway watcher, three seconds of silence on its runtime link trigger one
ping. Any incoming frame settles that check immediately. A later send starts its own check, even if the previous
deadline hasn't passed.

The host lets the socket deliver queued frames before acting on a missed heartbeat or probe. Any frame after a
probe's ping answers it, and so do bytes that reached the link's connection after the ping but haven't been delivered
yet. The cloud's frames come compressed, and the WebSocket inflates each on the threadpool, three trips in a row for
a final frame, before it delivers the message. A pong that came in while the desk's loop was held, or while its
threadpool was busy with its own file work, was read off the connection by the deadline but not yet delivered, and
the link was replaced anyway. On 2026-12-24 a desk whose loop was held 1.6 to 8.8 s at a time replaced its healthy
runtime link six times in an hour, and each replacement held the reads waiting on it for tens of seconds. So each
probe notes how many bytes its connection had read when it pinged, and at the deadline, after an I/O turn, any more
means the connection answered (`CloudLink`'s `#arrivalsSince`, `socket-arrivals.ts`). A probe with nothing more is
decided at its deadline, as before, however busy the threadpool is. Bytes that arrive and are never delivered (a
threadpool stuck for good) keep the link only until probes have found them waiting for a minute, the bound the
heartbeat holds an idle link to. Every probe holds it, not the heartbeat alone: while ownership work waits, the
heartbeat leaves the link to that work's own probes, one at the first five-second tick after the last one's deadline,
so the first of those past the minute replaces it (`arrivals: undelivered`). The minute is one this process ran
through: from the first probe that found the bytes waiting, each gap to the next finding counts up to the longest gap
those probes leave, their longest deadline (3 s past a round trip taken as 10 s at most) rounded up to the next tick,
15 s, so a slow path's link is replaced at the same minute as a fast one's. A delivered frame starts it over. Neither the time since the last delivery nor the wall clock since the first finding is that minute: a pause of
the whole machine lengthens both though nothing went undelivered while the process ran, so a link whose answer came
across a pause of more than a minute is kept, whether or not a probe had found bytes waiting just before it (an idle
link's heartbeat still replaces it after such a pause, as nothing was heard for a minute). The probe ownership work
sends as a link opens waits for the open's channel message (below), so it's judged by bytes like every other. Whoever
waited on the link's `reach` hears it opened before that probe goes out; the account's link is the one both reached
and waited on. The connection is found through the HTTP client's documented diagnostics channels (`undici:client:connected`,
`undici:websocket:open`), joined by the connection's local end, by one `SocketArrivals` per host that its account's
links share. A cloud machine's runtime link isn't given one and judges by messages. Where that end is shared or unknown, as a proxied
`wss://` link's tunnel and the TLS connection inside it share one, the link judges by messages alone. It says so once
per connection (`cloud <link>: connected`, with `arrivals: unseen`, the negotiated `extensions`, and `watched`, how
many connections the host's `SocketArrivals` watches, which a leak would grow) and on each
replacement (`arrivals`: `none`, `unseen` or `undelivered`). The join is by local end alone: a WebSocket on a connection opened
before the host's `SocketArrivals` existed, whose local end another connection to a different remote shares (Linux
can allow it), would be joined to that other one; the host makes its `SocketArrivals` before it opens any link. An HTTP/2 WebSocket would be joined to its session's connection, whose bytes
include other streams'; the HTTP client doesn't use HTTP/2 for these. Over `wss://`, TLS records that aren't frames
count as bytes too. Each is bounded by the minute. The host's gateway sessions (`clientSessionOverSockets`, given
the same `SocketArrivals` as `arrivals`) judge their checks the same way: a wake's, a follower's or a quiet
connection's check is decided after an I/O turn, and bytes that reached the connection after its ping keep it and send
what the check held. Their heartbeat, which counts only delivered frames, still ends a connection nothing was heard on
for `silentMs`, the bound there. A session given no `arrivals` (a browser's, a direct route's) is answered by delivered
frames alone. A watched update and a machine wake each allow 1.5 seconds for a reply. Ownership work waiting on the account allows three seconds.
Each of these, and each viewer session's own checks, runs past its connection's round trip as it has shown it
(`AnswerTime` in `@mako/protocol`): until the first pong, how long it took to open; from then on, a smoothed round trip
plus four times its variation, as TCP times a retransmission (RFC 6298), so the deadline follows a path that gets slower
or faster. A link seconds from the cloud (a satellite, a phone on a weak signal) answers late and is kept. With fixed
deadlines, a 3-second round trip replaced the links at every probe, and each replacement cut off the reads under way,
so a watcher never opened a conversation. One that stops answering is still replaced, its allowance past its round trip
later. Round trips are read on a monotonic clock, which on macOS and Linux stops while the machine sleeps. The round
trip counts for at most 10 seconds (`ROUND_TRIP_MOST_MS`), so a probe still finds a dead link well before the minute a
silent one is given, and an answer that took that long measured a pause (a stalled process, or a sleep on a platform
whose clock counts it), not the path, and counts for nothing. A wake or network change measures the round trip afresh
from the answer to the next ping it sends (an answer to one already out measured the old path, or the pause): one slow
answer before it would otherwise keep a fast path's deadlines long for minutes, since answers come once a heartbeat. A viewer connection still opening isn't pinged: its opening is its answer, and pinged
before it opened, a new connection on a slow path was dropped before its answer could arrive. A path that died before
the upgrade was answered leaves a socket opening for minutes, though, so one still opening is given a dial's time: its
slack, 3 seconds for what no pong pays (a lost SYN or TLS record waits TCP's first one-second retransmission, a name
looked up afresh after a network change waits on the resolver, and the gateway does its own work for the upgrade), and
three round trips (TCP, TLS and the upgrade). Measured through a proxy delaying each way, a dial took 223 ms at a 50 ms
round trip, 4.5 s at 1.5 s and 9.0 s at 3 s. The round trip is the longest standing for the path now: what the session's
other connections to the same gateway show, unless a wake restarted one and its answer hasn't come, or it was measured
two heartbeats ago; and on the desktop, what the account's links to it show. While neither link shows one (before they
open, or between a pause and their first answer), the desktop goes by what its last request given a connection token
took: a refresh, or at sign-in the enrolment or the approved poll of a code. That request reached the same cloud just
before the dial, but it also paid for its own connection and the cloud's work. It stands for a minute, as a link's
round trip does, and a request that took 10 seconds or more measured a pause and counts for nothing. Unlike a link,
which keeps its earlier measure past such an answer, the time before it is dropped too, so a dial falls back to the
most a round trip is taken to be. A wake or
network change drops it, along with the links' round trips, as all of them measured the path before; a token asked
for after the change is timed afresh. With nothing measured, it's 10 seconds each: on the web client, whose token can
come from elsewhere, and on the desktop from a wake or network change until a link answers or a token is asked for. Past that, it's dropped and its socket closed. A call made on it is
answered as never sent, since a call is written only to an open socket, so its caller can repeat it. It's looked at with each
probe and wake, and with the quiet check every 5 seconds from its dial, so an idle conversation's reads don't wait on a
socket that will never open.
A frame counts only if it arrived after the probe began, even when the timestamps match. The idle heartbeat leaves
an active wake to finish its own check. A reply keeps the original socket and closes any unused spare. An unanswered
probe replaces the link without repeating an operation or changing the account's rules for reporting a device quiet.

A call to the cloud over HTTP waits 15 seconds for its answer to begin once it went out on a connection
(`REQUEST_MS`, its status and headers; an upload more, by its size). Until it goes out, it waits as long as a new
connection's TCP and TLS handshakes take on the path (`connectingWithin`: 3 seconds and two round trips at the links'
round trip, as a dial's are timed, or at 10 seconds each with none measured), and never less than `REQUEST_MS`;
undici's own 10-second limit on a handshake is raised to the slowest path's (23 seconds) so it doesn't cut first.
Timed from the call's start, every call needing a new connection at 3 seconds each way failed before it went out (its
handshakes take 12 seconds, its answer 6 more), and undici closes a connection idle for 4 seconds, so most calls at that
delay need one. A call whose connection didn't open within what the path's measure gave it says the path slowed under
that measure: no measure taken before the call began times a dial again (`dialRoundTrip`), so the next call is given the
most until a link's next answer measures the path afresh, rather than failing the same way for the minute a measure
stands. Nothing is woken for it: a wake probes each link and viewer socket with a second and a half past its old round
trip, and on the slowed path that would replace connections that still work. Past about 5.75 seconds each way (two
round trips over 23 seconds) no call's new connection opens: that's the most a round trip is taken to be (10 seconds),
as a link's dial is capped. The slowest path measured, 3 seconds each way, opens in 12.

Its body is then read for as long as it keeps arriving, and fails once nothing of it has come for 15 seconds
(`ANSWER_STALL_MS`, `timedByProgress`), or once it comes slower than the slowest a body is read at (`ANSWER_SLOWEST`):
its waiting may reach a minute and as long again as its bytes take at 1 KB a second, so a server trickling a byte at a
time fails in about a minute while 5,000 rows at 64 kbit/s (5.8 MB in 12 minutes) earn eight times what they need. A
ceiling from the answer's length can't serve: the cloud's edge compresses JSON and says none. A body nobody begins to
read within 15 seconds of its headers is let go, and a call that doesn't read its answer lets it go at once (a call
that needs only the status, or refuses an answer because the sign-in changed meanwhile): an unread body otherwise held
its connection paused for as long as the process ran. Both clocks run only while the body is read and waits on the
network, so a reader slower than the network isn't failed.

A call is reported once, as its answer begins (`cloud.request`, by its status): a caller that reads only the status
never reads the body, and would otherwise be reported only when the body is let go. A body that then stalls or breaks
off is its own event under the call's correlation ID (`cloud.answer`: `stalled`, `silent` or `slow`, or `failed`, with
the bytes it got), so each call is counted once and `failed` on a call stays a 5xx; a body cut because the host is
stopping is neither. Its `cloud request` line
(`stage: body`) says the same, and a body read whole or cancelled after `SLOW_REQUEST_MS` says how long it took, so a
list that took 73 seconds reads as slow. The words a stall gives its caller say only that the answer stopped. One
deadline over headers and body failed the account's list on every read on a slow path: measured through a proxy
modelling the path (TCP's slow start, and the handshakes of a new connection), 500 rows (about 575 KB) failed at 1.5 s
each way, at 3 s each way on a kept connection, and at 64 or 128 kbit/s, and now arrive in 15 to 73 seconds.

A device's version of moves is its own word (`AgentsCapabilities.moves`), read as the picker opens, never guessed from
the app's version: an older device's answer has none, and it reads "needs Mako's update".

**Built:** PR 4, for a start's harness: with a device chosen, the line beside the place (`DeviceHarnessLine`) says a
harness not installed there with **Install on build-box** (`mako:device-harness-install`, the device's own
`mako:harnesses-act` install, read again until it's listed), and one not signed in there with **Use Claude Code**, the
nearest in the person's order that's ready there, else **Run on this Mac** (`placeHarnessBlock`). A send that comes
anyway is held on this Mac with the same action, so the device is never asked to start what it would refuse; this
Mac's own install, sign-in and version lines stay quiet for a start elsewhere. On the web app and the phone, such a
harness offers the nearest ready there (`withInstead`). PR 7, for a move: `CloudMoves.check` (`mako:thread-move-check`,
`DeviceMoveCheck`) weighs a move to a device before anything is made or released: the Thread's own word (its tree,
its turn, its checkout), then the device's, asked at once: its `moves`, its harnesses (`mako:place-harnesses`, with
`elsewhere`) and whether its Git reaches each remote (`mako:place-reach`, `git ls-remote`, nothing cloned). Each
answer is `ready`, `kept`, `unreachable`, `update`, `harness` with its `PlaceHarnessBlock`, or `checkout`.

**Built:** PR 6, the rows' actions. The account's `/v1/devices` link carries `why` while it's down (the cloud's change 577), so
each quiet reason reads as itself on every client: "Asleep since", "Mako closed since", "Signed out since", "Off since"
for one that went without a word, in `quietTitle`'s, `quietFix`'s and `healthWords`' words. One pure helper builds a
row's line and fix on the desk and the web app alike (`src/lib/place-fixes.ts`, `placeRowFix`), with each client's
reach in a hook (`usePlaceFixes`, `useWebPlaceFixes`): a machine this Mac set up over SSH is set up again from here
(Update nas, Start Mako on nas, Sign nas in again: `mako:machine-setup-again`, by its device in `machines.json`), its
setup's steps on its row; a Mac behind on Mako is asked over the account (`mako:device-update` relaying the
gateway-allowed `mako:place-update`, the same check and Install once agents finish as Settings › Maintenance), its row
reading "Updating…" until the account lists it current (`askDeviceUpdate`); anything else says what to do on the
device. Wake is a slot (`src/state/device-wake.ts`, `provideDeviceWake`), filled by the shared Wake
([device-wake.md](device-wake.md)): a row another device on its network can wake offers Wake; any other asleep or
silent row says how it's woken there.

**Built:** signing in there from here. A harness installed on a device and not signed in, whose sign-in Mako runs
(`nativeLogin`), is said with **Sign in on build-box** ahead of the nearest harness (`placeHarnessBlock` kind
`sign-in`, `PlaceHarness.signIn`). The device runs the harness's own sign-in (`AccountLogins`, as Settings › Agents
does there, `harnesses/place-sign-in.ts`) at the ask of the client the person is at: the page opens there, a code or
the address the browser ended on is pasted there and sent to the device, and nothing else of the login travels; once
it lands, the device makes that account the harness's and reads it again, and the client reads the device's harnesses
until it's ready. `mako:place-sign-in` starts, takes the code or cancels; `mako:place-sign-in-wait` is a read held 20
seconds and asked again, since a call through the account is answered within a minute and a sign-in takes longer. The
desk relays both (`mako:device-sign-in`, `mako:device-sign-in-wait`) and shows the card over the line
(`DeviceSignInAnchor`); the web app and the phone call the device and show it in the harness sheet. A cloud machine
refuses: its harnesses run on the account's sign-ins.

With sign-in sharing on and cloud access on the same Mako account, a new desktop can take a supported harness's
shared login into its own empty store. Mako Cloud refreshes the shared login and the desktops follow each refresh.
A local login takes precedence, including a CLI key with no refresh token. Signing out on a desktop leaves the
login available through **Use here** if another device still shares it. A cloud machine gets access alone.
The harness must support the store on that computer. Some saved API keys can also be taken on another desktop.
This does not copy the whole secret store. See [MCP](mcp.md) for which server settings follow the account.

PR 7, for a move: a move the device refuses for a harness it lacks keeps its notice above the composer with
**Install on build-box** in place of Retry, read from that device's harnesses as a start's line is (`weighDeviceFix`);
installed there, the move is asked again (`fixFailedMove`). A harness there that isn't signed in still says so with
Retry.

## 5. The place picker

**Today.** The desk's chip is Local/Cloud for a new Thread, "Where this thread runs" with Move to the cloud and the
slots' machines for one here, Bring back for one in the cloud, and the device's name alone for one elsewhere.

One picker on every client, the same component on the desk and the laptop browser (`PlacePicker`), and its phone form
as a sheet (`PlaceSheet`):

- **The chip** names the place with its glyph (`PlaceMark`: a laptop for a Mac, a server for a Linux machine, a cloud),
  "This Mac" for the device the window is on.
- **The list** is this Mac first (on a Mac), then the account's other devices, online ones first, most recently used
  first, then the cloud. Each row says its state under its name: "Online", "Asleep since 2:14 PM", "Off since
  Tuesday", "Needs Mako's update" (or "Updating…" while it's brought along by itself), and its one action where it
  has one (section 4).
- **For a new Thread**, choosing a place is where it starts. **For a Thread**, the place it runs is checked; choosing
  another moves it there, with the cloud's words for a handoff ("Its turn pauses here and goes on on build-box"). A
  Thread that can't move says why in place of the rows, as the chip does today (its tree, its harness).
- **On the phone**, the sheet is the same list, and the move strip (`MoveStrip`) follows any move as it follows a cloud
  move today.

A move's steps, its strip and its progress bar are the cloud move's, named by the destination: "Moving to build-box",
"Packing for build-box · 3.2 of 8 MB", "On build-box".

**Built:** PR 2, for a new Thread. One list on every client (`contracts/run-places.ts`, `placeList`, `placeLine`,
`choosable`): the desk's chip is `NewThreadPicker` over `PlacePicker`/`PlaceList` (`composer/place-picker.tsx`, rows
with a check and an optional action, made to serve an open Thread's moves next); the phone and the laptop browser show
it in New's `PlaceSheet`, Linux machines with their server glyph. PR 6: each quiet device reads as its reason
("Asleep since 2:14 PM", "Off since Tuesday"), and each row that can't take a Thread offers section 4's action, or
says what to do on the device (`placeRowFix`, which an open Thread's picker builds its rows with too). PR 7, on the
desk: an open Thread's chip lists every other device of the account that runs Threads (`ThreadMovePlaces`,
`composer/thread-move-places.tsx`, over `placeList`, `placeRowFix` and `PlaceList`), each weighed as it opens
(`mako:thread-move-check`) and saying what the move does, or why not with its fix beside it (Install Codex, Sign in
there, Use Claude Code). A Thread another device runs has the same chip (`DeviceRunPlace`): this Mac, the other devices and the
cloud, its moves asked of the device that runs it (`CloudConversations` relays `mako:thread-move` and its check to
that device), which takes it straight there. `test-thread-move-ui.mjs` scenes 16 and 17.

A device checks for waiting messages when it receives the list, when a Session returns to it, or
when that Session’s queue changes. Before asking the account to take a message off the list, the
owner commits its input and placement to a private intake record. It checks the same account,
device, Thread, conversation, Session and owner generation again at admission. It leaves a Session
alone while it is unlisted, moving, archived or owned elsewhere.

A lost claim reply or a process exit can leave only that record. On a matching listing the owner
checks the local request journal. A matching receipt stands, even for a turn that already finished.
Without a receipt the journal shows the original message as uncertain. Neither a missing message
on the list nor an unanswered claim permits another claim or another turn. A refusal or a durable
journal result clears the intake immediately.

The local intake holds at most 128 reservations and 8 MiB of input. At capacity new messages stay
with the account. Released slots wake only messages held back before a claim. The owner checks
the current listing and placement again without polling the account.

After seven days, or at the next intake access if the desktop was off, unresolved reservations
release their slots and lose their words and identities. A fixed Bloom filter keeps six bits per
expired ID in a shared pool of 8,388,608 bits. Its bits never clear. A collision can leave a fresh
message waiting at the account, but an expired claim cannot run again. The intake stays on the
receiving desktop and never travels with the Session.

Sending to a Thread on another device and moving it are separate actions. The owner can accept a message or
steer while a move is blocked. An offline copy hides the picker. When the account reports that a quiet
device is back, the window reads the live Thread again without waiting for the next wake probe. A move
check from an open picker can also reach the owner while the host remembers it as offline. Even a refusal
to move proves it answered. A failed check leaves the copy in place. These reads never resend a message
or move a Thread.

When the live Thread is running a turn, choosing a device asks its owner to hand off that turn. The owner
checks the worktree, the destination and the Fin routes before pausing. Picking the cloud from another
device still moves between turns. An offline copy cannot request a pause based on stale activity.

Watched conversations on the same device connection share a liveness check while it waits for an
answer. A wake or another silent conversation can shorten the wait but never extend it. Any frame on
that socket answers the check. A replacement socket inherits no pending check.

The host closes its account before the last calls finish. While those calls drain, a conversation
that loses its stream cannot open another connection through the closed account.

The desktop and web readers combine a whole Session list with changes on the account stream.
A refresh can fill a gap even if a later event arrived while the read was in flight. For each
Session, waiting queue, quiet device and archived Thread, `AccountSessions` keeps the number
of the latest change since the last snapshot. A withdrawal counts even when the reader has
yet to see the row. The snapshot replaces everything it covers and leaves later changes intact.
Only a snapshot older than the last whole read is discarded. A snapshot at the same number
can correct the list. A change of account clears the list, pending events and numbers together.
This is local bookkeeping. The messages exchanged between builds stay the same.

When the account reconnects during a session list request, it needs a fresh list for the new connection.
The host combines overlapping requests into one follow-up read even if the earlier read failed. A failure
alone does not schedule a retry. See `test-cloud-conversations.ts` and `test-owner-check.ts`.

PR 9, on the phone and in the laptop's browser: a Thread a Mac or a machine runs offers Move to… when the account has
another device or the cloud; its sheet (`MoveSheet`) lists the cloud and every other device (`places`), each awake one
weighed by the Thread's device as the sheet opens (`mako:thread-move-check`, `checkDeviceMove`) and said on its row:
"Online" and choosable, or what stops it, with **Install Codex** for a harness the device lacks, run on that device
itself (`mako:harnesses-act`) and weighed again until it's there, **Sign in** for one not signed in there (`DeviceSignIn`,
the harness's own sign-in run there), and `placeRowFix`'s action for a device that can't
take one. A device chosen is asked of the Thread's device as `mako:thread-move` with `to`, and the strip says "Moving
to build-box", then "Moved to build-box" (`WebMove.to`); a cloud Thread comes back to any device that runs Threads.
`test-web-client.ts` holds each row's line and fix (`movePlaceRow`), the calls each sends, and the strip's words.
PR 10, the harness switch on the phone and in the laptop's browser: a device ready on another harness than the
Thread's (`PlaceHarnessBlock` kind `switch`) says which on its row with **Use Claude Code**, which makes it the
composer's harness as the desk's fix does (`setComposerHarness`) and gives way to the composer. The laptop's browser
runs the desk's own composer, whose chip already switched harnesses; the phone's chip now does too: its sheet lists
the harnesses where the Thread runs (the device's `mako:place-harnesses`, or the cloud's), one not signed in there
listed and not choosable, and the next message goes on on the one chosen with the whole conversation, as the desk
sends a switch (`acp.handoff`, `mako:live-transfer` on the Thread's owner). Then the Thread moves.

## 6. Agents

**Today.** `thread_move` takes `to: cloud` or `back`; `agents_start` takes `place: here | device:<name> | cloud` for a
Fin, and `agents_move` moves a Fin to another harness only.

`thread_move`'s `to` takes any place: `cloud`, `device:<name>` (resolved among the account's devices as a placed Fin's
place is, `here` for this one) and `back`, the device the person is on when they ask, else the one it came from. On
full access it goes; below it Mako asks the person first, as today. Every refusal names its fix as section 4 does, so
an agent that's told "Codex isn't signed in on build-box" can move it on the harness the answer names.

**Built:** PR 3: `thread_move` takes `to: device` with the device's name (`mako thread move device <name>`), found as a
Fin's place is (`deviceNamed`); an ask below full access names the device in its card. `back` is unchanged, and this
device named brings a cloud Thread back, and a cloud Thread named to another device goes straight there: the call relays
to that device's `mako:thread-return`, which takes it (section 1). A cloud machine's own agent asks the person, as
`back` does, with the device's name (`AgentAskWant` back's `to`); their allow sends it there from where they answer
(`ThreadReturnOptions.to`, relayed by their host). PR 7: `thread_move` to a device asks `CloudMoves.check` first, so
what the device would refuse (a harness, its Mako, its remote) is said with its fix before the person is asked or a
turn is handed off.

### The person's own devices get their grants

A device signs a grant for a Thread on one of the person's paired devices the first time that Thread acts there,
without asking, in every protection mode (`DeviceTrustHost.check`, `#standing`). It covers the device's usual
capabilities (commands, files, ports, the computer), never a harness's sign-ins, which are still asked about. A grant
the person revoked and a Thread they refused stay refused. Before this, pairing gave no grants at all: every call from
the person's other device was audited as one enforcement would refuse (`grant-missing`), so enforcement, and MCP
sharing, which needs it, would have turned their own devices away.

Each device keeps its paired devices in its `devices/trust.json` (`paired`), in step with the verified list: a device
that joins is added as `paired`; the first read by a build that knows this adds every device already on the list as
`migrated`; a device taken off the list goes. Settings › Devices shows each paired device's standing under Trusted
devices, and **Ask for each Thread** turns it off for that device (`unpaired`), so its Threads ask the first time
again; **Allow its Threads** turns it back on. Reading the list again doesn't undo the person's choice. The default
protection mode doesn't change.

Each decision logs one line, `decided a call from elsewhere` (`op: device-trust`, `stage: decide`, with the outcome,
refusal, mode, action and Thread), and the calling device logs `signed a call to another device` as it signs. Both
carry the same `correlationId`, a UUID each works out from the signed request's nonce (`callCorrelation`), so the two
lines match without the call carrying anything new.

### Changing a device’s run permissions

In Settings › Devices & sync, change **Run cloud Threads here** and **Accept API runs** on the device itself
or from a paired desktop while the device is online. Browsers and unpaired desktops show the current values.
To manage another computer, pair the computers under **Trusted devices**.

The destination host checks the sending desktop against its refreshed trusted key list, including when Thread
grant protection is off. The signed request binds the sender, destination, setting and value. Each nonce works
once.

A read of the list that fails (the account out of reach for a moment) changes nothing the device verified before:
the person's computers are still known from that list for an hour, while the device reads again after 2, 5, 15 and
30 seconds and then every minute. A desktop calling from a key the list doesn't have (one just paired or rotated)
is refused only after the list is read again. Changing the list (pairing, taking a device off, revoking) needs a
read that just succeeded. Past the hour a revocation could have been missed, so calls are refused, saying the
account hasn't been reached, until a read succeeds. Before this, one failed read turned every paired computer away
as unknown until the account next said its trust changed. Several readers at once (the account's word on each change,
a call, Settings) share one read, and a failed read is logged once, by the read, not by each reader that waited on it.
`scripts/test-device-grants.ts` covers each case. A Thread grant alone cannot change a setting. The destination writes its own API preference and advertises
its own slot choice. The gateway still opens and manages individual slots.

The signed call uses a new host operation (`mako:device-permission-apply`) on the existing link. Older hosts
refuse unknown operations, and current hosts refuse the old unsigned slot write from other devices. There is
no fallback to an unsigned request. Update both hosts for remote changes.

## 7. API runs on a device

A run started through the public API can run on one of the person's devices, never only in the cloud. A device takes one
only while its person has turned on **Accept API runs** for it in Settings › Devices & sync, and only for a key that names it.
The account checks both, and the device checks its own record again before it starts anything
(`mako:api-run-start`, `ApiRunStarts`). The run works in a worktree of the device's checkout of the repository, cloned
when it has none, so the person's own checkout is never what a key's run changes.

The run's Thread is bound to its key before its harness starts (`LiveStartOptions.apiRun`, kept in the Thread store). Its
tree can do anything the person can: start Fins, move them and its own Thread, message or hand work to other Apexes,
make an Apex, run an automation. Whatever it starts, moves, hands or sends lands only on places the key names, and on a
device only while that device accepts API runs; anywhere else is refused with why and the one fix: add the place to the
key, or turn on Accept API runs for the device. That work carries the binding: a placed Fin, a moved Thread (in its
carry), a new Apex, a handed Fin, and the turn of another Apex that answers the run's message, whose starts are held to
the key. That turn's binding is marked `handed` with the message it answers: a device asked to start one of its Fins
asks the account by the run's key and that message (`ApiRunBoundAsk.handed`). The account answers only for a message it
tied to the run: mail between devices it admitted from the run's tree (stamping `Mail.bound` itself, never trusting the
sender's), or mail on one device that the host registered (`API_RUN_HANDED_PATH`), which the account takes only from a
sender in that run's tree on that device under a live key. The Apex's other turns stay the person's own. The person's own moves of the run's Threads aren't held, and
the binding goes with them too.

A key with `threads:any` (on by default; the person can take it off a key) can also continue one of the person's own
Threads on a device, under the same two checks: the key names the device and the device accepts API runs, else the
start is refused naming that switch. Each turn the run asks of it arrives as `mako:api-run-continue`
(`ApiRunContinue`): the host checks its own switch again, binds that turn alone to the key (`turnKey(request)`, its
binding `handed` with the turn's request), and prompts the Thread as the person's next message would. The account tied
that request to the run before sending it. So the Fins that turn starts follow the key's places and each device's
switch, and a device asked to start one of them, or to take an Apex handoff from it (`ApiRunHanded.via`), is answered by
that request. The Thread itself stays the person's: its own turns, and the Fins it had before, aren't bound.

A run on a device streams and reports exactly as a cloud run does: a caller can't tell where it ran from its events. A
cloud run's events are its Thread's log in the account, which its machine's host fills with every live batch over the
runtime link (`MachineRuntime.event`, `RuntimeThreads`). A device run uses that same path, for its own tree only. The
account makes a Thread for the run's log before it sends the start (`apiRunLog` in `@mako/protocol/device-runs`, named
from the run's conversation), run by the device's runtime under the first generation for good. The device's host keeps
that log for the run's conversation before its harness starts, and for its Thread once placed (`RunLogs`). It then
writes each live batch of the run's tree into it: the run's own conversations (a harness switch's too) and its Fins'
there. Nothing else of the device goes. Each batch is cut to what the gateway carries, as a machine's is
(`gatewayEventLine`). The start's answer names the log (`log`), and the account reads the run's events, its replies and
its Fins' reports from it. A host from before names none, and its runs' events aren't read.

What the device owes the log outlives a dropped link and a restarted host. The runtime's `RuntimeThreads` now lives
across links, so a link that drops mid-turn resends what wasn't acknowledged, in order, once it's back. The log's numbers
and the events not yet acknowledged are kept on disk (`RunLogStore`, `<data>/cloud/run-logs`, an `OwedEventStore`). A
host that restarts mid-turn claims the log again as it starts and sends what it owed under the same numbers, which the
log records once. A log owed nothing that took no batch for ten minutes is let go of, and its next batch holds it again.
`test:automations` (`test-api-run-logs.ts`) and the protocol's outbox tests hold this.

## Order of work

1. This page; the protocol's destination; the host's move to a device, both ends, and a test of two hosts.
2. The picker on the desk, the laptop browser and the phone; starting on any device; the Linux machines listed.
3. `thread_move` to any place.
4. The account's asleep and off; harness install and Mako's update on another device from the picker.
5. A live proof: a Thread moved Mac → Linux machine → cloud → Mac between two real hosts.

## PRs

1. The design, the protocol's destination and the host's move to a device, both ends (#1893).
2. The place picker for a new Thread on the desk, the laptop browser and the phone, Linux machines listed, and a start
   on any device (`mako:place-checkout`, `LiveStartOptions.device`) (#1894).
3. `thread_move` to another device by its name (#1896).
4. One checkout finder per device; a chosen device's harnesses, models and accounts on the chip, with Install there or
   the nearest harness ready there before the send.
5. A cloud Thread taken by any of the account's devices, its own device absent, and followed there by the device it
   came from; `thread_move` relays it there (#1911, with the gateway's taking read).
6. Each quiet device read as its reason (the cloud's `why` on `/v1/devices`), and each picker row's action:
   Update, Start Mako or Sign in again for a machine this Mac set up, Update for a Mac over the account, a Wake slot,
   else what to do on the device (`placeRowFix`).
7. The live proof between two hosts on staging, the hand-over's arguments read as the wire carries them, an Apex
   moving with its Fins at work and joining one where it arrives, and Install there on a refused move.
8. A move to a device weighed before anything moves (`mako:thread-move-check`, `mako:place-reach`), a harness not
   signed in there refused at ready, a project folder of several repositories moved between devices, `thread_move`
   refusing with the check's fix, and an open Thread's place list on the desk.
9. Move to… on the phone and in the laptop's browser: every device and the cloud, each weighed with its one fix, and a
   cloud Thread brought back to any device.
10. Use <harness> on a move's row on the phone and in the laptop's browser, and the phone's composer choosing the
    harness a Thread goes on with, as the desk's does.
11. The live proof of PRs 8 to 10 between two hosts on staging: the picker's check, sign-in on another device, a
    project of two repositories, the phone's Move to… and harness switch, and a cloud Thread taken by a device.
12. API runs on a device (section 7): `mako:api-run-start`, the key's binding on the run's Thread, and its tree held to
    the places its key names that accept API runs.

### Transfer integrity

A command needs a unique device name. A transfer binds reads to the hashes offered by that Thread's manifest
and writes to pieces the destination requested for its plan. Both sides reject unexpected pieces. The receiver
checks the full tree for ambiguous names and unsafe links before writing. It stages changes before replacing
originals so files can exchange contents. It attempts to restore the originals if publishing fails. A power loss
during publication can still leave a staging directory. A replacement refuses to sweep that directory away.

Each direction carries up to four batches at a time. A batch holds at most 8 MiB before base64 encoding
and at most 4,096 distinct hashes. The serving device checks both limits against the approved manifest
before reading the files. It checks the opening grant as well as the current call before releasing bytes
or publishing staged changes. Losing a reply never starts another command or commit. When a transfer
is started again, the receiver checks any pieces left on disk before telling the sender to skip them.

A pull indexes the destination while the source prepares its manifest. The gear hash only needs the last
32 bytes before a possible cut, so skipping the prefix preserves the boundaries older devices use.
A fresh directory tree appears in one rename from private staging on the destination volume. A lone
existing file can also be replaced by rename. The receiver rechecks the destination after the local
permission check. These checks detect changes during the wait but cannot lock out a writer between
the last filesystem check and rename. Readers can see intermediate changes in an existing tree.

Adding a regular file or publishing one after moving its original aside uses a hard link to claim
the name exclusively. This keeps a concurrent addition intact and avoids exposing a partial
[copy](https://nodejs.org/api/fs.html#fspromisescopyfilesrc-dest-mode). Before making other changes,
the receiver tests link support inside staging. If a later step fails, rollback leaves conflicting
edits in place and keeps the displaced originals in staging for recovery.

[FAT32 and exFAT](https://learn.microsoft.com/en-us/windows/win32/fileio/filesystem-functionality-comparison)
lack hard links. [SMB support](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-createhardlinkw)
depends on the share. If the destination refuses links, send the folder to a **new directory**.
For a single new file, use a folder containing only that file as the source.

A command keeps 8 MiB of output in memory. The caller acknowledges bytes by reading from the previous
reply's next offset. When unread output nearly fills the buffer, the device pauses both pipes until the
reader catches up. If no progress arrives for one long poll (20 seconds), the command can finish unattended.
A late reader gets the retained tail and a count of skipped bytes. A read keeps complete UTF-8 characters
together. The first reply carries up to 1 MiB and following reads up to 4 MiB, less when JSON escaping
would overflow a reply. The SDK's own limit on how much text it returns still applies.

### What the desk checks before a handoff

The Local menu reads one project listing for all destinations. It counts names once at their
effective scope for the open Thread. Each device has its own approval for the repository.
A folder on another machine cannot establish approval on this one. An unavailable listing
leaves access unverified. Saving a variable on a card does not change that choice.

The cloud line shows the active harness’s last reported sign-in. Opening the menu cannot
start a sign-in sync. A stale or missing report leaves the sign-in unverified. The destination
checks the Sessions separately. A cloud machine can report missing default sign-ins in its
ready answer. A Session pinned to a named account asks for that account at launch instead.
A destination that cannot preserve a pin keeps the move from proceeding. The original
device waits for confirmation before it treats the move as complete.

The optional read mode on the desk’s sign-in query and the device IDs on its project listing
are local bridge metadata. The optional missing-sign-in list on a ready answer needs no
link version change. Older senders ignore extra fields and newer ones treat an absent list
as unknown. No credentials or variable values travel in these checks.
