# Preview a desktop edit on macOS

From a checkout with its normal dependencies installed, pick an unused loopback
port. Inside a Mako Thread use one of its assigned ports, leaving the recipe's
web and gateway ports free. The examples use the Thread's sixth port, or 5173
outside a Thread. Run one build or launcher at a time in this checkout.

## See the Threads already on the Mac

With the installed desk running, start a second Electron window from this checkout.

```sh
PORT=$((${MAKO_THREAD_PORT:-5168} + 5)) node scripts/desk-iterate.mjs --shared
```

The preview asks the running host for its normal boot, Threads and events.
It shows whatever that host permits. **Actions such as sending a prompt or
archiving a Thread affect the real desk.** The window gets a disposable home
and its own preview ID for drafts and layout. Reloading the page keeps those
drafts. Exiting the command removes them.

Save a renderer edit under `src/components/`. Vite applies Fast Refresh where
possible. Use Cmd+R for a full renderer reload. Close the preview window or
press Ctrl+C in the launcher to finish. The installed desk retains its agents,
keys and desktop services. The launcher copies no catalog or credentials and
publishes no web proxy to the shared host.

The launcher checks the runtime protocol, app version and required methods.
A development host also reports a hash of the executable files, which must
match. An installed host reports its version, which cannot prove that its
implementation matches a checkout commit. The preview pins the responding
host instance. If it is missing or incompatible, the command fails. It never
starts a substitute host. An edit to host or Electron code stops this preview.

## Exercise a host change

Use the same command without `--shared` for host, preload or Electron edits.

```sh
PORT=$((${MAKO_THREAD_PORT:-5168} + 5)) node scripts/desk-iterate.mjs
```

This launches a new, empty test host. A host edit closes its window, asks
only that private host to finish through the normal quit lifecycle, runs the
incremental Electron build and reopens the same disposable profile. Renderer
edits still use Vite. A failed build ends the run. Fix the error and rerun
the command. Use the regular installation workflow for packaging, signing,
updates or installed host behavior.

Both commands reuse `npm run build:electron` and `electron/start.mjs --hot`.
The compiler keeps its normal workspace outputs. The launcher checks local
workspace links, missing outputs and changes during compilation. It prints
HEAD, an input digest for the TypeScript projects, build time, Electron PID,
host PID and the host's build hash or version. HEAD alone excludes unsaved
and uncommitted changes. Use the digest and a visible edit when verifying
work in progress.

## Verify the loop

Run `node scripts/test-desk-iterate.mjs` after building and
`npm run test:dev-updates` for the launcher and replacement tests.
For a populated disposable control host, pass its absolute data root after
`--shared`. This selects that exact running host. For a local test only,
`--automation PORT` enables the existing development evaluator on a second
loopback port. It executes renderer JavaScript. Keep it off for real data.

1. Confirm two known Thread titles in the control host and in the preview.
   Inspect the preview ID in the page URL and the corresponding
   `mako.preview.<id>.` draft keys in local storage.
2. Temporarily change the New thread label in
   `src/components/rail/rail-top.tsx`. Time from saving to the changed
   label appearing. Restore it. Check that the host PID and page time origin
   stayed the same. Reload the page and verify both titles and the preview ID.
3. Stop the preview and verify the control host still answers. Start the
   private command. Change the startup log message in
   `packages/host/src/host-main.ts` and check the new private host's log,
   PID and hash. Restore the message. The original hash should return.
