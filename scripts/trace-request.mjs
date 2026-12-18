// Join a request from local files only. Never copy free text from a log to the report.
import { createReadStream } from "node:fs"
import { createInterface } from "node:readline"
import { z } from "zod"

const [id, ...paths] = process.argv.slice(2)
if (!z.uuid().safeParse(id).success || !paths.length) {
  console.error("Usage: node scripts/trace-request.mjs <correlation UUID> <host.log or JSONL> [...]")
  process.exit(2)
}

const codes = new Set(`
  info debug warn error gateway gateway-client cloud-conversations peer-reading peer-workspace
  project-sync worktree-snapshot worktree-copies machine sync mako-desktop mako-gateway mako-web
  host.live-read host.live-start host.live-snapshot host.peer-workspace host.read-live-file
  host.live-prompt host.git-status host.list-files host.live-history host.project-here
  desktop direct relay cloud owner viewer runtime thread client local socket
  start end queued sent dispatched received accepted refused rejected dropped saved deferred skipped
  read snapshot earlier head backfill refresh reply request deliver dispatch route retry completed
  ok success failed unknown unconfirmed superseded expired cancelled aborted timeout lost
  denied busy offline unavailable owner-unavailable not-found forbidden not-applied
  placement sharing withdrawn stale partial complete missing disconnected unsupported
  peer-git peer-files worktree-copy file-open source prepare mapping checkout verification permission
  capture inventory fetch install reuse queue open transcript workspace base stale-placement opt-out
  ineligible-journal unsupported-checkout missing-permission shared-place owner-offline withheld
  incomplete changed unchanged budget disk pinned unverified publication foreground connection
  signer listing directory session-folder worktree-placement worktree-registration registered-root
  repository-boundary selection selected-root target evidence
  stored reused paused account close scope removed suspended revoked aged gap retired refusal older
  order roster invalid write recheck exhausted overtaken capacity pending stamp limit renewed missed
  ordinary none history owner.read owner.delivery owner.access owner.recheck ready returned empty
  access-unavailable unplaced unlisted thread-unpublished session-unpublished journal-unpublished
  archived execution-away native-owner path-target path-mode path-loop path-placement path-identity
  path-generation path-edge grant-changed loaded released idle memory replaced roster-replaced
  resident cold rechecked retained prior-roster native unknown-view wrong-view record native-changed
  roster-only page-limit absent single multipart blocks-after-end blocks-before-covered base-before-start
  base-after-end range detail original part peer project
  provider link wake goal stream wait connected reconnected cached other thread.send host.live-state
  host.live-continue-turn host.live-cancel host.live-cancel-request host.live-close host.live-permission
  host.thread-watched host.move-ready host.move-arrive host.move-depart host.control-remote host.pull-request
  passing activity sessions heartbeat advertisement running deleted ssh live claim create find boot resume
  pause renew status delete bad-request unauthorized conflict fenced unsupported-version restarting internal
  closed quiet stopped duplicate quota transient resume-blocked in-use unset client-left transport
  send receive handle carried device copy fallback sign grant recovery receipt prepare checkpoint
  adopted existing heard kept-here legacy opened recovered reread transferred unsigned unused used waiting
  folder handed-off stopping connect continue follow fork join probe restore save start-ahead stop watch http
  host.live-start-on-device host.live-fork host.live-file host.live-range host.move-stay host.live-fin
`.trim().split(/\s+/))
const labels = ["level", "scope", "service", "op", "route", "stage", "outcome", "reason", "page", "turn", "next",
  "skipped", "mode", "source", "delivery", "target"]
const flags = ["complete", "bounded", "sameHead", "revisionChanged", "reused", "afterFailure"]
const counts = ["attempt", "status", "ms", "elapsedMs", "pages", "entries", "bytes", "suppressed",
  "depth", "items", "goneMs", "count", "repeats", "passive", "admitMs", "sendMs", "runtimeMs", "lastSignalAgeMs", "readers", "lagMs",
  "frames", "queueMs", "previousPages", "heads", "earlier", "missed", "renewed", "headsRead",
  "repositories", "files", "withheld", "blobs", "reused", "ineligible", "duplicates", "overLimit"]
const timestamp = z.union([z.number().int(), z.iso.datetime({ offset: true }).transform(Date.parse)])
const count = z.union([z.number(), z.string().regex(/^\d{1,12}(?:\.\d{1,18})?$/).transform(Number)])
  .pipe(z.number().nonnegative().lt(1e12))

function parse(line) {
  if (line.startsWith("{")) {
    try {
      const row = JSON.parse(line)
      if (row.correlationId === id) return row
    } catch { /* A truncated line cannot establish a match. */ }
    return
  }
  const head = /^(\S+) (info|warn|error) +(\S+) /.exec(line)
  if (!head) return
  // Process logs quote fields containing spaces or equals signs. Skip them as a unit
  // so a quoted error mentioning another operation cannot join that request.
  const fields = Object.create(null)
  for (const token of line.matchAll(/"(?:[^"\\]|\\.)*"|(?:^| )([a-zA-Z]+)=([^ "\r\n]+)/g)) {
    if (token[1]) fields[token[1]] = token[2]
  }
  if (fields.correlationId === id) return { ...fields, at: head[1], level: head[2], scope: head[3] }
}

const events = []
let omitted = 0
for (const [index, path] of paths.entries()) {
  try {
    const input = createInterface({ input: createReadStream(path), crlfDelay: Infinity })
    for await (const line of input) {
      if (!line.includes(id)) continue
      const row = parse(line)
      if (!row) continue
      if (events.length >= 1000) { omitted++; continue }
      const time = timestamp.safeParse(row.at ?? row.timestamp).data ?? NaN
      const at = Number.isFinite(new Date(time).getTime()) ? new Date(time).toISOString() : undefined
      const parts = [at ?? "undated", `input=${index + 1}`]
      for (const key of labels) if (codes.has(row[key])) parts.push(`${key}=${row[key]}`)
      for (const key of flags) {
        if ([true, false, "true", "false"].includes(row[key])) parts.push(`${key}=${row[key]}`)
      }
      for (const key of counts) {
        if (row[key] === undefined) continue
        const value = count.safeParse(row[key])
        if (value.success) parts.push(`${key}=${value.data}`)
      }
      events.push({ time: at ? time : Infinity, line: parts.join(" ") })
    }
  } catch {
    console.error(`Could not read input ${index + 1}. The trace is incomplete.`)
    process.exitCode = 2
  }
}
for (const event of events.sort((a, b) => a.time - b.time)) console.log(event.line)
if (omitted) console.error(`Omitted ${omitted} additional events. Narrow the time range.`)
if (!events.length) {
  console.error("No matching records in these inputs. A missing log line does not establish delivery.")
  process.exitCode ??= 1
}
