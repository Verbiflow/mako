# Secrets

This page holds the sealed secret store and its keys. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## Secrets

Every secret the host keeps (harness sign-ins, saved API keys, Mako's own sign-in) is one record in
`<userRoot>/secrets` (`base/secrets.ts`), sealed with AES-256-GCM under one 256-bit data key. The data key's file
(`base/data-key.ts`, format 2) wraps it with AES-256-GCM once for each binary that opens the store, under that
binary's own 256-bit wrapping key, 32 random bytes in a keychain item it made itself (`<app> Wrapping Key`, account a
hash of its path: `base/wrapping-keys.ts`). macOS reads an item without asking only for the binary that made it, so
Mako, Mako Helper, and Electron and Node in development each read their own and never prompt for another's, unless
they have never held the key any other way; the first time one does, it wraps the key for itself. The desktop opens
the key and hands it to its host (`/secret-key`), and the host, handed it, wraps it for itself behind the answer, so
on its own later it reads its own item. Each item is read once per process; a refusal holds for the process. Making a
binary's key takes a lock in the home (`~/.mako/locks`), since the keychain can't add an item only if it is absent and
a second writer would replace the first's key; every change to the data key's file is made under its own lock from
what it holds then, so racing hosts keep each other's wraps. A file holds 16 wraps at most; removing a wrap at the cap
leaves its keychain item orphaned (cleanup is a follow-up).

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

## Mako API keys

A key for Mako's public API (`mk_live_…`) is the account's, not the host's: the person makes, lists and revokes keys in
Settings › Integrations › API keys, on the desk and the web, through `/v1/keys` (`@mako/protocol/public-api`). The
host keeps no key. The account keeps only a fingerprint and the first characters it lists, so a key's secret and its
webhook secret cross IPC once, in the answer to `mako:api-key-make`, as a device pairing code does. The page holds them
in memory until the person presses Done (`src/state/api-keys.ts`, `madeKey`), and nothing can show them again. Make is
never replayed (`host-call-policy.ts`), so a retry can't make a second key the person never saw. MCP clients sign in
with OAuth and need no key.
