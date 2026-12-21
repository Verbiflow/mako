# A Thread is one conversation

Status: on. Every host opens its store with `ThreadStoreOptions.oneConversation`, so the first open after the update
splits each plain Thread that holds several Sessions, keeping a copy of the store first. Apexes keep their
conversations (below, "Who owns Fins"). This page is the design for the whole change and says what landed and what's
left.

The ownership rule came from a second incident, on 2026-12-09: in one of the person's Threads, a fork and a `+`
tab shared one worktree, and the Fins one of them started showed, and woke, in the other. Every Fin hung off the
Thread, and `frontOf` woke whichever Session the person last wrote in.

The person accepted the proposal on 2026-11-03 (`capy-ux.md`, decisions 1, 2, 5 and 6): "To the user this is a much
more understandable thing." It answers the incident of 2026-11-01, when "Please continue" went to a Cursor fork idle
for 20 days, one of 14 Sessions in the Thread "Thread Environments and Cloud".

## The model

A Thread is one conversation with one agent at a time, in one place.

- **A harness switch stays in the Thread.** It already is one Session: a hand-off adds a binding to the same journal,
  and the store's locators for that Session name both harnesses (`ref.lineage` carries the chain for display). In the
  person's store, 15 Sessions hold more than one harness this way. Nothing about them changes.
- **A fork is its own Thread in the same place.** Its header says "Forked from …" from `sessions.parent_session`.
- **A second conversation opened with `+` or Cmd+T is a new Thread in the same place.**
- **A Session stays what it is inside the host:** one logical conversation, its journals and native sessions, the unit
  of continuation and of moves. It leaves the UI.
- **The rail stops folding.** Every row is one Thread, so `foldThreads`, `FoldGlyph`, `MarkStack` and `SessionCount`
  have nothing to fold.
- **The workbench's tabs hold what's open across Threads**: Threads, Fins and files, each Thread tab wearing its live
  mark. No Session tabs.
- **The place is a chip in the Thread header**: the branch and worktree, its changes, its pull request.

## Who owns Fins

Decided on 2026-12-09.

- **A plain Thread is one conversation, and it owns the Fins it started.** Asking it for its running Fins returns only
  its own, and that holds for display, wakes, digests, waits and every `agents_*` call.
- **An Apex is one identity, not one conversation.** It owns its whole Fin tree, and any conversation of the Apex sees
  all of it: the person is talking to one agent who manages the work.
  - At most one conversation of an Apex is live: its newest (`liveSession`, by the Session's creation). Starting a
    new conversation in an Apex (`+`, a fresh context) hands the tree to it (`handTree` rewrites each edge's
    `parentSession`). Earlier ones are read-only history and are never woken; wakes and reports go to the live one.
  - So `+` in an Apex is a new conversation of the same Apex, and `+` on a plain Thread is a new Thread in the same
    place.
- **A fork** of a plain Thread or an Apex is a new plain Thread with no Fins. The original keeps them; the fork's
  header says "Forked from …" (`threadOrigin`) and opens the original, where its Fins live. A fork never inherits
  leadership.
- **Plain Thread → Apex:** its Fins become the Apex's tree as they are; nothing moves. The tree survives later
  conversations of the Apex.
- **Apex → plain Thread** (`dropApex`): the tree stays with the live conversation, which keeps the Thread. Each earlier
  conversation becomes a Thread of its own beside it, recorded as a split (`splitApex`), with no Fins.
- **Filing a Thread under an Apex:** it becomes a Fin, a lead Fin when it leads Fins of its own, and its Fins come along
  as its children, the Apex's grandchildren.
- **The split of an older store:** a plain Thread splits by each edge's `parentSession`; an Apex isn't split, its
  newest conversation becomes the live one and takes its tree. A Fin whose starting Session isn't one of its Thread's
  stays with the Thread that kept its id; the split's stamp and its log line list them (`unplaced`).
- **A Fin at work during the split** keeps running; its next report goes to its new owner, once.
- **A lead Fin** follows the plain-Thread rule for its own subtree.
- **A Thread opened beside a Fin** (`+` or a fork on a Fin, or a Session the split took out of a Fin's Thread) is that
  Fin's sibling: `placeBesideFin` gives it an edge under the same parent and starting Session, so it sits where the Fin
  sits and its parent hears it as any Fin, and it is never a row at the top of the list. One the person opens now is
  open; one the split or the startup repair makes is closed as finished, and a message opens it. A `+` or fork beside
  a Thread that isn't a Fin stays a Thread of its own.
- **Mako's check-in** ("Waiting for the Shiver") stays only on the conversation that leads Fins: a Thread's newest
  Session while it has Fins or was started as a lead. An Apex's `+` ends the earlier conversation's check-in at once
  (`Agents.sessionsChanged`), and every open of the store ends one left on a conversation that no longer leads
  (`retireStaleCheckIns`), so history is never woken by it.
- **"New Thread here" and an Apex's new conversation keep the mode** the Thread on screen ran under, its access or
  plan mode (`SessionDraft.access`), for that Thread's harness; the tab's access picker shows it, and a pick there
  replaces it. Another harness starts at the person's choice for it. The web app's `+` sheet does the same: it starts
  on the Thread's harness in the mode its conversation runs in now (`startAccess` in `src/web-client/access.ts`), and a
  level picked in the sheet is for that start alone, never the account's choice for every device.
- **"Opened beside …" names the Thread `+` was pressed on.** The new Thread works in the place's owner's worktree
  (`thread_places.place_thread`), which may be another Thread beside the owner; `thread_places.from_thread` keeps the
  Thread it was opened from, for its header (`threadOrigin`). The column came after migration 7, so a store gets it at
  its next open (`keepPlaceSources`); a row from before it names the owner, as it did then.

`test:fin-ownership` (the store, the Threads beside a Fin, the check-in's repair, and the crumb naming the Thread `+`
was pressed on), `scripts/test-web-client.ts` (the web `+` sheet's carried access), `test:orch-front-door` (wakes,
listing and sends on the agents' engine, a Fin at work through the split, and an Apex's `+` ending the earlier
conversation's check-in), `test:apexes` (filing, and an Overview drawing a finished Fin once) and `test:thread-tabs`
(the carried mode, and drafts carried over the split) hold each case.

An Apex's Overview draws a Fin that finished since the person last looked under New alone; it joins Done or Failed
once read (`newFins`, `withoutNew`), so one Fin is never two rows.

## What the person's store holds today

Read from a copy of `~/.mako/threads.sqlite` on 2026-11-03 (a plain file copy into a scratch folder; the original was
never opened): 5,018 Threads, 102 of them with more than one Session, 226 Sessions in those, the largest the 14 of
"Thread Environments and Cloud". By origin, the Sessions in multi-Session Threads are 200 harness forks the catalog
found (`imported`), 20 `+` tabs (`new`), 2 Mako forks, 2 started and 2 captured. 16 of the 29 Fin edges hang off a
multi-Session Thread as parent; no Fin is itself a multi-Session Thread. No multi-Session Thread has a worktree yet.
One Session runs on a cloud machine. Two of the multi-Session Threads have a name the person gave them.

## Inventory: everything that knows a Thread holds several Sessions

"After" is the state once the split has run and the UI draws one conversation per Thread. "Migration" is what the
split does to the record; "nothing" means the record is keyed by something the split doesn't change.

### The Thread store (`packages/host/src/threads/store.ts`, `~/.mako/threads.sqlite`, shared by every host on the Mac)

| Record | Today | After | Migration |
|---|---|---|---|
| `threads` | One row per Thread; title, owner, `merged_into` | Same, one per conversation | A new row per split-off Session, id from `splitThreadId(thread, session)`, same owner, created when the Session was, untitled |
| `memberships` | Session → Thread with a tab `position` | Each live Thread has one member | Each Session after the first moves to its new Thread at position 0; the triggers log it in `placement_changes`, so other hosts forget only those placements |
| `sessions`, `journals`, `sources`, `locators`, `native_claims`, `executions` | Per Session | Same | Nothing. The test checks every row is byte-for-byte the same |
| `thread_worktrees` (+ `thread_worktree_repositories`) | One worktree per Thread per device | One owner per worktree; others share it through `thread_places` | Stays with the Thread that keeps its id |
| `thread_places` (new, migration 7) | n/a | Thread → the Thread whose place it works in, and why (`split`, `fork`, `new`) | One row per split-off Thread, naming its source |
| `thread_splits` (new, migration 7) | n/a | Each split-off Thread's source Thread, Session, old tab position and the source's title then | One row per split-off Thread; the way back reads it |
| `thread_purposes` | First purpose per Thread (setup) | Same | Stays with the Thread that keeps its id |
| `thread_parents` (Fin → Apex edges) | `parent_thread` and `record.parentSession` | Parent is the Thread holding `parentSession` | An edge whose parent Session split off follows it (row and `record.parent`). A child edge follows the Session its followed run is, else stays |
| `thread_reports` | By child Thread | Same | Follow their child edge |
| `agent_spawns` | Queued spawns by tree root | Same | Nothing; the tree's root keeps its id |
| `moves` | Move history by Thread | Same | Nothing; history stays with the Thread that keeps its id. A Thread with a move under way (`leaving`, `released`) isn't split until it ends |
| `title_*`, `original_title` | Per Thread | Same | Nothing; the keeping Thread keeps its name |
| `operations` | Receipts of `+`, adopt, merge | Same | Nothing; a replayed `+` receipt returns the placement it returned then |
| `groups()`, `group()`, `ThreadGroupSchema` (`sessions.min(2)`) | Threads of 2+ Sessions | Empty once split, except Threads left whole until they're here | Nothing to migrate; the contract retires with the UI step |
| `createSession` | Adds a `+` Session to the Thread | Mints a Thread beside it, in its place | Behind `oneConversation` |
| `mintDescendant` (`placement: "parent-thread"`) | A fork joins its parent's Thread | Every fork is a Thread in its parent's place | Behind `oneConversation` |
| `mintImported`, `adoptFork` | A harness's own fork joins its parent's Thread | Its own Thread in the parent's place; no adoption | Behind `oneConversation` |
| `adoptElsewhere` (fork of a cloud Thread's conversation) | Joins the cloud Thread | Unchanged until cloud Threads split | Cloud Threads are left whole (below) |
| `acceptThread` / `threadHandoff` (moves carry every Session of a Thread) | Several Sessions per handoff | One Session per handoff once split | Nothing; a Thread is split only while all of it is here |

### Other host records

| Record | Today | After | Migration |
|---|---|---|---|
| `threads/session-memory.ts` (`session-memory.sqlite`) | Per native session and conversation | Same | Nothing |
| `threads/worktree-origins.ts` (`worktree-origins.json`) | By worktree folder | Same | Nothing |
| `threads/archives.ts` (`thread-archives.sqlite`) | Archive keys per Session target (`live:`, `file:`, `native:`) | Same; a Thread is archived when its one Session is | Nothing: an archived Session's Thread is archived. The test checks it |
| `threads/lineage.ts` (`lineage.json`) | By native path | Same | Nothing |
| `threads/groups-follow.ts` | Emits `thread-group` changes to windows | Emits that each split Thread's group went (`group: null`) | Nothing; it notices the split like any regroup |
| `threads/group-methods.ts` (`threadGroups`, `threadCreateSession`) | Groups; `+` in a Thread | `threadCreateSession` returns the new Thread's placement | Behind `oneConversation`; the method's name retires with the UI step |
| `conversations/live-threads.ts` `placement()` | Reads the store at the edge, never the journal | Same | Nothing. A journal's own `threadId` is never trusted |
| `conversations/live-forks.ts` (`thread: "parent" | "new"`) | Parent's Thread, or a new one | Always a new Thread in the parent's place | The store decides; the argument retires with the UI step |
| `workspaces/thread-worktrees.ts` `threadCheckout` | Worktree of the conversation's Thread | Worktree of the conversation's Thread's place (`placeOf`) | Landed: a Thread with no `thread_places` row is its own place, so today's behaviour is unchanged |
| `workspaces/thread-worktrees.ts` receipts (`worktrees/receipts/{conversation}.json`) | By the conversation that made the worktree | Same | Nothing |
| `workspaces/thread-environment.ts` (app values) | By app (one per folder) | Same | Nothing; a folder's app is shared by every Thread in it, as it is now |
| `conversations/cloud-conversations.ts` (`cloud/conversations.json`) | Conversations and their Thread on a cloud machine | Same | Nothing: Threads that run elsewhere aren't split |
| `conversations/cloud-readiness.ts` (`cloud/ready.json`) | By local Thread | Same | Nothing; the Thread that keeps its id keeps its standby |
| Live journals (`conversations/{id}.sqlite`) | Hold `threadId`/`sessionId` as last stamped | Same | Nothing; the store is read at the edge (`LiveThreads.placement`) |

### The windows (`src/`)

| Record | Today | After | Migration |
|---|---|---|---|
| `src/lib/thread-fold.ts` | Folds rows sharing a Thread into one row | Removed | n/a |
| `src/state/thread-sessions.ts` | A Thread's tabs from its group, `+`, the Draft tab, `lastViewed` | A Thread's view is its one conversation; "new Thread here" replaces `+` | n/a (in memory) |
| `src/state/thread-groups.ts` groups, `threadOf`, `lastViewed` | In memory, from the host | Removed with the contract | n/a |
| `mako.thread-session-drafts.v1` (localStorage) | One new-tab draft per Thread, with the Session its send asked for | One "new Thread here" draft per place | `carryDrafts` (`contracts/thread-splits.ts`): a draft whose Session split off goes with it and keeps its text's key; one with no Session stays with the Thread that kept its id |
| `mako.session-drafts.v1`, `mako.attachment-drafts.v1`, `mako.pending-sends.v1` | By draft key (`thread-session:{thread}` for a new tab, else the conversation) | Same keys | Nothing; `carryDrafts` keeps the old key on a moved draft, so its text is found |
| `mako.prefs.v1` `pinnedThreads`, `titleOverrides` | By a Session's path (a folded row pins the path it showed) | By the row's path, which is now its Thread's one Session | Nothing: the pinned Session's Thread is pinned, its own title override stays its own |
| `src/state/thread-titles.ts` | Thread titles from the host | Same | Nothing |
| `src/state/thread-status.ts`, `thread-store.ts` | Status by path, folded per Thread | By path, one per row | n/a (in memory) |
| `src/state/notifications.ts`, `thread-siblings.ts` | Items carry `thread`; "other Sessions still working" | `threadSiblings` goes; items carry `thread` | n/a (in memory) |
| `src/state/session-panes.ts` (`mako:chat-panes`, sessionStorage) | Split panes by `{thread, tab}` | By Thread | Lost on the next window open at worst; it's per window session |
| `src/state/rail-ranks.ts` | Frozen ranks while dragging | Same, by row | n/a |
| `src/state/tabs.ts` | The window's open conversations | What's open across Threads (below) | n/a |
| `src/components/stage/session-tabs.tsx`, `rail/thread-row.tsx` (`SessionCount`, `MarkStack`, `FoldGlyph`) | Session tabs; folded rows | The workbench's open-item strip; one mark per row | n/a |

### The web client and the account

| Record | Today | After | Migration |
|---|---|---|---|
| `src/web-client/read-state.ts` (`mako:web:read:{account}`) | Seen activity by Thread id | Same | A split-off Thread is seen as it's first listed (`noteListed`), so nothing turns unread. A manual unread mark stays with the Thread that kept its id |
| `src/web-client/drafts.ts` | By conversation, or a new Thread's target | Same | Nothing |
| `packages/protocol/src/thread-listing.ts` | One row per Session with its Thread id | One row per Thread | Nothing; rows are published from the store, so they carry the new ids |
| Account archives (`threads/archives.ts` `account_archives`) | Cloud Threads' Session keys | Same | Nothing: cloud Threads aren't split |

## The split

`packages/host/src/threads/thread-split.ts`, run by the store's open (`create` → `migrate`) when `oneConversation` is on.

1. **Copy first.** Before the open takes its write lock, and only if there is a Thread to split and no copy yet,
   `keepPreSplitCopy` writes the whole store with `VACUUM INTO` to `threads.sqlite.before-one-conversation.partial`
   and renames it to `threads.sqlite.before-one-conversation`. A copy that exists is whole. It is never overwritten.
2. **One transaction.** The split runs inside the open's `BEGIN IMMEDIATE`, after migration 7 makes `thread_places`
   and `thread_splits`. A crash anywhere before `COMMIT` leaves the store as it was; SQLite's WAL rolls the partial
   transaction back on the next open. Other hosts wait on the lock as they do for any migration.
3. **Which Threads.** Every live Thread with more than one member, oldest first. A Thread whose Sessions don't all
   run here, or that has a move `leaving` or `released`, is left whole (`deferred`) and split at the first open once
   it's here again. The person's store has one such Thread.
4. **Who keeps the Thread.** The Session first in tab order keeps the Thread's id, title, purpose, worktree, move
   history and its edge as a child. It is the conversation the Thread was made for: the one its worktree, purpose
   and name were given to.
5. **The others.** Each other Session gets the Thread `splitThreadId(thread, session)` names: a version 8 UUID from a
   hash of the two ids, so every store that splits the same Thread names the result alike, and a split repeated after
   the way back makes the same Thread. Same owner, created at the Session's own creation time, so the rail sorts the
   split Threads newest first by the same rule it sorts every Thread. Untitled: each reads as the conversation it was,
   which is what its tab showed. `thread_splits` keeps where it came from and the source's title for the crumb
   ("Split from Thread Environments and Cloud"). `thread_places` points it at its source's place. It never takes the
   source's name, the person's or Mako's: its row reads its own conversation's title. Where that title only repeats
   the source's (most of what one store's split made, from forks and from conversations that picked up an
   earlier one), the titler names it from its own first message, at the turn's end for a new one and in a pass at the
   first start after the catalog is read for the ones a split already made (`docs/access-and-steering.md`).
6. **Edges.** A Fin edge whose `parentSession` (following merges) is a split-off Session moves to that Session's
   Thread, row and record. A child edge whose followed run is one of the split-off Sessions (by `sources`,
   `native_claims` or `locators`) moves to it with its reports. Names stay unique: they were unique under the source.
7. **Stamp.** `store_meta.one-conversation` records when it ran and what it split. `store_migrations` has 7.

**Idempotent.** A store with nothing left to split is unchanged by an open; the test compares a digest of every row.
A Thread that gains a second Session later (an older build's `+` or fork, below) is split by the next open.

**Older builds.** The format stays 2 and reads 1: the new tables are additive and older builds ignore them. An older
build shows each split Thread as a row of its own, because it folds only by Thread. Its `+` and forks still put a
Session in an existing Thread; the next open of a build with `oneConversation` splits that Thread again. Its
worktree lookup goes by Thread, so a split-off Thread has no worktree there, and a fork made from it in an older build
starts in the folder its conversation already works in.

**The way back.** Two ways, by what the person wants back.

- **Groups back, nothing lost since.** `undoThreadSplits` returns each split-off Session to its source Thread at its
  old tab position, moves back the edges and reports that followed it, drops its place, and merges the split-off
  Thread into its source (`merged_into`), so anything that still names it reads the Thread it joined. A split-off
  Thread that holds anything else by then is left alone. Then switch `oneConversation` off. The test runs it on the
  fixture, the generated store and the copy of the person's store, and each comes back member for member.
- **The store as it was.** Quit every Mako, replace `threads.sqlite` (and remove its `-wal` and `-shm`) with
  `threads.sqlite.before-one-conversation`. What changed in the store since the split is lost; Sessions come back from
  their journals and the catalog, as after a damaged store.

## A shared place

Several Threads now work in one place: a split Thread's siblings, a fork, a `+` beside one. One of them owns it.

- **The owner** is the Thread holding the `thread_worktrees` row: the Thread the worktree was made for, or the one
  that kept the id at the split. Every other Thread in the place names the owner in `thread_places`; forks and new
  Threads name the owner of their source's place, so the chain is one hop.
- **Finding the place.** `placeOf(thread)` follows `thread_places` (and merges) to the owner. `threadCheckout` and
  `ofConversation` read the owner's worktree, so a fork's folder, the `mako` server's worktree status and the app
  resolve the same checkout for every Thread in the place. The header's place chip reads it too.
- **Removing the worktree.** As now: refused while any conversation runs anywhere in the checkout, sibling or owner
  (`held` asks every conversation holding the folder), and idle ones go on in the main checkout first
  (`conversations.leave`, by folder). Once the row goes, `detachWorktree` drops every `thread_places` row naming the
  owner, so no Thread inherits the owner's next worktree.
- **Moving one Thread.** Moves are per Thread and carry that Thread's one conversation. A Thread that moves out of a
  shared worktree (to the main checkout, another worktree, or the cloud) leaves the others where they are. A sibling
  that moves drops its `thread_places` row. When the owner moves away and siblings remain, the row passes to the
  sibling that worked there most recently, and the rest re-point to it; the worktree's folder and branch don't move.
  Both are the next host step; until they land, a move takes the Thread's worktree row with it as today, and a
  sibling keeps naming an owner that moved.
- **Archiving one Thread** archives its one Session. The worktree stays while any Thread in the place is unarchived.

## After the change

- **`+` in a Thread, and Cmd+T,** start a draft for a new Thread in the current Thread's place: same folder, same
  branch, the harness last used there. Nothing is made until the first send; the send's `threadCreateSession`
  returns the new Thread, which opens in the same tab. An empty draft goes when you leave it; one with text stays as a
  draft row under the project, its text kept per place.
- **Fork** (an exchange's Fork, the turn navigator's fork, a catalog fork) makes a Thread of its own in the parent's
  place, crumb "Forked from …", opened in a new tab beside its parent. Option-click no longer means anything different;
  it is dropped from the controls.
- **A harness switch** changes the Thread's mark at the hand-off; the header ghosts the earlier harness; no new row,
  no new tab.
- **Moves** are per Thread, as now. The place chip offers them; no control moves a Session.
- **Fins** are Threads with a parent edge, as now. Opening one opens a tab with its crumb ("Apex › Fin").

## Thread names on another computer

The owner publishes the Thread name in `threadTitle` on each Session in the account list. It can be a person's
rename, a name given at creation, an automatically generated title or the first Session's fallback. The Session's
own `title` stays separate. A rename changes the listing even if no Session revision changes. Clearing a name
publishes the fallback again.

For a Session with a journal, the owner's rail takes the fallback from that journal, including after the
Session closes. The catalog can have a longer preview of the prompt or an older title from before a harness
switch. Both the Thread and Session IDs must match for the journal to name a catalog row. A late catalog
refresh or a partial list of native files then leaves the name the same on both computers.

The receiving desk indexes those names by Thread ID alongside the live list. Opening a reading copy keeps the
listed name. Reconnecting refreshes it, and removing the listing drops it. There is no second copy in the local
Thread store and no name request per row. The rail, its filter, a lone tab, the palette and notifications read
the same name. A local window's older path rename can stand in for a generated name until imported. A stored
explicit name takes precedence over that override.

A harness switch keeps the Thread ID. Tabs for several Sessions of one Apex keep their individual labels.
A Fin keeps its own name and a fork has its own ID. The palette opens a listed conversation by its identity,
so equal titles on unrelated Threads stay distinct.

### Finding a transcript after a rename

Press Enter or move out of the rename field to save. Escape cancels. In a new draft, type `@` followed by the
name, including spaces. The picker searches the same name as the rail and keeps each Session's own title
searchable. A pick inserts the Session's full reference token. Two Sessions with the same Thread name can
therefore attach different transcripts. An already open picker and draft chips follow renames.

Existing drafts keep their tokens and recover their labels as soon as the catalog and names load. A saved
window rename still wins over a generated name. A newer explicit Thread name takes precedence. Search needs no
transcript scan or migration. A pending edit stays visible across a reload and earlier host replies.
If the host refuses the edits, the last confirmed name returns. A generated title that arrives during
an edit leaves each Session’s saved window name on its original path.

Search reads the current names alongside the desk's existing transcript catalog. The picker folds a changed name
on demand and ranks the cached keys before drawing the results. It never reads a transcript to find a name.
For local copies the picker omits rows that share a token or transcript path. Sending resolves against the
current catalog again. A removed or ambiguous reference stays unavailable.

When two Sessions use the same journal ID, each has its own window address. The project picker and
`@` search match that address against the full listing before showing an option. A move or withdrawal
invalidates the old choice. Neither picker opens the journal or grants access.

An `@` search also finds Sessions listed by another desktop in the connected account. The result shows the
device and worktree branch. A refused Session stays visible with the reason the owner gave, even in a new
window or after restart. Only selectable rows show “Requires device access”. A verified answer restores the
exact row without opening it in an inactive window. A device the account says went quiet is named Offline
and can still be picked, since linking reads nothing. A saved copy alone says nothing about the device,
which may only be slow to answer. The chip
identifies the exact account, device, Thread, Session, conversation, generation and harness. A rename keeps
the chip. A move requires a new pick. Neither listing, linking a project nor inserting the chip reads history.

After the person sends the reference, `thread_history` can request the owner's latest page of message text.
The caller needs the exact reference in its messages, the same project and current paired device access
for its Thread or Apex. The host checks access and placement again after the owner answers. A refusal
never falls back to a parent, sibling or backup. Tool payloads and exports stay unavailable through the chip.

### Spaces in the composer picker

A single space can start or continue an `@` search or a leading slash command. After a space, each word must
start a word in the result, in order. For example, `@ Payment retr` finds “Payment retry policy”,
`@session rail` finds `session-rail.tsx` and `/ code rev` finds `/code-review`. Skills in a sentence start
with the slash against the first word, as in `use /code rev`. A spaced slash in “yes / no” stays prose.
Two spaces, a line break or sentence punctuation end the query. A separate `#` searches issues and pull
requests unless it continues a matching transcript name such as `@Build #42`. Selecting a file or folder
with spaces quotes the entire path, as in `@"reports/Q4 plan.md"`. The draft and prompt keep the same
workspace reference. The transcript preserves the quotes and escapes when you copy a chip.
This does not upload the file or read its contents.

Space never picks a row. In a spaced search, use Tab or click a row, or use the arrows then Enter. Enter
without arrow navigation dismisses the suggestions and leaves the message unsent. Escape keeps the menu
closed while you keep typing in that phrase. With no results the composer keeps its usual keys.
A row you select with the arrows stays selected when a rename moves it. If it leaves the list,
Enter or Tab dismisses the remaining suggestions until you choose again.

## The tab model

A tab is something open in this window, across Threads:

```ts
type OpenTab =
  | { kind: "thread"; thread: ThreadId }
  | { kind: "draft"; place: ThreadId }          // a new Thread here, before its first send
  | { kind: "file"; path: string; thread?: ThreadId }
  | { kind: "diff"; thread: ThreadId; path?: string }
```

- **What it shows.** A Thread or Fin tab wears the Thread's live mark (the same mark as its rail row) and title. A file
  tab names its file; a diff tab its Thread's changes.
- **Opening.** Clicking a rail row shows the Thread in the active tab if that tab is a Thread tab nobody has typed into,
  else focuses the Thread's tab if one is open, else opens a tab. Cmd-click and middle-click always open a new tab. A
  fork, a Fin opened from the Shiver card and a file open new tabs.
- **Persisting.** Per window in localStorage, `mako.open-tabs.v1.{profile}.{window}`: the list, the active tab and the
  version. A tab whose Thread is gone (archived elsewhere, merged) opens the Thread it was merged into or closes.
  The host's per-client workspace tabs (`workspaces/pool.ts`) stay what each conversation's workspace is; the strip is
  the window's.
- **What it replaces.** `session-tabs.tsx`, `threadSessionTabs`, the Draft tab and `lastViewed`. A Thread is opened, not
  one of its Sessions, so the incident can't happen: the tab you type into is the conversation the rail row is.

## An Apex keeps its conversations

A plain Thread is one conversation and owns the Fins it started. An Apex is one identity: `+` on it starts a new
conversation of the same Apex, and that one leads its Fins from then on (`ThreadGroup.live`, the newest). Every
conversation of an Apex sees its whole Fin tree, but only the live one is written to: an earlier one is history, never
woken. So an Apex is the one Thread that still has several Session tabs, and the rail's fold stays for it.

## What landed first, and what's left

Landed with this page:

- `thread-split.ts`: the split, its pre-split copy and its way back; migration 7's tables.
- The store: `oneConversation` (split on open, `+` and forks as Threads beside their source), `placeOf`,
  `threadSplits`, `detachWorktree` dropping a gone place.
- `threadCheckout` reading the place's worktree.
- `contracts/thread-splits.ts`: `carryDrafts`.
- `scripts/test-thread-split-migration.ts` (`npm run test:thread-split`, in `test:thread-store` and CI's orchestration
  job). `MAKO_SPLIT_REAL_COPY=<a copy>` adds a real store's copy to it.

`oneConversation` is on for every host; `MAKO_ONE_CONVERSATION=0` turns it off for the way back.

Landed on 2026-12-09, with the ownership rule above:

- The split leaves Apexes whole and hands each one's tree to its newest conversation; `createSession` on an Apex adds
  a conversation that takes the tree; `dropApex` splits an Apex of several conversations by `splitApex`; a move's
  fork takes the Fins its parent started.
- `FinIndex.frontOf` wakes a plain Thread's Fin's starting Session and an Apex's live one, never the Session the person
  last wrote in.
- `mako:thread-origin` (`contracts/thread-origins.ts`) says where a Thread came from, for its header; an Apex's group
  names its live conversation (`ThreadGroup.live`).
- Filing a Thread that leads Fins under an Apex makes it a lead Fin.
- `scripts/prove-one-conversation-migration.ts` runs the migration on a copy of a real store in a scratch home and
  reports Threads, Sessions and Fin edges before and after. On a copy of the person's store on 2026-12-09: 5,539
  Threads became 5,679; 5,679 Sessions and 384 Fin edges were unchanged in number; the 117 Threads of more than one
  Session became 0, the split making 140 Threads and moving 109 Fin edges; no Fin was unplaced; a second open changed
  nothing.
- `scripts/prove-fin-ownership.ts` replays the incident on a real host of the build in a scratch home, each Fin started
  by an agent's own `agents_start` (a real OpenCode on the scripted model). With `MAKO_ONE_CONVERSATION=0` a Thread, its
  fork and a `+` tab share one Thread and every tab lists all three Fins; restarted with the split, each is a Thread of
  its own in the same worktree listing only the Fins it started, and a second open changes nothing. It also proves a
  fork after the split, a Thread with a Fin made an Apex then given `+`, and an older store's Apex of two
  conversations, which stays whole with its newest conversation leading. `--hold` pauses between phases so a desk on
  the same scratch home can show each state, the split included while the desk stays open.

Landed next, in the windows (step 3 below, and the Apex rule):

- **`+` and Cmd+T** (`newSessionInThread`, `startInThread` in `src/state/thread-sessions.ts`). On a plain Thread they
  read "New Thread here" and start a draft beside it; its first send asks `threadCreateSession` and starts in the
  Thread the host returns, which opens with a row of its own while the source stays as it was. The draft keeps that
  Thread (`SessionDraft.placed`), so a retry after a failed start lands in the same one. On an Apex they read "New
  conversation"; the new conversation leads the Apex.
- **An Apex's earlier conversations** (`apexHistory`): their tabs say they're history, and the composer gives way to one
  line, "An earlier conversation of this Apex. Its Fins went on with the newest.", with Open the newest
  (`src/components/stage/apex-history.tsx`).
- **Forks** pass no Option-click choice any more: every fork control makes a Thread of its own in the parent's place
  (the host decides), and it opens.
- **The crumb** over a Thread that came from another: "Forked from …", "Split from …" or "Opened beside …", which
  opens the source, where its Fins stay (`src/components/stage/thread-origin.tsx`, `src/state/thread-origins.ts`).
- **The web client and phone**: `addSession` returns the Thread the host placed it in and the sheet opens it; its words
  are "New Thread here" (an Apex's, "New conversation"); "Fork from here" on a reply opens the fork's own Thread once
  it's listed; the same crumb sits under the Thread's bar (`src/web-client/thread-origin.tsx`).
- **The mock desk** (`?mock`) answers `threadOrigin`, makes a new Thread from `threadCreateSession` unless the Thread is
  an Apex (`?mock&app=apex` shows one), and gives each fork its own Thread.

Not in this step: the rail still folds (only an Apex has several Sessions once split, so it folds nothing else), the
workbench's cross-Thread tab strip (step 4) and the place chip (step 5).

Landed on 2026-12-10, from what the real-app proof turned up:

- Threads beside a Fin (`placeBesideFin`, `placeBesideFins` on every open), Mako's check-in leaving conversations that
  no longer lead (`retireStaleCheckIns`, `Agents.sessionsChanged`), the carried mode of "New Thread here", and the
  Overview's New drawing a Fin once, as above.
- `mako:thread-splits` for windows: each window carries its new-tab drafts over the split once (`carrySplitDrafts`
  over `carryDrafts`).
- `undoThreadSplits` drops the sibling edges it made before a Thread is whole again.

Landed after that: the web app's `+` sheet carries the Thread's harness and mode, and "Opened beside …" names the
Thread `+` was pressed on rather than the place's owner (`thread_places.from_thread`), as above.

Left, each its own pull request:

1. **The host's last pieces.** Passing the place's owner on when it moves away (above): a move carries the owner's
   `thread_worktrees` row today, and the siblings keep naming it; `forksOf` naming a harness's own forks for the
   crumb; `live-forks.ts` dropping `thread: "new"`.
2. **The notifications drop `threadSiblings`.** The rail's fold stays: an Apex keeps its conversations, so it is the
   one row that folds.
3. **The phone and split panes read an Apex's earlier conversations as history**, as the desk's main composer does.
4. **The workbench's tabs** as above, replacing `session-tabs.tsx`, with the live mark from the rail's.
5. **The place chip** in the header, reading `placeOf`'s worktree.
6. **`ThreadGroup` and `threadGroups`** narrow to Apexes once no window reads them for anything else.
7. **`scripts/test-packaged-thread-sessions.mjs`**, the installed-app evidence run by hand, still expects `+` and a fork
   to join their Thread as tabs; it reads them as Threads beside it once rewritten.
