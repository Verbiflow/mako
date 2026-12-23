import { StrictMode, startTransition } from "react"
import { createRoot } from "react-dom/client"

import "./index.css"
import { ErrorBoundary } from "./components/shell/error-boundary.tsx"
import { watchForFailures } from "./desk/failures.ts"

async function start() {
  performance.mark("mako:desk-script")
  // `?share-mock`: a shared Thread's page on fixtures (`dev/mock-share.ts`), in place of the desk.
  if (import.meta.env.DEV && new URLSearchParams(location.search).has("share-mock")) {
    const { startMockShare } = await import("./dev/mock-share.ts")
    const root = document.getElementById("root")
    if (root) await startMockShare(root)
    return
  }
  // `?mock` boots the desk against fixtures so the UI can be worked on in a
  // plain browser. Tree-shaken out of production builds.
  if (import.meta.env.DEV && new URLSearchParams(location.search).has("mock")) {
    const { installMockBridge } = await import("./dev/mock-bridge.ts")
    installMockBridge()
    const { installMockThreadApp } = await import("./dev/mock-thread-app.ts")
    installMockThreadApp()
  } else if (!window.mako && /^(https?):$/.test(location.protocol)) {
    const { installWebBridge } = await import("./dev/web-bridge.ts")
    await installWebBridge()
  }

  if (!new URLSearchParams(location.search).has("mock") && window.mako) {
    const { installHostThreadApp } = await import("./state/thread-app-host.ts")
    installHostThreadApp()
  }

  const { default: App } = await import("./App.tsx")
  performance.mark("mako:desk-loaded")
  if (import.meta.env.DEV && new URLSearchParams(location.search).has("mock")) {
    const { mockState } = await import("./dev/mock-state.ts")
    Reflect.set(window, "mockState", mockState)
  }
  watchForFailures()

  // The first render is a transition, so React draws the whole desk in slices and the window stays free between
  // them: rendered at once, it was most of one 107–109 ms task before the first Thread (`npm run audit:desk`, `start`).
  const root = createRoot(document.getElementById("root")!)
  startTransition(() =>
    root.render(
      <StrictMode>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </StrictMode>
    )
  )
}

void start().catch((error) => {
  createRoot(document.getElementById("root")!).render(
    <div className="p-8 text-ui text-foreground">
      <p>{error instanceof Error ? error.message : "Mako could not start"}</p>
      <button
        className="pressable mt-4 bg-fill-hover hover:bg-fill-selected px-3 py-2"
        onClick={() => location.reload()}
      >
        Retry connection
      </button>
    </div>
  )
})
