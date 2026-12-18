# Background preparation of recent projects

A connected desktop can start preparing projects as soon as its account has
supplied a complete list and verified device membership. Opening a Thread or
a composer is unnecessary. The desk's in-memory project index is separate.

`CloudConversations.watchRecentProjects` uses the same owner and Session
placements as the peer reader. It passes changes for just the affected
conversations to `RecentProjects`. A missing grant, an account change, a gap
in the stream or a quiet owner withdraws work. Unsubscribing stops the queue
immediately. A saved rail row cannot restart it.

The scheduler groups active listings by owner and exact project folder within
this enrollment. It takes the newest eligible activity or prompt in the last
168 hours, including the boundary. The owner’s clock can be ahead by up to the device
request clock tolerance. The receiver ranks the original activity times and
rejects timestamps further ahead. A new listing time, branch change or title
edit cannot make a project recent. A Thread in a worktree names its original
project. The scheduler never copies that Thread's worktree or uncommitted files.

One background job runs at a time. Starts wait at least half a second after
the previous job settles. The newest project goes first. Every eighth start
gives the oldest waiting batch a turn if new arrivals keep overtaking it.
Foreground work cancels the current background job and starts immediately.
One alarm covers the next start, an active placement's expiry or a retry.
A quiet roster with no work needs no timer.

A project request identifies the source Session, Thread, conversation,
generation and account. It grants no Git access. The checkout operation
checks the owner, consent, available space and exact repositories before
publication. It can reuse an existing checkout after a restart. An ordinary
relist leaves completed work alone. Only a known transient failure before
any write may request another look, after 30 seconds and then two minutes.
On startup, a receiver can have a verified list before its owner has published
the first inventory for this enrollment. In that gap the sync read answers
with only `publicationPending`. Older receivers ignore a response without
repositories. The receiver can retry this initial read or a connection failure
known to have occurred before delivery. An empty published inventory, a refusal
or an uncertain result cannot start a retry. Foreground interruption after
preparation may have written files also stops that attempt.

The sidebar keeps the two headings until it verifies a match. A successful
preparation prompts another lookup using the exact Session that succeeded,
even when a different Thread in that project appears first on the rail.
Matching an older managed folder can combine headings without writing a receipt.

Run `npx tsx scripts/test-recent-projects.ts` for the roster, scheduling and
local Git fixtures. The load case measures the initial index and single-row
changes independently of Git and network time.
