import { showDeskSnapshot } from "./desk/desk-snapshot"

// The desk's first script: the last desk's copy is on screen before the desk's own code has loaded
// (`desk/desk-snapshot.ts`). Only in the desktop's window, where the preload has put the bridge in place by now.
if (window.mako) showDeskSnapshot()
