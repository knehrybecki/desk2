import ExpoModulesCore
import DeskIrohC
import UIKit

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
  private let audioLock = NSLock()
  private var activeAudio: CallAudioEngine?
  private var dictationObserver: NSObjectProtocol?
  private var replies = Set<UIBackgroundTaskIdentifier>()

  public func definition() -> ModuleDefinition {
    Name("DeskIroh")
    Events("onCallAudioEvent", "onCallAudioLevel", "onDictationLink")

    OnCreate {
      self.dictationObserver = NotificationCenter.default.addObserver(forName: DeskDictationLink.ready, object: nil, queue: .main) { [weak self] _ in
        self?.sendEvent("onDictationLink", [:])
      }
    }
    Function("takeDictationLink") { DeskDictationLink.take() }

    // Expo completes the notification callback before JS has dialed the computer.
    AsyncFunction("beginNoticeReply") { () -> String in
      var task = UIBackgroundTaskIdentifier.invalid
      task = UIApplication.shared.beginBackgroundTask(withName: "Desk reply") { [weak self] in
        self?.endReply(task)
      }
      if task != .invalid { self.replies.insert(task) }
      return String(task.rawValue)
    }.runOnQueue(.main)

    AsyncFunction("endNoticeReply") { (id: String) in
      if let raw = Int(id) { self.endReply(UIBackgroundTaskIdentifier(rawValue: raw)) }
    }.runOnQueue(.main)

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

    /// For the extension that writes the name of the computer over a notification (`native/notices`).
    Function("setNoticeNames") { (json: String) in
      guard let id = Bundle.main.bundleIdentifier, let shared = UserDefaults(suiteName: "group.\(id)") else { return }
      let names = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: String] ?? [:]
      if names.isEmpty { shared.removeObject(forKey: "noticeNames") } else { shared.set(names, forKey: "noticeNames") }
    }

    AsyncFunction("startCallAudio") { (handle: Int, callId: String, speaker: Bool, phoneEars: Bool) -> Bool in
      self.stopActiveAudio()
      let entry = self.registry.acquire(handle)
      guard let entry else { throw DeskIrohError("not connected") }
      defer { entry.end() }
      var err: UnsafeMutablePointer<CChar>?
      guard let stream = desk_iroh_audio_open(entry.ptr, callId, &err) else {
        throw DeskIrohError(Self.take(err))
      }
      let engine = CallAudioEngine(
        stream: stream,
        speaker: speaker,
        phoneEars: phoneEars,
        onEvent: { [weak self] json in self?.sendEvent("onCallAudioEvent", ["json": json]) },
        onLevel: { [weak self] level, source in self?.sendEvent("onCallAudioLevel", ["level": level, "source": source]) }
      )
      do {
        try engine.start()
        self.audioLock.withLock { self.activeAudio = engine }
        return true
      } catch {
        engine.stop()
        throw DeskIrohError(error.localizedDescription)
      }
    }.runOnQueue(requestQueue)

    Function("setCallAudioSpeaker") { (speaker: Bool) in
      self.audioLock.withLock { self.activeAudio }?.setSpeaker(speaker)
    }

    Function("setCallAudioMuted") { (muted: Bool) in
      self.audioLock.withLock { self.activeAudio }?.setMuted(muted)
    }

    Function("bargeInCallAudio") {
      self.audioLock.withLock { self.activeAudio }?.bargeIn()
    }

    AsyncFunction("stopCallAudio") {
      self.stopActiveAudio()
    }.runOnQueue(queue)

    OnDestroy {
      if let observer = self.dictationObserver { NotificationCenter.default.removeObserver(observer) }
      DispatchQueue.main.async { self.replies.forEach { self.endReply($0) } }
      self.stopActiveAudio()
      self.registry.destroyAll()
    }
  }

  private func endReply(_ task: UIBackgroundTaskIdentifier) {
    if replies.remove(task) != nil { UIApplication.shared.endBackgroundTask(task) }
  }

  private func stopActiveAudio() {
    let existing = audioLock.withLock { () -> CallAudioEngine? in
      let cur = activeAudio
      activeAudio = nil
      return cur
    }
    existing?.stop()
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
