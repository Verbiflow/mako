# Several accounts of one harness

Status: design, built on the person's decisions of 2026-12-02. This page says what Mako does when a person has more than one
account of a harness (two Claude logins, a ChatGPT login and a work one, a Google sign-in and a Gemini key), and what
each harness declares about it in the contract. The PRs that build it are listed at the end; each one updates the
"Today" column it changes.

## The person's rules

1. **Account switches require approval.** By default, when an account hits a limit, the composer shows one line, "Continue on
   work · personal is out until 5:00 PM", and the person clicks it. Fins wait until that click. A tree of Fins gets one
   notice in Needs you, with "Switch all" and an action per Fin.
2. **Mako never rotates accounts to spread usage.**
3. **Resuming on the same account when it resets is not a switch.** A held message goes again at the reset without
   asking.
4. **Only unattended Fins can change harnesses automatically**, along an explicitly approved list.
5. **No variable in the environment chooses the account.** A harness runs on the account its row names: the one
   selected, or the default, which is the harness's own sign-in. A key, token or key file that the host's environment
   carries for a harness never reaches its launch. Mako drops each harness's credential variables (`AUTH_ENV` in Claude
   Code's, Codex's, Grok's and Devin's accounts), and Cursor's SDK child drops every key source the SDK reads besides
   the `CURSOR_API_KEY` Mako resolved (`CURSOR_AMBIENT_KEYS`). A key the person wants to run on is an account of its
   own: an API key account, or for Cursor a pasted key. The exceptions are Antigravity, whose default row reads
   `GEMINI_API_KEY` and so names the key it runs on, and Cursor's `CURSOR_API_KEY`, which its default row verifies.
   Since #2077 the login shell gives a launch only its `PATH`.

Settings › Models' "When a model runs out" keeps two choices: **Ask me** (the default) and **Wait for the reset**. When no approved move applies, both
hold the work and show the one-click line. Only Ask me also raises the notice in Needs you. "Continue with the next" is
gone; how that is migrated is under [Migrations](#migrations).

## Grok Build sign-ins

The [terminal CLI](https://docs.grok.com/build/overview) and the
[TypeScript SDK](https://docs.grok.com/build/agents-window/sdk/typescript) keep separate accounts.
The CLI (`grok`) uses its own browser login by default. Each added login gets its own `GROK_AUTH_PATH`.
Billing checks use the same home and credential filtering as turns, including for the default account.
An explicit xAI key account gets its own auth path and supplies `XAI_API_KEY`. All share the CLI's
`GROK_HOME` for session history, configuration and skills.

The SDK (`cursor`) keeps its browser-issued or pasted keys. An added account takes precedence over the
default `CURSOR_API_KEY`. If the selected key expires, sign in again or explicitly choose another account.
A shared browser sign-in page does not make the two harnesses' keys interchangeable.

## Choosing a model in one Thread

Say “change it to Deep Two” in the Thread. Its agent can call `thread({action: "model", model: "Deep Two", clientKey: "switch"})` directly. A named model can come from outside **Your models**, even with **Model routing** off. The agent interprets the request. The host checks for the name in the person's current message, excluding folded notes. The agent should clarify ambiguous names and report an unavailable choice without substituting a different one.

With **Model routing** on, the agent can also choose for the task. Calling `thread({action: "model", clientKey: "list"})` lists the current model, the routing switch, preferred IDs from **Your models** in order and other compatible IDs on the same harness. The agent considers the preferred models first and can use the wider list when none fit. No account switch or change to global preferences comes with either operation. A Fin has the same control over its own conversation. Its parent uses `agents_move` between turns under the existing Fin access and account rules.

A successful selection applies on the **next ordinary message after this turn finishes**. It starts no work. The current response stays on its original model. A manual choice on the next message wins, and Stop cancels a pending selection. The journal retains a selection through restart and recognizes the original call key. Delivery checks the same binding, login, access, options and known plan limits before sending. A failed check holds the message. Uncertain delivery gets no automatic retry.

When you open a Thread from another device, the device running it checks its own model order, catalog and permissions. An ordinary message leaves that choice to the owner, even if the viewer still shows an earlier model. A move to another device invalidates a pending selection. A parent retuning a remote Fin needs confirmation from the Fin’s device. If the reply is lost, use the same key to check the result. An offline or incompatible owner never triggers a local switch.

Self-selection requires a configured subscription account and an exact launchable model. API runs, separate model connections and encoded variants are unsupported. The model can use different amounts of the same plan. The tool does not authorize a new billing route or a change of harness.

## Automatic moves at a plan limit

In desktop Settings › Models, **Account routing** starts on. It offers a choice of login
for the same model and harness. **Model routing** starts off. To approve automatic
moves, choose **Configure**. Both lists start empty. Switching either route off pauses
its approvals and keeps the list. Upgrades keep approved model routes with at least two
entries enabled. Changing one switch leaves the other alone.

A sign-in failure never grants permission to switch. A local Thread with a known model
can offer **Continue on** a verified replacement login. The click rechecks the pause,
login and model before moving. A Stop or an uncertain delivery keeps its own recovery.
For a harness that cannot resume a cut turn on a different login, use its sign-in recovery.
Explicit changes in the model picker remain available independently of these switches.

Only **Approve moves** grants permission. To revoke everything, choose **Clear all** and **Save**.
This device keeps the lists for the signed-in Mako account. They do not sync. The web, agents’ settings tool,
machines and other devices cannot grant permission here. A stale editor must reopen Settings.
Changing Ask me or Wait only changes how the remaining holds are presented. Legacy `continue` grants nothing.

- **Same model, another login** applies to local Threads and their Mako-started Fins. Select two or more verified
  logins per harness. Any one may continue on another in that harness’s Accounts order, on the exact model in use.
- **Another harness for unattended Fins** is a separate, ordered list of harness, login and model choices.
  Include the starting choice. Each harness appears once. Only a Fin currently on an exact entry can go forward
  to a later one, after trying the same-model list. After a same-model switch, that new login must itself appear
  in the ordered list to go further. Person-authored turns in a Fin, external work and remotely placed Fins stay put.
  The receiving harness can see the conversation and use the chosen plan or prepaid credits. Access cannot increase.

A start first tries the requested account. Automatic moves require a single held plan retry for a refused message
or Mako’s continuation of a cut turn, a pinned launch, and a fresh, spent usage window for that model.
A pending reset takes priority. An eligible automatic reset or remaining prepaid room prevents the move.
Short throttles, sign-in errors, ambiguous deliveries, extra usage, API keys, unknown usage, unverified identities
and unsupported models never authorize it. All harnesses use the same checks. A label, local slot or model family
cannot stand in for the login or model. Only a harness offering the required evidence can participate.

The host checks the approval revision, wait, Stop, binding and access again when admitting and committing the
move. A manual choice or a changed queue can cancel it. The normal move claim records visited logins before
the switch so a restart cannot cycle back. If a move cannot be verified, the usual manual controls remain.
The model comes from the held request or the interrupted turn it continues. A canceled queue entry cannot authorize a move.
The binding keeps the approved login identity. Mako checks it again before launch and dispatch, including after restart.
A move changes only this Thread. It stays on the new login until another approved move or an explicit switch.

## Accounts from another device

On an enrolled desktop, turn on **Share agent accounts** under Settings › Devices & sync › Agent sign-ins
to share the accounts you add here, including OAuth sign-ins and saved API keys, with your other devices.
This works without cloud compute. If your account has cloud compute, the same switch also controls sharing
sign-ins with cloud Threads. Each enrollment starts with device sharing off. Existing cloud sharing alone
doesn’t authorize sharing with devices. You can stop cloud sharing without turning device sharing on.

An enrolled device keeps a separate profile for each shared login it receives. The local selection stays as it was,
even when an imported login goes away. A name collision gets a fresh local name. The provider's account and
organization or workspace identify a login across renewals. Codex requires both a user ID and a workspace ID.
Two different saved keys remain distinct, even when they belong to the same email address.

By default the source shares access and keeps its refresh token. It checks expiring access even while Settings is closed.
If the source is offline when access expires, that copy stops working until the source renews and shares access
again. The receiving device reserves the pin after expiry. Only the same identity from the same enrollment
can reclaim it.

A device records which copies it imported and the enrollment they came from. It never publishes those copies back.
When the device receives a withdrawal, it immediately blocks new launches with that login. Active work keeps
its files until it releases them. Mako then removes unchanged copies and leaves any login the person replaced
here alone.

Cursor's saved default key arrives as a named account. A shell variable, the terminal's own login, OpenCode's
observed provider database and Google Cloud Application Default Credentials stay outside this set. Antigravity's
named Google and Gemini Enterprise logins share only access from their own token files. A cloud machine still
requires a Gemini API key for Antigravity.

## Words

- **Account**: one of the person's logins or keys for a harness, named in Settings › Accounts (`personal`,
  `work`, `default` for the CLI's own login).
- **Account's label**: how every surface names an account (Settings, the composer's model chip, limit and switch cards,
  the host's own lines), by the one rule `accountIdentity` in `contracts/accounts.ts`: its email, else the label its
  harness gave it, else words for what it is ("Your terminal's login"). Never the names Mako makes for accounts it adds
  (`account-1a2b3c4d`, `key.<uuid>`). An API key's label is what its provider calls the key and its last four
  characters, "Gemini API key ••••c7ab" (`apiKeyLabel`; the harness's `keyName`), read from the keychain once per saved
  version and kept in memory only.
- **Identity**: who an account is at the provider, by the provider's account or organization id, never the email
  (see [Account identity](#account-identity)).
- **Place**: where a Thread runs: a harness, on an account or through a model connection (`placeKey`).
- **Switch**: a Thread moving to another account of the same harness. **Move**: a Thread going to another harness or
  model. Both go through `continueOn` (`live-transfers.ts`), which hands off a session's visible history when the
  native session can't go on (`live-context.ts`).
- **Cooldown**: what Mako knows about when an account, or one model on it, can run again.
- **Window**: which limit an account hit: "5-hour limit", "weekly limit", or a model's own, "Opus limit". The host names
  it from the account's reading, or from the cooldown's record of the reading at the refusal (`spentWindowName`), and
  carries it in `LimitPlaces.window`, `FinMove.window`, `FinRerouted.window` and a tree notice's gathering. Every
  surface says it with the one function in `contracts/limit-window.ts`: "personal hit its 5-hour limit". Where nothing
  names it, the composer says "personal is out of usage" and a move "personal ran out, until 5:00 PM".

A draft keeps its account until the outbox saves the start. A definite refusal returns the choice with the
original draft even after a reload, unless the person has chosen again or started a newer Thread. An explicit
start outside the composer cannot set a draft choice. While acceptance is uncertain the pin stays
with the original outbox command. A send that races an account change waits for the host to
confirm this Thread's new binding. A refused move leaves the message unsent. A withdrawn draft choice stays
visible as a choice to replace, even with only one login left.

## Account health

Live and headless turns report the login they launched on, even if the default changed since.
Only that login's usage expires. Each login gets an immediate refresh and one trailing refresh for
a burst within 20 seconds. A native store write or an older host without launch evidence still
refreshes the harness. A live reading supersedes an outstanding probe. Withdrawing a login
drops its readings before another import can reuse its name. Cooldowns stop counting at their reset or retry time.

Every account is in exactly one state. Each state names the one action that fixes it, and every surface uses the same
words: the model picker's accounts table, Settings › Accounts, the composer line and the Needs you notice.

| State | Means | The action |
| --- | --- | --- |
| Connected | Signed in. A reading, if there is one, shows room. | none |
| Near its limit | A window is at or past the person's warning level (default 90% used, or their "warn me at N% left"). | "Use work for this Thread" when another account has room |
| Out until *time* | A plan window is spent, or the harness refused a turn on its plan limit. Without a known time: "Out of usage · checking again at *time*". | "Continue on *other*" when another account has room; otherwise "Wait until *time*" with its menu |
| Throttled | A short rate limit, such as tokens per minute. Not a plan limit. | none: Mako retries on its own within a minute or two. It escalates to Out only if the throttle persists past one cooldown step. |
| Login expiring | The access token is near expiry and no program here can refresh it (see [Refresh ownership](#refresh-ownership)). | "Sign in again" |
| Signed out | The login is gone or was refused. | "Sign in again" |
| Turned off | The person turned it off for new work. | "Turn on" |

A sign-in kept in this Mac's keychain that the keychain can't answer for is not one of these states: the account is
as it was, and only its read waits. A message held on it reads "Sends again by itself at …: this Mac's keychain is
locked or showing a dialog" and goes once the keychain reads; one the keychain refused offers Send again, to unlock the
keychain or choose Always Allow when macOS asks (`keychain-locked`, `keychain-denied`, `docs/access-and-steering.md`).
What makes it unreadable, as read on 2026-12-11 on macOS 26.6: the login keychain is `no-timeout` with no lock on
sleep (`security show-keychain-info`), so neither a locked screen, a screen saver, display sleep nor sleep locks it;
locking it by hand or logging out does. That night the Mac never slept (`pmset -g log`): what held the keychain was
another app's keychain dialog left open, which held every read of the login keychain until it was answered. A locked
keychain asks to be unlocked with a dialog of its own, so to Mako both look the same: a read that runs out of time.

`HarnessAccounts.standing` (`FallbackAccount`) already carries `spent`, `unread` and `unusable`. The health state is
derived from those fields plus the cooldown record and the refresh owner's verdict. It becomes one type,
`AccountHealth` in `contracts/accounts.ts`, that the renderer reads. No surface computes the state on its own.

## The harness contract

"Several accounts" is a capability that each harness declares on its definition. It is one entry per question in the
contract's "Accounts and sign-in" area, read by `harnessContract` and printed by `npm run harness:checklist`:

```ts
/** Whether the person can keep several accounts of the harness, and how they're kept apart. */
type MultiAccount =
  | { kind: "supported"; isolation: AccountIsolation; signIn: string }
  | { kind: "unsupported"; reason: string }

type AccountIsolation =
  /** Only the login is per account. Sessions and history are one store (a shadow home or a credentials-only folder). */
  | { kind: "login-only"; via: string; shared: string }
  /** A key per account, passed in the environment. The harness's store is one. */
  | { kind: "key"; via: string; shared: string }
  /** Each account keeps its own session store. */
  | { kind: "separate-stores"; via: string; why: string }

/** How a session goes on under another account (`live.accountContinuation`, replacing `resumes | new-session`). */
type AccountContinuation =
  | { kind: "resumes"; via: string; verified: string; refused: string }
  | { kind: "handoff"; reason: string; verified?: string }
  | { kind: "unsupported"; reason: string }

/** How limits are seen (`accounts.limits`). */
interface LimitDetection {
  /** How a refused turn is recognized, and whether its reset time is read. */
  refusal: string
  /** How each account's windows are read (`accountUsage`), or why they can't be. */
  reading: string
  /** Which limits are per account and which per model. */
  scopes: string
  /** How a short throttle is told apart from a plan limit. */
  throttle: string
}
```

`resumes` must name the evidence (`verified`) and what happens when the provider still refuses the transcript
(`refused`, which is always "hands off with history", per the switch rule). `handoff` is the honest declaration for a
harness whose session store is per account or whose provider is known to refuse another account's transcript.
`unsupported` keeps the harness's accounts out of every switch offer, and the person can still move it to another
harness with a click.

`fallbackOrder` reads `MultiAccount` and `AccountContinuation`. It offers every other account of a `supported` harness,
at start and mid-run, whether the switch `resumes` or does a `handoff`. Today it skips them mid-run unless `resumes`
(`contracts/fin-fallback.ts:105`), so a second Codex account is never offered. It never offers an `unsupported` one.

## The switch rule

When the person clicks "Continue on work", `continueOn` runs a `move` to the same harness with `account: "work"`:

1. **Same files, harness accepts: resume natively.** This applies when the harness declares `resumes` and the binding's
   native record is reachable under `work`'s environment. `resumeVerdict` checks this, for example by resolving
   Claude's `projects` link to the same real path. The native session opens with `work`'s credentials and the
   queued message goes as its next turn.
2. **Otherwise: a new session carrying the visible history.** The transfer starts a new native session on `work`,
   seeded with `prepareLiveContext`'s bundle, as a harness switch does today.
3. **Native resume refused: hand off once, automatically.** If the provider refuses the resumed transcript under the
   new account (`transcript-rejected`, for example a thinking signature or encrypted reasoning another organization
   issued), the same transfer retries once as a hand-off with history. The Thread then shows one line: "Started a new
   session on work with this conversation: personal's history couldn't continue there". This is not a new switch. The
   person already chose `work`. It replaces the dead end "Start a new Claude thread" (`provider-failure.ts:264`) for
   that case. Any other `transcript-rejected` failure also offers "Continue with history" (the same hand-off) as its
   action instead of a bare restart, and a session its harness says it no longer has (`session-lost`) goes on so once
   by itself.
4. **Never a dead end.** Any account switch that can't go on natively does a hand-off. A harness that declares
   `unsupported` is never offered.

For a running turn, the click takes effect at the turn's boundary. A Thread that is being cut by its limit has
nothing running, so the click acts at once. Codex runs one app-server per conversation (`codex-app.ts:214`) and today
closes it by killing it, without `thread/unsubscribe`. Before a switch resumes the thread in the new account's
process, Mako unsubscribes the thread in the old one and waits for `thread/closed` or that process's exit. The new
process then doesn't find the thread "open in another Codex client".

## Stay put

- **A Thread is pinned to the account it starts on.** A new Thread's first binding records `account` (`launchAccount`).
  Settings' selected account is the default for new Threads, not a live switch for running ones. Threads started
  before this change have no pin and keep following the selection as they do now, until their next switch pins them.
- **A switched Thread stays switched.** When personal recovers, Mako doesn't pull the Thread back. Between turns it
  offers "Back to personal" (`useLimitBack`) once personal has room. When clicked, the Thread shows "Back on personal".
  The automatic way back (`goBack` under continue) is removed.
- **What moves a Thread:** the person's click on a limit, on a login failure ("Continue on work · personal is signed
  out"), on the model picker, or a previously approved move at a plan limit.
- **Only a sign-in change restarts a session's account.** Each prompt and steer checks that the launch's sign-in is
  still the one it started on (`assertLaunch`, compared by `credentialRevision`). A harness's revision covers who is
  signed in and what can choose the sign-in or backend, not the preferences the harness writes itself: Claude Code's
  leaves out of `settings.json` only the preferences its own commands write (`CLAUDE_PREFERENCES`: theme, model,
  output style, permissions and the like) and counts everything else, `env` whole. A theme written by a CLI run by
  hand once refused every live Claude session's next prompt as another account.

## The one-click flows

### A Thread

1. The harness refuses a turn on personal's plan limit. The message is held (`RequestRetry`, cause `rate-limited`)
   with the cooldown's time. The Thread's transcript shows nothing new yet.
2. Above the composer, one line replaces today's two (the account-limit offer, which used to be hidden while a wait
   showed, and the wait line):
   **personal is out until 5:00 PM** · [Continue on work] · [Wait ▾] · [⋯]
   - *Continue on work*: the account with the most room in its binding window, by the person's account order on ties.
     It is absent when no account has room.
   - *Wait ▾*: until the reset (already happening; it is the checked item), in 1 hour, tomorrow morning (9:00 AM local),
     or a custom time. Choosing one moves the held message's `retry.at` and never shortens a cooldown below a known
     reset.
   - *⋯*: Try now (one attempt, which doesn't advance the cooldown step), Switch model, and Use *other harness*.
3. The click: the transcript shows "Switched to work · personal hit its 5-hour limit", and the message goes.
4. Later, when personal has room and the Thread is between turns: "personal has room again" · [Back to personal].

### Before sending

When a new Thread or an idle one is about to send on an account that is Out, the composer shows the line first:
"personal is out until 5:00 PM · Start on work". Clicking pins this Thread to `work` before its first launch. Sending
anyway holds the message for the reset, as today, and the line stays.

### Claude's extra usage

When the stream says Claude is using extra usage (`isUsingOverage`, `claude/sdk-notices.ts:144`) and another Claude
account has room, the composer shows: "personal is on extra usage · Continue on work". It is the same click and the
same switch. With no other account, the existing notice stands.

### A tree of Fins

Fins without an approved move hold (`holdLimit`) until the reset or the person acts. Needs you shows one notice per tree
and episode (`limitNoticeId`): "personal is out until 5:00 PM PST · it hit its 5-hour limit · 3 Fins wait", the host's
line (`limitNoticeWords`) in the row's own words, its count from the list the row draws (`noticeWaits`), as the
Apex's digest, Needs you, the phone and the Inbox read it. Today that notice is a row in the Shiver card
(`LimitNoticeRow`) with a single "Continue on X" button that moves every listed wait, plus an Inbox row that only says
"Open the Thread". Both become the same notice with these actions:

- **Switch all to work**: every waiting Fin in the tree on that account, each through its own `moveOn` with
  `chosen`;
- **per Fin**: "Continue on work" and "Wait", in the notice's rows;
- **Wait for the reset** dismisses the notice; the Fins resume at the reset.

If the login that ran out has been removed, the currently selected login can still appear
as a destination. The waiting Fins keep their pins until someone chooses where to continue.

The Apex's transcript shows one line per Fin: "*name* switched to work · personal hit its 5-hour limit".

### A cloud Thread

A Thread on a cloud machine runs on the account it is pinned to. The Mac exports that account's sign-in by name and
identity, not only the selected one (`cloud-sign-ins.ts`, `export-cloud-sign-ins.ts`). When the person clicks
"Continue on work" on any client, the click goes to the machine's host as the same `continueOn`. If the machine
doesn't hold `work`'s sign-in, it asks the Mac for it over the existing sign-in channel. The move proceeds once it is
installed. If the Mac is offline, the line says "work's sign-in is on your Mac, which is offline" and offers "Wait
until the reset" and "Use *other harness*". Refresh tokens follow [Refresh ownership](#refresh-ownership).

**How a machine gets the account.** Mako Cloud keeps one sign-in per harness for an account's machines
(`sign-in:<harness>`, and `cloud-sign-in:<harness>` for the pair it refreshes). A machine runs one Thread and
installs that set into each harness's own store. Before this change, a machine had no account by a Mac's name, so a
binding pinned to `work` launched on an empty account folder and failed signed out. The account goes by name now,
beside the one per harness, so older Macs and machines read what they did:

1. **The machine asks.** A launch pinned to `work` on a machine waits for that account's sign-in. It sends
   `sign-ins-wanted` (`MachineAccounts`, machine protocol 14). The agent then asks Mako Cloud for it by name at every
   read (`GET /v1/machines/:name/sign-ins?accounts=claude:work`).
2. **The Mac sends it.** Mako Cloud keeps what's asked for (`account-sign-in-wanted:`, 15 minutes after the last ask)
   and says so on the account's stream. A Mac that has an account by that name sends that account's own sign-in, as
   access only (`PUT …/sign-ins/:harness/accounts/:account`, kept as `account-sign-in:<harness>:<account>`, sealed
   bound to `<harness>@<account>`). It keeps the sign-in fresh as it does any access-only one, and takes it back once
   no machine asks for it. The one chain the cloud refreshes stays the selected account's.
3. **The machine runs on it.** The answer's `accounts` carries the account's sign-in, which takes the place of the one
   per harness in that harness's store. The launch runs there as `work`, and nothing else is ever used instead. Until
   it arrives, the launch is held as signed out, in words that say where the sign-in is. When the Mac is away it says
   "work's Claude Code sign-in is on your Mac, which isn't reachable now". The held work goes on by itself once the
   sign-in is installed (`signInsRenewed`).

**Only what the Thread is pinned to.** Mako Cloud keeps each cloud Thread's pin per harness from the person's own calls:
a device's start of a conversation on an account (`mako:live-start`'s `account`), a move's start there (a Mac's move
names the account each session is pinned to), and the person's switch (`mako:agents-switch-account`,
`mako:live-transfer`). Nothing the machine says sets it. A machine is given a named account's sign-in only when its
Thread is pinned to exactly that harness and account; any other ask is answered as missing, the same whether the account
exists or not, is never passed on to the devices, and is logged and kept as an `account-refused` event. A Mac sends an
account's sign-in only while a cloud Thread of the person's is pinned to it (the listing's `pinned`), whatever a machine
asks, and takes it back once none is. Each account sign-in saved, deleted, given to a machine (which machine, which
Thread) or refused is an event in the account's sign-in events, never with a value.

The person's click on a cloud Thread is therefore the same `continueOn` as on the Mac. Its launch asks for the
account, and the account arrives within a read of the Mac hearing the ask.

## Cooldowns

One record per account and scope, held by `HarnessAccounts` and persisted under the account root, so every Thread on
the account agrees and a restart keeps it:

- **A known reset wins.** A refusal or reading that names a reset sets `until` to it. A held message goes at
  `until + RESET_MARGIN_MS`, once (`nextRetry`).
- **No reset: step back.** The steps are 1, 5, 15 and 30 minutes, then 1, 2 and 4 hours, and the last step repeats.
  A failure advances the step at most once per window. Several Threads refused in the same minute count as one step.
- **Never shorten a set wait.** A later refusal whose words name an earlier time (for example "try again in 3 hours"
  read again an hour later) doesn't move `until` earlier. Only evidence of room ends a cooldown early: a usage reading
  that shows the window below 100%, or a successful turn on that account.
- **A throttle is not a plan limit.** A 429 from tokens or requests per minute, or a `Retry-After` under five minutes,
  is a throttle. It retries on the delivery steps, doesn't mark the account Out, and offers no switch unless it
  outlives one cooldown step. Codex today maps any 429 to `rate-limited` (`codex/failure.ts:19`). Only
  `usageLimitExceeded` and limit words become plan limits there.
- **Account-scoped and model-scoped limits are separate.** A window with a `scope` (Claude's weekly Opus cap,
  Antigravity's model groups) makes only that model Out on the account. The line then offers "Use Sonnet on
  personal" beside "Continue on work". `spentUntil` reads unscoped windows for the account and scoped windows for
  the model in use.
- **A key has no plan to read.** A key account's usage reads `unavailable` ("billed to your API key"), and
  `fallbackOrder` treats unreadable accounts as possibly spent, so no Antigravity key is ever offered. An account
  whose reading is `unavailable` because it's billed per token counts as having room unless its own cooldown says
  otherwise. An account whose reading failed is still not offered.
- **No give-up.** A plan-limit wait doesn't fail after six hours (`GIVE_UP_MS["rate-limited"]`). It stays held, with the
  line and its actions, until it goes or the person acts. Without a reset, the back-off's last step keeps trying.

## Reset credits

Claude and Codex grant early resets, which empty an account's windows (`contracts/reset-credits.ts`). Each reading
lists them by kind (`ResetCreditOption`). A 5-hour reset (`session`) refills the short window, and a weekly one the
longer ones. A model's reset (`model`, Claude's Fable resets) refills that model's own cap and gives back what it used
of the week. A full reset refills every window. Claude's come from its usage endpoint's `cedar_ember` block, read with
the account's own token, the Mac Keychain included. A claim goes to `reset_rate_limits`, keyed by a request id. Codex's
come from its app-server's `account/rateLimits/read`, and `account/rateLimitResetCredit/consume` spends one.

- **Offered whenever one is held.** The account's row has "Use a reset" at any reading, with a menu when it holds
  several kinds. Every limit card offers it too: the composer's line, the line before sending, a refusal's offer and
  a tree's notice. It leads where no other account has room. A reset the provider takes only at a limit
  (`use_requires_limit`) waits for one, and none goes while the provider cools resets down (`coolingUntil`).
- **Spent at most once.** Each click is one attempt id, kept for "Try again" after a lost answer. Claude's answers
  that can't say whether a reset went through (`unavailable`, `stamp_indeterminate`) throw, so the same id goes again.
  Answers that spent nothing (`busy`: a cooldown or another reset going through; `changed`: a reset no longer next or
  known) say so, and the account is read again.
- **Room back at once.** A reset ends every cooldown of the account (`AccountCooldowns.restored`), and what waits on it
  goes now, not at the limit's own reset.
- **By itself, at a long limit.** When a harness refuses an account on a plan limit, Mako spends a reset by itself
  (`followAutoResets`), but only when the work would otherwise wait at least three hours (`AUTO_RESET_MIN_AHEAD_MS`),
  only a reset that refills every window holding it, cheapest kind first, and only while Settings › Usage's "Use
  resets at a limit" is on (`limits.autoReset`, on by default). A limit that refills sooner keeps its reset for the
  person's click. The attempt is named by the account, the reset and the limit's refill, so a second host or a
  repeated refusal spends at most one. The person hears it once: "Used a weekly reset on personal". This spends the
  account's own reset and switches nothing, so the switch rule stands.

## Prepaid credits

Some balances are paid for already, and the harness spends them by itself once the plan's windows run out: Codex's
credits, and Claude's usage credits while spending them is on (`UsageBalance.prepaid`). An account with any left has
room whatever its windows read (`prepaidRoom`, read by `spentUntil`). Its row says "On prepaid credits", and the model
picker says "on credits". When they run out, the harness refuses. That refusal's cooldown holds the account like any
limit, and the account has room again as soon as a reading shows new credits. Money billed afterwards (Claude's extra
usage, Cursor's on-demand spend) is never room: Mako never starts charges for the person. Credits belong to one
provider's account, so they never carry work across harnesses.

## Resume at the reset

The held message is the durable record: it is part of the conversation's snapshot, so it survives a restart. It goes
again once, keyed on Thread, request and reset (`namedUuid("resume:<thread>:<request>:<reset minute>")`). A second
host or a repeated timer finds the key already sent and does nothing. Resuming prefers the native session on the same
account, which is not a switch.

**Early reset.** The account usage readings (`AccountUsageReadings` listeners, the `usedElsewhere` poll for Claude
and Codex, and the minute's read while a usage surface is shown) report a reading of an Out account that shows room. Every message held on that account and scope then goes at once,
through the same key. Rate-limit events in a live stream (`rate_limit_event`, `account/rateLimits/updated`) count as
readings.

**No reset time.** A Thread that was switched for a limit without a known reset gets its way back on the first
reading with room, not only `if (until !== undefined)` (`LimitMoves`).

## Refresh ownership

Codex's refresh tokens are single-use: when two programs refresh the same grant, one of them signs the person out. The
same login can be in use on the Mac, on a cloud machine, and in the person's own terminal. The rule:

- **One owner per grant.** The owner is the only program that sends a refresh for it:
  - a login shared with Mako Cloud: Mako Cloud (the `mirror`/`chain` path that exists today);
  - otherwise, a login Mako created (an account under the account root): this Mac's host;
  - the CLI's own login (`default`): the CLI itself. Mako's processes run on that store and take the harness's own
    refresh lock (`CloudSignInMirror.hold`). Mako never refreshes it.
- **Cloud machines never refresh.** They receive an access token with the refresh token withheld, as now, and ask the
  owner for a newer one when theirs nears expiry.
- **Claim before sending.** A native probe takes a per-grant operating system lock shared by profiles.
  It publishes a receipt under `.renewals/<harness>` before dispatch. The lock ends on process exit.
  The receipt survives exit, sleep, clock changes and removing an account. Keep these files with the
  account root when backing it up. They contain no credentials.
- **Never retry an ambiguous refresh.** A lost answer leaves an uncertain receipt. A refusal and an
  observed replacement have separate receipts. All three keep the old grant out of later probes and
  transfers. The next read uses the current native store, so a late replacement with a new grant
  works without clearing the old receipt. A second copy of the old grant stays blocked.
- **Check access as well as the grant.** If a mirror reports a successful refresh with the same
  grant and a later access expiry, the host pulls it and checks local expiry again before writing.
  A setup failure before the native process can renew backs off without asking the person to sign in.
  After access expires, an unresolved local renewal offers **Sign in again** on the affected login.

Google can give Antigravity new access on the same grant. After a successful native usage
response, a different access token and a later, still valid expiry allow that exact version
to renew again. The receipt keeps a digest so an older profile cannot renew after restart.
A changed file with an unconfirmed response stays on hold. Codex keeps its single-use rule.

For a named Codex login, Mako reads ordinary limits and reset credits in a temporary Codex home
with access only. A failed limits read cannot block the next renewal. Within ten minutes of expiry,
Mako starts Codex on the native store, checks the grant and its owner again after initialization,
and records the claim before asking Codex to refresh. A startup failure backs off. A lost answer
leaves that grant on hold across restarts, even if the failure happened on an older build.

Mako reads the native store again after a failed request. If Codex saved fresh access, device
sharing can publish it immediately. If access expired and the local grant is still on hold,
choose **Sign in again** on that login in Usage or Settings. The replacement keeps the same
account name, Thread pins and selection. Other logins keep their own credentials.

What's true now:

- **Claiming is already done by the cloud.** Before it calls the provider, Mako Cloud records the refresh as
  `refreshing` and waits for that write to land. It also runs one refresh at a time per harness and account. The Mac's
  host never sends a refresh itself. The refreshes on the Mac are the harness's own, under the harness's lock where it
  has one (Claude, Grok; the mirror takes it). Codex and OpenCode have no lock. Two Codex processes on one
  `CODEX_HOME` refreshing at once is the harness's own race, and the Codex work answers it.
- **Ambiguous refreshes are no longer resent.** This is enforced in the cloud. Three cases count as ambiguous: an
  answer that timed out, a 200 without the new pair, and a refresh the object found cut off (`refreshing` at start).
  Each holds the sign-in (`retrying`, reason `interrupted`, no retry scheduled). Machines keep the access they have,
  and the old token is never sent again by anyone who asks. A newer pair from the Mac (`share`) or a new sign-in
  brings it back. Settings shows the sign-in as Held, with "Sign in again". Before this change, the same token was
  retried on the back-off steps, and a cut-off refresh was sent again.
- **The cloud already weighs principals.** `share` begins a new history when the account differs. The Mac doesn't
  call `mirror.principal`. Because the slot is one per harness, switching the selected account replaces the sign-in
  of every machine, including machines whose Threads ran on the old account. Accounts sent by name (A cloud Thread, above) end that: a Thread pinned to the old account asks for it by name.
- **The newest sign-in keeps the slot.** A key or a sign-in that doesn't rotate (Cursor, Devin, Antigravity) is sent
  once per change, not once per start. Each device keeps, in `cloud/sign-ins.json` for its enrollment, the
  fingerprint it last sent for each harness and since when it has had the sign-in it has now. At a restart an
  unchanged sign-in isn't sent again. When the slot holds another device's sign-in, saved after this device's
  appeared here, it's the newer one: this device leaves it, and Settings says machines use another device's sign-in.
  This device's goes once its own sign-in changes, or once the slot is empty on a list read after its last send. One
  harness's sign-in work runs one at a time, so two checks never both send it. Before this, every device sent its own
  at every start, so the cloud ran on whichever device had restarted last, and Cursor went up twice. Each send logs
  `shared a sign-in` with why (`first`, `changed`, `newer-here`, `gone`), the fingerprint's first eight characters
  and a `correlationId`; a kept one logs `kept another device's newer sign-in` once.

## Account identity

An account is the provider's account or organization id, not its email:

- Claude: `organizationUuid` and `accountUuid` (`.claude.json` `oauthAccount`);
- Codex: `tokens.account_id` / `chatgpt_account_id`;
- Grok: `user_id` and `team_id`;
- Devin and Cursor: the identity their status call returns;
- a key: the key's own fingerprint.

Two organizations under one email are two accounts, and the email is only a label. `HarnessAccount.identity` holds
the provider's ids. Claude, Codex, Grok and OpenCode list it; Devin and Cursor fall back to the email. A new sign-in is
a duplicate only when `sameLogin` says so: by identity where both accounts name one, and by email only where either
doesn't. Before this, a Team org signed in under the email of a personal one was deleted as a duplicate.

The wrong-account guard (`confirmAccount`) still compares emails. That is all a native process reports about who it
runs as, so the guard catches another person but not another org of the same person. The cooldown key and the
cloud slot use `identity`.

## The picker across a switch and outside sign-ins

Each account's model list is cached under a key that names only that account and its endpoint
(`ProviderProfileLoader.cacheKey`), so switching back to an account answers from its list at once, on any host of the
person. A switch asks the new account for its list and keeps the old account's on show, marked `stale`, until the new
one lands (`providers.refreshAccount`): the picker blanked to "Checking…" for the seconds a discovery takes before. The
old list never answers for the new account: if the new one's first answer fails, the picker shows that failure.

A login or logout made outside Mako, in a terminal or the harness's own app, reaches the picker within about a minute
while a window is open: the host watches each harness's sign-in stores by their metadata and asks a harness that reads
signed out again (`SignInWatch`; `docs/access-and-steering.md` has the stores and timings).

## Migrations

- **`limits.onRunOut` / `fins.moveOnLimit`.** The enum keeps `continue` so that older builds and the web can still
  parse it. New builds read `continue` and unset as `ask` (`runOutOf`), and a host that reads `continue` writes `ask`
  (`retireContinue`). `fins.moveOnLimit` is no longer read or written: earlier builds already wrote it `false` beside
  the choice, which is what a build from before `limits.onRunOut` needs to hold the work, and the schema keeps the
  key so a value an older build writes still parses.
- **`AccountContinuation`.** `new-session` becomes `handoff`. Nothing persisted holds it.
- **Pinning.** A Thread's binding without `account` keeps following the selection. Every switch and every new Thread
  writes the pin.
- **Claude's shared links.** `file-history` joins `SHARED_LINKS`, so a resumed session keeps its file checkpoints
  under the other account. `ensureSharedLinks` creates the target in the real home before it links. Today it skips
  when `~/.claude/projects` doesn't exist yet. An account folder whose own `projects` is a real directory is merged
  once into the shared one (files moved, never overwritten; a name conflict keeps both and logs it), then linked.
  `prepareAccountLogin` links before the login runs.

## The default account's home

The default account is the folder Mako lists and reads for it: the harness's home under Node's `homedir()`, which is
`USERPROFILE` on Windows. Codex is told that folder as `CODEX_HOME` on every launch of the default account (made
first, since Codex refuses one that doesn't exist), and Grok its `GROK_HOME` on every launch. Left to find its own, Codex
takes the system's profile folder on Windows whatever `USERPROFILE` says, so a host whose profile variables point
elsewhere, as a sealed test host's do, ran on the person's own login while listing another; Grok is named its home
too rather than trusted to read `USERPROFILE`. Claude Code, Cursor
and OpenCode find the home through their runtime, which reads `USERPROFILE`; Claude's default launch still leaves
`CLAUDE_CONFIG_DIR` unset, since naming it moves Claude's state file and its Keychain item. Antigravity's default and
Devin's are left as they were: neither has been seen to ignore `USERPROFILE` on Windows, and naming Devin's
`XDG_DATA_HOME` would change where every tool its agent runs keeps data. `scripts/test-codex-default-home.ts` launches
the default Codex account under a temporary profile.

## Concurrent account preparation on Windows

Within one host, launches and sign-in checks that need the same Claude snapshot wait in arrival order.
Codex uses the same queue for its shared store lock and Antigravity for each account's preparation lock.
Only the first caller opens the lock file and waits for other hosts. Each caller takes its own SQLite
transaction and reads current files. The queue and the lock share the original 30-second wait budget.
A failed check releases the next caller. Independent lock paths proceed in parallel. A lock file left
on disk after a host exits is normal. The operating system releases the lock when the holder exits.

## Managed Claude Code accounts on Windows

Windows junctions share directories without elevation. For `settings.json` and `CLAUDE.md`, a named login gets a
private copy on launch. Mako keeps an existing symbolic link to the same source, even if the optional file
is removed and later recreated. A link to another path still blocks launch. Mako never needs permission to make
a file symlink. Even a failed attempt can briefly block another reader. On Windows build 26300 with Node 24.22.3,
concurrent reads of a missing test file returned both `EPERM` and `EBUSY` while file symlink attempts failed.
Without the attempts all 1,000 reads returned `ENOENT`. A file already in the account, or one edited there later,
stays the account's own.

A receipt beside each copy records file identity, size and timestamps. While those still match, Mako follows
changes to the original on the next launch, including replacement by rename and removal. Launches and sign-in
checks take the same per-file lock. A warm sign-in check reads the source for a managed copy so a change to
authentication or routing takes effect before another launch. Mako checks settings before copying them and
checks the account's own settings too. A persistent open denial stops the check. Only a missing file counts as absent.
`scripts/test-windows-claude-settings.ts` exercises these paths with ordinary file symlinks denied.

## Managed Codex accounts on Windows

Codex keeps each login in its own `CODEX_HOME`. Mako connects the sessions, archives, writer locks, MCP OAuth locks
and skills directories to the terminal home with junctions. Ordinary Windows users can create these without Developer
Mode. Existing rollouts join the shared tree without overwriting another file. Mako keeps collisions and displaced
indexes in hidden `.recovered-<account>-*` folders beside the account, outside the folder removed on sign-out.

[Codex 0.177.4](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/rollout/src/session_index.rs)
appends names under a persistent lock. The index and its lock each have a hard link in the managed home, so these
homes must share a volume. A native Windows writer can lock even the first byte of the empty lock file.
Mako checks for contention on that byte if SQLite cannot read its header and waits before preparing the index.
A legacy index contributes newer names once. Deleting a thread in either home can
replace the index and break a hard link. Each managed home records the file identity, length and digest it last
shared with the terminal. While the link holds, Codex only appends, so an unchanged length and identity let
Mako skip reading the index on launch.

On the next launch of that account, Mako reconnects identical files or replaces the unchanged original with
a link to the changed file. It keeps the displaced original for recovery. Other accounts can still see the older
index until they launch again. If both files changed, even an append on the original could have happened before
or after a deletion. Mako leaves both files in place and asks for matching contents before it reconnects them.
This also applies to different files with a shared lock but no recorded baseline.

[Codex resolves its SQLite home](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/config/mod.rs#L4384-L4399)
from its configuration, then `CODEX_SQLITE_HOME`, then `CODEX_HOME`. Mako supplies the terminal home as the Windows
fallback and preserves configured database and log locations. All processes open each database with its own
journal and WAL at the same path. Earlier independent account databases stay in place and are not merged.
Removing a login keeps those databases and their sidecars together in a recovery folder beside the account,
along with any detached index and real session directories. The login files and junctions are removed.
`scripts/test-windows-codex-stores.ts` exercises this with synthetic homes and ordinary symlinks denied.

## Per harness

The "Today" column is from the code and the audit of 2026-12-02. "Target" is what this project delivers, and "Proof" is
what proves it.

| Harness | Several accounts, isolation | Continuation | Limits | Proof |
| --- | --- | --- | --- | --- |
| Claude Code | Today: a config folder per account, with `projects` and 8 other entries linked to `~/.claude`. The link is missing when the target or the account's own entry already exists. Target: login-only (fix the links, or `CLAUDE_SECURESTORAGE_CONFIG_DIR` if a scratch run proves it splits only the credentials). | `resumes`. A refused transcript (another organization's thinking signatures) hands off with history. | Refusal words with the reset; usage endpoint 5-hour, weekly and per-model windows; `rate_limit_event`; extra usage. | Scratch HOME with two account folders and the scripted model: a session started on A resumes on B, and B's request carries A's transcript. A refusal hands off. |
| Codex | Today: `CODEX_HOME` per account, sessions and stores shared as described above; the login runs straight in the account folder with the file store and never writes `~/.codex/auth.json`. Target: login-only; a sign-in runs in a throwaway `CODEX_HOME` with the file store, and its `auth.json` moves into the account on success. | Decided by the stand-in run: `resumes` if B's resumed request carries A's encrypted reasoning and nothing on the client refuses it, with a refusal handing off. Otherwise `handoff` with the true reason. The old process releases the thread first. | `usageLimitExceeded` is a plan limit; a bare 429 is a throttle; `account/rateLimits/read` and its updates. | Scratch HOME, two `CODEX_HOME`s, scripted model. |
| Cursor | One store for all accounts (`~/.mako/cursor-sdk`); an account is `CURSOR_API_KEY`. | Today's reason ("kept by Cursor's service") contradicts the driver, which resumes with `Agent.resume` over the local store. Decided from evidence: the SDK's local blobs and whether a second key reopens an agent. | Map the SDK's `RateLimitError`; dashboard usage per key. | SDK source and a stand-in where possible. Otherwise `handoff` with the reason. |
| Grok | `GROK_AUTH_PATH` per account; sessions, config and skills shared in `~/.grok`. | `handoff` unless a stand-in shows `session/load` under another login sends the history; a refusal of encrypted reasoning hands off. | Billing reading; `rate_limited` events; refusal words. | Scratch HOME with two auth paths and the scripted model. |
| Devin | `XDG_DATA_HOME` per account, all but `credentials.toml` linked, one `sessions.db`. | Its reason is corrected; `resumes` or `handoff` decided by the scripted Windsurf stand-in. | Plan status; `quota_exhausted`. | Scripted Windsurf stand-in. |
| Antigravity | Today: `default` (the terminal's Google sign-in), and kept in Mako saved keys, Google sign-ins, Gemini Enterprise sign-ins and Agent Platform projects (formerly Vertex AI: a Google Cloud project and location, on a service account key or Application Default Credentials); each gets its own `--app-data-dir` (`MAKO_AGY_DATA_DIRECTORY`) holding its sign-in, whose `conversations`, `brain`, `annotations` and `implicit` link the one store in `antigravity-cli` (`ensureAgyAccountDirectory`). A launch while another agy runs in that folder runs in `mako-antigravity-runs/<folder>/<n>` beside it, all but its summaries, state and logs linked to it: agy resumes, as it starts, whatever its folder's summaries say was running, and would take the other's turn (`claimAgyRunDirectory`). Enterprise and Agent Platform sign in through ACP's `authenticate` (`oauth-business`, `agent-platform`) on the `settings.json` agy reads in that folder; an Enterprise sign-in and a Google one under one email are two accounts. A key's and an Agent Platform project's usage read `unavailable`; only keys reach cloud machines. An Agent Platform process is let go between turns from 45 minutes, since agy stops reaching its model an hour into one (`AcpLaunch.lifetime`), and a sign-out found as a session opens offers Sign in (`accountSignIn`). | `resumes` on a shared store, else `handoff`. | `agy usage --json` per model group (model-scoped); refusal quota errors. | agy against the scripted Gemini endpoint in a scratch HOME with two credentials. |
| OpenCode | The terminal uses its providers together. Each saved Zen key and ChatGPT sign-in is selectable in Mako. | A Zen launch uses its own store and refuses a conflicting provider login. | Limits are read for the login of the model's provider only. | `test:accounts`. |

### Antigravity on Windows

A Codex start prepares its MCP server list before starting the app-server. Discovery resolves the account for each
source, including a selected Antigravity key. A failure to prepare that key's folders can therefore stop Codex
before it starts. The account test exercises this path with both executables disabled.

A standard Windows account can share the conversation store without Developer Mode. Directory junctions connect
each account’s conversations, artifacts, annotations and implicit context to the default store. Concurrent launches
and idle model lookups get separate summaries and logs. Their other directories point to the selected account’s
directories. Removing the account leaves the shared store intact.

Files use hard links on the same volume. When agy replaces a file by renaming a new one over it, the two names
can refer to different files. On reuse, Mako checks the original file identity, modification time and size before
accepting a launch’s refresh. A replacement at the account wins, and a deleted sign-in stays deleted. The record
beside a launch folder holds only file names and metadata.

Each quota read uses a temporary home on the account’s volume. Only that account’s sign-in is linked into it.
A refresh goes back to the account if its sign-in is unchanged. The temporary home is removed even on failure.
The Windows host workflow runs `scripts/test-antigravity-run-directories.ts` in a standard account. PowerShell
checks that Windows identifies each shared directory as a junction, even when the runner allows ordinary symlinks.

## Also in scope

- **`account-limits-elsewhere` holds.** The job's Keychain reads (`security find-generic-password -g`) have no timeout,
  so a locked keychain or an unanswered prompt keeps the job open, and every later loop-hold report lists it. Its
  reads get a timeout and a deadline per run, and the revision check reads attributes instead of the secret
  (`credentialRevision` with a `hold`). The 11-minute hold itself had nothing in this path that could block the
  thread, so it reads as a paused process, not this job.
- **Cursor's `RateLimitError`** maps to a plan limit or a throttle by its fields. Today `sdk/errors.ts:74` names it
  and `sdk/client.ts:49` drops it back to text matching.
- **OpenCode's `provider.quota`** is a native limit, like `provider.rate-limit` (`opencode/failure.ts:6`).
- **Warn at N% left**: an optional per-account setting; the default stays at 90% used.
- **The composer meter** shows the account in use and its 5-hour and 7-day windows. The model picker shows
  "label · plan" and opens the accounts table (usage bars, % left, resets, which one is in use).

## Plan

1. This note.
2. The contract: `MultiAccount`, `AccountContinuation` with `handoff`/`unsupported`, `LimitDetection`, declared by
   every harness; `fallbackOrder` offers same-harness accounts mid-run; the checklist regenerated.
3. Ask by default: the `RunOut` migration, no automatic switch or way back, pinning, the one-line limit notice with
   its actions, the before-sending line, extra usage, Fin trees' Switch all.
4. Cooldowns: the record, the throttle/plan split per harness (Codex 429, Cursor `RateLimitError`), model scope, early
   reset, no give-up, the keyed resume, and the `account-limits-elsewhere` timeout.
5. Per-harness continuation, each with its proof: Claude (links, secure-storage split, refused hands off), Codex
   (proof, thread release, throwaway sign-in), Antigravity, Cursor, Grok, Devin.
6. Identity by account id; cloud: the pinned account's sign-in on the machine, refresh ownership, the cloud click.
7. The accounts table, the meter, and the health states, proven on the mock desk.

When a cloud machine receives a replacement set, it invalidates the previous installation
before the harness stores change. A missing named account leaves its slot empty. A launch
checks the pin again after reading credentials, so a replacement during that read cannot
admit a launch under another account. These checks apply only to cloud machines.

A desk’s sign-in report belongs to its current account and device. A switch invalidates
the previous listing and the record of what was already sent. The next report comes
from the new context. A cloud machine discards expired entries before installing a set
and rechecks a named account before a running Session accepts new input.

Two devices can both have a local account called `work`. A valid published
entry stays with the device that supplied it. If the peer's label conflicts
with the local account's email, Settings asks for a distinct account name.
An account name and an optional display label cannot prove that two
principals are the same. A device never changes its selected account to
match a peer. A missing or expired entry can be supplied again while the
Thread is pinned and the machine still asks for it.

Turning sharing off saves the choice and a fingerprint of the enrollment
that owes a withdrawal in `cloud/sign-ins.json`. The next serialized check
reads ownership after any outstanding upload. It withdraws ordinary and
named entries marked as this device's and leaves shared refresh chains
through the device's own membership. Each request and reply must still
belong to that enrollment and sharing choice. A replacement sign-in cannot
retry the old device's request.

When another device still shares the same login, the service keeps renewing it. The departing
device remembers that ownership across restarts so it cannot spend the same refresh token.
A new login with a different token can renew independently.

After a lost reply, the next check reads the list again before removing
anything. A restart or reconnect resumes unfinished work for the same
enrollment once it has permission. Re-enabling sharing cancels the pending
withdrawal. The timer stops once device cleanup finishes.

### Device publications

Sharing added accounts requires enrollment on the same Mako account. It works without a compute plan.
Each computer publishes its own additions as a complete set. A write names the revision it read and
proposes a new one. After a lost reply the next read shows whether that revision landed. A missing
endpoint on an older gateway leaves imports alone. An empty set withdraws the sender’s copies.

### Offline renewal

A source can separately approve offline renewal for an eligible named Claude or Codex login.
The choice applies to the exact login on that enrollment. An imported copy, an existing machine grant,
or merely turning on account sharing cannot authorize it. Cloud Threads still use their own sign-in and pin rules.

The source stages the refresh token in encrypted storage, verifies the staged grant by reading it back,
then replaces its own matching login with access alone under the provider’s locks. Only a second publication
can activate renewal. A device asking for access near or after expiry can now get fresh access while the
source is offline. The source checks both its local credential and the provider identity before applying
renewed access on reconnect. No peer receives a refresh token.

[Settings](offline-renewal.md) shows a pending change until a publication or a subsequent read
confirms it, including after a restart. A staged grant cannot renew. Turning renewal off withdraws
the grant on the next successful publication. This can require a fresh
sign-in because the local store no longer has a refresh token.
Once the native store relinquishes an offline grant, a receipt shared by profiles keeps it out of
local renewal even after withdrawal. Restoring that same grant while its service owner is active
takes the owner's access again. The device keeps up to 128 prior access digests per grant so
a recognized access-only backup can catch up after restart. An unrecognized access-only copy stays untouched
and leaves the existing owner in place. A different login cannot inherit the approval.

A machine grant stays reserved against local renewal throughout a pending withdrawal. If a refresh outcome is uncertain, the
grant stays on hold. Sign in again to replace it. Older gateways continue with access-only sharing.

### Choosing an account for Fins

In Settings › Models, choose an account beside a harness’s Fin model or on a rule’s target.
Changing the model keeps the account. Changing the harness clears the rule’s account.
A start uses the account the person named, then the matching rule’s account, then the
Fin default for that harness. With none it uses the destination’s normal launch selection.
These choices leave existing Threads and the harness’s own default alone.

Use `agents_start` or `agents_move` with the harness and `account` only when the person
chose that login. The CLI takes `--account` on both commands. Use the saved account name,
never its credentials. To change only the account, move to the same harness and omit
the model. A model change alone keeps the current pin. Open a Fin’s Thread to switch it
directly in the composer.

To check a Fin’s account, pass only its `child` and current `harness` to `agents_move`.
The reply distinguishes its pin from the active account and lists destination names.
A missing pin or a wrong name leaves the Fin in place. After the person chooses,
pass the exact name, including `default` for the CLI login if listed. An active
account can have another name. A saved login ID resolves to exactly one local
name and stays bound to that identity at launch. An account-only move keeps the
model. When the harness accepts native IDs, Mako checks the destination catalog
and model options and keeps a listed versioned ID such as `claude-opus-5-6`
even if the usual launch name is `opus`. A different model still blocks the move.
An idle session waits for the next message to reopen. Review a turn with an
unknown sign-in outcome before moving the Fin.

A saved login can still be refused by the provider. For a local Fin whose pinned
login failed a plan, permission or sign-in check, `agents_status` gives the parent
the exact `agents_move` call to list logins. A new `agents_send` still delivers
normally and includes the same guidance in its receipt. Sending does not switch
accounts. The lookup lists available alternatives with the exact call for each.
Ask in the parent Thread so the person can choose from a phone. Use only the
affected child IDs, leave stopped Fins alone and send fresh direction after
the move. For example, if the person chooses the listed `default` login for
the Fin named `build`, use `agents_move {"child":"build","harness":"claude","account":"default"}`.
The harness can request approval for the lookup and the move.

With `all: true`, each Fin’s host checks the requested harness and login independently.
A device can move several Fins even if the device making the request lacks that harness.
The result lists each Fin that stayed behind under `left` and says why.

The host running the Fin checks the login there. An unavailable or spent choice does
not authorize another login. Messages arriving while the host checks an account move
wait for the result. If the move fails, the host refuses those messages too.
A move keeps the Thread and checkout. The harness either
resumes its session or takes the history on its next message. A stopped Fin stays stopped.
If the previous turn failed and its process is still connected, a new message
refused by the old account can reopen the session on the chosen account once.
This requires proof that the provider never accepted that message. The previous
turn stays in the history and is never sent again by this account change.
Account-specific placements use version 2 so earlier hosts refuse them instead of dropping
the choice. Placements without an account still use version 1.

An Apex running in the cloud cannot use `agents_move` to change a Fin on a device or in another cloud Thread,
including an account-only change. The relay supports listing, reading, messaging,
answering and stopping those Fins. Open the Fin’s Thread to change its account there.

Settings saves a digest of the provider’s user and account scope IDs or a random ID assigned to a specific shared sign-in.
Local paths,
cloud projects, workspace-only IDs and email labels cannot authorize saved selections. The destination must find exactly one
matching login, even if its local name differs. A missing or ambiguous identity or
an older name-only preference requires choosing the login again. An explicit account
name on a start or move refers to the destination’s own named login.

#### Which sign-ins can follow a saved choice?

| Harness | A saved choice can identify | Local only or unavailable for saved choices |
| --- | --- | --- |
| Claude Code | Account UUID and organization UUID, or a saved API key | A profile missing either UUID |
| Codex | User and workspace from consistent login claims, or a managed API key | Workspace alone, conflicting claims or an environment key |
| Cursor | A key Mako keeps, including its default key when that key controls the launch | Shell keys, CLI credentials and the SDK’s own login |
| Grok | One login with a user or principal ID and its team where present, or a saved API key | Email alone or multiple logins in one store |
| Antigravity | Managed Google and Gemini Enterprise grants, or a saved Gemini API key | Terminal sign-in, Agent Platform ADC and service account files |
| Devin | A managed sign-in with a supported server | Terminal credentials and custom servers |
| OpenCode | A saved Zen API key | The terminal’s provider set, even with only one provider |

For keys and managed Google grants the source assigns a random ID. A receiving device checks the imported
credential against its last recorded write before using that ID. Two independent saves do not share an ID.
Changing a key or replacing a Google refresh grant requires a new choice. Refreshing access under the same
grant keeps the choice. Without a refresh grant, only the exact access can be recognized.
The login ID grants no permission to share an account, renew it offline or use it on a cloud machine.

The sealed publication keeps the original credential digest in `id` so older receivers can
validate, refresh and withdraw their copies. This digest never names a Fin choice or a catalog row.
For opaque sign-ins, the publication’s account field carries a random UUID and a slot hint.
An older receiver treats it as an unfamiliar name and assigns a local slot on first import.
A newer receiver verifies the entire sign-in before reading the hint. Only a safe slot name can
be reused, and an existing mirror keeps its name. Neither version launches the synthetic name.

An older publication alone cannot establish a saved choice. An upgrade can add the UUID to an
existing mirror when exactly one publication matches its recorded access. A downgrade preserves
the proven choice while the exact credential remains. A stale read, a changed credential or a
withdrawal cannot authorize the saved choice. These IDs never authorize offline renewal.

## Adding ChatGPT to OpenCode

In Settings → Accounts → OpenCode, choose Add provider → ChatGPT. OpenCode runs its browser login
(`auth login openai --standalone --method chatgpt-browser`) with a new data folder and database on
this device. A successful exit must also leave an active OpenAI OAuth login there. Choose the account
to use it for new Threads. Adding it leaves the current choice and the terminal database alone.
Cancellation discards the unpublished folder. Removing a published account keeps its session history.

OpenCode 2.6.7 advertises a device flow for GitHub Copilot. It asks for the GitHub deployment and
shows a pairing code in the terminal. Mako's login card can open a browser page and accept input
from it, but cannot relay a code from the provider process to the person. Copilot still uses OpenCode's
terminal login. Refresh models after finishing there.
