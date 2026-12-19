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

## What is kept

`@mako/sessions/process-log` writes the host's log and the sync reader's. A log rotates at 4 MB into
`<name>.<UTC stamp>`, for example `host.log.20261218T181624116Z`. The rotation is then compressed to `.gz` off the
writer's path, which takes about a tenth of the space. Rotations older than 14 days go, and the oldest go first while
all of them pass 96 MB (`LOG_KEEP_DAYS`, `LOG_KEEP_BYTES`). Before this a log kept one 4 MB backup: six hours on a busy
Mac and three on a Windows PC, so yesterday couldn't be read. An older build's `.1` is compressed at the next start. A
rotation an exit left plain is compressed then too. A rename that Windows refuses because another program holds the
file loses no line: lines keep going to the current file, which rotates at the next write that can.

## How much is written

A logger is a scope and a message. Each logger writes its first 6 info lines in a 5-minute window whole; the rest are
counted and written as one summary line when the window ends (`LogBudget`, `base/log-budget.ts`):

```
… info  peer-reading Viewer page summarized=212 written=6 windowMs=300000 maxMs=1840 op=host.live-read outcome=saved
```

Warnings, errors and any line whose `outcome` is `failed`, `refused`, `error`, `timeout`, `lost` or `gave-up` are
never summarized. One correlation id in 16 is kept whole past every budget. The choice is the id's hash alone, so this
Mac, a PC and the gateway keep the same requests' lines without telling each other. Every line, written or summarized,
stays in the host's memory for the last 5,000 lines, and a trace on this device reads those too. `MAKO_LOG_ALL=1` turns
the budget off for a debugging session.

Calls that only read leave no "a call changed something" line. Mark a new one as a read in `host-call-policy.ts`, which
also makes a dropped connection replay it. Usage readings, account rooms, the folder's app, harness tuning and avatars
were read every minute by each window and logged as changes; they are reads now.

`npx tsx scripts/measure-log-volume.ts <logs…>` replays a real log through both. On 2026-12-18, a Mac's 6.5 hours
(38,498 lines) went from 7.62 MB to 3.42 MB, 55% less, and 0.53 MB once compressed: about 2 MB a day, so 14 days fit
well inside the cap. A Windows PC's 2.3 hours went from 4.00 MB to 1.01 MB, 75% less.

## One line per outcome

Every area logs an operation the same way, so `--area` and `outcome=` mean the same everywhere:

```
<time> <level> <area> <op> outcome=<outcome> reason=<slug> durationMs=<n> <ids> correlationId=<id> <counts>
```

- `area` is the scope, for example `settings-sync` or `quiet-sessions`. Use one area per thing a person would ask
  about.
- `op` is a short verb phrase that's the same every time: `publish inventory`, `push`, `keep threads`.
- `outcome` is `ok`, `skipped`, `pending`, `held`, `refused` or `failed`. `failed` is written as a warning.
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

A success clears the failure. A `skipped` doesn't, because a pass with nothing to do doesn't mean the last fault went
away. The areas wired so far:

| Area | Label | Reports |
| --- | --- | --- |
| `session-uploads` | Sessions sent to the account | Each change of the sending status: held (signed out, no cloud, power), pending with what waits, ok, failed with the first failure's kind or `account-unreachable`. |
| `thread-list` | The account's list of Threads | Each event heard (no line); each gap in the stream, which reads the list whole again. |

An area added by its own work registers here the same way and adds a row to this table.

## Tests

`scripts/test-log-retention.ts` covers rotation under load (20,000 lines, none lost or doubled), days, the cap, legacy
backups and refused renames. It runs on macOS, Linux and Windows (`host-windows.yml`). `scripts/test-tracing.ts`
covers the convention, the budget, reads, the trace across paired devices and the sync areas.
