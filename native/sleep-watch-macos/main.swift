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
// With `--network --watch`, it says `ready` and then `changed` for route or address changes until stdin closes.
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
//
// Started with `--input`, it says when the person uses this Mac's own keyboard, mouse or trackpad, so the desktop app
// can pause an agent driving a window they take over (`agent-drive-electron.ts`), and it follows the windows agents
// drive so their glow stays on them. Only the hardware's input counts: an event another process posts (the agent's
// input above all) carries that process's id and is left out. Mouse events need no permission; keys come from the
// same event stream where macOS lets this process listen to the keyboard (Accessibility or Input Monitoring), else
// from the keyboard's idle time and Escape's key state:
//
//   out  `ready <mouse> <keys>`       started; each `tap` (read from the event stream) or `poll` (from idle times)
//   in   `follow <window>`            say where this window is, and each time it moves, resizes or leaves the screen
//   in   `unfollow <window>`
//   out  `frame <window> <x> <y> <width> <height> <0|1>`   its frame in points from the top-left, and whether it shows
//   out  `gone <window>`              it closed
//   out  `press <x> <y> <windows>`    a button went down at the point; the app windows under it front to back, as
//                                     `<pid>:<window>` joined by commas (`-` for none)
//   out  `scroll <x> <y> <windows>`   a scroll, at most one line a fifth of a second
//   out  `key <pid>`                  a key went down (not a repeat) while app <pid> was in front
//   out  `escape <pid>`               Escape went down
//
// `--proof-person <pid>` also takes that process's posted input as the person's, so a proof can film a pause without
// a hand on the keyboard; the desktop app passes it only when run from a checkout.
import AppKit
import CoreGraphics
import Foundation
import Network
import SystemConfiguration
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

/** Hear address changes even when the Mac stays on Wi-Fi. Never forward the keys or read their values. */
func watchNetwork() -> Never {
  guard let store = SCDynamicStoreCreate(nil, "Mako" as CFString, { _, _, _ in print("changed") }, nil),
        SCDynamicStoreSetNotificationKeys(store, nil, ["State:/Network/Global/IPv[46]", "State:/Network/Interface/[^/]+/IPv[46]"] as CFArray),
        SCDynamicStoreSetDispatchQueue(store, DispatchQueue.main) else { exit(1) }
  readHost({ _ in }, closed: {
    SCDynamicStoreSetDispatchQueue(store, nil)
    exit(0)
  })
  print("ready")
  dispatchMain()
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

/** A window's place on the screen as `follow` says it: its frame in points and whether it's on screen. */
struct Placed: Equatable {
  var frame: CGRect
  var onScreen: Bool
}

/** The app windows under `point`, front to back, as `<pid>:<window>`: at the ordinary levels, never a menu bar item. */
func windowsAt(_ point: CGPoint) -> String {
  let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  var under: [String] = []
  for info in list {
    let layer = info[kCGWindowLayer as String] as? Int ?? 0
    guard layer >= 0, layer < Int(CGWindowLevelForKey(.dockWindow)), let box = bounds(info), box.contains(point),
      let pid = info[kCGWindowOwnerPID as String] as? Int, let number = info[kCGWindowNumber as String] as? Int
    else { continue }
    under.append("\(pid):\(number)")
    if under.count == 6 { break }
  }
  return under.isEmpty ? "-" : under.joined(separator: ",")
}

func frontmostPid() -> Int {
  Int(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0)
}

let escapeKey: Int64 = 53

/**
 * Says when the person uses this Mac's keyboard, mouse or trackpad (`--input`), and where the windows it follows are.
 * Only input from the hardware counts: an event another process posts carries that process's id, so the agent's own
 * input (posted to a window or to the whole session) is never the person's. Mouse events come from a listen-only
 * event tap, which needs no permission; keys come from the same tap where macOS lets this process listen to the
 * keyboard, else from the keyboard's idle time and Escape's key state, read 30 times a second.
 */
func inputWatch() -> Never {
  var proofPerson: Int64 = -1
  if let at = arguments.firstIndex(of: "--proof-person"), at + 1 < arguments.count, let pid = Int64(arguments[at + 1]) {
    proofPerson = pid
  }
  let keysAllowed = CGPreflightListenEventAccess() || AXIsProcessTrusted()
  var lastScroll = Date.distantPast
  func person(_ event: CGEvent) -> Bool {
    let source = event.getIntegerValueField(.eventSourceUnixProcessID)
    return source == 0 || source == proofPerson
  }
  func heard(_ type: CGEventType, _ event: CGEvent) {
    guard person(event) else { return }
    switch type {
    case .leftMouseDown, .rightMouseDown, .otherMouseDown:
      let at = event.location
      print("press \(Int(at.x)) \(Int(at.y)) \(windowsAt(at))")
    case .scrollWheel:
      // A scroll is a stream of events; one line a fifth of a second says it.
      let now = Date()
      if now.timeIntervalSince(lastScroll) < 0.2 { return }
      lastScroll = now
      let at = event.location
      print("scroll \(Int(at.x)) \(Int(at.y)) \(windowsAt(at))")
    case .keyDown:
      if event.getIntegerValueField(.keyboardEventAutorepeat) != 0 { return }
      let key = event.getIntegerValueField(.keyboardEventKeycode)
      print(key == escapeKey ? "escape \(frontmostPid())" : "key \(frontmostPid())")
    default:
      return
    }
  }
  let mouseTypes: [CGEventType] = [.leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel]
  let types = keysAllowed ? mouseTypes + [.keyDown] : mouseTypes
  let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << CGEventMask($1.rawValue)) }
  let callback: CGEventTapCallBack = { _, type, event, _ in
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      if let tap = inputTap { CGEvent.tapEnable(tap: tap, enable: true) }
    } else {
      inputHeard?(type, event)
    }
    return Unmanaged.passUnretained(event)
  }
  inputHeard = heard
  let tap = CGEvent.tapCreate(tap: .cghidEventTap, place: .headInsertEventTap, options: .listenOnly, eventsOfInterest: mask, callback: callback, userInfo: nil)
  inputTap = tap
  if let tap = tap, let source = CFMachPortCreateRunLoopSource(nil, tap, 0) {
    CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
    CGEvent.tapEnable(tap: tap, enable: true)
  }
  let keysFromTap = tap != nil && keysAllowed
  // Without the tap's keys: a key press resets the keyboard's idle time, which only the hardware moves (an event
  // posted to a window or the session doesn't), and Escape is read from its key state.
  var keyIdle = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .keyDown)
  var mouseIdle = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .leftMouseDown)
  var escapeDown = false
  func pollInput() {
    if !keysFromTap {
      let idle = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .keyDown)
      let escape = CGEventSource.keyState(.hidSystemState, key: CGKeyCode(escapeKey))
      if escape && !escapeDown { print("escape \(frontmostPid())") }
      else if idle < keyIdle && !escape { print("key \(frontmostPid())") }
      escapeDown = escape
      keyIdle = idle
    }
    if tap == nil {
      let idle = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .leftMouseDown)
      if idle < mouseIdle, let at = CGEvent(source: nil)?.location { print("press \(Int(at.x)) \(Int(at.y)) \(windowsAt(at))") }
      mouseIdle = idle
    }
  }
  if !keysFromTap || tap == nil {
    let poll = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { _ in pollInput() }
    poll.tolerance = 0.005
  }

  var followed: [CGWindowID: Placed?] = [:]
  var frameTimer: Timer?
  func look() {
    let ids = Array(followed.keys)
    // The array holds bare window numbers, not objects: made with no callbacks, as CoreGraphics reads it.
    var pointers = ids.map { UnsafeRawPointer(bitPattern: UInt($0)) }
    let numbers = CFArrayCreate(nil, &pointers, ids.count, nil)
    let found = CGWindowListCreateDescriptionFromArray(numbers) as? [[String: Any]] ?? []
    var seen = Set<CGWindowID>()
    for info in found {
      guard let number = info[kCGWindowNumber as String] as? Int, let box = bounds(info) else { continue }
      let window = CGWindowID(number)
      seen.insert(window)
      let placed = Placed(frame: box, onScreen: (info[kCGWindowIsOnscreen as String] as? Bool) == true)
      if followed[window] == .some(placed) { continue }
      followed[window] = placed
      print("frame \(window) \(Int(box.minX)) \(Int(box.minY)) \(Int(box.width)) \(Int(box.height)) \(placed.onScreen ? 1 : 0)")
    }
    for window in ids where !seen.contains(window) {
      followed.removeValue(forKey: window)
      print("gone \(window)")
    }
  }
  print("ready \(tap == nil ? "poll" : "tap") \(keysFromTap ? "tap" : "poll")")
  readHost({ line in
    let words = line.split(separator: " ").map(String.init)
    guard words.count == 2, let window = UInt32(words[1]) else { return }
    if words[0] == "follow" {
      followed[window] = .some(nil)
      look()
    } else if words[0] == "unfollow" {
      followed.removeValue(forKey: window)
    }
    if followed.isEmpty {
      frameTimer?.invalidate()
      frameTimer = nil
    } else if frameTimer == nil {
      // Ten looks a second: a window the person drags is followed closely enough for a glow around it.
      frameTimer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in look() }
      frameTimer?.tolerance = 0.02
    }
  }, closed: { exit(0) })
  CFRunLoopRun()
  exit(0)
}

/** The tap and its handler, where the C callback (which captures nothing) can reach them. */
var inputTap: CFMachPort?
var inputHeard: ((CGEventType, CGEvent) -> Void)?

if arguments.contains("--input") { inputWatch() }
if arguments.contains("--covered") { coveredWatch() }
if arguments.contains("--network") {
  if arguments.contains("--watch") { watchNetwork() }
  networkOnce()
}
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
