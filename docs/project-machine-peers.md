# Machine peer transport proof

The running host refuses machine peer registration. Only the isolated test connects the
transport to the [project mailbox](project-peers.md). Project facts continue to use the
project exchange independently.

The test supplies a short-lived approval for one direction. It pins both Threads, Sessions
and generations, the desktop device, and the machine's hosting Thread, runtime generation
and assignment. A move, restart or change of direction requires fresh approval.

A one-shot listener collects one message after a fresh authorization check. A dropped reply
can mean the receiver stored it. Keep an unknown result uncertain and never retry it
automatically. There is no fallback, offline queue, automatic wake or renewal.

The proposed HTTP exchange exposes message contents in transit. Enabling it would require
the person's informed agreement to that exposure and local retention, independent approval
of the exact contact, and registration at both endpoints. Revocation cannot withdraw mail
already delivered or remove copies from a conversation.

Run `node_modules/.bin/tsx --tsconfig tsconfig.scripts.json scripts/test-machine-peer.ts`
after building the protocol. The test uses in-memory MCP, SQLite and simulated HTTP.
