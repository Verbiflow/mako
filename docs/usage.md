# Usage

This page holds context, spend and the usage ledger. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## Usage

Three numbers answer three questions and never stand in for each other
(`packages/host/src/contracts/usage-ledger.ts`): what the window holds now
(`LiveSessionUsage.used` of `size`, the harness's last reading), what each turn
spent (`LiveRequest.spend`, measured by Mako between two readings and kept in
the journal), and the harness's own count for its native session (`native`).
A compaction the harness doesn't measure leaves no fill, only `compactedFrom`,
until the next reply: an old number never passes for the new context. A cost
is the harness's (`cost`) or Mako's estimate (`estimate`, priced once at
settlement from a `PRICE_TABLES` entry it names, shown with "≈"), never a sum
passed off as one, and neither is a bill. Every model call Mako makes itself
(commit drafts, connection checks, Thread titles, next-prompt suggestions) is
a helper run in `usage/helper-runs/`, with what asked for it and where it went
(`<provider>/<model>` for an API key, `<harness>/<model>` for a harness's
one-shot or Codex's own `thread/sample`), and Settings › Usage lists each
purpose as a source. A run through a harness is on the person's subscription,
so its estimate, like a session's, is at API prices and not a bill; a run
whose harness reported no tokens is listed but adds nothing to the totals. `npm run usage -- <conversation>` prints one
conversation's ledger with where each number came from. Every surface says
a token count, a dollar amount, a share and a count through
`@mako/sessions/amounts` (`formatTokens`: compact in three figures, K, M, B,
T in English; `formatUsd`: cents below $10, whole dollars grouped above) and
`amount-shares` (`formatUsdRate`, `formatShare`, `formatPercent`,
`formatCount`, apart so the desk's first paint doesn't load them), each in the
person's locale through `Intl` ("1,24 Mio.", "1 294 $", "124万") while the
words stay English, and a limit's reset time likewise (`resetWords`); nothing
pins `en-US`. The runtime locale's formats are made once at load: a module
holds no cache (`check-host-module-state`). A figure is "at API prices", never "spent":
a subscription is billed by its plan. The usage ledger keeps each event's
reader, so a harness that gains its own history drops what Mako's journals
measured of it; `scripts/test-usage-truth.ts` holds every harness's real
records to totals worked out by hand.

Settings › Usage › Spend reads 24 hours, 7, 30 and 90 days (`USAGE_WINDOWS`;
`heldUsageWindow` falls back for an older host that sends three). The ledger
keeps the longest window's events (`scan.ts` `DAYS`, 90). A ledger that held
fewer days re-reads every file once to recover what it pruned, without a
version bump, because an older build drops a ledger of any other version. The
`kept` row says how many days it holds, and a trigger zeroes it when an older
build cuts a recent event (`UsageLedger.keepDays`). The account's digest says
the last `USAGE_DIGEST_HOURS` by the hour and up to `USAGE_DIGEST_DAYS` (92)
as one row per source per day at its local midnight, in the same `hours`
tuples, so an older viewer reads the rows as hours and nothing changes shape.
Each window says what the cache saved (`cacheSavings`, its reads at the
model's input rate less their own, at list prices, always "≈") and its cost
by type (`typeCost`: each call's list-price parts scaled to the cost it
counts as; a harness's price for a model no list names stays "Not split",
never spread over the rest). Each model row keeps its own `periods`, so the
dialog a Breakdown row opens (`usage-model-dialog.tsx`, loaded on hover or
focus) charts that model alone. The share bars and the chart
(`usage-share-bar.tsx`, `usage-chart.tsx`) size by their container, so a
phone draws them as the desk does. A share bar's parts are the share ramp's
steps in the bar's order (`--share-1`…`--share-4`, the text colour faint to
full, set per theme so each step is about 1.9:1 from the one before), the
unsplit cost dithered after them, and each legend swatch is its segment's
own ink at the bar's 8px height (`test-usage-spend-ui.tsx`, in `test:usage`). A model no list prices can have the
person's own price (`usage.prices`, which follows the account: rates per
million tokens, or a listed model's price, `contracts/own-prices.ts`, apart
from the model picker's `model-prices.ts` so the first paint doesn't load it). It applies
wherever a cost is worked out: the summary and the digest as the worker reads
(`UsageRead.prices`), agents' spend figures (`ConversationsDeps.prices`), and
the composer's popover (`conversationSpend`'s `price`). It is never kept in a
record, so a changed price reprices every call. Its figures are marked "your
price" (`OWN_PRICE_TABLE`, `ownCost`), and a listed model always keeps its
list price.

The model picker says, beside each model, how much of its plan's limit is left
for it and how dear it is, from readings Mako already holds: the active
account's usage windows (the fullest that applies, a scoped one only for the
models it names: "62% left", "out until 3:10 PM") and one price table for the
host's estimates and the window alike (`contracts/model-prices.ts`, which
`usage/pricing.ts` reads), as a tier of four by its blended list rate
(`priceTier`), its rates at API prices in the tip. ←/→ on a model's row steps
that model's reasoning (`stepComposerReasoning`, making it the composer's model
first); with no level that way the key is the menu's, so ArrowLeft still closes
a harness's list. `scripts/test-model-readings.ts` and `test:model-picker-ui`
hold both.

Every plan window is one meter (`UsageMeter`, `components/usage/usage-meter.tsx`,
read from `lib/usage-meter.ts`) wherever it's drawn: Settings › Usage and
› Agents, the identity menu, the composer meter's popover, the model picker and
the phone. It says what's left ("58% left", "out until 3:10 PM"), never what's
used, and its bar is what's left, square and 6px (8px where a window is read on
its own), shrinking as the window is spent. One tone rule holds everywhere: a
tenth left or less, where the near-limit offer stands (`LOW_LEFT`,
`WARN_AT_PERCENT_LEFT`), is `--caution`, and nothing about a plan window is
drawn as a failure. Where an even spend of the window would leave the bar, a
gap is cut through it (`usagePace`, `paceAt`): how much of the window's time
has passed, from its length and its reset, so a fill short of the gap is
running ahead of the window's time. A window more than ten points off that line
says so in words, "ahead of pace" or "behind pace", where its row has room
(Settings and the popover; the menu's rows say it in their tip), and the one
line "Across your account" gives a plan says it of its fullest window
(`accountLimitWords`). A window with no length or reset, past its reset, or
already out has no gap. The reset is said in the grain that matters at its
distance ("in 2h 13m", "Wed 9:12 AM", "Dec 31", `resetWhen`), so a menu's
column holds it whole. What the composer's first paint reads of a meter is
only `lib/meter-left.ts` (what's left and its tone), for the model picker's
words and the near-limit warning. The picker's bar and its reset (`WindowBar`,
`WindowResets`, `meter-bar.tsx`) are code of their own read on idle
(`meterBarCode`), and the reading (`usage-meter.ts`), its words
(`usage-meter-words.ts`) and `UsageMeter` load with the views that draw them.

The desktop account menu reads each login from the host serving that desk.
A missing credential for a usage check asks the person to check the sign-in
on that device. Only a profile marked signed out says so. A failed read
says usage is unavailable, and a reading kept for five minutes or longer
shows its age, including on another login's one-line row. Removing a login,
signing out or changing the principal under a saved name drops its readings
and pending requests before the new list appears. A matching display label
in another device's digest cannot establish that it is the same login.

When a local usage check lacks credentials or fails, the menu and Usage can
show a separate report from another device. The host must verify the exact
login and the desk must find a single match. The report names its source and
age. It never changes the local sign-in message, account choice or pooled
meters. The menu shares the Usage reader and starts no periodic reads of its own.
The mock desk shows this case with `?mock&cloud=signed-in&usage-report`.
While connected to Mako, “Usage across your account” opens the account
section of Settings › Usage without changing the login in use.

Settings › Usage reads each window on its own (`PoolMeter`,
`components/usage/pool-meter.tsx`, from `lib/usage-pool.ts`): what's left as a
figure ("58% left"), then what the next reset gives back and when ("+20% in
2h"), hatched on the bar. A harness with two or more accounts reading the window
pools them: the figure is across them, an even share each (no harness says how
big a plan is beside its others; Claude reads "max" for 5x and 20x alike), and
the bar is a segment per account, each its own meter with its own gap, named,
with what it has left and when it resets. Only the segment whose reset comes
next is hatched. An account whose own unscoped window is out counts as out in
its other windows too, until that window resets (`held`). A segment opens a
card of its account's window on hover or click (`SegmentDetail`): its plan,
what's left, its reset, where an even pace would leave it, what its next reset
gives back, a kept reading's age, and Manage accounts. Nothing in a pool
switches accounts; the one switch is the person's ("Continue on …"). Under the
pool each account keeps its row with what isn't a window: in use, its plan,
balances, reset credits with "Use a reset" (`docs/multiple-accounts.md`, Reset
credits), a reading's age, and an error with its fix. ⌘U opens
Settings › Usage (`view.usage`, on the desk and in a laptop's browser), and the
palette finds Usage by that command, its key beside it.

The phone's and the browser's Settings › Usage (`web-client/usage-settings.tsx`)
read the account digest even when every desktop is asleep. Each place has
its own pool per harness (`PoolMeter form="phone"`). A report names the
place and gives the age of its provider reading. Labels identify neither a
unique login across devices nor a login in the browser’s account picker.
Older computers can supply these unbound reports. New computers send
login readings only for an existing shared sign-in. A browser has no local
import to verify that login. When no recent report can be shown, the page
points to Settings › Usage on a computer using the login. It makes no claim
about the sign-in state. Spend over 24 hours, 7 or 30 days uses the desk's chart of the digests' hours
(`placePeriods`), and a row a place (`placeTotals`). Under a finger it's a
screen of its own (`UsagePage`, `settings/usage`), titled Usage and opened
from Settings' Usage row or a `mako:settings` asking for usage, so it has the
screen to itself and the account's Macs are told only while it's open; a
laptop's browser shows it as Settings' Usage section, and `settings/usage`
opens that section there. A window's account rows on a phone are one grid
(each row a subgrid), so "58% left" and "out" share one right edge: the
names' column as wide as the longest, the figures' as wide as the widest, and
the reset's column what's left, so it gives way before an address does.
`scripts/phone-usage.html` draws it from a fixture (`src/dev/phone-usage-fixture.ts`).
`test-account-limits-ui.tsx` (in `test:accounts`) holds it.

When the sign-in revision is unchanged but a computer has no usage bindings,
it sends `origins=missing` with its ordinary `limits=2` sign-in check. Older
services still use the cached revision. A compatible service can return the
current list with its origins. On later cache hits it acknowledges the list
with empty origins and no peers. Losing that acknowledgement discards the
bindings without clearing local meters. This optional query and reply reuse
the existing wire format and require no new polling or sign-in publication.
If no recent report is available, check Usage on the computer using that
login. Account spending stays visible independently of these reports.

### Keeping local sign-ins current

A device host checks named profiles at startup, on wake and about every 30 seconds, even with no
window open or sharing turned off. It reads the native expiry, including for inactive accounts,
without selecting one. Terminal profiles, imported access, keys, pending logins, removals and
platform credentials have no scheduled exchange. A grant already offered to or held by the cloud
stays with that owner. Reopening a laptop after access expired runs the same check.

| Harness | First check before expiry | How the harness gets a chance to renew |
| --- | --- | --- |
| Claude Code | 5 minutes | A usage control request gives Claude its normal near-expiry check under its OAuth lock. An explicit usage read can also do this after a 401. |
| Codex | 10 minutes | The app-server checks the long-lived ChatGPT login with the same explicit refresh request as a due limits read. |
| Grok | 5 minutes | A billing request starts Grok on its own locked file near the end of the roughly six-hour grant. |
| Antigravity | 1 minute | The short lead limits starts of the large agy binary. Its quota command can replace the Google token in the account's isolated home. |

Only the harness exchanges a grant. No model prompt is sent. These are scheduling windows,
not promises about when a harness will rotate. If the access is unchanged after a successful
start, the host spaces out further checks and checks again at expiry. Background HTTP usage
readings still start no process.

Usage, export and scheduled starts for a grant share a probe. Before dispatch the host records
an uncertain outcome under an opaque fingerprint. A lost answer or crash leaves that grant
on hold, including after a restart. The next check reads the actual store, so a new grant can
be used immediately. A refused grant waits for sign-in again. A known deferral such as a missing
executable backs off from 30 seconds to 15 minutes and respects a later retry time if supplied.
Native control requests don't expose the provider's HTTP retry headers.

A reading is read on demand and kept a minute (`AccountUsageReadings`). A turn
expires the login it ran on, with a trailing refresh for turns within 20 seconds.
A native write without launch evidence still covers its harness. Full reads and
live reports reach all connected windows, including reads made for Fin capacity.
A background check can also report a balance, reset credit or overage change
without a percentage moving. A later turn, live signal or replacement login
retires an older request before it can publish.

Selection, sign-in, removal and peer imports refresh that harness's list. A
named change reads the affected login, leaving unrelated meters alone. On
wake and reconnect a window that already loaded accounts catches up on the
complete list. A refusal or restored room updates the affected cooldowns even
inside the spend throttle. The desk asks again when the window or cooldown
expires. A key can have a cooldown even when it has no quota meter.

Two background checks cover usage outside these events. While a usage surface (Settings › Usage, the
identity menu, the meter's popover) is shown in a window someone can see, the
window says so as it opens and each minute after (`useUsageShown`,
`mako:usage-shown`), and one host job for every window (`watchShown`, keyed by
`UsageViewers`, which lets a window's word lapse after 150 s or with its stream)
reads the accounts in use at once as the first look begins, then each minute,
and tells every window (another look while one holds reads nothing more): through the
harness's cheaper reader where it declares one (`usedElsewhere`), else its own,
no more often than its read's cost allows (`shownReads`: Antigravity's starts
agy, Grok's a Grok agent, so five minutes, and at a look's start only if its
last reading is older than that). And a harness whose plan is spent
where Mako can't see it (`usedElsewhere`: Claude on the web and the phone,
Codex in ChatGPT and its own CLI) has its account in use read every five
minutes while any window listens. What a cheaper read can't say (the plan's
name, Claude's and Codex's reset credits) stands from the last full reading. `test-account-usage.ts`
holds both.

The phone's and the browser's Settings › Usage say the same word to every Mac
of the account that's up, through the gateway (`mako:usage-shown`, allowed in
`gateway-allowed.ts`, `passive` so it wakes none): it counts as a window looking,
on the same minute and 150 s lapse, under the caller's `gateway:` client. While
another device looks (`UsageViewers.remote`), a round of `watchShown` that
read an account anew goes to the account straight after (`onShownRound`,
`UsageDigestUpload.fresh`), and any other change within seconds
(`UsageDigestUpload.soon`: a 3 s settle, at most each half minute) instead of
at a spend's ten minutes (`digestFollowsReadings`). The look's first round is
read at once, so the screen's read of the account 6 s after its word finds the
host's fresh reading; its readings' ages are the host's.
`test-account-usage.ts` (a look read within a second and told straight after)
and `test-account-usage-places.ts` hold it.

### Cache reporting

Each total records how many usage records supplied cache reads and writes.
A reported zero counts. A missing counter, including an ambiguous zero from an
older ledger, stays unknown. Read share divides reads by the total input of the
records reporting reads, including fresh input and both reported cache parts.
Coverage counts records, since some stores only supply a whole turn. A host
without coverage still supplies token counts. Estimated savings at list prices
do not measure a bill or prove any particular prompt was cached.

A corrected record replaces its input split as a unit. The store's modification
time orders revisions where available. For unordered copies Mako keeps the
larger input total, preferring the more detailed cache split on a tie. The
ledger stores revisions and reported zeroes separately so older builds can
still write records. It keeps file cursors and historical events. Records
already merged by an older version cannot always be reconstructed.

### Where a call counts

The host that ran a call counts it. A paired device viewing the Thread uses the
owner’s session. A move can put the same native record in two harness stores.
The usage worker reads the local Thread store’s confirmed handoffs for the
ledger window and matches their Sessions to native bindings and journals
(`moved-sessions.ts`). Session generations order the releases. A call through
the release time belongs to the sender. On a return, the receiving device
keeps its own earlier calls and skips the interval it spent away. A refused
move changes nothing. This is applied when summing, so a late claim corrects
the next summary even if the file has since gone. It needs no history download.

The local Spend view covers this computer’s calls, including work before
sign-in. A device sends the account only calls and plan readings since this
enrollment began. The worker cuts calls before summing hours, so changing
accounts partway through an hour keeps earlier work local. The host pins the
upload to that enrollment through a token renewal. Signing out drops pending
work. A failed upload during a disconnect prompts one fresh summary when the
link returns while the host is running. A clean reconnect reads nothing.
A cloud machine publishes under its own machine identity. Viewing another
device’s Thread adds no spend to the viewer.

The account holds snapshots by place. The desk’s Across your account and
the browser’s Spend read the same rows. Adding a local summary to those rows
would count that device twice. The desk reads account snapshots when Usage
opens, when it returns to view, on reconnect and each minute while visible.
Read usage again refreshes local spend, account snapshots and machine time.
It does not ask other devices to publish. The time beside a device is when
it made its digest. The cloud row shows the latest report across machines.
Across your account keeps each place’s plan reports separate, even when
the labels match. A failed read keeps spend for that enrollment and drops
the reports. Disconnecting, hiding the window or changing the login list also
drops them. Each report lasts at most a minute between account reads and
expires sooner at its validity deadline or when the provider reading reaches
30 minutes. A reset removes that window and ends a verified login report.
Signing out or changing enrollments clears account figures and machine titles.
The browser also refreshes while visible. The account has no individual call IDs, model
breakdown, paths or file changes in these digests. Live context and the
Thread’s own turn totals follow the Session. A plan reading describes the
provider login, including activity outside Mako, and is never added to spend.
Product analytics and diagnostics have separate local consent settings
(`Telemetry`). Neither supplies usage figures. Signing out discards their
unsent events. A batch waiting for a connection checks which events are
still allowed before sending (`scripts/test-telemetry.ts`).

A timestamp absent from a provider record may come from a file clock. Clock
skew near a release or enrollment can misattribute those calls. A manually
copied store, a fork that changes the native ID, or a move without a matching
handoff and binding cannot always be recognized. Existing account snapshots
change when the place next publishes. A digest alone cannot reconstruct an
expired ledger or correct copies on a device that never reports again.
`scripts/test-account-usage-places.ts` checks a device round trip, reopening
after the native file disappears, a same-hour account switch and reconnect.
