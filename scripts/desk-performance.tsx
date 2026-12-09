/**
 * The page `scripts/audit-desk-performance.mjs` loads: the whole desk (`src/main.tsx`) on the mock bridge, built for
 * production. `src/main.tsx` installs the mock only in a development build, so this page installs it first and then
 * starts the desk as the app does; `?mock` in its address keeps the desk from looking for a host.
 *
 * `perf:mock-ready` marks where the mock's own modules have loaded and run, which the app never does: the audit's
 * start numbers count from there as well as from the navigation. `window.__deskPerf()` hands the audit the live store,
 * the batch path, the stage and the code highlighter, read through the desk's own modules (a dynamic import shares their instances).
 */
async function start() {
  // A development build's main.tsx installs the mock itself.
  if (!import.meta.env.DEV) {
    const { installMockBridge } = await import("../src/dev/mock-bridge.ts")
    installMockBridge()
    const { installMockThreadApp } = await import("../src/dev/mock-thread-app.ts")
    installMockThreadApp()
  }
  performance.mark("perf:mock-ready")
  Reflect.set(window, "__deskPerf", async () => {
    const [{ acpStore }, { applyLiveBatch }, { stage }, { codeHighlights }, { prefsStore }] = await Promise.all([
      import("../src/state/acp-state.ts"),
      import("../src/state/live-recovery.ts"),
      import("../src/state/stage.ts"),
      import("../src/lib/highlight-client.ts"),
      import("../src/state/prefs.ts"),
    ])
    return { acpStore, applyLiveBatch, stage, codeHighlights, prefsStore }
  })
  await import("../src/main.tsx")
}

void start()
