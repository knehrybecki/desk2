import Foundation

/// One native client plus the requests currently using it, so it is freed only after the last of them.
final class ClientEntry {
  let ptr: OpaquePointer
  private let free: (OpaquePointer) -> Void
  private let lock = NSLock()
  private var inflight = 0
  private var retired = false
  init(_ ptr: OpaquePointer, free: @escaping (OpaquePointer) -> Void) {
    self.ptr = ptr
    self.free = free
  }

  func begin() {
    lock.lock()
    inflight += 1
    lock.unlock()
  }

  func end() {
    lock.lock()
    inflight -= 1
    let last = retired && inflight == 0
    lock.unlock()
    if last { free(ptr) }
  }

  /// Frees the client now, or leaves it to the last request. Never waits for a request: to a silent
  /// computer it takes minutes. Called once, after the registry has let go of the handle.
  func retire() {
    lock.lock()
    retired = true
    let idle = inflight == 0
    lock.unlock()
    if idle { free(ptr) }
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
    for entry in all { entry.retire() }
  }

  var count: Int {
    lock.lock()
    defer { lock.unlock() }
    return clients.count
  }
}
