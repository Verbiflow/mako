# @mako/sessions

Pure native-session storage, translation, and settings contracts for coding-agent hosts. Electron and React are not dependencies.

## Settings

Import `@mako/sessions/settings` in a renderer, CLI, or host. `SessionSettings` holds a model identity and typed option values. Absence means inherit or unobserved; it never means false, medium reasoning, or the first model in a catalog.

Keep three inputs separate:

- `SessionModel[]` describes supported choices, aliases, variants, and applicable defaults.
- Provider configuration and session observations are `SessionSettings` snapshots.
- `SettingsPreference` records saved or legacy user preferences. Pending edits are a separate snapshot owned by the caller's draft or thread.

`resolveSessionSettings` returns each value with its source, the resolved settings, and applicability issues. Existing sessions use pending edits followed by session observations. New drafts use pending edits, saved preferences, then provider configuration. Catalog defaults apply only to an explicit model selection, where applicable. Options from a different model do not carry across a model change. Unknown values remain unknown.

```ts
const selection = resolveSessionSettings({
  models,
  context: "existing",
  phase: "turn",
  session: observed,
  overrides: pending,
})
```

Use `selection.model` and `selection.options` for presentation. Reject `selection.issues` before dispatch, then pass `selection.settings` through `resolveModelLaunch` to obtain the provider's launch ID. Option aliases and encoded model variants normalize in the shared resolver. An unavailable combination throws instead of choosing a different variant.

`@mako/sessions/model-catalog` supplies pure provider catalog normalizers. Configuration I/O, account selection, live protocol controls, and provider wire serialization remain host responsibilities. Hosts should refresh catalogs per workspace/account and merge reported live capabilities before calling the resolver.

Store the resolved settings on each queued request. A later composer edit must not alter a previously accepted request. Reconcile acknowledgements only when they match pending edits; a response to an older request must not erase a newer selection.

Native `ThreadRef.settings` holds the latest bounded observation. An empty snapshot explicitly means the native store did not establish current settings, even when historical `model` metadata exists.

## Retiring local records

The host selects eligible sessions and supplies `beforeMs`, the installed runtime reading and the current sync inventory. Its `enrollment` identifies one account and device enrollment across credential renewals. The inventory must keep the exact native identity and both destinations while the session is cold. A preview uses local information only. Retirement checks every original version and chunk against the account and reads the current reading copy before releasing local records.

Retirement defers if a single unit exceeds 4,096 versions or 2,048 chunk references, or if the session has more than 128 path and child bindings combined. The store atomically replaces the local session with a recovery record and reserves its old number. Routine repacking resumes cleanup in batches and preserves units still shared by other sessions. New private SQLite restores publish only after the staged database closes. Existing and shared databases keep one transaction.

Providers that remove native files implement both `retireCold` and `warmCold`. Verify the native store against an isolated restore and check `proof.current()` under the provider's lock just before writing. Return true for confirmed success, false when nothing changed, and throw if the result is unknown. A pending retirement retains the capture. An unconfirmed provider write is never automatically repeated.

An archived `ThreadRef` with `cold: true` retains its original identity and placement. Keep it discoverable and call `restoreKept` before continuing it, even when a native file remains. Opening history pulls missing records on demand. The catalog restores the path bindings and writer evidence before handing the capture to `warmCold`.

## Verification

Run `npm test --workspace @mako/sessions` from the repository root. Desktop integration regressions run with `npm run test:tuning` and `npm run test:live`.

## Restoring older record bundles

A session can gain files after its first upload. When accepting a bundle, keep existing root placements and database path declarations and add missing ones. Interpret a new root under the sender's home relative to that home, using the sender's path conventions. Return the same layout across the pages of a pull. Preserve all versions and chunks, including content preceding a deletion. No change to the bundle format is required.

Give `RecordStore.restore` the destination home and the provider's `destination` or explicit `roots`. An explicit placement takes precedence. An external harness root needs a named destination. A missing or unrecognized harness placement stops restore before publication. For an isolated host, pass its private `recordsPath`. The catalog supplies these placements for a receive and uses the same ones for the dry run and write.

Older bundles can lack the locations of Mako's files. Launch streams go under `<recordsPath>/streams`. For a carried transcript, the catalog can use an exact context root under the destination home from the session's folder notes. A standard home can also use an unambiguous home-relative `conversations/context` location from the layout. Otherwise read the transcript and its payloads at `<recordsPath>/carried-files/<original root name>/<folder>/`. Each original `mako-carried@…` name keeps its own folder. A hash alone cannot recover the original absolute path, and historical prompts still contain their original text.

After a complete restore with `recordsPath`, use `carriedFolders(recordsPath, harness, nativeId)` to find the private copies. A catalog capture re-exports their original root names and saved bytes. It does not scan those folders for additional files. A partial read, dry run or failed restore never registers the private folders.

Re-saving provider records without the carried folders preserves their units. For a carried file that an earlier capture marked deleted on another host, a restore uses the last saved content without changing the version chain. If only the deletion survives, recovery requires the earlier versions and their chunks. A newer receiver can recover complete older bundles without a fresh upload.
