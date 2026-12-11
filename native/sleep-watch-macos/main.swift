// Tells Mako's host when this Mac is about to sleep, and holds the sleep briefly while the host hands running
// agents to the cloud.
//
// macOS sends a process registered for system power notifications `kIOMessageSystemWillSleep` before it sleeps (a
// closed lid, the Apple menu, an idle timer) and waits for `IOAllowPowerChange` before going on, at most 30 seconds.
// Electron reports the sleep only once it's decided, with no way to answer it, so this helper is the one part of Mako
// that can hold it. It speaks lines over its standard streams:
//
//   out  `ready`                      registered
//   out  `will-sleep <id>`            the Mac is about to sleep; it waits for the host's answer
//   in   `allow <id>`                 the host is done: sleep may go on
//   out  `slept <id> <answer|timeout>` how the wait ended (`timeout` after `--hold <seconds>`, 25 by default)
//   out  `can-sleep <id>`             an idle sleep is asked: it's always allowed at once, never held
//   out  `woke`                       the Mac woke
//
// It exits when its standard input closes, so it never outlives the host that started it.
//
// Started with `--keep-awake`, it instead keeps this Mac awake while the host's agents work, with a power assertion
// named for them (what `pmset -g assertions` lists), and says where the Mac's power comes from:
//
//   out  `ready`                      started
//   out  `power ac` | `power battery <percent>`   at start, and each time the power source or charge changes
//   in   `hold idle <name>`           prevent idle sleep (`PreventUserIdleSystemSleep`); a closed lid still sleeps
//   in   `hold lid <name>`            ask for sleep held off with the lid closed too (`PreventSystemSleep`, what `caffeinate -s`
//                                     takes: on power only, and IOKit no longer documents it)
//   out  `holding <idle|lid>`         held, or renamed if it already was
//   in   `release`                    let the Mac sleep again
//   out  `released`
//   out  `failed <code>`              macOS refused the assertion
//
// An assertion lives no longer than the process that made it, so closing standard input releases it too.
//
// Started with `--network`, it says once how this Mac reaches the network, as macOS's own path says it
// (`NWPathMonitor`, which nothing else Mako runs can read), then exits:
//
//   out  `network <up|down> expensive=<0|1> constrained=<0|1>`   expensive: a phone's hotspot, a cellular link;
//                                                                constrained: Low Data Mode
//   out  `network unknown`            macOS said nothing within two seconds
//
// Started with `--covered`, it says when one of the desktop app's windows is wholly covered by other windows. macOS's
// own occlusion state, which Chromium reads, misses the commonest case: a window under another of the same size (two
// maximized windows, an editor over the desk) still reads as visible, so the desk drew its moving marks all day. It
// reads only where windows are and how deep, never what they show, so it needs no permission:
//
//   out  `ready`                      started
//   in   `watch <window>`             look at this window (its window number) once a second
//   in   `unwatch <window>`           stop looking at it
//   out  `covered <window> <0|1>`     at the first look after `watch`, and each time it changes
//
// Covering counts the app windows over it at the ordinary levels (below the Dock's): an overlay, a menu or a
// notification is not a window anyone reads through. What's left uncovered thinner than `coverSlack` points (a
// window's rounded corner, a hairline at its edge) shows nothing of the page.
import CoreGraphics
import Foundation
import Network
import IOKit
import IOKit.ps
import IOKit.pwr_mgt

setvbuf(stdout, nil, _IOLBF, 0)

let arguments = CommandLine.arguments

/** Calls `line` with each line the host writes, on the main run loop, and `closed` once it stops writing. */
func readHost(_ line: @escaping (String) -> Void, closed: @escaping () -> Void) {
  FileHandle.standardInput.readabilityHandler = { handle in
    let data = handle.availableData
    if data.isEmpty {
      handle.readabilityHandler = nil
      DispatchQueue.main.async(execute: closed)
      return
    }
    let lines = String(decoding: data, as: UTF8.self).split(whereSeparator: \.isNewline).map(String.init)
    DispatchQueue.main.async {
      for each in lines { line(each) }
    }
  }
}

/** Where this Mac's power comes from: `power ac`, or `power battery <percent>` (-1 when the charge can't be read). */
func powerLine() -> String {
  guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue() else { return "power ac" }
  let providing = IOPSGetProvidingPowerSourceType(info)?.takeUnretainedValue() as String?
  guard providing == kIOPSBatteryPowerValue else { return "power ac" }
  let sources = (IOPSCopyPowerSourcesList(info)?.takeRetainedValue() as? [CFTypeRef]) ?? []
  for source in sources {
    guard let description = IOPSGetPowerSourceDescription(info, source)?.takeUnretainedValue() as? [String: Any],
      description[kIOPSTypeKey] as? String == kIOPSInternalBatteryType,
      let current = description[kIOPSCurrentCapacityKey] as? Int,
      let capacity = description[kIOPSMaxCapacityKey] as? Int, capacity > 0
    else { continue }
    return "power battery \(current * 100 / capacity)"
  }
  return "power battery -1"
}

var assertion: IOPMAssertionID = 0
/** What's held now: `idle`, `lid`, or nothing. */
var holding: String?
var lastPower = ""

func releaseAssertion() {
  guard holding != nil else { return }
  IOPMAssertionRelease(assertion)
  holding = nil
}

func holdAssertion(_ kind: String, _ name: String) {
  if holding == kind {
    IOPMAssertionSetProperty(assertion, kIOPMAssertionNameKey as CFString, name as CFString)
    print("holding \(kind)")
    return
  }
  releaseAssertion()
  let type = kind == "lid" ? kIOPMAssertionTypePreventSystemSleep : kIOPMAssertionTypePreventUserIdleSystemSleep
  let result = IOPMAssertionCreateWithName(type as CFString, IOPMAssertionLevel(kIOPMAssertionLevelOn), name as CFString, &assertion)
  guard result == kIOReturnSuccess else {
    print("failed \(result)")
    return
  }
  holding = kind
  print("holding \(kind)")
}

func sayPowerIfChanged() {
  let line = powerLine()
  if line == lastPower { return }
  lastPower = line
  print(line)
}

func keepAwake() -> Never {
  print("ready")
  sayPowerIfChanged()
  if let source = IOPSNotificationCreateRunLoopSource({ _ in sayPowerIfChanged() }, nil)?.takeRetainedValue() {
    CFRunLoopAddSource(CFRunLoopGetMain(), source, .defaultMode)
  }
  readHost({ line in
    let words = line.split(separator: " ", maxSplits: 2).map(String.init)
    if words.count == 3, words[0] == "hold", words[1] == "idle" || words[1] == "lid" {
      holdAssertion(words[1], words[2])
    } else if words.first == "release" {
      releaseAssertion()
      print("released")
    }
  }, closed: {
    releaseAssertion()
    exit(0)
  })
  CFRunLoopRun()
  exit(0)
}

/** Says the network path once, then exits (`--network`). */
func networkOnce() -> Never {
  let monitor = NWPathMonitor()
  monitor.pathUpdateHandler = { path in
    print("network \(path.status == .satisfied ? "up" : "down") expensive=\(path.isExpensive ? 1 : 0) constrained=\(path.isConstrained ? 1 : 0)")
    exit(0)
  }
  monitor.start(queue: DispatchQueue.main)
  DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
    print("network unknown")
    exit(0)
  }
  dispatchMain()
}

/** Strips of the screen thinner than this, left of a window, count as covered. */
let coverSlack: CGFloat = 8

/** What's left of `pieces` once `cut` is taken out: each piece is split into the strips above, below and beside it. */
func subtract(_ pieces: [CGRect], _ cut: CGRect) -> [CGRect] {
  pieces.flatMap { piece -> [CGRect] in
    let overlap = piece.intersection(cut)
    if overlap.isNull || overlap.isEmpty { return [piece] }
    return [
      CGRect(x: piece.minX, y: piece.minY, width: piece.width, height: overlap.minY - piece.minY),
      CGRect(x: piece.minX, y: overlap.maxY, width: piece.width, height: piece.maxY - overlap.maxY),
      CGRect(x: piece.minX, y: overlap.minY, width: overlap.minX - piece.minX, height: overlap.height),
      CGRect(x: overlap.maxX, y: overlap.minY, width: piece.maxX - overlap.maxX, height: overlap.height),
    ].filter { $0.width >= coverSlack && $0.height >= coverSlack }
  }
}

func bounds(_ info: [String: Any]) -> CGRect? {
  guard let dictionary = info[kCGWindowBounds as String] as? NSDictionary else { return nil }
  return CGRect(dictionaryRepresentation: dictionary as CFDictionary)
}

/** Whether `window` is on screen and every part of it wider than `coverSlack` lies under app windows above it. */
func isCovered(_ window: CGWindowID) -> Bool {
  guard let own = (CGWindowListCopyWindowInfo(.optionIncludingWindow, window) as? [[String: Any]])?.first,
    (own[kCGWindowIsOnscreen as String] as? Bool) == true, let box = bounds(own)
  else { return false }
  let above = CGWindowListCopyWindowInfo([.optionOnScreenAboveWindow, .excludeDesktopElements], window) as? [[String: Any]] ?? []
  var left = [box]
  for info in above {
    let layer = info[kCGWindowLayer as String] as? Int ?? 0
    let alpha = info[kCGWindowAlpha as String] as? Double ?? 1
    guard layer >= 0, layer < Int(CGWindowLevelForKey(.dockWindow)), alpha > 0.9, let cut = bounds(info) else { continue }
    left = subtract(left, cut)
    if left.isEmpty { return true }
  }
  return false
}

/** Says when watched windows are covered and uncovered (`--covered`), looking once a second while it watches any. */
func coveredWatch() -> Never {
  var watched: [CGWindowID: Bool?] = [:]
  var timer: Timer?
  func look() {
    for (window, said) in watched {
      let covered = isCovered(window)
      if said == covered { continue }
      watched[window] = covered
      print("covered \(window) \(covered ? 1 : 0)")
    }
  }
  print("ready")
  readHost({ line in
    let words = line.split(separator: " ").map(String.init)
    guard words.count == 2, let window = UInt32(words[1]) else { return }
    if words[0] == "watch" {
      if watched[window] == nil { watched[window] = .some(nil) }
      look()
    } else if words[0] == "unwatch" {
      watched.removeValue(forKey: window)
    }
    if watched.isEmpty {
      timer?.invalidate()
      timer = nil
    } else if timer == nil {
      timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in look() }
      // Slack lets macOS run it with its other wakes.
      timer?.tolerance = 0.2
    }
  }, closed: { exit(0) })
  CFRunLoopRun()
  exit(0)
}

if arguments.contains("--covered") { coveredWatch() }
if arguments.contains("--network") { networkOnce() }
if arguments.contains("--keep-awake") { keepAwake() }
let hold: TimeInterval = {
  if let at = arguments.firstIndex(of: "--hold"), at + 1 < arguments.count, let seconds = Double(arguments[at + 1]) {
    return min(max(seconds, 1), 28)
  }
  return 25
}()

// IOMessage.h's `iokit_common_msg(x)` is `sys_iokit | sub_iokit_common | x`, macros Swift can't import.
let canSystemSleep: UInt32 = 0xE000_0270
let systemWillSleep: UInt32 = 0xE000_0280
let systemHasPoweredOn: UInt32 = 0xE000_0300

var rootPort: io_connect_t = 0
var notifier: io_object_t = 0
var notifyPort: IONotificationPortRef?
/** Sleeps waiting for the host's answer, by the notification id macOS gave each. */
var waiting: [Int: Timer] = [:]

func say(_ line: String) {
  print(line)
}

/** Lets one held sleep go on, once, however its wait ended. */
func allow(_ id: Int, _ how: String) {
  guard let timer = waiting.removeValue(forKey: id) else { return }
  timer.invalidate()
  IOAllowPowerChange(rootPort, id)
  say("slept \(id) \(how)")
}

let callback: IOServiceInterestCallback = { _, _, messageType, argument in
  let id = Int(bitPattern: argument)
  switch messageType {
  case canSystemSleep:
    // An idle sleep only asks; Mako never vetoes one.
    IOAllowPowerChange(rootPort, id)
    say("can-sleep \(id)")
  case systemWillSleep:
    waiting[id] = Timer.scheduledTimer(withTimeInterval: hold, repeats: false) { _ in allow(id, "timeout") }
    say("will-sleep \(id)")
  case systemHasPoweredOn:
    say("woke")
  default:
    break
  }
}

rootPort = IORegisterForSystemPower(nil, &notifyPort, callback, &notifier)
guard rootPort != 0, let port = notifyPort else {
  FileHandle.standardError.write("IORegisterForSystemPower failed\n".data(using: .utf8)!)
  exit(1)
}
CFRunLoopAddSource(CFRunLoopGetMain(), IONotificationPortGetRunLoopSource(port).takeUnretainedValue(), .defaultMode)

// The host's answers, read off the main run loop and acted on it.
let input = FileHandle.standardInput
input.readabilityHandler = { handle in
  let data = handle.availableData
  if data.isEmpty {
    // The host is gone: let anything held go on, then leave.
    DispatchQueue.main.async {
      for id in Array(waiting.keys) { allow(id, "host-gone") }
      exit(0)
    }
    return
  }
  let lines = String(decoding: data, as: UTF8.self).split(whereSeparator: \.isNewline)
  DispatchQueue.main.async {
    for line in lines {
      let words = line.split(separator: " ")
      if words.count == 2, words[0] == "allow", let id = Int(words[1]) { allow(id, "answer") }
    }
  }
}

say("ready")
CFRunLoopRun()
