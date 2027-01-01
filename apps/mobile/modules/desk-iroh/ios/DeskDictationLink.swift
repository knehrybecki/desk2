import Foundation

/// Private one-shot link. An external URL must never be able to turn on the microphone.
public enum DeskDictationLink {
  static let ready = Notification.Name("DeskDictationReady")
  private static let lock = NSLock()
  private static var requested: Date?

  public static func request() {
    lock.withLock { requested = Date() }
    NotificationCenter.default.post(name: ready, object: nil)
  }

  // On cold launch perform() can precede both the module and its JS listener.
  static func take() -> String? {
    lock.withLock {
      defer { requested = nil }
      guard let requested, (-30...0).contains(requested.timeIntervalSinceNow) else { return nil }
      return "desk://dictate"
    }
  }
}
