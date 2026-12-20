import Foundation

/// One native client plus the requests currently using it, so closing waits for them.
final class ClientEntry {
  let ptr: OpaquePointer
  private let free: (OpaquePointer) -> Void
  private let cond = NSCondition()
  private var inflight = 0
  init(_ ptr: OpaquePointer, free: @escaping (OpaquePointer) -> Void) {
    self.ptr = ptr
    self.free = free
  }

  func begin() {
    cond.lock()
    inflight += 1
    cond.unlock()
  }

  func end() {
    cond.lock()
    inflight -= 1
    cond.broadcast()
    cond.unlock()
  }

  /// Blocks until no request uses the client (a request ends within the 30 s Rust timeout), then frees it.
  func closeWhenIdle() {
    cond.lock()
    while inflight > 0 { cond.wait() }
    cond.unlock()
    free(ptr)
  }
}

/// The open clients by handle. Kept apart from the Expo module so the lifetime rules are
/// testable without the native library (see tests/RegistryTests.swift).
final class ClientRegistry {
  private let lock = NSLock()
  private var clients: [Int: ClientEntry] = [:]
  private var nextHandle = 1
  private var destroyed = false
  private let free: (OpaquePointer) -> Void

  init(free: @escaping (OpaquePointer) -> Void) { self.free = free }

  /// Registers a freshly dialed client. After `destroyAll` nothing may be registered any more:
  /// a connect that was still dialing when the module went away frees its client instead
  /// (nil), so it is never left without an owner.
  func register(_ ptr: OpaquePointer) -> Int? {
    lock.lock()
    if destroyed {
      lock.unlock()
      free(ptr)
      return nil
    }
    let handle = nextHandle
    nextHandle += 1
    clients[handle] = ClientEntry(ptr, free: free)
    lock.unlock()
    return handle
  }

  /// The client for a request, already counted as in use (the caller ends it).
  func acquire(_ handle: Int) -> ClientEntry? {
    lock.lock()
    defer { lock.unlock() }
    let entry = clients[handle]
    entry?.begin()
    return entry
  }

  func remove(_ handle: Int) -> ClientEntry? {
    lock.lock()
    defer { lock.unlock() }
    return clients.removeValue(forKey: handle)
  }

  /// The module is being destroyed: closes every client and refuses later registrations.
  func destroyAll() {
    lock.lock()
    destroyed = true
    let all = Array(clients.values)
    clients.removeAll()
    lock.unlock()
    for entry in all { entry.closeWhenIdle() }
  }

  var count: Int {
    lock.lock()
    defer { lock.unlock() }
    return clients.count
  }
}
