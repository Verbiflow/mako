# Project coordination across devices

A signed-in host uses the account for project facts when a Thread belongs to that
account's publication and the project has an account key. Signing in alone does
not publish local Threads. The key comes from the project identity in the
Session inventory. The host sends one requested change or asks for the current
snapshot. Membership, checkout paths, transcripts and local SQLite records
are never uploaded by this exchange. Evidence summaries, sources and relative
paths are shared with other eligible Threads in the account's project.

The account checks the current owner and generation of the listed Session.
A linked machine uses its own credential and can coordinate only within its
repository. A Thread moving between devices must wait for its new listing.
A missing listing, an account switch or an older gateway that doesn't serve
the request fails closed. Existing clients need no new link frames. Both
POST endpoints are additive. Older clients continue to report Sessions
without exchanging project facts.

The host reads fresh state on each request. If a reply is lost, read again
after reconnecting and check the claim, evidence or decision ID. The host
doesn't replay an uncertain edit or queue writes offline. The account deduplicates
the operation ID and rejects writes against old versions. The record has a
1 MiB serialized size limit in addition to the [project limits](project-coordination.md).
Local-only projects continue using local storage. Earlier local facts aren't
automatically imported into an account.

New edits use UUIDv8 operation IDs. The first 48 bits encode the expected version in
big-endian order. The remaining payload bits distinguish independent attempts. Versions above
281474976710655 fail before transmission. Earlier draft clients used UUIDv4. Their existing
receipts remain readable, but new edits need a current client.

Run `npx tsx scripts/test-project-cloud.ts` after building the host dependencies.
