import AppKit
import CoreGraphics
import ImageIO
import Foundation
import Security
import CryptoKit

let args = CommandLine.arguments
func readOnlyCapabilities() -> [String: Any] {
  return [
    "screenRecordingPreflight": CGPreflightScreenCaptureAccess(),
    "accessibilityTrusted": AXIsProcessTrusted(),
    "postEventPreflight": CGPreflightPostEventAccess(),
    "checksOnly": true,
  ]
}
func helperIdentity() -> [String: Any] {
  var value: [String: Any] = [
    "identityObservationOnly": true, "signatureValidityChecked": false,
    "pid": getpid(), "parentPID": getppid(), "realUID": getuid(), "effectiveUID": geteuid(),
    "bundleIdentifier": Bundle.main.bundleIdentifier ?? "unavailable",
    "bundlePath": Bundle.main.bundleURL.path,
  ]
  if let url = Bundle.main.executableURL {
    value["executablePath"] = url.path
    if let attributes = try? FileManager.default.attributesOfItem(atPath: url.path) {
      value["executableDevice"] = attributes[.systemNumber]
      value["executableInode"] = attributes[.systemFileNumber]
    }
    if let data = try? Data(contentsOf: url, options: .mappedIfSafe), data.count <= 16777216 {
      value["executableSHA256"] = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
  }
  var code: SecCode?
  if SecCodeCopySelf(SecCSFlags(rawValue: 0), &code) == errSecSuccess, let code = code {
    var staticCode: SecStaticCode?
    var information: CFDictionary?
    if SecCodeCopyStaticCode(code, SecCSFlags(rawValue: 0), &staticCode) == errSecSuccess, let staticCode = staticCode,
      SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess,
      let information = information as? [String: Any] {
      if let hash = information[kSecCodeInfoUnique as String] as? Data {
        value["codeSignatureCDHash"] = hash.map { String(format: "%02x", $0) }.joined()
      }
      if let identifier = information[kSecCodeInfoIdentifier as String] as? String {
        value["codeSignatureIdentifier"] = identifier
      }
    }
  }
  return value
}
func passiveDiagnostics() -> [String: Any] {
  return ["version": 1, "identity": helperIdentity(), "capabilities": readOnlyCapabilities()]
}
func output(_ v: Any) {
  if let d = try? JSONSerialization.data(withJSONObject: v, options: []) {
    if let i = args.firstIndex(of: "--output"), i + 1 < args.count {
      let url = URL(fileURLWithPath: args[i + 1])
      try? d.write(to: url, options: .atomic)
      try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    } else {
      print(String(data: d, encoding: .utf8)!)
    }
  }
}
final class PermissionPanel: NSObject, NSWindowDelegate {
  let window: NSWindow
  let statusLabel = NSTextField(labelWithString: "")
  let screenButton = NSButton(title: "Request Screen Recording", target: nil, action: nil)
  let accessibilityButton = NSButton(title: "Request Accessibility", target: nil, action: nil)
  var timer: Timer?
  var requestedScreen = false
  var requestedAccessibility = false
  override init() {
    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 620, height: 350),
      styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
    super.init()
    window.title = "AgentAU Computer · Permissions"
    window.isReleasedWhenClosed = false
    window.delegate = self
    guard let content = window.contentView else { return }
    let title = NSTextField(labelWithString: "AgentAU Computer")
    title.font = .boldSystemFont(ofSize: 22)
    title.frame = NSRect(x: 30, y: 288, width: 560, height: 32)
    content.addSubview(title)
    let instructions = NSTextField(
      wrappingLabelWithString:
        "This window does not request access at startup. Use the matching button only when authorized, then complete the normal macOS prompt. OS access does not enable computer control in a Workbench session.")
    instructions.font = .systemFont(ofSize: 13)
    instructions.frame = NSRect(x: 30, y: 213, width: 560, height: 62)
    content.addSubview(instructions)
    statusLabel.font = .monospacedSystemFont(ofSize: 13, weight: .regular)
    statusLabel.frame = NSRect(x: 30, y: 139, width: 560, height: 65)
    statusLabel.maximumNumberOfLines = 3
    content.addSubview(statusLabel)
    screenButton.target = self
    screenButton.action = #selector(requestScreenPermission)
    screenButton.bezelStyle = .rounded
    screenButton.frame = NSRect(x: 26, y: 100, width: 240, height: 36)
    content.addSubview(screenButton)
    accessibilityButton.target = self
    accessibilityButton.action = #selector(requestAccessibilityPermission)
    accessibilityButton.bezelStyle = .rounded
    accessibilityButton.frame = NSRect(x: 282, y: 100, width: 270, height: 36)
    content.addSubview(accessibilityButton)
    let settings = NSButton(title: "Open System Settings", target: self, action: #selector(openSettings))
    settings.isBordered = false
    settings.frame = NSRect(x: 28, y: 55, width: 150, height: 28)
    content.addSubview(settings)
    let done = NSButton(title: "Done and return to Workbench", target: self, action: #selector(finish))
    done.isBordered = false
    done.frame = NSRect(x: 337, y: 55, width: 260, height: 28)
    content.addSubview(done)
    let note = NSTextField(
      wrappingLabelWithString: "API checks do not prove that capture or input works. Close this window to return the current checks, even when access is unavailable.")
    note.textColor = .secondaryLabelColor
    note.font = .systemFont(ofSize: 11)
    note.frame = NSRect(x: 30, y: 10, width: 560, height: 35)
    content.addSubview(note)
    updateStatus()
    timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
      self?.updateStatus()
    }
    window.center()
    window.makeKeyAndOrderFront(nil)
  }
  func updateStatus() {
    let screen = CGPreflightScreenCaptureAccess()
    let ax = AXIsProcessTrusted()
    let post = CGPreflightPostEventAccess()
    statusLabel.stringValue = "Screen recording: \(screen ? "available" : "not available")\nAccessibility: \(ax ? "trusted" : "not trusted")\nPost events (check only): \(post ? "available" : "not available")"
    screenButton.isEnabled = !screen && !requestedScreen
    accessibilityButton.isEnabled = !ax && !requestedAccessibility
  }
  @objc func requestScreenPermission() {
    requestedScreen = true
    _ = CGRequestScreenCaptureAccess()
    updateStatus()
  }
  @objc func requestAccessibilityPermission() {
    requestedAccessibility = true
    let options =
      [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
    _ = AXIsProcessTrustedWithOptions(options)
    updateStatus()
  }
  @objc func openSettings() {
    NSWorkspace.shared.open(URL(fileURLWithPath: "/System/Applications/System Settings.app"))
  }
  @objc func finish() { window.close() }
  func windowWillClose(_ notification: Notification) {
    timer?.invalidate()
    output([
      "screenRecording": CGPreflightScreenCaptureAccess(), "accessibility": AXIsProcessTrusted(),
      "requestedScreen": requestedScreen, "requestedAccessibility": requestedAccessibility,
      "application": "AgentAU Computer", "bundle": "com.junyi.agentau-computer",
      "receipt":
        "Permission window closed; states read from macOS. Session control setting was not changed.",
      "diagnostics": passiveDiagnostics(),
    ])
    NSApplication.shared.terminate(nil)
  }
}
if args.count > 1 && args[1] == "permissions" {
  let application = NSApplication.shared
  application.setActivationPolicy(.regular)
  let icon = NSImage(size: NSSize(width: 64, height: 64), flipped: false) { rect in
    NSColor(calibratedRed: 0.15, green: 0.77, blue: 0.64, alpha: 1).setFill()
    NSBezierPath(roundedRect: rect, xRadius: 15, yRadius: 15).fill()
    ("A" as NSString).draw(
      at: NSPoint(x: 14, y: 6),
      withAttributes: [
        .font: NSFont.boldSystemFont(ofSize: 46),
        .foregroundColor: NSColor(calibratedRed: 0.04, green: 0.14, blue: 0.12, alpha: 1),
      ])
    return true
  }
  application.applicationIconImage = icon
  let panel = PermissionPanel()
  application.activate(ignoringOtherApps: true)
  withExtendedLifetime(panel) { application.run() }
  exit(0)
}
func displayDescription(_ display: CGDirectDisplayID) -> [String: Any] {
  let bounds = CGDisplayBounds(display)
  return ["id": String(display), "primary": true, "bounds": [
    "x": bounds.origin.x, "y": bounds.origin.y, "width": bounds.width, "height": bounds.height]]
}
func equalMetadata(_ first: Any, _ second: Any) -> Bool {
  guard JSONSerialization.isValidJSONObject(first), JSONSerialization.isValidJSONObject(second),
    let a = try? JSONSerialization.data(withJSONObject: first, options: [.sortedKeys]),
    let b = try? JSONSerialization.data(withJSONObject: second, options: [.sortedKeys]) else { return false }
  return a == b
}
func performObservation() -> ([String: Any], Int32) {
  let shot = NSTemporaryDirectory() + "agentau-observation-" + UUID().uuidString + ".png"
  defer { try? FileManager.default.removeItem(atPath: shot) }
  var diagnostics = passiveDiagnostics()
  let display = CGMainDisplayID(), bounds = CGDisplayBounds(display)
  let contextBefore = currentAXContext()
  let capturedAtUptimeMs = ProcessInfo.processInfo.systemUptime * 1000
  let process = runScreenCapture(output: shot)
  diagnostics["capture"] = process.evidence(redacting: shot)
  func failure(_ stage: String, domain: String? = nil, code: Int? = nil) -> ([String: Any], Int32) {
    var result: [String: Any] = ["error": captureFailureMessage(stage), "errorStage": stage, "diagnostics": diagnostics]
    if let domain = domain { result["errorDomain"] = domain }
    if let code = code { result["errorCode"] = code }
    return (result, 1)
  }
  if let stage = process.failureStage { return failure(stage) }
  guard display == CGMainDisplayID(), CGDisplayBounds(display) == bounds,
    let attributes = try? FileManager.default.attributesOfItem(atPath: shot),
    attributes[.type] as? FileAttributeType == .typeRegular,
    let size = attributes[.size] as? NSNumber, size.int64Value > 0, size.int64Value <= 10000000
  else { return failure("capture_file_unavailable") }
  let screenshotData: Data
  do { screenshotData = try Data(contentsOf: URL(fileURLWithPath: shot), options: .mappedIfSafe) }
  catch { let error = error as NSError; return failure("capture_file_read_failed", domain: error.domain, code: error.code) }
  guard screenshotData.count <= 10000000 else { return failure("capture_file_unavailable") }
  guard let source = CGImageSourceCreateWithData(screenshotData as CFData, nil),
    CGImageSourceGetCount(source) == 1,
    CGImageSourceGetType(source).map({ $0 as String }) == "public.png"
  else { return failure("image_decode_failed") }
  guard let image = CGImageSourceCreateImageAtIndex(source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary),
    image.width > 0, image.height > 0, image.width <= 20000, image.height <= 20000,
    image.width * image.height <= 100000000,
    abs(Double(image.width) * bounds.height - Double(image.height) * bounds.width) <= max(bounds.width, bounds.height)
  else { return failure("pixel_decode_failed") }
  let ax = captureAXMetadata(displayBounds: bounds)
  var frontmost: Any = NSNull(), targets: Any = []
  if let before = contextBefore, let after = ax["frontmost"] as? [String: Any],
    equalMetadata(before, after), sameAXContext(after) {
    frontmost = after; targets = ax["targets"] ?? []
  }
  let sha = SHA256.hash(data: screenshotData).map { String(format: "%02x", $0) }.joined()
  return (["capture": ["version": 1, "captureID": UUID().uuidString.lowercased(),
    "capturedAtUptimeMs": capturedAtUptimeMs,
    "image": ["mimeType": "image/png", "sha256": sha, "byteLength": screenshotData.count,
      "pixelWidth": image.width, "pixelHeight": image.height],
    "display": displayDescription(display), "frontmost": frontmost, "targets": targets],
    "imageBase64": screenshotData.base64EncodedString(), "diagnostics": diagnostics], 0)
}
if args.count > 1 && args[1] == "observe" {
  let (result, status) = performObservation()
  output(result)
  exit(status)
} else if args.count > 2 && args[1] == "action" {
  guard AXIsProcessTrusted() else {
    output(["error": "Accessibility permission is unavailable; no action submitted", "submitted": false])
    exit(1)
  }
  guard args[2].utf8.count <= 262144, let input = args[2].data(using: .utf8),
    let envelope = (try? JSONSerialization.jsonObject(with: input)) as? [String: Any],
    let request = parseNativeAction(envelope, uptimeMs: ProcessInfo.processInfo.systemUptime * 1000),
    actionAuthorizationIsLive(request), CGPreflightPostEventAccess(),
    let expectedDisplay = request.proof["display"],
    equalMetadata(expectedDisplay, displayDescription(CGMainDisplayID())),
    let frontmost = request.proof["frontmost"] as? [String: Any],
    let targets = request.proof["targets"] as? [[String: Any]]
  else {
    output(["error": "The action lacks fresh, live desktop authorization or matching display metadata.", "submitted": false])
    exit(1)
  }
  func point(_ id: String, focused: Bool = false) -> CGPoint? {
    guard let target = targets.first(where: { $0["id"] as? String == id }) else { return nil }
    return revalidateAXTarget(["frontmost": frontmost, "target": target], requireFocus: focused,
      displayBounds: CGDisplayBounds(CGMainDisplayID())).0
  }
  guard let targetID = request.body["targetID"] as? String,
    let start = point(targetID, focused: ["type", "key"].contains(request.action))
  else {
    output(["error": "The observed target or focus changed; no action submitted.", "submitted": false])
    exit(1)
  }
  var end: CGPoint?
  if request.action == "drag" {
    guard let id = request.body["endTargetID"] as? String, let resolved = point(id) else {
      output(["error": "The observed drag destination changed; no action submitted.", "submitted": false]); exit(1)
    }
    end = resolved
  }
  func stillAuthorized() -> Bool {
    let time = ProcessInfo.processInfo.systemUptime * 1000
    guard let captured = request.proof["capturedAtUptimeMs"] as? Double else { return false }
    return time >= captured && time - captured <= 120000 && AXIsProcessTrusted()
      && CGPreflightPostEventAccess() && actionAuthorizationIsLive(request)
      && equalMetadata(expectedDisplay, displayDescription(CGMainDisplayID())) && sameAXContext(frontmost)
  }
  guard let source = CGEventSource(stateID: .hidSystemState), stillAuthorized(),
    let authorization = NativeInputAuthorization(request) else {
    output(["error": "Desktop authorization or focus changed immediately before input.", "submitted": false]); exit(1)
  }
  var submitted = false, interrupted = false
  func post(_ event: CGEvent?) -> Bool {
    guard let event = event, authorization.isLive(), stillAuthorized(),
      point(targetID, focused: ["type", "key"].contains(request.action)) != nil,
      sameAXContext(frontmost), authorization.isLive(), actionAuthorizationIsLive(request)
    else { interrupted = true; return false }
    if request.action == "drag", let id = request.body["endTargetID"] as? String {
      guard point(id) != nil, sameAXContext(frontmost), authorization.isLive(), actionAuthorizationIsLive(request)
      else { interrupted = true; return false }
    }
    let finalUptimeMs = ProcessInfo.processInfo.systemUptime * 1000
    guard let captured = request.proof["capturedAtUptimeMs"] as? Double,
      finalUptimeMs >= captured, finalUptimeMs - captured <= 120000
    else { interrupted = true; return false }
    event.post(tap: .cghidEventTap); submitted = true; return true
  }
  if request.action == "click" || request.action == "double_click" {
    for index in 1...(request.action == "double_click" ? 2 : 1) {
      guard let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: start, mouseButton: .left),
        let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: start, mouseButton: .left) else { interrupted = true; break }
      down.setIntegerValueField(.mouseEventClickState, value: Int64(index))
      up.setIntegerValueField(.mouseEventClickState, value: Int64(index))
      if !post(down) { break }
      usleep(150000)
      // Complete this already submitted press even if Stop arrives during hold.
      up.post(tap: .cghidEventTap)
      if index == 1 { usleep(50000) }
    }
  } else if request.action == "move" {
    _ = post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: start, mouseButton: .left))
  } else if request.action == "drag", let end = end {
    let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: start, mouseButton: .left)
    if post(down) {
      var last = start
      for index in 1...12 {
        let progress = Double(index) / 12
        let next = CGPoint(x: start.x + (end.x - start.x) * progress, y: start.y + (end.y - start.y) * progress)
        if !post(CGEvent(mouseEventSource: source, mouseType: .leftMouseDragged, mouseCursorPosition: next, mouseButton: .left)) { break }
        last = next; usleep(25000)
      }
      CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: last, mouseButton: .left)?.post(tap: .cghidEventTap)
    }
  } else if request.action == "type", let text = request.body["text"] as? String {
    let characters = Array(text.utf16)
    if let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true),
      let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false) {
      down.keyboardSetUnicodeString(stringLength: characters.count, unicodeString: characters)
      if post(down) { up.post(tap: .cghidEventTap) }
    }
  } else if request.action == "key", let key = request.body["key"] as? String, let (code, flags) = keyboardChord(key) {
    if let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true),
      let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false) {
      down.flags = flags; up.flags = flags
      if post(down) { up.post(tap: .cghidEventTap) }
    }
  } else if request.action == "scroll", let amount = request.body["amount"] as? Int {
    let event = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 1, wheel1: Int32(amount), wheel2: 0, wheel3: 0)
    event?.location = start
    _ = post(event)
  }
  output(["submitted": submitted, "interrupted": interrupted, "action": request.action,
    "observationInvalidated": true, "verifiedOutcome": false,
    "note": "Observe again to verify the visible result. Event submission is not proof of a UI change."])
  exit(submitted ? 0 : 1)
}
