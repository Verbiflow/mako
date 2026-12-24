# Secrets

This page holds the sealed secret store and its keys. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## Secrets

Every secret the host keeps (harness sign-ins, saved API keys, Mako's own sign-in) is one record in
`<userRoot>/secrets` (`base/secrets.ts`), sealed with AES-256-GCM under one 256-bit data key. The data key's file
(`base/data-key.ts`, format 2) wraps it with AES-256-GCM once for each binary that opens the store, under that
binary's own 256-bit wrapping key, 32 random bytes in a keychain item it made itself (`<app> Wrapping Key`, account a
hash of its path, see `base/wrapping-keys.ts`). The store's errors and a data key's id are `base/secret-basics.ts`,
all Electron's main process loads before its first window; the data key loads the store itself with import() only to
rotate. A macOS local rebuild can change the desktop's code hash and
prompt for Keychain access again even when its path and signing certificate are unchanged. Mako Helper often
keeps its code hash. When a desktop attaches, the host first tries its own existing wrap of a fully migrated store.
It checks the current key generation before waking readers. If that succeeds, the desktop skips both its Keychain
item and legacy Safe Storage. First use, migration and recovery still use the desktop handover (`/secret-key`).
The host then saves its own wrap for future launches. A locked Keychain or changed Helper can still require
macOS approval. Each item is read once per process. A refusal holds for the process. Making a
binary's key takes a lock in the home (`~/.mako/locks`), since the keychain can't add an item only if it is absent and
a second writer would replace the first's key; every change to the data key's file is made under its own lock from
what it holds then, so racing hosts keep each other's wraps. A file holds 16 wraps at most; removing a wrap at the cap
leaves its keychain item orphaned (cleanup is a follow-up).

An asynchronous operation that can outlive a sign-in passes the version it read
as `ifVersion` to write or delete. The store compares it under the mutation lock.
A mismatch raises `SecretChanged` and leaves the replacement alone. Passing null
to write creates a record only if the name is still free.

Format 1, and each domain's older files, are LEGACY: Electron's `safeStorage` (`v10`, AES-128-CBC under a
PBKDF2-SHA1 key from a keychain password, fixed IV, no MAC), read only to move them (`chromiumSafeStorage`,
`electronSafeStorage`, which seal nothing). The desktop moves a format 1 store on first open and rotates its data
key once, including a format 2 store an earlier version moved without rotating. Under the data-key file lock it
stages every record re-sealed under a fresh 32-byte key with a key-id prefix, publishes that key and the previous
one, each wrapped with AES-256-GCM, puts the records in place by atomic rename, then retires the previous key and
marks rotation complete. A record that can't be opened (sealed under a key the store doesn't have, cut short, not a
record, too large, sealed some other way) moves to `secrets/quarantine/` and is logged by kind and name; the rest
rotate, and the domain finds no record and asks for it again. A move that can't start (no keychain item can be kept,
or a record can't be staged) changes nothing: the desktop hands over the key it opened and moves the store later. A
sweep killed after publishing resumes on the next desktop open; fresh stores start complete. The keychain is never
asked while the lock is held: whatever it gives is fetched first, then the lock is taken briefly to check the file
and apply the change. Writes and deletes check the key file by a stat before and after, and run again under the
lock only if it changed in between (a rotation publishes its keys before it moves a record, so none can cross
them); reads and listings take no lock (a record is replaced by rename and names its key), and listing needs no key.
The key file is re-read only when its stat changes; a read trusts a check from the last half second, and checks
again at once when a record doesn't open. Versions, save times and expiry stay unchanged, so grants and borrowing leases survive. A host detects a
stale handed key by the key file and says so at once: the desktop's waiting `/secret-key?wait=1` is answered, and it
hands the new key over; until it does, operations wait once from the moment the key went stale, not each in turn.
Off macOS a keychain counts as reachable only where one can be: Linux needs a session bus for its Secret Service,
and a read the Secret Service fails ends keychain use for the run. No AES-128 copy of the new key is ever written, and a v10 copy from a
backup opens none of the re-sealed records. A host never moves the store: the desktop's
`safeStorage` reads the old wrap without asking, and a host that moved it would leave the desktop asking for the
host's item. A build older than format 2 finds the moved store locked: it can't open or replace the key, and every
record waits for a newer build. Off macOS a host keeps its key in a file of its own (`secretKeyFile`), and the
desktop's item is the platform's (Credential Manager; the Secret Service on Linux, never the kernel keyring, which a
reboot clears). `test-data-key.ts`, `test-secrets.ts`, `test-keychain-safe-storage.ts` and
`test-secret-key-handover.ts` hold this with stand-in keychains, the last with a real second process rotating under
a handed host, and `test-data-key.ts` with one stuck on a keychain prompt. `test-data-key-rotation.ts` kills real processes
with SIGKILL at each persistence boundary, resumes, races two rotators, quarantines unopenable records, and checks a live host, grants and rollback;
`npm run test:secrets-keychain` uses the real one, in a scratch home's own keychain, with two binaries: it fails on any prompt.

### A Thread's keys under leases

A saved value a Thread's launch takes is lent to that Thread under a lease of the device's grant
(`GrantedSecrets.lend`), and the lease log records it by name and version. A server on Mako's MCP list takes its
values per grant (`McpProxy`); a model connection's key is taken as a session's launch is prepared: execution
admission passes the launching Thread and its checkout to `HarnessAccounts.launch`, and `routeLaunches` lends each key
under a correlation of that launch's own, released with the account hold when the session ends (`AccountLaunch.lent`).
A launch for the host itself (a discovery, a sign-in) has no Thread and reads the key without a lease. The release
runs after the close. `test-model-connections.ts` and `test-mcp-proxy.ts` hold it, through the facade the host hands
its domains (`openedSecrets`).

The saved keys' grants, leases and lease log are kept in a borrowing folder of their own, `secret-borrowing` beside
the host's data (`secretBorrowingFolder`). Until then they shared the device's `borrowing` folder with the worktrees'
carried files, one lease per file per worktree, so a lend stepped and rewrote all of those and waited out their hourly
renewal: a working Mac's shared state was 6.9 MB, 4,408 leases, none of them a saved key's. A lend there took 1.2 ms
alone, 5.3 ms beside 800 other leases and 27 to 29 ms beside 5,000; in its own folder it takes about 1 ms however many
the worktrees hold (`npx tsx scripts/bench-secret-lend.ts`). Its own leases still count, at 3.9 ms with 800 of them:
a saved key's lease is released as its launch or grant closes and leaves the state an hour later, so they are tens. An older build beside this one, or the same Mac rolled back, still lends
saved keys in the shared folder, so a value replaced or deleted here and a grant closed here (`releaseLent`) reach the
leases it holds there too, each written in that folder's log, while it holds any; once it holds none it's read again
only after its state changes (`GrantedSecrets.#former`). Setup's Stop ends a grant in every broker of the device that
holds it. `test-secret-grants.ts` and `test-setup.ts` hold it.

## Mako API keys

A key for Mako's public API (`mk_live_…`) is the account's, not the host's: the person makes, lists and revokes keys in
Settings › Integrations › API keys, on the desk and the web, through `/v1/keys` (`@mako/protocol/public-api`). The
host keeps no key. The account keeps only a fingerprint and the first characters it lists, so a key's secret and its
webhook secret cross IPC once, in the answer to `mako:api-key-make`, as a device pairing code does. The page holds them
in memory until the person presses Done (`src/state/api-keys.ts`, `madeKey`), and nothing can show them again. Make is
never replayed (`host-call-policy.ts`), so a retry can't make a second key the person never saw. MCP clients sign in
with OAuth and need no key.

## Environment values at process launch

A signed-in computer can manage project variables without access to hosted machines.
To receive values it needs explicit permission under Settings › Projects & Git › Environment. Answering a variable
request saves the value at its chosen scope. It leaves device permissions alone, including when a phone
answers a request from another computer.

The card keeps a draft only for its request and the sign-in that opened it. Switching accounts,
devices or browser sessions clears the fields. Each write checks the original sign-in, including
after token renewal. A change while saving stops subsequent fields and withholds approval. A write
already sent may have landed. Check Environment before entering it again.

The host binds listing, reading, writing, deleting and device access changes to the device
enrollment that started them. An explicit 401 permits one retry under that same enrollment.
A replacement device on the same account cannot inherit the request or its reply. In a browser,
a renewal that discovers a different account or device ends the old session, even if another
request triggered the renewal while the card was saving.

Launches for the same account, device, repository and Thread can share a read only if they started
before the account answered. A later launch asks for fresh authorization for the whole set, even while
the first launch is saving redaction prints. An earlier success saves the preliminary listing only.
Concurrent launches on the same account and device share a checkout lookup and a
listing for the same repository while each is in progress. Each Thread takes its own
values and rechecks its checkout. A failed lookup leaves the next launch free to retry.
The host checks the account before and after Git resolves the project and checks the repository again
before using the answer. If access changes or the account cannot answer, a new process starts without
the old values. Existing processes keep their starting environment.
Devices and hosted machines use the same scoped variable grants. A device takes values only
for a project enabled on that computer. If the gateway has no variable endpoint, later
launches on that device and account skip the lookup. Opening Environment checks again.
A network failure leaves the next launch free to retry. A hosted machine receives its authorized variables at
placement. Syncing the project grants neither permission and puts no values in the Git checkpoint.

Environment discards open forms and pending replies when the account or device changes.
The host checks each edit against the account, device and repository that supplied the form.
If the host disconnects before confirming a write, removal or device switch, Mako leaves the
outcome unconfirmed. Reopen Environment to check the current state before making another edit.
A folder without a GitHub origin receives no account variables, including personal ones.
Open its repository to manage them.

A local app can be shared by several Threads, even in a worktree. Whether the person starts it from the
desk or an agent starts it, each approved process takes the device's personal and project values without
naming a Thread. Only an agent's own launch asks for that Thread's values. Recipe and process settings
win on a shared name. The process must run in the approved checkout itself or a folder of that same Git
checkout. A parent project cannot borrow grants from its children, or a child from its sibling.

Changing a project variable or withdrawing access cancels pending app grants for that repository,
even when another checkout spells its GitHub owner or name with different capitalization.
Viewing another project with access turned off leaves those launches alone. A personal variable
change cancels pending grants across projects. Turning access back on requires a fresh grant.

The host checks the actual working directory, origin, recipe approval and account again before launch.
Status, setup, refresh, readiness probes, checks, verification and cleanup get no app grant. The host keeps
redaction prints before spawning. For an app with granted values the detached runner masks them on
stdout and stderr before writing the log, including across writes. The app itself still has access to its
environment. Keep values out of command arguments and any files the app writes.

Settings matches a Thread to the local checkout or its mapped worktree. A matching
folder name on another server is insufficient. Changing access supersedes earlier
listings still on the way. If a later read fails, Settings clears the previous listing.

## Files copied to Mako Cloud

Settings → Projects & Git → In Mako Cloud controls whether a recipe’s copied files leave this computer.
The choice belongs to the signed-in account, repository and physical main checkout. Worktrees and aliases
of that checkout share it. A separate clone or an older choice with no checkout identity needs approval.
Declining the initial offer leaves other devices’ copies alone. Remove all on an approved checkout
removes the project’s cloud copies. A device-to-device move never invokes this transfer.

The host checks the approved recipe, Git’s ignored paths and the files before sending anything. Missing
optional files, linked recipe entries and files over the limits stay here. Files must be regular files
inside the main checkout. Links in copied paths, an incomplete walk, an unreadable recipe or a pending
recipe approval stop the transfer. A cloud move checks before pausing, including before putting a running
Thread on its own branch. If a Fin starts during that check, the parent keeps running in its original checkout.
A new cloud conversation checks again on send. It can use the machine prepared
while the person wrote only if the account, project and file versions still match.

The host records paths, local digests, cloud versions and pending operations in
`cloud/carried-files.json`. Removing a file waits for uploads already sent. An unanswered write stays
uncertain across restarts. Mako checks the listing for a completed removal and never repeats an uncertain
write automatically. A listing alone cannot prove which upload produced a new version. Review the files
in Settings before moving. A confirmed removal of an uncertain upload lets the person copy it again.

When the recipe drops a file, the host only requests deletion if the listed version matches the receipt
from this checkout. The store deletes by path, so it cannot exclude a simultaneous update from a different
device between the listing and deletion.
