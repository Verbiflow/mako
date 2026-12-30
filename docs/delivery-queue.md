# The delivery queue

Every message into a conversation is an entry in its journal's request queue
(`LiveRequest`), and `LiveDispatch` alone sends them. `contracts/request-hold.ts`
says why a held message waits (`holdOf`) and what goes next (`nextInLine`). This
note holds the rules a change to the queue must keep. A provider switch
(`ContextTransfer`) is queued work too, so the same rules cover it. A Thread moved
by an agent or by Mako (`continueOn`, `agents_move`) goes through the same switch,
with no message of its own: rules 10 to 12 are what's different about it. Rule 13 is how the queue closes what a Fin asked.
`npm run test:switch-interleavings` checks them after every step of generated
schedules, and a failing schedule is pinned there.

## Moving waiting messages

A handoff retires waiting messages here only when the destination claims the Thread. A refusal leaves the queue
here. Each message keeps its ID, text, display text, tuning and attachment bytes. A schedule keeps its time and a
pause needs Resume. The destination releases only messages that were queued when the handoff paused the turn.
A machine advertises `promptHold` at move readiness. The optional trailing argument of `mako:live-prompt` carries
the schedule, pause or display text. Existing calls still parse. A destination without the capability keeps a
regular move with those messages here. Its older tuple rejects the extra argument before admission on a join.
The link version alone cannot tell whether a destination understands these details. Once the destination answers,
the source checks the queue before pausing the turn for handoff and again before releasing ownership. A move from
the main checkout may already have paused to get its own branch before the destination was known.

Every move converts file chips in both the message and its display text back to attachment numbers before
measuring the call. The source keeps its own text. The destination fingerprints the portable message, then
fills in its retained paths just as it does on a first send. Older chips can still name a local staged file.
Only a unique matching attachment travels for one of those chips. The chip itself never grants a file read.

Only the bytes admitted with the message can travel. A remote sender supplies bytes, never a path for this host to
open. For a local file the host keeps a copy named by its SHA-256 digest. The move reads one retained file at a
time, checks the digest and sends the bytes without the path. An old path without a digest, a link, a missing copy
or changed content needs the person to attach the file again. The source checks the encoded size of the waiting
messages together, including base64 and JSON escaping, before pausing. Each cloud prompt also has to fit as one
stored operation, including when the text needs two bytes per character. The source checks the complete handover
once the claim exists. When ownership has already moved, a file that cannot travel stays with its message as unsent.
A restart never submits it on the strength of an older snapshot. A receiving device records each pending
prompt before admission. A lost answer or a restart at that point needs a receipt to continue the handoff.

When a device joins a Thread already continued elsewhere, the account has already handed over its own waiting IDs.
A quiet note records the exact automatic continue responsible for its parked turns. A device joining that continue
checks their receipts. It cannot take a missing receipt as permission to send them itself.
The device sends its remaining parked turns and messages one at a time. It records the conversation and request ID
before sending and saves the receipt before removing that item. A lost reply blocks later items. Restarting restores
the hold without calling the machine. Checking status looks for that exact request on that conversation. An older
snapshot missing it leaves it pending. A temporary failure known to precede admission can resume at that item.
An explicit recovery hold stays put even if the gateway knows the request never arrived.

## Before the owner takes a message

The desk records a message as ready before sending it. Immediately before calling the bridge, it records that the
message needs a receipt. The first message of a start, a follow-up on a selected binding and a steer follow this
rule too. A reload, a timeout, an owner reconnect and a snapshot missing the message cannot authorize another
dispatch. An older outbox entry without proof of non-delivery needs a receipt as well. The transport follows this
rule even when the operation carries a stable ID.

Several Sessions can share the same transcript and composer draft. A reply, goal or review entered during
startup waits for that specific start. If its receipt names another owner, queued replies follow that owner
in order with their original request IDs, selected binding and settings.

### Waiting for another device

A new text prompt can wait in the account once the other device is known to be offline and the call is known
to be unapplied. A Session listed independently for that device can hold up to 20 messages of 100,000 characters
each. The queue needs no compute plan. A reading copy supplies history when available. A Fin known only through
its parent’s roster can keep a draft here until it reconnects. When only recent messages are available, the
composer names the device that has the earlier history. Attachments, steering and continuations need the
owner. A saved remote send stays put if the sender, Session or destination changes.

The account confirms a queue entry by returning the same request ID, sender, Session, conversation and words.
A missing reply leaves the desk checking for a receipt. A message leaving the list proves neither delivery nor
withdrawal. The owner claims a waiting ID before admitting it and records its progress under that ID.

Editing an offline message takes no lock. The account checks the original ID and words. A save can keep the ID
or return a replacement in the refreshed list. Another open editor keeps its draft if its ID disappears. It never
selects a replacement by position, time or matching words.

### Attachments sent to another owner

A desktop draft and its outbox keep references to the sender’s staged files. A preview of a pending attachment
opens that staged file locally, even when the selected project lives elsewhere. On each permitted attempt the
sender opens only regular files in its staging folder. For an existing remote Thread the desktop prepares
large staged files while the outbox still says ready. A restart can repeat that step. Preparing a file cannot
admit a message. The desktop checks the delivery state again before asking for admission. Once it asks,
a lost answer needs a receipt. A start that includes a first message follows the same receipt rule as any start.

A small message can carry files inline. The 700 KiB budget covers the encoded message, including its text,
metadata and any inline bytes. Larger attachments travel separately, up to 2 GiB per file (`PROMPT_FILE_BYTES`)
and 100 files per message. A handoff keeps its existing budget for the operations that carry the references.
A paired device and a cloud Thread use the same upload calls through their usual authenticated routes.
A destination without that method refuses preparation before any large message can be sent. No existing
link message changes. The optional upload field is used only after the destination has verified the file.

When two messages send the same bytes to the same owner, each hashes its own file. On one signed-in
connection they share the transfer. Admissions and receipts stay separate. Removing a ready row cancels
that attempt on the sender. Another message can resume the verified ranges from its own staged file.
A piece already in flight may still reach the owner. A removed row cannot ask for admission.

The sender hashes the opened file in 384 KiB pieces. The recipient checks capacity, verifies earlier ranges
on disk and asks only for missing offsets. Each piece and the complete file have a SHA-256 digest.
A desktop sends four pieces of a file at once (`PARTS_IN_FLIGHT`), which the recipient writes one after another
in any order, so its writing overlaps their round trips. One at a time, 200 MB to another desktop took 36 s on a
local network and 58 s over a tailnet; four at a time took 11 s and 37 s. Hashing and sending each read a piece into room
read into again (one piece's for the hash, one per piece in flight), where a new 384 KiB buffer for every piece
had left the collector up to 54 MB of them to find: the sender's peak growth sending 200 MB fell from 110–118 MB
to 80–83 MB. Most of the rest is each piece written as base64 and then as a call's text. A lost reply stops new pieces; those already on their way still count.
Only the device that uploaded a file, a desktop or a signed-in browser as the gateway stamped it, may attach the
result by digest; a machine, a script and a caller on the recipient itself may not. The recipient verifies the bytes
again unless nothing about the file changed since it last did, and links them into its asset store. `limits` answers
the most one file may be, which a recipient too old to take a phone's files refuses. `drop` deletes the pieces of a
file taken out before it was whole. Private transfer directories idle for a day are deleted when the host starts and
daily after.
Neither side accepts a remote path as a source. An edit can keep an existing attachment of that request.

File chips refer to their attachment number until the owner
retains the bytes and fills in its own path. The owner fingerprints the original input before replacing it. Only
the retained reference goes into new remote requests, transfers and steer receipts. An optional `inlineImage`
flag tells the owner to restore a small inline image for the harness call, read back from any file of its store kept
under a digest (`<sha256>-<name>`) and checked against it, whatever name the attachment now has: the person's
screenshot named in a Fin's `files` is such a file, kept where it is. A picture whose saved copy changed, is gone or is
over what's left is left out of the call and named in one line beneath the words (`unattachedNote`); the rest of the
message goes, so a Fin whose brief carried it still starts. A separately transferred file
reaches the harness by its retained path just like a file staged on that computer. Older readers can ignore the flag and
still see the file, and old rows that already carry bytes still work. A transfer can also keep the original
prompt digest for duplicate checks after reconnecting. Both additions are optional on existing records.

A remote preview verifies membership in that conversation and the content hash on the same open file it
reads. An idle conversation needs only matching request rows or the control record, never transcript blocks.

An old row marked **Check status** might have reached the owner. Checking cannot send it again. **Dismiss**
removes only the local row and resumes the messages behind it in order. A definite refusal during recovery
leaves the unsent message available for **Send now** or **Remove**.

### Files attached on the phone

The phone's composer sends files through the same upload calls (`src/web-client/file-upload.ts`), over a gateway
connection of their own that closes after half a minute without work. Live updates keep the first connection, so a
piece never waits in front of a streamed answer. A file starts on its way when it's picked: it's read and hashed a
slice at a time, and up to eight pieces travel at once, fewer when the network answers slowly (`Pace`).

Until a file is on the computer that will read it, its bytes wait on the phone, in the browser's own database
(`file-store.ts`). The account never holds them, and neither does a gateway. That covers every case with no owner to
take them: a computer that's off, a cloud machine that isn't up yet, and a new Thread whose place can still change.
Choosing another place sends the files there and drops the pieces the first one had. A new cloud Thread is made
before its files can go: if the person cancels while they're on their way, or one fails, the next start in the same
repository, on the same harness, uses that Thread rather than make another, empty one. A page closed before then leaves it in the list, as a
failed start does.

New may offer the message to the Apex that covers it, with its words and files back in the field meanwhile. Either
answer, the Apex or a new Thread, sends what stands in the field as Send does: a message that went leaves the field
and its files go with it, and one that didn't comes back.

Send works at once. A message with a file still on its way leaves the field and stands over the composer
(`held-messages.ts`), with each file's progress and a button to take it back or try it again. It goes when its files are
there, under the request ID it had when it was sent, so a try whose answer was lost settles with the first one. A reload
restores the files and the message and asks the computer which pieces it's missing. A message that waits for its files goes
only while Mako is open on the phone. The account's waiting list still takes text alone.

A small message stays inline as it was: a computer with an older Mako takes it. For a larger file the phone asks
`limits` first, and an older computer's refusal becomes words that say to update Mako there.

Two things a browser can't do, which the interface says where they matter. iOS stops a page in the background, so a
large upload pauses when Mako is put away or the phone locks, and carries on when it's back. A private window doesn't
let a page keep files, so there a reload loses them, and Mako
puts off reloading itself for an update while it holds one.

### Refusals and lost replies

An admission rule can reject the current input before any write. It marks the refusal at its source so the socket
and gateway both preserve the reason and the definite outcome. This includes an ID already taken the other way,
as a steer or a message. An unexpected exception with identical words still leaves delivery unknown.

A steer still marked `dispatching` when the connection drops has no final receipt. In the send race the phone follows that ID until the harness answers. Only a refusal sends it as a prompt.

A known temporary refusal releases the message to go again in order. Only a definite refusal allows a dispatched
steer to become a message for the next turn. A late answer or a receipt in the owner's history settles the original
ID. While the bridge call is pending the automatic check waits. After a lost answer the desk backs off and stops
polling after three checks. The person can check status again or dismiss the local message without canceling it.

### Answers given while the link is down

An approval or a question answered on one device for a Thread another runs is held, not refused, while the link
between them is down (`HeldWrites`, `heldOnLoss`). The owner settles an answer by its own id: an approval keeps one
answer by its digest and answers a repeat of it as it answered the first, a host that restarted refuses an approval
it didn't raise, and a question's answer goes as the request of the question's id. So the answer is held in the
watcher's host with its operation id and sent again as that same operation each time something says its owner may be
back: this computer's own link to the gateway opening again or a wake (every owner), or, for that owner alone, a
direct route to it opening or closing (an answer then goes over a direct route that opened as an operation of its
own, since an operation keeps to the path it first took; its owner takes it once whichever path gets there, and
refuses the second when it took the first, as an approval already answered or an ask no longer open), the account
saying it woke (`device-quiet` with no `since`), its own events
arriving, or a check of it answering, and a cloud Thread's machine once it answers. Nothing on the watcher polls while an
answer waits. A device whose link blips for less than the account's quiet threshold is never said quiet, so never
said awake, and one whose agent waits for this very answer sends no events, so the gateway covers that case: it keeps a
call for a device whose link just dropped until its next link and sends it there, and carries an answer already on its
way as the link dropped to the next link too, since the device settles a repeat by its key. One it couldn't keep (past
what it keeps for a device) it answers as unknown at once, and the try repeats it under its id, which the gateway then
keeps for the next link. So an answer waits here only once its device has been away past that threshold, and the
account then says when it woke; a watcher without that gateway would wait here until something else said the owner
was back. A cloud Thread has no such word, and needs none: the gateway keeps a call whose machine dropped it, and
queues a repeat of its id until the machine runs, waking it, so the answer's own repeats hand it over; its delivery
brings the Thread's events, which send it once more to read the answer kept by its id. Another device's events
say nothing of it: before, every followed Thread's event sent every held answer again, one gateway call each while
their owner slept. A repeat joins the first run while the owner keeps it (`CarriedOperations`, ten minutes
after it settles); the owner's own receipt answers one after that. Nothing is timed or capped beyond the repeats any
id-settled call makes (`sendWithRepeats`). The owner's answer settles it: taken, or refused when the approval ended or
was answered differently. A refusal after a try that may have landed, over whatever path, is said as perhaps taken,
and the window reads it back: the owner may have refused it for having taken that try (an approval already answered,
a host that restarted and didn't raise it, an ask no longer open). An approval answered elsewhere or gone ends this way too, at the owner's next sign of being
back. The same answer given again while one is held (another window, a reload) joins it. An answer to a device that's
off (asleep, or its app quit) waits the same way until the account says it woke (`device-quiet` with no `since`) or
its own events come: an answer has no copy to go to, unlike a message, which waits in the account (`waitWhileOff`).
The gateway refuses a call to a device only once its link has been down as long as the account takes to call it
quiet, or once it said it's going, and keeps it for the device's next link before that (`docs/direct-routes.md`). One
refused while the account doesn't call its device quiet (the gateway couldn't keep it as the device relinked: too
large, past what it keeps, or its hold couldn't be written) gets the same word: the account says the device linked
(`device-quiet` with no `since`) at its next link after any call to it the gateway refused as off, whether or not it
had called it quiet, so the list here may never have held it quiet. Nothing on the watcher looks for the device
meanwhile. Before, such an answer waited on the look for devices found off, every 15 seconds while a window had one
of its conversations open, and an answer given from the Inbox, with no conversation open, waited until something
else came. Before that, the answer failed as "is off", and the person answered again once the device woke. This
needs a gateway that says so; an older one says it only for a device it called quiet. The account may say it more
than once for one link (once for each refusal), so it starts this Mac's reads of the device again only when this Mac
had it away: held quiet, found off here, or its reads paused as its link dropped. A read on its way to a device that's
up is left alone: the gateway has no way to stop it there, so cut off here it would only run there twice. One that
then fails as the link before it dropped is read again at once, not paused for a word that came already: the two
come by different paths, in either order, and nothing else may come to start it. A word heard
before the list is read (as the host starts, or after another account signed in, which lets every held write go) has
nothing to send: nothing is held for a device until then, and a refusal after it gets its own word.

An answer on its way is kept on disk from when it's first held until it ends here (`KeptAnswers`,
`cloud/kept-answers.json`), so a host that stops (the person quits Mako, it updates, or it crashes) doesn't lose it:
as the host starts, its windows list it as waiting at once, and once the account's list is read it goes again as the
same gateway operation, under the same correlation ID, which its owner settles once by the answer's own id. Its fate
has one owner at a time: what the host that stopped left until it's held again, then `HeldWrites`. Taken back before
it's held again, even while it's on its way to being held, it never goes. The host that stopped tried it, so it's said
as perhaps taken when it's taken back or let go, and the window reads it back. One whose Thread isn't listed here any
more, runs elsewhere now, or was given under another account or device is let go, said as that, and so is one that
isn't a call this host makes (`channel` one held on loss, `args` as that call reads them), whose first argument names
another conversation than the one its checks look at, or whose correlation ID isn't one or is another's (what a
take-back while it's on its way is found by): the file is the person's own, but it's never trusted to send anything
else. A Fin's conversation isn't kept here: the host knows it again only once something opens it through its parent,
so an answer to a Fin is kept with where it's opened from (`fin`), and as the host starts it opens the Fin as a window
would (through its device, or the routes it saved when that device is off) and sends it; one it can't open yet waits
until something does, while its parent is listed. The same answer given again while one is held joins it and keeps
its operation. A stop waits for the file to be written, and so does a take-back, before the window hears it: a host
that crashes just after doesn't send it as it starts. Each answer costs one durable rewrite of that file as it's held
and one as it ends, a few hundred bytes plus the person's words, kept once, on disk while it's on its way (26 bytes
with none), and the same in memory; an answer that would take the file past 1 MiB (`KEPT_BYTES`, in the UTF-8 bytes
it's written in) isn't kept, and goes with the host if it stops, and a larger file isn't read. A window that gives an
answer leaves it in the profile's storage, with when, until it says how it ended, so a window that starts after the
app did takes it up and says so, even when the host lets it go as it starts. It's taken up only once it's older than a
window's call can be out (45 seconds), and looked at again then if it's younger: before, a window that opened while
another's answer was on its way took it up and said it wasn't sent.
A message needs none of this: its sender's outbox keeps it and follows it by its receipt. Before, an answer waiting
hours for an asleep device lived only in the host's memory: quitting dropped it, and the card asked again on the
device that gave it as though the person never had.

The host tells its windows which answers it's sending, and how each ended (`held-writes`, `contracts/held-writes.ts`;
a window reads the list with `mako:held-writes` as it starts and after a reconnect). Every window's card says
"Sending your answer…" while its own call is out or its host has the answer, and takes no second click. Once the host
holds it for its device, the card says why it waits, by where the Thread runs: "Sending once Studio can be reached." A window
whose own call stopped waiting (45 seconds) hears how the answer ended from its host: taken, read back; or refused,
said, and the card asks again. The card's Take back shows in
every window as soon as the host says the answer waits for its owner (`waiting`), with no try on its way, including the
window that gave it while its own call is still out: that call then ends with the host's word on how the answer ended,
so a take-back is never said as a failure. Before, that window showed Take back only once its call's 45 seconds were
up, about 16 seconds after the others. A try out may still land, so one taken back then stays on its way until that try
ends, and the same answer given again goes after it rather than joining the one taken back. A write made again so
goes after the writes of its conversation made since it was taken back, not in its first place: the person made it
after them. If that try lands, the
window where Take back was pressed says the answer was already sent, rather than the card going from sending to
answered with nothing said. One taken back after a try may have reached the owner ends `perhapsTaken`, and the window
reads it back and says it may have been taken. An answer held for a Thread the account no longer lists here, one that
moved to another device or a cloud Thread, and every one when this Mac signs in to another account is let go, and the
card says why. A take-back the host can't answer (it's away) changes nothing; the window reads what's held again as
it's back. Before, the card waited for the approval to leave the conversation, so a refusal, a host restart or an
owner found off left it on "Sending…" with its buttons off until a reload. Before that, the answer failed as "check
that your last action went through", and the person had to look and answer again once the link was back
(`test:cloud-conversations`, `scripts/test-live-door.ts`, and the scorecard's `--write-while-down`).

### Messages and steers whose answer was lost

A message or a steer sent from one device to a Thread another runs is held the same way (`HeldWrites`), but only when
its answer was lost after it may have reached its owner, and it never goes again as itself. One lost before its owner
took it, known unsent, goes back to its outbox at once, which sends it again in order as it did before. A repeat of
one could reach an owner without the first one's receipt and be taken twice: a cloud machine made again from the
Thread's save, a host started again, or the device the Thread moved to. Before it first goes, the sender notes the
owner's host process, the `epoch` its live events carry (`LiveConversations.epoch`, drawn anew by each start of a
host). Once the link is back it sends `mako:live-resend` with that epoch and the first call's arguments
(`contracts/live-resend.ts`). Only that same process takes it. That process holds every message and steer it took, so
it answers a repeat by its id as it answered the first, or refuses it before taking it and says why. A refusal of
one it holds under that id (a workspace rewind under way refuses every message) says nothing of the first, so it's
`unproven`. Any other host answers `unproven`, unread. So does one too old to know the call, which fails it. Then the message ends as a lost
reply, as it did before, and the outbox follows it by its receipt. So a message or steer reaches its harness at most
once, and a held one goes on its own unless its owner's host changed while it waited.

A message or steer on its way as its device's link blips for less than the account's quiet threshold never gets here:
the gateway carries it to that device's next link, as it does an answer, since the device's host takes each by its id
and keeps what it took in its journal across a restart (`LiveConversations.submit`, `LiveActions.submit`). Nothing on
the sender polls or sends it again meanwhile. One whose device stayed away longer is held here and goes once the
account says the device woke, or this computer's link, a direct route or the device's events say it's back.

The sender only knows the epoch from the owner's live events, which every open Thread follows. A message to a Thread
whose events it hasn't heard is followed by its receipt, as before. A cloud machine's epoch isn't its data root's name:
machines are made from one snapshot of an image, so a restored machine can share the lost one's name and generation.
Its host draws its epoch after it's started again as that machine, from randomness the machine made its own.

The owner takes a resend only where the message would be routed here (`HostMethods.invokeHere`): a conversation that
moved away from that process since, to another device or a cloud Thread, answers `unproven` rather than being sent on
as itself to its new owner, which may lack the first's receipt. The check is made where every call is routed
(`CloudConversations.route` with `here`), so a move between the epoch check and the routing can't slip through. A
resend lost on its way is held again and goes once more under its one operation id at the next sign its owner may be
back, which the gateway and the owner answer as they answered the first (`CarriedOperations`). One the gateway
answers as unknown while its owner may already be back (a call it couldn't keep across the owner's relink) goes again
once at once, since no later sign may come; still away, its owner refuses it unapplied, and it waits.

Held writes for one conversation go again in the order they were made: each waits until the one before it was taken,
refused or held again, so two messages from two windows, or an answer and a message, reach the owner as they were
sent. One whose try is out as its owner comes back isn't sent again alongside: the ones after it wait for that try's
end. A message the gateway answers unknown goes again at once only when nothing older of its conversation is held;
otherwise it waits its turn, and goes as soon as the writes before it end, however they ended. An owner that takes a
write is back, so what's held for it goes then too. One taken back just as it's woken doesn't go. A message made again while one with
its id was dismissed but its resend still out goes after that resend, and through its owner's check by that id when
the resend may have landed, so it's never taken twice.

A held message shows in its outbox row as on its way once the link to its device is back, in place of "Mako won't
send this again", and the host's word on how it ended reaches every window (`held-writes`): taken, or still unknown,
the row reads its receipt at once; refused before it was taken, the row says it wasn't sent and Send now sends it
again. Its row offers Remove only while the host waits for its device with no try on its way (`waiting`), and removing
it then stops the host sending it again; its first try may still have reached the owner. While a try is on its way it
may still land, so the row offers nothing until that try is answered or lost. The window that sent it may still wait
for its own call while the host holds it (45 s on a desktop, 5 minutes on the web): removing it there goes through the
host all the same, and the row reads Sending… until the host says how it ended, then reads its receipt, since the
first try may have landed. One held for a Thread the account no longer lists here, one that moved, and every one when
this Mac signs in to another account is let go; since its first try may have reached its owner, the row then reads its
receipt as for one still unknown. While it waits, its device is watched as for a held answer. Before, the row said
"won't send this again" while the host did send it, a refusal after the window stopped waiting left the row checking
for a receipt that never came, Remove did nothing in the window still waiting for its call, and it showed while a
resend was on its way, which could land after the row was gone
(`test:cloud-conversations`, `scripts/test-durable-outbox.ts`).

Direct messages and answers to a Fin also have request IDs. If the reply is lost, the Fin may have moved
to a host that lacks the receipt. Reconnecting never resends the message or answer.

When a cloud owner requires explicit recovery, even a definite refusal cannot schedule a retry. The composer
keeps unsent words, or the outbox keeps them if the composer has already moved on. A possibly delivered message
still needs its own receipt after recovery. A status check never sends a message or Stop.

A cloud Thread whose move to a new machine failed takes nothing Mako sends on its own. Once its stream carries the
`failed` machine notice, or the cloud refuses a call to it as needing recovery, this Mac refuses Mako's own sends to it
without calling the cloud: a cut turn's continuation (`mako:live-continue-turn`) and any message whose options name a
service as its sender, such as Fix failing checks telling the Thread its pull request failed. The person's own
message still goes, because it's what tries the move again. An Apex's `agents_send` or answer goes through its Fin's
place as before. The hold ends once the Thread is heard at work again. Before this, Fix failing checks told one such
Thread again every 8 minutes for days, each time as a new call (`CloudConversations.#moveFailed`,
`test:cloud-conversations`).

## The rules

1. **A Stop holds everything that hasn't gone.** Nothing sends after a Stop until
   a deliberate resume: Resume on the row, a Fin's `resumeHeld`. That stays true
   across a restart and a crash. A message the person sends after the Stop goes,
   ahead of what the Stop paused. It isn't held by the earlier Stop.

2. **A switch not yet committed is queued work, and a Stop holds it like any
   message.** Whether it's waiting behind another switch, waiting to go again, or
   under way, its message enters the queue as a held row (`holdSwitches`), and the
   switch waits with that row. From there the row is edited, removed and resumed
   as any message is. Resume sends the row's words through the switch. Whatever
   takes the row out of the queue takes the switch with it: a removal, Clear
   Queue, the Thread carrying it to the cloud, a remote cancel, a failed start.
   That's read at every write (`withdrawGone`, in `LiveConversations.flush`), so
   a new path can't leave a switch pending behind a row that will never go. While
   a switch's row is held, the switch holds nothing else up: a new message, or a
   new switch, goes ahead of it. A move is the exception: rule 12.

3. **A committed switch completes, a Stop or not.** Once the journal names the
   destination as the binding, the conversation is on it. The Stop pauses the
   switch's message with the rest of the queue, and the source goes on closing.

4. **Undo reverses only the switch's own binding effects.** When the source won't
   close, the session, the path, the bindings and the active binding go back
   (`undoSwitch`), and nothing else moves. A request's text, its holds and its
   place are untouched, whoever set them. It loses only the context that named the
   destination. The switch goes back to waiting behind its row, and its next
   attempt adopts that row instead of writing a new one. A move takes back what it
   did at commit as well: the pending context it left is dropped, so the source's
   next message doesn't carry the destination's transcript, and the rows it freed
   wait where they did. It doesn't go again: whoever asked is told.

5. **The person's edits always win.** An edit Mako acknowledged stands whatever
   happens to the switch that carries the message: an undo, a retry, a failure, a
   crash. A failed switch's retry carries the words the message has now. Saving an
   edit isn't a resume: a message the Stop held stays held. A message removed stays
   removed.

6. **A switch's message has one home.** Before a Stop or a commit it's the
   switch's `input`. After either it's the row, and the row is the only copy that
   can go. A row whose switch is still pending never goes on its own: it goes on
   the destination, once that switch commits. A switch that fails for good takes
   its row back into its `input`, so its card's retry can't send the words twice
   and they never go on the harness the person was leaving.

7. **One switch at a time.** Only one switch is ever `preparing`, and `preparing`
   means an attempt is running. A switch asked for while another commits waits
   behind it (`behind`), after that one's message.

8. **There's always a binding the conversation can use.** The active binding is
   always one of its bindings. A failed destination leaves the source as it was,
   and a failed close puts it back.

9. **A turn a usage limit cut gives up its place, and takes one to go on.** Its wait
   can last days, so it holds no place and the Fin reads as its failure says. When
   its time comes it takes a place by the same limits as a start (`Agents.mayWake`).
   With no room it stays held, doesn't fail, and goes ahead of what's queued when one
   frees. A Stop while it waits stands.

10. **A move goes ahead of what's queued.** A move is a quiet switch: it has no
   message and no row, and nothing is taken over. What's queued is meant for its
   destination, so the switch doesn't wait for it (rule 7's order is for a switch
   with a message of its own), and no row goes on the source meanwhile. Every row
   goes on the target once it commits, in its order, the transcript with the first
   to go (a pending merge). `ThreadMove.first` names a row that goes ahead of what
   waited longer, as a held digest does. A move that fails leaves every row where
   it was, on the source. A move naming an account pins its binding there, a session
   it goes back to as much as a new one, and every later launch reads that pin. It
   goes back to a session another account made only where its harness goes on under
   another account (`accountContinuation`); elsewhere it takes a session of its own.
   A move naming none goes back to that session on the account it has.

11. **A hold about the source's account goes with the switch; a hold about the
    person doesn't.** A retry on its limit and a sign-out's hold belong to the
    account the Thread is leaving, and mean nothing on the target. So when any
    switch lands on another harness or account, a person's or a move, those rows
    go, and the sign-in notice with them. A switch's message goes ahead of them
    with the transcript, and a digest that was held with them goes ahead of that,
    taking the transcript with it. Landing on the very
    account that signed out changes nothing, and its hold stays. A Stop and a
    person's edit stay whatever the switch: a row a Stop paused while it waited on
    a sign-in stops waiting on the sign-in and goes on waiting for its Resume
    (`arriving`). A close that fails puts back what it freed, but only rows still
    as the landing left them: a Resume, an edit or a Stop since stands (`departing`).

12. **A Stop retires a move not yet committed.** This is the one exception to
    rule 2. A move has no row to be held in and never owns one, so it can't wait
    with a message: it goes no further, no binding comes after the Stop, and
    whoever asked is told, and can ask again. That holds from the moment it's asked,
    not from its admission: a Stop that lands while it resolves its selection or
    reads its history declines it, and what a person asked for in that window is
    accepted and held, as rule 2 says. A move asked for after a Stop can go,
    since it sends nothing: the Stop's holds stay, the Thread stays stopped, and
    what it paused goes on the target at its Resume. An automatic move yields
    instead (`unlessStopped`), and what it was decided on is read at its admission
    and again right before its commit, with nothing awaited between
    (`stillDecided`). A restart retires one too, since what it was decided on went
    with the last host, and whoever asked hears.

13. **A Fin's question closes when input reaches it.** When its harness takes a
    message or a steer after the Fin asked, from anyone, an Apex's or the person's,
    its question is answered, whatever the words, and an answer sent after that is
    refused as answered. An Apex's message answers only a question that has reached
    that Apex: one that crossed it, with the question waiting or being sent but not
    yet handed over, is just a message, and the question goes on to the Apex. Queueing isn't delivery: a
    message removed unheard leaves the question open. What Mako sends by itself (a digest, a continuation, a goal's
    step) answers nothing, known by where it came from, never by its words. An answer still on its way that fails doesn't reopen a
    question something else closed (`Agents.inputDelivered`).

14. **A digest that asks something doesn't wait out the minute's budget.** The
    budget (`WAKES_PER_MINUTE`) holds what's only news. A digest with a question or
    a decision in it (`digestAsks`) goes past a spent budget at most every
    `ASK_EVERY_MS`, and what's asked meanwhile joins it, so a Fin asking during each
    Apex turn gathers into one wake and doesn't loop. One joining a digest the budget
    holds takes that digest along. If a regular slot opens first, the question uses it.
    Otherwise a question could outwait the minute its
    Apex has to answer (`APEX_ANSWER_MS`), and the person would be asked first.

15. **A crashed digest fails closed on unknown receipt.** The digest itself goes
    again only when its gated delivery never passed `prepared` (or was refused
    before submission), or a complete, readable, source-matched native snapshot
    proves its supplied message ID absent. Accepted delivery proves receipt.
    Missing paths, unreadable/partial history and adapters without supplied native
    message IDs prove nothing; `submitted` alone proves neither receipt nor absence.
    Those cases send a new crash continuation, with one short hint: “Fin reports may
    have arrived around the restart; agents_list shows each Fin's latest.” The
    recovery payload repeats no report text. A digest's words never prove receipt.
    Its reconciliation identity survives retries and further crashes, so a later
    attempt cannot silently resend the reports. Proven-unsent digests still wait
    out usage limits as digests; Stop, ordinary-Thread Off and native ownership guards remain in force.

16. **What waits for a turn goes as one turn, the person's words first.** When a
   queued message goes, what waits right behind it goes with it, in order: one
   agent's plain messages, Mako's notes (pull-request outcomes, wait notes), one
   message from the person, and Fins' news, a digest never sent before, waiting
   for the turn or for its burst's window (one ahead of it too); one tried before
   (sent, or resting after a limit) goes again alone, by its own retry. Each is admitted after it, each still
   admitted at the handoff, with no attachments, grants, pause, edit, hold,
   continuation or command, and the same `notification`. A silent forward and an FYI
   stay separate because only the FYI preserves questions. Each group fits within `JOINED_MAX` and
   `JOINED_CHARS` (`foldQueued`). The person's message is never folded into
   another's: it carries the turn, its words first, and the rest follow under a
   line each saying who and when. Without it the first that isn't Fins' news
   carries it; Fins' news never carries a turn, so a digest that goes alone keeps
   rule 15's receipt. The fold is written only as the send commits, in the write
   that records it handed over: a send that goes no further (a Stop, a
   withdrawal, a refusal, a write that fails, Fins' news that changed meanwhile)
   leaves every row as it was. Until then each is its own row; a folded one is
   canceled with `joinedInto`, never dropped, and its ID resolves to the message
   that carried it, which never folds again. Each folded message reaches the
   conversation as its own sender's (rule 13). Fins' news a folded turn carried is
   heard when that turn's model answers; a turn that fails before it does sends the
   news again as a digest of its own, once, waiting with that turn for its retry's
   time (a limit's reset) rather than going alone into the same limit, and a crash
   after its handoff sends rule 15's discovery hint, never the reports. Fins' news
   held by the minute's budget (`WAKES_PER_MINUTE`) or the ask spacing
   (`ASK_EVERY_MS`) still folds: those bound the turns a digest causes, and one
   riding in a turn that goes anyway causes none and isn't counted. An interrupt's message goes
   alone, and another Apex's message, owed its own reply, never folds.

17. **A question its Apex asked is owed an answer once the Fin's harness takes
    it.** Only one the Apex said needs one (`agents_send`'s `expects: "answer"`):
    a task's answer is its result, which has its own route, and a brief, a
    `reply: none` message, an answer to the Fin's own question and Mako's own words
    owe nothing more. Not before it's taken: a report from before can't answer it.
    It's taken as its own turn once handed over, inside the turn it was folded into
    once that was, or by the running turn a steer of it reached. Any report after
    it settles it but progress, and progress does when it hands work on, waits on
    someone else, or names the question in `answers`; such progress wakes the Apex.
    A turn of the Fin's that ends still owing it hears one reminder on its next
    turn, naming the request; a second that ends owing it tells the Apex once, in
    its digest, under the request's own notice ID, which the queue's receipt keeps
    once across a restart (`FinOwed.owedOf`, worked out from the journal and the
    store, never kept). The person's own messages to a Fin owe it nothing here.

18. **A message whose folder is gone waits for it, unsent.** A start that finds
    its conversation's folder gone (`MissingWorkingDirectoryError`) sent nothing,
    so the queued rows wait, held in their place, for the folder (`FolderHold`,
    `LiveRequest.folder`), and nothing sent after goes ahead of them. The session
    reads ready, not failed. A project listed only from another computer needs an
    explicit local folder choice. Choosing another folder opens a blank Thread
    there without carrying the first project's recipe, issue or setup. In a
    browser, multiple owners of the same path require a destination choice.
    The host checks the folder before preparing tools or starting the agent.
    A foreign path waits for Choose folder, without watching the current drive
    for a similarly named checkout.
    A new chat without a project still gets its own chat folder.
    Before that start, a Thread's own worktree that's gone,
    retired from a finished Fin or removed outside Mako by hand or by `git worktree
    prune`, is made again where it was whenever Git still has its commit
    (`ThreadWorktreeService.remakeGone`), with a quiet line in the transcript
    saying so and what the folder lost; only one it can't make again is held. The
    hold names why the folder is gone and so what brings it back: a disk that isn't
    mounted (it comes back with the disk), a worktree Mako couldn't make (Remake
    worktree), or a folder or a worktree's project that moved (Choose folder). While
    any row waits, the host follows the folder by events from the nearest folder
    that's there, loaded or not, across a restart too (`LiveSummary.folderHold`,
    `LiveFolderHolds`), and once it's back the rows queue again in order and go. A
    Stop's pause outlasts the folder's; a row's Try now lets it go to look again.

## Stopping the request the person saw

The desk sends `liveCancelRequest(conversation, request)` with the exact
dispatching request ID at the time of the press. The bridge sends one
`mako:live-cancel-request` call to the host running the conversation. Its
first argument still routes it, including through another device. The second
argument is required. An explicit `null` addresses work between turns, such as
declining an automatic continuation or dismissing a permission whose process
has gone. Never infer `null` from an ambiguous or missing snapshot.

A request that has ended, a different current request or two dispatching
requests return false without holding messages, pausing a goal or ending a
wait. The accepted Stop holds what is queued and ends the existing wait
before any asynchronous work. A goal pause can let that turn end. In that
case the host returns false and leaves its successor alone. It checks the
binding, driver and dispatch attempt before sending the interrupt. A driver
may interrupt a whole session after awaiting a lease, so a later prompt
stays queued while that call is in flight and proceeds when it settles.
Concurrent repeats for the same dispatch share one Stop. The desk remembers
that ID through the reply and only treats an explicit true as acceptance.
When it cannot identify the dispatch or confirm the result, Check status
reads the conversation without sending anything. A definite refusal can be
retried by the person only while the same target is still present.

Older clients still have `liveCancel(conversation)`, which addresses whatever
is current when the host receives it. A missing guarded method, an unknown
call, a lost reply or a false result must never fall back to this older
method. The guarded call is a separate operation, `host.live-cancel-request`,
with no automatic replay. A client that needs to know the outcome reads
the conversation again. The goal, turn wait, shared conversation and gateway
suites exercise these boundaries.

## What each failure leaves

Host failures carry a typed kind; mixed catches and decoder sinks never infer a
quota from host prose. Native adapters classify structured error variants and HTTP
status before admitting provider text. Only that provider-text boundary recognises
known native wrapper headings. An exact matcher for older saved native-verification
refusals remains a legacy read path; new verification failures carry their short
retry kind directly.
An exception while reading native recovery evidence returns a typed retryable
unavailability; a probe that throws doesn't, as "Who has a session open" says. Permanent unavailability still refuses; neither result permits a
replacement session without the existing source and ownership checks.
When a crash continuation is next in line, its transfer checks who holds the
native session and reads the interrupted turn before opening a provider. This
order also applies when a retry wakes a sleeping Thread. Opening the session
first made Mako mistake its own provider for another owner on every retry.
Messages already ahead of an ordinary switch still run on the current session.

Transcript-only error messages carry an optional typed verdict through exchange
splitting to the renderer. Without a verdict they show their original first line;
the renderer never guesses a quota from unmarked or legacy error prose.

| What happened | The switch | Its message |
| --- | --- | --- |
| Stop before commit | `queued` | a held row, by the Stop |
| Stop after commit, close succeeds | `accepted` | its row, held by the Stop |
| Stop after commit, close fails | `queued` | its row, held by the Stop, as the person left it |
| Close fails, no hold, for now | `queued`, with `retry` | its row, waiting for the switch |
| Close fails, no hold, for good | `failed` | back in `input`, with its current words |
| Close fails, the person is editing | `queued` | its row, still theirs, the switch waiting on it |
| Close fails, the person removed it | `failed`, `removed` | gone |
| Restart or crash, switch not committed, row in queue | `queued` | its row, paused until Resume |
| Crash after commit, message unsent, not held | `failed` | the row reads failed, and the card's retry has its current words |
| Crash after commit, held by the Stop | `accepted` | its row, still held, and Resume wakes the destination |
| Move: destination won't open | `failed` | every row where it was, on the source |
| Move: Stop before commit | `failed`, `removed` | every row where it was, held by the Stop |
| Move: Stop after commit | `accepted` | every row on the target, held by the Stop |
| Move: close fails | `failed`, `removed` | every row back where it was, no pending context |
| Move: restart or crash before commit | `failed`, `removed` | every row where it was |

"Close fails" here is a source whose close failed and that nothing closes again. A source whose execution admission
keeps closing it (`AdmittedLiveDriver.lingering`, every registered harness) doesn't take a switch back: the switch
completes as if the close had succeeded, and a later start of the source's binding waits for its process to be gone.

## Who has a session open

Before a sleeping Thread's harness reopens its session, the host asks that harness's probe whether another program
has the session open (`inspectNativeSession`). Only a holder the probe sees holds the message. A probe that can't
answer (none for that harness, `lsof` or the Windows helper failing, a timeout, an inventory it can't finish) is no
evidence of a holder, so the session reopens, and the host log's "native session assessed" line records why it went
unchecked (`unchecked`). Holding on an unanswered check held 36 messages on one Mac for 4.7 minutes at the median and
41 at worst, and every Codex resume on one Windows PC, with nothing else open. A harness that refuses a second writer
itself keeps two apart where the probe can't: Codex answers "already has an active writer" (`refusesSecondWriter` on
its driver) and Devin takes its own lock as it opens. Either refusal is the same hold as a seen holder.

A held message waits as `busy` ("another program has this … session open") and goes again after 2, 5, 10 and 30
seconds, then every minute (`BUSY_STEPS_MS`). A reopened session Mako can't yet confirm is the one it saved waits as
`verifying`, on 2, 5, 15 and 30 seconds, then every minute, for an hour (`VERIFYING_STEPS_MS`). Neither is called a
stalled start. Older builds read both as `launch-stalled`, with the exact cause beside it (`retry-cause.ts`).

Mako's own process never counts as another program. A wake first waits, up to 5 seconds, for its own provider of that
binding to exit (`lingering`, then the provider-children registry, `ownProcessesGone`), and the probes leave the
host's own process out. Asked sooner, a probe saw the provider Mako had just closed and held its own Thread.

The probe is skipped when Mako closed the session itself and nothing else could have opened it since: every close of
the binding was confirmed as the Thread went to sleep, its harness refuses a second writer, and the session's
checkpoint is what it was when Mako closed it. A changed checkpoint means another program wrote the session, so the
probe runs. That memory stays on the resident and the next wake spends it; a restart forgets it and probes.

A wake reads the ownership verdict beside the launch's tools and environment rather than after them, and a crash
continuation's reconciliation (`reconcileCut`) reuses that verdict instead of probing a second time. A restart reads
its Fins' native origins four at a time (`ORIGINS_AT_ONCE`) rather than one after another. Their journals are still
read in one at a time: a window the person opens goes first (`windowsDone`), and four Fin journals in flight would
share the journal readers with it (`test-windows-first.ts`).

**Send now** on a held message tries once, now, and keeps its retry count: a refusal waits the next
step. When Send now cleared the count, each press started the steps again, and twelve presses in three seconds ran
twelve wakes that each failed at once. Behind a reconnect waiting to go again, Send now sends the reconnect now too, with its count kept; only its time
had gated it. As a host starts, a message waiting on the last host's own reading of a session (`busy`, `verifying` or
`launch-stalled`, `readsAgainAtOnce`) goes at once instead of at the time that host gave it
(`readAgainAfterRestart`): its process went with that host, and a newer build may read it otherwise. On a Windows PC an
older build's ten-minute step outlived the update that fixed its check, and the message waited nine more minutes for a
check that then answered in 29 ms. A limit's reset, a network's, a provider's and the keychain's waits, and a time the
person chose, keep theirs. A reconnect with no message of its own keeps no time across a restart: it goes, and its
message waits for Resume.
`test-wake-ownership.ts`, `test-delivery-retry.ts`, `test-native-verification-retry.ts` and
`test-recovery-probe-scope.ts` hold these rules.

## Confirmed compaction failure

A native failed compact receipt and its host-owned `compactionRecovery` episode
are committed together. A broken summary gets at most one new compact command,
under the episode's recorded retry ID. A duplicate receipt, a restart or a second
window never issues that command again. Dispatching, accepted and uncertain
receipts do not prove non-delivery and are not replayed. A late confirmed result
still settles a pending action. The receipt's original five-minute confirmation
deadline is journaled before native dispatch and survives restart. Missing or
uncertain confirmation never issues compact again: at the deadline the host closes
only its owned source, verifies native ownership and a stable readable record,
then hands that transcript to a fresh binding. The original receipt stays uncertain;
reading a compact marker, an idle session or a local turn ID does not prove its
completion. Source inspection that cannot be verified waits on the existing host
wake scheduler without sending anything. Exact late success fences an awaited
read or replacement preparation while the source remains active; after replacement,
a stale source cannot take the conversation back.

For an automatic-only harness, recovery admits only a correlated, handed-over turn
that ends with typed native context-exhaustion evidence. It creates no fictitious
Compact action or retry. Summary markers, historical/replayed failures, prose and
productive ongoing turns cannot admit an episode. A failed discovery continuation
cannot create another recovery episode. Native episodes and the new reconciliation phase use a new journal wire field
so an older host can still read the remaining journal; they share the same in-memory recovery
owner, queue and transfer machinery.

After the retry fails, the host quiesces the source and hands the retained
transcript to a fresh session of the same harness, pinned account, model and mode.
It never resumes or forks the failed source. Its existing transfer owner verifies
source ownership and commits the replacement before dispatch. The episode owns
the unchanged queued request IDs through native delivery, including a crash
between replacement commit and the first prompt. Attachments, grants, per-request
settings and queue order stay with those requests. An original failed or uncertain
request with unknown delivery gets a linked discovery continuation that checks
prior work; its original words, including any Fin digest payload, are never
repeated. Only authoritative non-delivery (a preflight refusal, or a gated attempt
still prepared) lets the exact original request go again after recovery.

Stop, archive and Close withdraw automated recovery, including work waiting on
source cleanup. Close leaves ordinary queued words intact: a new message reopens
with a fresh replacement. Explicit restart Off prevents recovery on a new host;
Fin/Apex policy remains unchanged. A failed journal write permits no native
recovery effect; the existing storage retry resumes the same episode after saving.
The composer projects one quiet recovery line, not the original failed receipt
plus its retry and transfer. Typed sign-in, permission and service failures use
their existing fixing action or wait rather than treating a provider-wide problem
as a broken summary. A failed destination's explicit retry names `recoveryOf`: the
host requires the exact failed handoff, current episode and unchanged destination
before accepting a new operation. No unknown action is resent.
