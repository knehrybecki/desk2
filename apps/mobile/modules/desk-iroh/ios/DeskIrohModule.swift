import ExpoModulesCore
import DeskIrohC

/// Swift side of the iroh client: calls the Rust staticlib through its C ABI
/// (native/desk-iroh/desk_iroh.h). The Rust calls block, so every async
/// function runs on a background queue. Every `connect` makes its own client
/// and returns a handle; `request` and `close` take that handle, so two
/// transports never share (or close) each other's connection.
public class DeskIrohModule: Module {
  private let registry = ClientRegistry(free: { desk_iroh_close($0) })
  /// Concurrent: dialing a silent computer takes 30 s, and the way to another one must not wait for it.
  private let queue = DispatchQueue(label: "desk.iroh", qos: .userInitiated, attributes: .concurrent)
  /// Requests run concurrently: a long callSay must not block callEnd, approvals or polling.
  private let requestQueue = DispatchQueue(label: "desk.iroh.request", qos: .userInitiated, attributes: .concurrent)

  public func definition() -> ModuleDefinition {
    Name("DeskIroh")

    Function("generateSecretKey") { () -> String in
      guard let p = desk_iroh_generate_key() else { return "" }
      defer { desk_iroh_free_string(p) }
      return String(cString: p)
    }

    AsyncFunction("publicId") { (secretKeyHex: String) -> String in
      var err: UnsafeMutablePointer<CChar>?
      guard let p = desk_iroh_public_id(secretKeyHex, &err) else {
        throw DeskIrohError(Self.take(err))
      }
      defer { desk_iroh_free_string(p) }
      return String(cString: p)
    }.runOnQueue(queue)

    AsyncFunction("connect") { (secretKeyHex: String, node: String, relay: String?, addrs: [String], _: Bool) -> Int in
      // The last one asks for a fresh client; here every connect makes one.
      var err: UnsafeMutablePointer<CChar>?
      let client = desk_iroh_connect(secretKeyHex, node, relay, addrs.joined(separator: ","), &err)
      guard let client else { throw DeskIrohError(Self.take(err)) }
      // Nil: the module was destroyed while this dialed, and the client was freed.
      guard let handle = self.registry.register(client) else { throw DeskIrohError("closed") }
      return handle
    }.runOnQueue(queue)

    AsyncFunction("request") { (handle: Int, json: String) -> String in
      let entry = self.registry.acquire(handle)
      guard let entry else { throw DeskIrohError("not connected") }
      defer { entry.end() }
      var err: UnsafeMutablePointer<CChar>?
      guard let p = desk_iroh_request(entry.ptr, json, &err) else {
        throw DeskIrohError(Self.take(err))
      }
      defer { desk_iroh_free_string(p) }
      return String(cString: p)
    }.runOnQueue(requestQueue)

    AsyncFunction("close") { (handle: Int) in
      self.registry.remove(handle)?.retire()
    }.runOnQueue(queue)

    AsyncFunction("wake") { (mac: String, targets: [String]) in
      var err: UnsafeMutablePointer<CChar>?
      guard desk_iroh_wake(mac, targets.joined(separator: ","), &err) else {
        throw DeskIrohError(Self.take(err))
      }
    }.runOnQueue(requestQueue)

    OnDestroy {
      self.registry.destroyAll()
    }
  }

  private static func take(_ err: UnsafeMutablePointer<CChar>?) -> String {
    guard let err else { return "unknown error" }
    defer { desk_iroh_free_string(err) }
    return String(cString: err)
  }
}

final class DeskIrohError: Exception, @unchecked Sendable {
  private let text: String
  init(_ text: String) {
    self.text = text
    super.init()
  }
  override var reason: String { text }
}
