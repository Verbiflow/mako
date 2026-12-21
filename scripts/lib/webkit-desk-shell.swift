// A WKWebView (Safari's engine, and Tauri's on macOS) that loads one page and says, as one JSON line on stdout, whether
// the desk drew a transcript's turn or its error screen. Args: URL TIMEOUT_SECONDS [PNG]. Used by test-desk-webkit.mjs.
import AppKit
import WebKit

let arguments = CommandLine.arguments
let url = URL(string: arguments[1])!
let timeout = Double(arguments.count > 2 ? arguments[2] : "60")!

// Errors the page throws before React's boundary catches them, or that never reach it.
let collect = """
window.__webkitErrors = [];
addEventListener('error', (event) => window.__webkitErrors.push(String(event.message)));
addEventListener('unhandledrejection', (event) => window.__webkitErrors.push('unhandled: ' + String(event.reason && (event.reason.message || event.reason))));
"""
let probe = """
JSON.stringify({
  turn: !!document.querySelector('[data-exchange]'),
  broke: (document.body && document.body.innerText || '').includes('Something in the interface broke'),
  idleCallback: typeof requestIdleCallback,
  postTask: typeof (globalThis.scheduler && scheduler.postTask),
  errors: window.__webkitErrors || [],
})
"""

final class Shell: NSObject, NSApplicationDelegate {
  var window: NSWindow!
  var view: WKWebView!
  let started = Date()

  func applicationDidFinishLaunching(_ notification: Notification) {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.userContentController.addUserScript(WKUserScript(source: collect, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    // On screen but behind everything and unfocused: a window never shown has its timers and frames held back.
    window = NSWindow(contentRect: NSRect(x: 40, y: 40, width: 1280, height: 800), styleMask: [.titled], backing: .buffered, defer: false)
    view = WKWebView(frame: window.contentView!.bounds, configuration: config)
    view.autoresizingMask = [.width, .height]
    window.contentView!.addSubview(view)
    window.orderBack(nil)
    view.load(URLRequest(url: url))
    poll()
  }

  // With a third argument, a PNG of what the page drew, a second after the answer so the transcript has settled.
  func finish(_ line: String) {
    guard arguments.count > 3 else { print(line); exit(0) }
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
      self.view.takeSnapshot(with: nil) { image, _ in
        if let image, let tiff = image.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) {
          try? png.write(to: URL(fileURLWithPath: arguments[3]))
        }
        print(line)
        exit(0)
      }
    }
  }

  func poll() {
    view.evaluateJavaScript(probe) { result, _ in
      let line = result as? String
      let state = line.flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
      let done = (state?["turn"] as? Bool) == true || (state?["broke"] as? Bool) == true
      if done || Date().timeIntervalSince(self.started) > timeout {
        self.finish(line ?? "{\"turn\":false,\"broke\":false,\"errors\":[\"no answer from the page\"]}")
        return
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { self.poll() }
    }
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let shell = Shell()
app.delegate = shell
app.run()
