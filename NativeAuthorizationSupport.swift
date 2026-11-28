import Foundation
import Darwin

// A one-use claim must be issued by the still-live controller epoch. A stale
// file alone never grants input, and another helper cannot reuse this claim.
final class NativeInputAuthorization {
  private var descriptor: Int32 = -1
  deinit { if descriptor >= 0 { close(descriptor) } }
  private func wait(_ events: Int16, until deadline: TimeInterval) -> Bool {
    let remaining = deadline - ProcessInfo.processInfo.systemUptime
    guard remaining > 0 else { return false }
    var item = pollfd(fd: descriptor, events: events, revents: 0)
    let result = poll(&item, 1, Int32(min(500, max(1, remaining * 1000))))
    return result == 1 && item.revents & events != 0 && item.revents & Int16(POLLERR | POLLHUP | POLLNVAL) == 0
  }
  init?(_ request: NativeActionRequest) {
    var established = false
    defer { if !established && descriptor >= 0 { close(descriptor); descriptor = -1 } }
    guard actionAuthorizationIsLive(request), request.controlSocket.utf8.count < 104 else { return nil }
    descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
    guard descriptor >= 0 else { return nil }
    var noSignal: Int32 = 1
    guard setsockopt(descriptor, SOL_SOCKET, SO_NOSIGPIPE, &noSignal, socklen_t(MemoryLayout<Int32>.size)) == 0 else { return nil }
    let flags = fcntl(descriptor, F_GETFL)
    guard flags >= 0, fcntl(descriptor, F_SETFL, flags | O_NONBLOCK) == 0 else { return nil }
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
    let path = Array(request.controlSocket.utf8) + [0]
    withUnsafeMutableBytes(of: &address.sun_path) { raw in raw.copyBytes(from: path) }
    let status = withUnsafePointer(to: &address) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    }
    let deadline = ProcessInfo.processInfo.systemUptime + 0.5
    if status != 0 {
      guard errno == EINPROGRESS, wait(Int16(POLLOUT), until: deadline) else { return nil }
      var failure: Int32 = 0, size = socklen_t(MemoryLayout<Int32>.size)
      guard getsockopt(descriptor, SOL_SOCKET, SO_ERROR, &failure, &size) == 0, failure == 0 else { return nil }
    }
    var uid = uid_t(0), gid = gid_t(0), peer = pid_t(0), peerSize = socklen_t(MemoryLayout<pid_t>.size)
    guard getpeereid(descriptor, &uid, &gid) == 0, uid == getuid(),
      getsockopt(descriptor, SOL_LOCAL, LOCAL_PEERPID, &peer, &peerSize) == 0, peer == request.ownerPID
    else { return nil }
    let claim: [String: Any] = ["nonce": request.nonce, "bodySHA256": request.bodySHA256,
      "epoch": request.epoch, "ownerPID": request.ownerPID]
    guard var bytes = try? JSONSerialization.data(withJSONObject: claim), bytes.count < 512 else { return nil }
    bytes.append(10)
    var written = 0
    while written < bytes.count {
      guard wait(Int16(POLLOUT), until: deadline) else { return nil }
      let count = bytes.withUnsafeBytes { raw in send(descriptor, raw.baseAddress!.advanced(by: written), bytes.count - written, 0) }
      guard count > 0 else { return nil }; written += count
    }
    var received = Data(), buffer = [UInt8](repeating: 0, count: 512)
    while !received.contains(10) && received.count < 512 {
      guard wait(Int16(POLLIN), until: deadline) else { return nil }
      let count = recv(descriptor, &buffer, min(buffer.count, 512 - received.count), 0)
      guard count > 0 else { return nil }; received.append(contentsOf: buffer.prefix(count))
    }
    guard received.last == 10, received.dropLast().contains(10) == false,
      let response = (try? JSONSerialization.jsonObject(with: received.dropLast())) as? [String: Any],
      Set(response.keys) == Set(["granted", "nonce", "epoch", "bodySHA256"]),
      response["granted"] as? Bool == true, response["nonce"] as? String == request.nonce,
      response["epoch"] as? String == request.epoch, response["bodySHA256"] as? String == request.bodySHA256,
      isLive(), actionAuthorizationIsLive(request)
    else { return nil }
    established = true
  }
  func isLive() -> Bool {
    guard descriptor >= 0 else { return false }
    var item = pollfd(fd: descriptor, events: Int16(POLLIN | POLLHUP | POLLERR), revents: 0)
    guard poll(&item, 1, 0) == 0 else { return false }
    return true
  }
}
