# Live project contacts with a machine

This opt-in host interface uses the same project peer tools and recipient mailbox as
[desktop contacts](project-peers.md). Standard launchers supply no grant. A project listing,
a cloud placement, an active run and full access cannot enroll anyone. Project facts continue
to use the project exchange independently.

A trusted owner supplies one short-lived direction through
`HostConfig.project.peers.machineContact` on each endpoint, with the same fresh enrollment
and account owner (the JSON pair of gateway origin and account). Do not combine it with
desktop placements. The contact pins both Thread IDs, Sessions and generations, the desktop
device, and the cloud Thread, machine, runtime generation and assignment. The cloud Thread
that runs a Session can have a different ID from the Session's Thread. A move, restart or
change of direction requires fresh approval. Keep the owner's contact decision outside tool
arguments. The gateway must independently approve the exact contact.

The owner's `bind` receives a one-shot listener. Invoke it on the recipient before sending,
and on the sender to allow inbox visibility. A caller can search for the other Thread by ID.
The receiver collects one message after a fresh authorization check and stores it in the usual
mailbox. The sender gets a receipt only after the receiver answers. A dropped reply can mean
the message was stored. Keep an unknown result uncertain and never retry it automatically.
There is no background listener, offline queue, notification or automatic renewal.

The live HTTP exchange exposes the message to the gateway in transit. Only enable it with
the person's informed agreement to that and to local mailbox retention. Revocation blocks
new access. It cannot withdraw mail already delivered or remove copies from a conversation.
A fresh enrollment isolates old receipts and messages. The project tools make no change
to parent reporting or access permissions.

The two POST routes are additive. They do not change the versioned runtime link, public API
or daemon frames. An older gateway cannot authorize a contact. There is no fallback.

Run `node_modules/.bin/tsx --tsconfig tsconfig.scripts.json scripts/test-machine-peer.ts`
after building the protocol. The test uses in-memory MCP, SQLite and simulated HTTP.
