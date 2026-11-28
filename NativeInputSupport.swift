import Foundation
import CoreGraphics
import CryptoKit
import Darwin

struct NativeActionRequest {
  let body: [String: Any]
  let bodySHA256: String
  let authorizationFile: String
  let nonce: String
  let controlSocket: String
  let epoch: String
  let ownerPID: Int32
  let action: String
  let proof: [String: Any]
}
private func fields(_ object: [String: Any], _ expected: [String]) -> Bool {
  return Set(object.keys) == Set(expected)
}
private func finiteNumber(_ value: Any?) -> Double? {
  guard let value = value as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(), value.doubleValue.isFinite else { return nil }
  return value.doubleValue
}
private func boundedText(_ value: Any?, maximum: Int, allowEmpty: Bool = false) -> String? {
  guard let value = value as? String, value.utf16.count <= maximum, !value.contains("\0"), allowEmpty || !value.isEmpty else { return nil }
  return value
}
func parseNativeAction(_ envelope: [String: Any], uptimeMs: Double) -> NativeActionRequest? {
  guard fields(envelope, ["version", "bodyJSON", "authorizationFile", "nonce", "controlSocket", "epoch", "ownerPID"]),
    envelope["version"] as? Int == 1,
    let bodyJSON = boundedText(envelope["bodyJSON"], maximum: 65536),
    let data = bodyJSON.data(using: .utf8), data.count <= 131072,
    let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
    let action = body["action"] as? String,
    let observation = boundedText(body["observationID"], maximum: 64), UUID(uuidString: observation) != nil,
    let target = boundedText(body["targetID"], maximum: 68), target.hasPrefix("ax-"),
    let proof = body["requiredCurrentMetadata"] as? [String: Any],
    fields(proof, ["version", "observationID", "capturedAtUptimeMs", "display", "frontmost", "targets", "focusedTargetID"]),
    proof["version"] as? Int == 1, proof["observationID"] as? String == observation,
    let captured = finiteNumber(proof["capturedAtUptimeMs"]), captured >= 0,
    uptimeMs.isFinite, uptimeMs >= captured, uptimeMs - captured <= 120000,
    proof["frontmost"] is [String: Any], proof["display"] is [String: Any],
    let targets = proof["targets"] as? [[String: Any]], (1...2).contains(targets.count),
    targets.first?["id"] as? String == target,
    let path = boundedText(envelope["authorizationFile"], maximum: 4096), path.hasPrefix("/"),
    URL(fileURLWithPath: path).deletingLastPathComponent().deletingLastPathComponent().lastPathComponent == "native-actions",
    let nonce = boundedText(envelope["nonce"], maximum: 64), nonce.utf8.count == 64,
    nonce.allSatisfy({ $0.isHexDigit && !$0.isUppercase }),
    URL(fileURLWithPath: path).lastPathComponent == nonce + ".json",
    let socket = boundedText(envelope["controlSocket"], maximum: 100), socket.hasPrefix("/"),
    URL(fileURLWithPath: socket).deletingLastPathComponent() == URL(fileURLWithPath: path).deletingLastPathComponent(),
    let epoch = boundedText(envelope["epoch"], maximum: 32), epoch.utf8.count == 16,
    epoch.allSatisfy({ $0.isHexDigit }), URL(fileURLWithPath: path).deletingLastPathComponent().lastPathComponent == epoch,
    URL(fileURLWithPath: socket).lastPathComponent == "s",
    let owner = finiteNumber(envelope["ownerPID"]), owner.rounded() == owner, owner > 1, owner <= Double(Int32.max)
  else { return nil }
  let extra: [String]
  switch action {
  case "click", "double_click", "move": extra = []
  case "drag":
    guard let end = body["endTargetID"] as? String, targets.contains(where: { $0["id"] as? String == end }) else { return nil }
    extra = ["endTargetID"]
  case "type":
    guard boundedText(body["text"], maximum: 4096) != nil, proof["focusedTargetID"] as? String == target else { return nil }
    extra = ["text"]
  case "key":
    guard let key = boundedText(body["key"], maximum: 64), keyboardChord(key) != nil,
      proof["focusedTargetID"] as? String == target else { return nil }
    extra = ["key"]
  case "scroll":
    guard let amount = finiteNumber(body["amount"]), amount.rounded() == amount, amount != 0, abs(amount) <= 1000 else { return nil }
    extra = ["amount"]
  default: return nil
  }
  guard fields(body, ["action", "observationID", "targetID", "requiredCurrentMetadata"] + extra) else { return nil }
  return NativeActionRequest(body: body, bodySHA256: SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined(),
    authorizationFile: path, nonce: nonce, controlSocket: socket, epoch: epoch, ownerPID: Int32(owner), action: action, proof: proof)
}

func keyboardChord(_ value: String) -> (CGKeyCode, CGEventFlags)? {
  let parts = value.lowercased().split(separator: "+", omittingEmptySubsequences: false).map(String.init)
  let codes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11,
    "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21,
    "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29, "o": 31, "u": 32, "i": 34, "p": 35,
    "l": 37, "j": 38, "k": 40, "n": 45, "m": 46, "return": 36, "enter": 36, "tab": 48,
    "space": 49, "escape": 53, "backspace": 51, "delete": 117, "left": 123, "right": 124,
    "down": 125, "up": 126, "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
  ]
  guard let key = parts.last, let code = codes[key], parts.count <= 5 else { return nil }
  var flags: CGEventFlags = [], seen = Set<String>()
  for modifier in parts.dropLast() {
    let canonical: String, flag: CGEventFlags
    switch modifier {
    case "cmd", "command": canonical = "command"; flag = .maskCommand
    case "ctrl", "control": canonical = "control"; flag = .maskControl
    case "alt", "option": canonical = "option"; flag = .maskAlternate
    case "shift": canonical = "shift"; flag = .maskShift
    default: return nil
    }
    guard seen.insert(canonical).inserted else { return nil }
    flags.insert(flag)
  }
  return (code, flags)
}

// Exact owner-only, no-follow authorization. Stop unlinks it; input never
// retries or resurrects an already opened/removed authorization.
func actionAuthorizationIsLive(_ request: NativeActionRequest) -> Bool {
  let url = URL(fileURLWithPath: request.authorizationFile)
  let components = (request.authorizationFile as NSString).pathComponents
  guard components.count > 2, components.first == "/", !components.contains("."), !components.contains(".."),
    "/" + components.dropFirst().joined(separator: "/") == request.authorizationFile else { return false }
  var descriptors: [Int32] = [], chain: [(Int32, String, Int32, stat)] = []
  defer { for descriptor in descriptors.reversed() { close(descriptor) } }
  let root = open("/", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
  guard root >= 0 else { return false }
  descriptors.append(root)
  var parent = root
  for component in components.dropFirst().dropLast() {
    let descriptor = openat(parent, component, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
    guard descriptor >= 0 else { return false }
    descriptors.append(descriptor)
    var value = stat()
    guard fstat(descriptor, &value) == 0, value.st_mode & S_IFMT == S_IFDIR else { return false }
    chain.append((parent, component, descriptor, value)); parent = descriptor
  }
  var directory = stat()
  guard fstat(parent, &directory) == 0, directory.st_uid == getuid(), directory.st_mode & 0o077 == 0 else { return false }
  let descriptor = openat(parent, url.lastPathComponent, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
  guard descriptor >= 0 else { return false }
  descriptors.append(descriptor)
  var before = stat()
  guard fstat(descriptor, &before) == 0, before.st_mode & S_IFMT == S_IFREG, before.st_uid == getuid(),
    before.st_mode & 0o077 == 0, before.st_nlink == 1, before.st_size > 0, before.st_size <= 512 else { return false }
  for (ancestor, component, _, expected) in chain {
    var current = stat()
    guard fstatat(ancestor, component, &current, AT_SYMLINK_NOFOLLOW) == 0,
      current.st_dev == expected.st_dev, current.st_ino == expected.st_ino,
      current.st_mode & S_IFMT == S_IFDIR else { return false }
  }
  var bytes = [UInt8](repeating: 0, count: Int(before.st_size))
  let count = read(descriptor, &bytes, bytes.count)
  var after = stat(), linked = stat()
  guard count == bytes.count, fstat(descriptor, &after) == 0,
    fstatat(parent, url.lastPathComponent, &linked, AT_SYMLINK_NOFOLLOW) == 0,
    after.st_nlink == 1, after.st_size == before.st_size,
    after.st_mtimespec.tv_sec == before.st_mtimespec.tv_sec,
    after.st_mtimespec.tv_nsec == before.st_mtimespec.tv_nsec,
    linked.st_dev == before.st_dev, linked.st_ino == before.st_ino,
    let receipt = (try? JSONSerialization.jsonObject(with: Data(bytes))) as? [String: Any],
    fields(receipt, ["version", "nonce", "bodySHA256", "controlSocket", "epoch", "ownerPID"]), receipt["version"] as? Int == 1,
    receipt["nonce"] as? String == request.nonce, receipt["bodySHA256"] as? String == request.bodySHA256,
    receipt["controlSocket"] as? String == request.controlSocket, receipt["epoch"] as? String == request.epoch,
    receipt["ownerPID"] as? Int32 == request.ownerPID
  else { return false }
  return true
}
