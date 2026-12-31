# Peer messages in a transcript

A Fin reads only what arrived in its own Thread. The renderer uses the agent request, its joined message count and the complete peer envelope to recognize a delivery. It leaves a saved prompt without that record, a message with attachments or shared notices, and any unfamiliar format on the ordinary prompt path. It creates no messages in other Threads. The harness still sees the original text.

A completed notification can carry a decision even when nobody expects a reply. Only a group made entirely of short, literal receipts or progress notices listed in `src/lib/peer-messages.ts` can collapse. An unfamiliar sentence, a result or even one question keeps the whole exchange visible. Reader and the phone fold two or more receipts. Desktop Console shows up to three inline. All three keep a single message visible.

The sender and time stay beside each message. Original message shows the full request with Mako's routing instructions and the separators the harness received. Find opens the group when stepping to a match in its messages. If WebKit has skipped layout for a group outside the viewport, Find measures its turn before scrolling so the same match stays selected. The transcript remembers opened groups while the desk stays open.

Run `npx tsx scripts/test-peer-messages.ts` for the queue and rendering rules.
