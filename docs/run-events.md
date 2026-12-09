# A run's events (v1)

`@mako/protocol/run-events` is the public, versioned stream of what a run does: what a program that started work
through Mako's API reads as Server-Sent Events, or a long poll's page. It reads the same whichever harness runs the
work, and it changes only by adding: a new field or event type can appear within v1, and a reader skips what it
doesn't know. A new one appears as `experimental_<name>` until it's promoted into v1's promise
(`packages/protocol/stable-public-api.json`), and a name v1 promised is never taken away.

A run is a Thread, and its events are projected from the Thread's log. The log's entries are Mako's own live batches,
which change between builds; the projection (`RunProjection`) reads only what it names and drops the rest (another
Session's batch it isn't asked to follow, a host's own events, anything it can't read), never passing any of it through.
The projection is deterministic: the same log always gives the same events, which is what lets a reader resume anywhere.

A run on one of the person's devices has the same log: its device's host writes its tree's live batches into a Thread
the account made for it (`apiRunLog` in `@mako/protocol/device-runs`), so its events, cursors and results are the same
as a cloud run's, wherever it ran.

## Every event

```json
{ "v": 1, "type": "tool.started", "seq": 42, "at": "2026-12-07T12:00:41.000Z", "run": "<thread id>", "turn": "<request id>", ... }
```

- `seq`: the log entry it came from; `at`: when the log took that entry.
- `turn`: the turn it belongs to (the request Mako sent the harness), or the last turn for events between turns; null
  before the first.

## Cursors

One log entry can make several events. An event's cursor (its Server-Sent Events `id`) is its entry's number when it's
the entry's last event, and `<seq>:<index>` for those before it. A reader that comes back with the last cursor it read
(`Last-Event-ID`, or `?after=`) gets every event after it and none twice (`readRunEventCursor`, `runEventsAfter`).

## Types

| Type | Fields | Says |
|---|---|---|
| `run.status` | `status`, `waiting?` | How the run stands, from its log, in `@mako/protocol/public-api`'s words (`RunStatusSchema`, `WaitingSchema`): `starting`, `running`, `needs_input`, `completed`, `failed`, `stopped`, `limited`. `waiting.on` is `answer` (with the open `ask`, and the `fin` that asks when it isn't the run), `fins` (its own turn is over and its Fins work on) or `limit-reset` (with `until`). The run record (`GET /v1/runs/:run`) is the authority on when the tree settled; this is what the log shows as it goes. |
| `turn.started` | `cause`, `harness?`, `model?` | A turn began: for a `message`, for its `fins` (a digest of their reports woke the run's agent), or by its `harness` on its own. |
| `message.delta` | `message`, `text`, `replace?` | More of the agent's text. `replace`: the harness restated the message, and `text` is all of it. |
| `message.completed` | `message`, `text`, `phase?` | A message's whole text, once the next thing began or its turn ended; `phase` is `final` or `commentary` where the harness says. A restated message can complete again; the last holds. |
| `reasoning.delta` | `message`, `text`, `replace?` | The model's reasoning, only for a reader allowed to read it. |
| `tool.started` | `tool`, `name`, `kind`, `title`, `input` | A call began. `kind` is one of `shell`, `read`, `edit`, `write`, `delete`, `move`, `search`, `web-fetch`, `web-search`, `agent`, `todo`, `plan`, `question`, `think`, `mcp`, `other`. `input` is one short line of what it was given: a command, a path, a pattern; never a file's contents. It holds what had come by then; `tool.completed` holds all of it. |
| `tool.completed` | the same, and `outcome` | `completed`, `failed`, or `canceled` (its turn ended without its result). |
| `ask.opened` | `ask`, `kind`, `title`, `detail?`, `options`, `questions` | An approval or question waits for an answer. |
| `ask.closed` | `ask`, `outcome` | `answered`, or `withdrawn` (it went without one). |
| `artifact.added` | `name`, `mime`, `tool?` | A file the agent sent or a call made; the run's result says where to fetch it. |
| `turn.completed` | `outcome`, `error?`, `spend` | `completed`, `failed`, `stopped` or `limited`; `spend` is `{usd, estimated, harness?, model?, tokens?}`, `usd` null where neither the harness nor a price table said. |
| `run.result` | `outcome`, `reply`, `spend` | After each turn: how it went, its last answer, and what the run's turns spent so far. |
| `fin.started` | `fin`, `name`, `model?`, `place?`, `tuned?` | The run's agent started a Fin, a run of its own under `fin` with its own stream. `tuned` says why it runs on another model than it was started for: a choice its harness doesn't list was passed over for the next. |
| `fin.reported` | `fin`, `name`, `status`, `line` | A Fin's report reached the run's agent, in the words its digest gives it. |
| `fin.asked` | `fin`, `name`, `ask`, `question`, `decides` | A Fin waits on a question; `decides` is `lead`, `person` or `approval`. |
| `fin.ended` | `fin`, `name`, `outcome` | `done`, `failed` or `stopped`. |
| `lost` | `reason` | Part of the log can't be read: `not-stored` (entries the Thread never stored), `too-large` (a batch too large to carry). |
| `error` | `code`, `detail` | The harness said an error outside a turn's end. |

Every text a reader gets from a call or an error (titles, input lines, approvals, details) goes through `masked`, which
masks what looks like a credential: bearer tokens, `token=` and `password:` values, and the usual key prefixes.

## Tool kinds

The projection reads a call's kind from what the call says of itself: its name's plain verb (`apply_patch` edits,
`run_terminal_command` runs a shell), then ACP's kind, then its arguments' usual names. A reader that has Mako's harness
vocabularies can pass its own `describeTool`. `npm run test:run-events` checks the projection's kinds against
`identifyTool` on every recording.

## Proof

`npm run test:run-events` walks every harness's kept captures (`scripts/fixtures/native-decoding/<harness>/pairs/`)
through its decoder and the live engine, into a conversation's batches as its owner writes them, into a Thread's log
whole, compact and mixed, and through the projection, and compares the events with
`scripts/fixtures/run-events/<harness>/<scenario>.json`. A lead with two Fins has its own fixture. `--update` writes
what the projection makes now, for review.
