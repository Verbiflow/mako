import { showDeskSnapshot } from "./desk/desk-snapshot"

// The desk's first script: the last desk's copy is on screen before the desk's own code has loaded
// (`desk/desk-snapshot.ts`). Only in the desktop's window, where the preload has put the bridge in place by now.
// Each step of a start is marked for `npm run bench:desk-start`, which reads them back from the window.
performance.mark("mako:snapshot", { detail: { shown: Boolean(window.mako) && showDeskSnapshot() } })
