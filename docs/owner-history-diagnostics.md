# Reading history diagnostics on the owner

In the owner's existing host log, look for `owner history` under `history` with
`op=host.live-read`. Join a forwarded operation to its transport by `correlationId`
when it is a canonical lower-case UUID. An absent or invalid correlation has no join.
Each earlier page is a separate operation. These samples carry no conversation,
account or device identifiers, tokens, cursor positions, arguments or exception text.

- `route` distinguishes a desktop client, another gateway client and local reads.
  `mode` distinguishes foreground, passive peer, passive project and multipart continuations.
  `page` distinguishes head, earlier, range, detail, original and part. `depth` counts
  supplied path hops, including the root when present.
- A desktop refusal at `owner.access` precedes the read. Check `unplaced` for a missing
  local placement, `unlisted` for a missing summary, and `thread-unpublished`,
  `session-unpublished` or `journal-unpublished` for the first missing publication.
  This alone cannot explain why publication was withheld. Check `native-owner` for a
  mismatched binding, `execution-away` for execution elsewhere, and `path-*` for a
  failed Fin path check. A refusal at `owner.recheck` can follow a successful read if
  access changed before return.
- `owner.read` describes the reader's result. The source can be a resident, cold or
  rechecked head, a retained view, a prior roster alias or a native page. `items`
  counts blocks and saved entries in a page. Check `page-limit` for an empty frame
  over the passive budget, `roster-only` for a roster without a page, and `absent`
  for a null result.
- `owner.delivery` means the desktop grant passed the final check and the owner
  returned a nonempty first frame, possibly encoding a null result or roster.
  Check the transport and viewer separately for arrival, remaining parts and saving.
  `elapsedMs` measures each stage from its own start. Delivery includes the access
  checks and the read.

A failed continuation can explain a view loss. `replaced` means the conversation's
four-view limit and `roster-replaced` means its view rotated past three prior aliases.
`idle` and `memory` identify the ten-minute and 128 MiB pruning rules where applicable.
`loaded` retires a cold view and `released` retires a conversation's views. `goneMs`
measures time since removal. Only the last 256 losses are remembered per reader.
`unknown-view` leaves the cause open, including after a restart. `wrong-view` means
a different conversation holds the view. `record` refers to a missing multipart record.

Each reader and desktop access function separately samples up to 12 successes and
24 other results per minute. Repeats coalesce by route, page, mode, presence of a
path, stage, source and result. `suppressed` counts skipped samples since the previous
line for that sampler. `afterFailure` marks a subsequent success in the same route,
page, mode and path category within the window. It can be a different conversation.
Successful part requests and routine local reads are silent. A missing sample cannot
establish that a request never ran.
