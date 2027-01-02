# Tracing

How to find out what Mako did, on which device and when, and how to make new code easy to follow. Read this before
you add a log line, and before you grep logs by hand on more than one computer.

## Follow one request, Thread or area

```sh
npm run trace -- <id>                       # a correlation id, or a Thread, conversation, session or device id
npm run trace -- <id> --since 2d            # only the last two days
npm run trace -- --area quiet-sessions --since 6h
npm run trace -- <id> --here                # this device only
npm run trace -- <id> --json                # for a script
```

`mako-host trace` (`packages/host/src/trace-cli.ts`) asks the running host (`mako:trace`), which reads this device's
`host.log` and `syncd.log` with every compressed rotation whose time overlaps the window, plus the lines it holds in
memory, then asks each of the person's other desktops that is online and paired with this one for its matching lines
(`mako:trace-lines`), and prints one timeline:

```
2026-12-18T22:18:24.064Z here info  gateway received operation op=host.live-action correlationId=b38de0a2-… stage=receive outcome=pending
2026-12-18T22:18:24.065Z here info  live a steer went as the next message, its turn stopped for it conversation=237818fc-… correlationId=b38de0a2-…
2026-12-18T22:18:24.559Z Bo   info  gateway-client sending operation op=host.live-action correlationId=b38de0a2-… stage=send outcome=pending
2026-12-18T22:18:24.573Z Bo   info  gateway-client operation op=host.live-action correlationId=b38de0a2-… outcome=ok stage=reply elapsedMs=14
# 15 lines: here 12 lines, Bo 3 lines
```

Each device's lines carry its own clock. Above, Bo's clock ran about half a second behind this Mac's, so Bo's send
prints after the Mac received it. Read the order within one device by its clock, and across devices by `stage` and
`attempt`. A device that wasn't read is named at the end: `offline`, `unpaired` (no pairing under Settings › Devices ›
Trusted devices), `unsupported` (its Mako is older than traces) or `failed` with why.

When the host isn't running, the command reads this device's files itself and says so. For a device whose Mako is
older than traces, copy its log here (Mako Control's `d.pull` reads it without changing anything) and add it with
`--with Bo=/path/to/host.log`. To share a trace with someone, `node scripts/trace-request.mjs <id> <files…>` prints only
known diagnostic codes and counters, never a message or a path (`docs/development.md`).

Settings › Diagnostics shows the same host log; agents and the desk call `mako:trace` with `{ id | area, since?,
until?, devices?: "here" | "all" }`.

### What a trace may read

Reading is read-only everywhere. Another device's logs are read only by a desktop the person paired with it: the call
through the account carries that desktop's signature for this very query (`DeviceTrustHost.callerAuth`), and the
device that answers checks it as a `mako:trace-lines` read before it reads anything (`application/trace-methods.ts`).
The web app and the phone can't read a device's logs. Every line is scrubbed and masked again as it's read
(`scrubSecrets`, `maskWritten`), so a secret held after a line was written still leaves masked.

## Slow process launches

A `loop slow synchronous spawn` warning measures the main thread's synchronous
process runner call inside `hostSpawn`. It starts after Windows command resolution
and ends before child registration with the host. It excludes waiting for the
command to finish. Separate calls to fork or start a job helper directly bypass
this measurement.

`elapsedMs` is wall time. Where the runtime supplies a thread clock,
`threadCpuMs` counts user and system CPU on that thread alone. A large gap can
include waiting or time off CPU. The warning gives fixed family and operation
labels for Git instruction reads and PowerShell process and listener queries.
Other commands use `other`. It includes no command text or request identity.
Only calls of at least 250 ms qualify, at most once per family and operation
in ten seconds.

The held-loop profile keeps the eight busiest host frames per slice to show
callers beyond the launch wrappers. Frame times are inclusive. Count each
slice once, even when several frames cover the same samples.

## What is kept

`@mako/sessions/process-log` writes the host's log and the sync reader's. A log rotates at 4 MB into
`<name>.<UTC stamp>`, for example `host.log.20261218T181624116Z`. The rotation is then compressed to `.gz` off the
writer's path, which takes about a tenth of the space. Rotations older than 14 days go, and the oldest go first while
all of them pass 96 MB (`LOG_KEEP_DAYS`, `LOG_KEEP_BYTES`). Before this a log kept one 4 MB backup: six hours on a busy
Mac and three on a Windows PC, so yesterday couldn't be read. An older build's `.1` is compressed at the next start. A
rotation an exit left plain is compressed then too. A rename that Windows refuses because another program holds the
file loses no line: lines keep going to the current file, which rotates at the next write that can.

### Stream and record differences

The host counts undeclared differences by harness, version, kind and entry type. It queues up to eight samples
at once for `stream-mismatches.jsonl`. If the disk falls behind, `deferred` in the host log counts occurrences
without a sample. A later occurrence can still supply one. The file rotates at 2 MiB with one backup.

Each side keeps up to eight entries, 128 field values, 4,096 UTF-16 code units of field text and eight ranges.
Only direct reads of plain files qualify, up to 4 KiB per side including line boundary checks. Database rows,
unread raw objects and oversized fields are omitted whole. Look for `omitted` counts and `missing` originals.
Complete JSON lines are re-encoded with credential fields scrubbed. Samples can still contain private conversation
content. If escaping or UTF-8 encoding pushes a line over 64 KiB including its newline, only the identifying
fields and an omission reason survive. `npm run harness:doctor` groups the saved samples by those fields.
It reads at most 2 MiB per file and keeps only the first 8,192 characters per line so it can also report a
legacy oversized sample without loading all its evidence.

## How much is written

Every line is written whole, so a trace has every hop on every device, except periodic totals listed by name in
`SUMMARIZED_LOGGERS` (`base/log-budget.ts`): counters such as peer reading's `Viewer totals` and `Viewer progress` and
the account list's once-a-minute workspace checks, which repeat every few seconds or minutes and name nothing. Each
writes its first line in a 5-minute window whole; the rest are counted and written as one line when the window ends:

```
… info  borrowing advertised summarized=11 written=1 windowMs=300000
```

Even a listed logger's line is written whole when it names a request, Thread or Session or its `outcome` is `failed`,
`refused`, `error`, `timeout`, `lost` or `gave-up`. Add a logger to the list only when its lines are counters a summary
says as well. `MAKO_LOG_ALL=1` turns the summaries off.

Calls that only read leave no "a call changed something" line. Mark a new one as a read in `host-call-policy.ts`, which
also makes a dropped connection replay it. Usage readings, account rooms, the folder's app, harness tuning and avatars
were read every minute by each window and logged as changes; they are reads now.

`npx tsx scripts/measure-log-volume.ts <logs…>` replays a real log through both and says what the days kept would hold
at that rate. On 2026-12-18 a Mac's 3.1 busy hours went from 4.74 MB to 4.14 MB, 13% less, and 0.59 MB once
compressed: 4.5 MB a day, so 14 days and the current file take 67 MB of the 96 MB cap. A Windows PC's 3.8 hours went
from 6.50 MB to 4.58 MB, 29% less, most of it the account list's totals: 4.4 MB a day compressed, 65 MB for 14 days.
A day as busy throughout as those hours still fits; a busier one drops the oldest day first.

## One line per outcome

Every area logs an operation the same way, so `--area` and `outcome=` mean the same everywhere:

```
<time> <level> <area> <op> outcome=<outcome> reason=<slug> durationMs=<n> <ids> correlationId=<id> <counts>
```

- `area` is the scope, for example `settings-sync` or `quiet-sessions`. Use one area per thing a person would ask
  about.
- `op` is a short verb phrase that's the same every time: `publish inventory`, `push`, `keep threads`.
- `outcome` is `ok`, `skipped`, `pending`, `held`, `refused`, `stalled` or `failed`. `failed` is written as a warning.
  `stalled` is a body that stopped arriving, and `unreachable` a cloud call that got no answer (`cloud request`).
- `reason` is a slug that's the same every time, such as `signed-out`, `no-changes` or `power`. It is never text a
  person or an agent wrote.
- ids go by kind: `thread`, `conversation`, `session`, `device`, `project`, `move`, `apex`, `fin`. These are what a
  trace finds.
- counts and flags are fine. Values that could be secret, setting values, message text and request bodies are not. A
  field named `token`, `secret`, `password`, `apiKey`, `cookie`, `credential(s)` or `privateKey` is written as `…`
  whatever it holds.

```ts
import { logOutcome, traceOp } from "../base/host-log.js"

// An operation timed from start to end; the first ending wins, so a finally can't double it.
const op = traceOp("quiet-sessions", "publish inventory", { device })
try {
  const receipt = await publish(rows)
  op.ok({ rows: rows.length, held: receipt.held.length, missing: missing.size })
} catch (error) {
  op.failed({ error }) // reason defaults to the error's code; its message is scrubbed
}

// An outcome known at once.
logOutcome({ area: "cold-storage", op: "keep thread", outcome: "skipped", reason: "open-in-a-window", ids: { thread } })
```

`correlationId` comes from the call the code runs in by itself. Pass one only for work that belongs to another request.

## Sync status

`mako:sync-areas` (and Settings › Diagnostics › Sync) says, for each sync area of this device, where it stands
(`ok`, `pending`, `held`, `failing`, `idle`), when it last did its work, how many things wait, and since when it fails
and why. An area reports through the registry, which writes its outcome line in the same call. The log and the
Settings line can't disagree:

```ts
import { syncArea } from "../base/sync-areas.js"

const area = syncArea("settings-sync", "Settings")

area.outcome({ op: "push", outcome: "ok", pending: 0, fields: { keys: 4 } })    // one line, and where it stands
const pass = area.op("pull", { device })                                        // timed
pass.end({ outcome: "failed", reason: "signed-out", failure: { error } })
area.stands({ op: "send", outcome: "pending", pending: queue.length })          // a followed status: a line per change
area.heard({ seq })                                                             // a stream's frame: recorded, no line
```

An outcome can carry `said`: where the area stands in its own words, which Diagnostics shows in place of "up to date"
or "working". It never goes in the log line.

A success clears the failure. A `skipped` doesn't, because a pass with nothing to do doesn't mean the last fault went
away. The areas wired so far:

| Area | Label | Reports |
| --- | --- | --- |
| `session-uploads` | Sessions sent to the account | Each change of the sending status: held (signed out, no cloud, power), pending with what waits, ok, failed with the first failure's kind or `account-unreachable`. Facts count the Sessions held back for having no owner here (`unowned`, `fin`); each is a `hold session` line once. |
| `journal-backups` | Conversation journals backed up to the account | Each pass: ok, pending with the journals behind or never backed up, held when nothing may go (`not-enrolled`, signed out), failed while a journal fails. Each restore and each failing journal is its own line with its `conversation`. |
| `cold-records` | Quiet Sessions' records moved to the account | The check while a round runs (pending, a line when it starts or rests), each round's end with the Sessions kept counted by reason, and held while the account can't take records. Each kept Session whose reason changed, and each Thread whose records went, is a line with its `thread`. |
| `thread-list` | The account's list of Threads | Each event heard (no line); each gap in the stream, which reads the list whole again; each whole read, failing with its kind (`unreachable`, `busy`, `failed`, `refused`, `unreadable`), its words, and the reads that failed in a row. A line only when it starts failing, changes kind or is read whole again; a read that fails the same way again moves only the count. "Last done" is the last read or event that kept the list whole, never a frame heard while it fails. With no sign left to read it again it offers Read the list again, but not for a refusal, which the cloud would refuse again; a busy cloud's own Retry-After of up to ten minutes reads it then, said without a time that would go stale and with nothing to press, and a longer one is taken as none; an unreadable answer offers an update only where one can be had; signed out, it waits on a sign-in (`base/thread-list-area.ts`). |
| `history-inventory` | Older Threads listed in the account | Each publication of this device's history inventory: rows, sent, withdrawn, held, missing (each missing row waits for its reading copy), revision. A refusal fails with its error; a gateway without the route holds. |
| `thread-index` | This Mac's Threads in the account | Each batch sent to the account's Thread index: sent, refused, withdrawn, held, threads. Its line in Diagnostics reads "In the account: X of Y Threads, Z waiting" (`said`). Held while signed out or before the account's service has the index. |
| `rules-sync` | Your rules and lessons | Each look: why it ran, what it sent, took and adopted, the folders that stay here, edits pending; held while signed out. |
| `skills-sync` | Your skills | Each look: why it ran, and the skills it uploaded, wrote, removed and kept here. |
| `mcp-sync` | Your MCP servers | Each look of Mako's list: what changed here and in the account, or the reason it stopped. The older list's retirement writes its own line. |
| `worktree-retirement` | Quiet worktrees saved and removed | After each hourly pass: live, retired, restorable, retired now, blocked, deferred and bytes reclaimed, with the commonest blocker's slug as the reason. Each retirement and each restore is its own `traceOp` line (`retire worktree`, `restore worktree`) with the Thread, checkpoint bytes, bytes freed and what was left out. |

An area added by its own work registers here the same way and adds a row to this table.

## Worker failures

Match a native report's process ID, timestamp and thread number to the `worker` lines in the host log.
`startedAt` is the host's time origin in epoch milliseconds, so a reused process ID can be separated from its
previous run. `worker` is Node's number within that process. `limitMiB` is the initial V8 heap limit observed
during startup, which can differ from the configured old generation and the limit in a fatal report.

The native question reader and usage scanner remember the last join, UTF-8 decode or parse of a split JSONL
line at least 1 MiB long. `inputMiBAtLeast` rounds the input bytes down to a power of two in MiB. It measures
the line, not the allocation. Small lines leave the previous observation intact. Journal collection and the
Windows storage walk record their operation only, since they inspect metadata. Other workers retain the existing
aggregate census. Startup before registration, module loading, reply serialization and other allocations can
have no phase or a stale one. A phase alone cannot establish the cause of a crash.

Each covered reader shares two 32-bit words with its parent. The parent logs startup when the heap probe
answers, at most one large input sample during an existing memory census, and the final snapshot on worker exit.
The worker sends no log per record. There is no file name, request correlation or input text in these lines.
An abrupt worker exit leaves the words readable by the parent. If the whole process dies, only lines already
written may survive. A failure before the first write may leave no mapping.

## Tests

`scripts/test-log-retention.ts` covers rotation under load (20,000 lines, none lost or doubled), days, the cap, legacy
backups and refused renames: on Windows, a file another program holds open without sharing delete. It runs in the
merge gate; run it on a Windows PC by hand after changing `process-log.ts` (`npx tsx scripts/test-log-retention.ts`,
after `npx tsgo -b packages/sessions`). `scripts/test-tracing.ts`
covers the convention, the budget, reads, the trace across paired devices and the sync areas.
