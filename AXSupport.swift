import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

private var axDeadline: TimeInterval?
private func withinAXBudget() -> Bool {
  return axDeadline.map { ProcessInfo.processInfo.systemUptime < $0 } ?? false
}
private func prepareAXReference(_ element: AXUIElement) -> Bool {
  guard let deadline = axDeadline else { return false }
  let remaining = deadline - ProcessInfo.processInfo.systemUptime
  guard remaining > 0 else { return false }
  return AXUIElementSetMessagingTimeout(element, Float(min(0.15, remaining))) == .success
}

// Raw public OS metadata only. No OCR, text inference, AXValue reads, DOM,
// AXPerformAction, attribute writes, app activation, or permission request.
private func axAttribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  guard prepareAXReference(element) else { return nil }
  var result: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, name as CFString, &result) == .success else { return nil }
  return result
}
private func axElement(_ value: CFTypeRef?) -> AXUIElement? {
  guard let value = value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
  return (value as! AXUIElement)
}
private func axString(_ element: AXUIElement, _ name: String, limit: Int = 160) -> String {
  guard let value = axAttribute(element, name) as? String else { return "" }
  var result = String.UnicodeScalarView(), units = 0
  for scalar in value.unicodeScalars {
    let width = scalar.value > 0xffff ? 2 : 1
    if units + width > limit { break }
    result.append(scalar); units += width
  }
  return String(result)
}
private func axBoolean(_ element: AXUIElement, _ name: String) -> Bool? {
  guard let value = axAttribute(element, name), CFGetTypeID(value) == CFBooleanGetTypeID() else { return nil }
  return (value as! NSNumber).boolValue
}
private func axFrame(_ element: AXUIElement) -> CGRect? {
  guard let p = axAttribute(element, kAXPositionAttribute), CFGetTypeID(p) == AXValueGetTypeID(),
    let s = axAttribute(element, kAXSizeAttribute), CFGetTypeID(s) == AXValueGetTypeID()
  else { return nil }
  let pointValue = p as! AXValue, sizeValue = s as! AXValue
  guard AXValueGetType(pointValue) == .cgPoint, AXValueGetType(sizeValue) == .cgSize else { return nil }
  var origin = CGPoint.zero, size = CGSize.zero
  guard AXValueGetValue(pointValue, .cgPoint, &origin), AXValueGetValue(sizeValue, .cgSize, &size),
    [origin.x, origin.y, size.width, size.height].allSatisfy({ $0.isFinite }), size.width > 0, size.height > 0
  else { return nil }
  return CGRect(origin: origin, size: size)
}
private func rectangle(_ frame: CGRect) -> [String: Double] {
  return ["x": frame.origin.x, "y": frame.origin.y, "width": frame.width, "height": frame.height]
}
private func secureElement(_ element: AXUIElement) -> Bool {
  return axString(element, kAXRoleAttribute) == "AXSecureTextField"
    || axString(element, kAXSubroleAttribute) == "AXSecureTextField"
}
private func axLabel(_ element: AXUIElement) -> String {
  if secureElement(element) { return "" }
  let title = axString(element, kAXTitleAttribute)
  return title.isEmpty ? axString(element, kAXDescriptionAttribute) : title
}
private func children(_ element: AXUIElement, maximum: Int) -> [AXUIElement] {
  if maximum <= 0 || !prepareAXReference(element) { return [] }
  var count: CFIndex = 0
  guard AXUIElementGetAttributeValueCount(element, kAXChildrenAttribute as CFString, &count) == .success, count > 0 else { return [] }
  var result: CFArray?
  guard prepareAXReference(element) else { return [] }
  guard AXUIElementCopyAttributeValues(element, kAXChildrenAttribute as CFString, 0, min(count, maximum), &result) == .success,
    let values = result as? [AnyObject]
  else { return [] }
  let elements = values.compactMap { axElement($0) }
  return elements.count == values.count ? elements : []
}
private func frontmostWindow() -> (NSRunningApplication, AXUIElement, AXUIElement)? {
  guard withinAXBudget(), AXIsProcessTrusted(), let application = NSWorkspace.shared.frontmostApplication,
    application.processIdentifier > 0, application.bundleIdentifier != nil, application.launchDate != nil
  else { return nil }
  let app = AXUIElementCreateApplication(application.processIdentifier)
  guard prepareAXReference(app),
    let window = axElement(axAttribute(app, kAXFocusedWindowAttribute)), axString(window, kAXRoleAttribute) == kAXWindowRole
  else { return nil }
  return (application, app, window)
}

func currentAXContext() -> [String: Any]? {
  let previous = axDeadline
  axDeadline = ProcessInfo.processInfo.systemUptime + 1.5
  defer { axDeadline = previous }
  guard let (application, _, window) = frontmostWindow() else { return nil }
  return frontmostMetadata(application, window)
}

func sameAXContext(_ expected: [String: Any]) -> Bool {
  guard let actual = currentAXContext() else { return false }
  return equalJSON(expected, actual)
}
private func frontmostMetadata(_ application: NSRunningApplication, _ window: AXUIElement) -> [String: Any]? {
  guard let frame = axFrame(window), let bundle = application.bundleIdentifier, let launched = application.launchDate else { return nil }
  return ["pid": Int(application.processIdentifier), "bundleID": bundle,
    "startedAtMs": Int64((launched.timeIntervalSince1970 * 1000).rounded()),
    "window": ["index": 0, "role": "AXWindow", "label": axLabel(window), "frame": rectangle(frame)]]
}

func captureAXMetadata(displayBounds: CGRect) -> [String: Any] {
  axDeadline = ProcessInfo.processInfo.systemUptime + 3
  defer { axDeadline = nil }
  guard let (application, app, window) = frontmostWindow(), let frame = axFrame(window),
    displayBounds.contains(frame), let frontmost = frontmostMetadata(application, window) else {
    return ["frontmost": NSNull(), "targets": [], "metadataOnly": true, "completeTree": false]
  }
  let focused = axElement(axAttribute(app, kAXFocusedUIElementAttribute))
  var targets: [[String: Any]] = [], visited: [AXUIElement] = []
  let maximumNodes = 96, maximumTargets = 64, maximumDepth = 8
  func append(_ element: AXUIElement, locator: [String: Any]) {
    guard targets.count < maximumTargets, !secureElement(element), let targetFrame = axFrame(element),
      displayBounds.contains(targetFrame), frame.contains(targetFrame), axBoolean(element, kAXEnabledAttribute) == true
    else { return }
    let role = axString(element, kAXRoleAttribute)
    if role.isEmpty { return }
    let subrole = axString(element, kAXSubroleAttribute)
    targets.append(["id": "ax-" + String(targets.count), "role": role,
      "subrole": subrole.isEmpty ? NSNull() : subrole as Any, "label": axLabel(element),
      "frame": rectangle(targetFrame), "path": locator, "enabled": true, "protected": false,
      "focused": focused.map { CFEqual($0, element) } ?? false])
  }
  // Include the current focus without a large tree traversal. Its locator is
  // re-resolved through the same public focused-element getter during input.
  if let focused = focused {
    append(focused, locator: ["kind": "focused", "indices": []])
  }
  var queue: [(AXUIElement, [Int])] = [(window, [])]
  while withinAXBudget() && !queue.isEmpty && visited.count < maximumNodes && targets.count < maximumTargets {
    let (element, indices) = queue.removeFirst()
    if visited.contains(where: { CFEqual($0, element) }) { continue }
    visited.append(element)
    if !secureElement(element) && !(focused.map { CFEqual($0, element) } ?? false) {
      append(element, locator: ["kind": "window_children", "indices": indices])
    }
    if secureElement(element) || indices.count >= maximumDepth { continue }
    for (index, child) in children(element, maximum: min(16, maximumNodes - visited.count)).enumerated() {
      queue.append((child, indices + [index]))
    }
  }
  guard let (lastApplication, _, lastWindow) = frontmostWindow(),
    let last = frontmostMetadata(lastApplication, lastWindow), equalJSON(frontmost, last)
  else { return ["frontmost": NSNull(), "targets": [], "metadataOnly": true, "completeTree": false] }
  return ["frontmost": frontmost, "targets": targets, "metadataOnly": true, "completeTree": false]
}

private func equalJSON(_ first: Any, _ second: Any) -> Bool {
  guard JSONSerialization.isValidJSONObject(first), JSONSerialization.isValidJSONObject(second),
    let a = try? JSONSerialization.data(withJSONObject: first, options: [.sortedKeys]),
    let b = try? JSONSerialization.data(withJSONObject: second, options: [.sortedKeys])
  else { return false }
  return a == b
}

// Called inside the native input process immediately before ordinary CGEvents.
// No caller-supplied coordinate or AX action can bypass this metadata check.
func revalidateAXTarget(_ proof: [String: Any], requireFocus: Bool, displayBounds: CGRect) -> (CGPoint?, String?) {
  axDeadline = ProcessInfo.processInfo.systemUptime + 1.5
  defer { axDeadline = nil }
  guard let expectedFrontmost = proof["frontmost"] as? [String: Any],
    let expectedTarget = proof["target"] as? [String: Any],
    let locator = expectedTarget["path"] as? [String: Any], let kind = locator["kind"] as? String,
    let indices = locator["indices"] as? [Int], indices.count <= 8,
    let (application, app, window) = frontmostWindow(), let current = frontmostMetadata(application, window),
    equalJSON(expectedFrontmost, current)
  else { return (nil, "The observed frontmost application or window changed.") }
  var target: AXUIElement
  if kind == "focused" && indices.isEmpty {
    guard let element = axElement(axAttribute(app, kAXFocusedUIElementAttribute)) else { return (nil, "The observed focus is unavailable.") }
    target = element
  } else if kind == "window_children" {
    target = window
    for index in indices {
      guard index >= 0 && index < 16 else { return (nil, "The observed element path is invalid.") }
      let values = children(target, maximum: index + 1)
      guard values.indices.contains(index) else { return (nil, "The observed element path changed.") }
      target = values[index]
    }
  } else { return (nil, "The observed element locator is unsupported.") }
  guard !secureElement(target), let frame = axFrame(target), displayBounds.contains(frame),
    axBoolean(target, kAXEnabledAttribute) == true,
    expectedTarget["role"] as? String == axString(target, kAXRoleAttribute),
    (expectedTarget["subrole"] as? String ?? "") == axString(target, kAXSubroleAttribute),
    expectedTarget["label"] as? String == axLabel(target),
    let expectedFrame = expectedTarget["frame"], equalJSON(expectedFrame, rectangle(frame))
  else { return (nil, "The observed element role, label, frame or availability changed.") }
  if requireFocus {
    guard let focused = axElement(axAttribute(app, kAXFocusedUIElementAttribute)), CFEqual(focused, target) else {
      return (nil, "Keyboard input requires the same observed focused element.")
    }
  }
  guard let (lastApplication, _, lastWindow) = frontmostWindow(),
    let last = frontmostMetadata(lastApplication, lastWindow), equalJSON(expectedFrontmost, last)
  else { return (nil, "The frontmost application or window changed during target validation.") }
  return (CGPoint(x: frame.midX, y: frame.midY), nil)
}
