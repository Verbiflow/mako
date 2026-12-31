# Peer messages in a transcript

A Fin reads only what arrived in its own Thread. The renderer uses the agent request, its joined message count and the complete peer envelope to recognize a delivery. It leaves a saved prompt without that record, a message with attachments or shared notices, and any unfamiliar format on the ordinary prompt path. It creates no messages in other Threads. The harness still sees the original text.

On a phone both Console and Reader start even a single peer message closed, including a substantive note.
The sender or message count opens the whole delivery. A saved or steered message with a recognized Fin header
can also use this disclosure even if its original request metadata is missing. The person’s own words, forwarded
prompts, failed deliveries and reports carrying decisions or artifacts stay outside routine groups. Adjacent
message-only turns can share a count. Assistant answers always stay separate.

On a wider screen only groups of short literal receipts or progress notices fold. Reader folds two or more.
Desktop Console shows up to three inline. Both keep a singleton visible.

The sender and time stay beside each message. Original message shows the full request with Mako's routing instructions and the separators the harness received. Find opens the group when stepping to a match in its messages. If WebKit has skipped layout for a group outside the viewport, Find measures its turn before scrolling so the same match stays selected. The transcript remembers opened groups while the desk stays open.

Run `npx tsx scripts/test-peer-messages.ts` for the queue and rendering rules.
