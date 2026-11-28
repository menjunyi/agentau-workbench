import Foundation
import Darwin

struct CaptureProcessResult {
  var spawnAttempted = false
  var childPID: Int32? = nil
  var spawnErrorDomain: String? = nil
  var spawnErrorCode: Int? = nil
  var timedOut = false
  var reaped = false
  var exitStatus: Int32? = nil
  var terminationReason: String? = nil
  var stderrBytes = 0
  var stderrPrefix = Data()
  var elapsedMs = 0

  var failureStage: String? {
    if spawnErrorDomain != nil { return "capture_spawn_failed" }
    if timedOut { return "capture_timed_out" }
    if exitStatus != 0 || !reaped { return "capture_exit_failed" }
    return nil
  }
  func evidence(redacting path: String) -> [String: Any] {
    var value: [String: Any] = [
      "timedOut": timedOut, "childReaped": reaped,
      "captureExecutable": "/usr/sbin/screencapture", "spawnAttempted": spawnAttempted,
      "childStarted": childPID != nil,
      "stderrBytes": stderrBytes, "stderrPrefixBytes": stderrPrefix.count,
      "stderrTruncated": stderrBytes > stderrPrefix.count, "stderrCountCapped": stderrBytes >= 16777216,
      "stderrPrefix": String(decoding: stderrPrefix, as: UTF8.self)
        .replacingOccurrences(of: path, with: "<capture-output>"),
      "elapsedMs": max(0, min(elapsedMs, 120000)),
    ]
    if let code = spawnErrorCode { value["spawnErrorCode"] = code }
    if let pid = childPID { value["childPID"] = pid }
    if let domain = spawnErrorDomain { value["spawnErrorDomain"] = domain }
    if let status = exitStatus { value["exitStatus"] = status }
    if let reason = terminationReason { value["terminationReason"] = reason }
    return value
  }
}

// The app invokes only this fixed child. The unit executable never invokes it.
func runScreenCapture(output: String, timeout: TimeInterval = 10) -> CaptureProcessResult {
  let started = DispatchTime.now().uptimeNanoseconds
  let process = Process()
  process.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
  process.arguments = ["-x", "-D", "1", "-t", "png", output]
  process.standardOutput = FileHandle.nullDevice
  let pipe = Pipe()
  process.standardError = pipe
  let completed = DispatchSemaphore(value: 0)
  process.terminationHandler = { _ in completed.signal() }
  var result = CaptureProcessResult()
  defer {
    try? pipe.fileHandleForReading.close()
    try? pipe.fileHandleForWriting.close()
  }
  let fd = pipe.fileHandleForReading.fileDescriptor
  let flags = fcntl(fd, F_GETFL)
  guard flags >= 0 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0 else {
    result.spawnErrorDomain = NSPOSIXErrorDomain
    result.spawnErrorCode = Int(errno)
    return result
  }
  func drain() {
    var bytes = [UInt8](repeating: 0, count: 1024)
    // A fixed capture utility is expected to emit only a short diagnostic.
    // Bound each drain as well as retained bytes, even if a child emits more.
    for _ in 0..<64 {
      let n = read(fd, &bytes, bytes.count)
      if n <= 0 { break }
      result.stderrBytes = min(16777216, result.stderrBytes + n)
      let room = max(0, 2048 - result.stderrPrefix.count)
      if room > 0 { result.stderrPrefix.append(contentsOf: bytes.prefix(min(room, n))) }
    }
  }
  result.spawnAttempted = true
  do { try process.run(); result.childPID = process.processIdentifier }
  catch {
    let error = error as NSError
    result.spawnErrorDomain = error.domain
    result.spawnErrorCode = error.code
    result.elapsedMs = Int((DispatchTime.now().uptimeNanoseconds - started) / 1000000)
    return result
  }
  try? pipe.fileHandleForWriting.close()
  let deadline = DispatchTime.now().uptimeNanoseconds + UInt64(max(0.1, min(timeout, 30)) * 1000000000)
  while true {
    drain()
    if completed.wait(timeout: .now() + 0.025) == .success { result.reaped = true; break }
    if DispatchTime.now().uptimeNanoseconds >= deadline {
      result.timedOut = true
      // Only the Process object created above can receive these cleanup signals.
      if process.isRunning { process.terminate() }
      if completed.wait(timeout: .now() + 0.5) == .success { result.reaped = true }
      else if process.isRunning {
        _ = kill(process.processIdentifier, SIGKILL)
        result.reaped = completed.wait(timeout: .now() + 0.5) == .success
      }
      break
    }
  }
  drain()
  if result.reaped {
    result.exitStatus = process.terminationStatus
    result.terminationReason = process.terminationReason == .exit ? "exit" : "signal"
  }
  result.elapsedMs = Int((DispatchTime.now().uptimeNanoseconds - started) / 1000000)
  return result
}

func captureFailureMessage(_ stage: String) -> String {
  switch stage {
  case "capture_spawn_failed": return "The screen capture command could not start."
  case "capture_timed_out": return "The screen capture command timed out."
  case "capture_exit_failed": return "The screen capture command exited without a successful result."
  case "capture_file_unavailable": return "The screen capture command did not produce a readable regular image file."
  case "capture_file_read_failed": return "The captured image bytes could not be read."
  case "image_decode_failed": return "The captured file could not be decoded as an image."
  case "pixel_decode_failed": return "The decoded image did not provide usable pixels."
  default: return "The observation could not be completed."
  }
}
