import ExpoModulesCore
import AVFoundation
import CallKit
import PushKit

/// Native iOS CallKit + PushKit VoIP integration with local ringtone fallback.
/// Push payloads carry only wake metadata (ringId / agent); call audio & transcripts
/// always flow over the encrypted P2P iroh tunnel directly with the user's Mac.
public class DeskCallsModule: Module {
  private var player: AVAudioPlayer?
  private var timeout: Timer?
  private var callDelegate: DeskCallKitDelegate?
  private var voipRegistry: PKPushRegistry?
  private var lastVoipToken: String?

  public func definition() -> ModuleDefinition {
    Name("DeskCalls")
    Events("onVoipToken", "onCallAnswered", "onCallEnded")

    AsyncFunction("registerVoipPush") { () -> String? in
      let delegate = self.ensureDelegate()
      if self.voipRegistry == nil {
        let registry = PKPushRegistry(queue: DispatchQueue.main)
        registry.delegate = delegate
        registry.desiredPushTypes = [.voIP]
        self.voipRegistry = registry
      }
      return self.lastVoipToken
    }.runOnQueue(.main)

    AsyncFunction("reportIncomingCall") { (id: String, title: String, body: String) -> String in
      let delegate = self.ensureDelegate()
      return delegate.reportIncoming(id: id, title: title, body: body)
    }.runOnQueue(.main)

    AsyncFunction("endNativeCall") { (id: String) in
      self.callDelegate?.endCall(id: id)
    }.runOnQueue(.main)

    AsyncFunction("startRing") {
      self.stop()
      try AVAudioSession.sharedInstance().setCategory(.ambient, options: [.mixWithOthers])
      self.player = try AVAudioPlayer(data: Self.tone())
      self.player?.numberOfLoops = -1
      self.player?.play()
      self.timeout = Timer.scheduledTimer(withTimeInterval: 60, repeats: false) { [weak self] _ in self?.stop() }
    }.runOnQueue(.main)

    AsyncFunction("stopRing") { self.stop() }.runOnQueue(.main)

    OnDestroy {
      DispatchQueue.main.async {
        self.stop()
        self.voipRegistry?.delegate = nil
        self.voipRegistry = nil
        self.callDelegate?.invalidate()
        self.callDelegate = nil
      }
    }
  }

  private func ensureDelegate() -> DeskCallKitDelegate {
    if let existing = callDelegate { return existing }
    let created = DeskCallKitDelegate(
      onToken: { [weak self] token in
        self?.lastVoipToken = token
        self?.sendEvent("onVoipToken", ["token": token])
      },
      onAnswer: { [weak self] ringId in
        self?.sendEvent("onCallAnswered", ["id": ringId])
      },
      onEnd: { [weak self] ringId in
        self?.sendEvent("onCallEnded", ["id": ringId])
      }
    )
    callDelegate = created
    return created
  }

  private func stop() {
    timeout?.invalidate()
    timeout = nil
    player?.stop()
    player = nil
  }

  /// Short generated PCM ring followed by silence, no bundled recording or network resource.
  private static func tone() -> Data {
    let rate = 22050
    let frames = rate * 2
    var pcm = Data()
    for i in 0..<frames {
      let audible = i < rate / 3 || (i > rate / 2 && i < rate * 5 / 6)
      let sample = audible ? Int16(sin(Double(i) * 2 * .pi * 440 / Double(rate)) * 2500) : 0
      var little = sample.littleEndian
      withUnsafeBytes(of: &little) { pcm.append(contentsOf: $0) }
    }
    var data = Data("RIFF".utf8)
    func u32(_ value: UInt32) { var n = value.littleEndian; withUnsafeBytes(of: &n) { data.append(contentsOf: $0) } }
    func u16(_ value: UInt16) { var n = value.littleEndian; withUnsafeBytes(of: &n) { data.append(contentsOf: $0) } }
    u32(UInt32(36 + pcm.count)); data.append(Data("WAVEfmt ".utf8)); u32(16)
    u16(1); u16(1); u32(UInt32(rate)); u32(UInt32(rate * 2)); u16(2); u16(16)
    data.append(Data("data".utf8)); u32(UInt32(pcm.count)); data.append(pcm)
    return data
  }
}

private final class DeskCallKitDelegate: NSObject, CXProviderDelegate, PKPushRegistryDelegate {
  private let provider: CXProvider
  private let controller = CXCallController()
  private var activeCalls: [String: UUID] = [:]
  private let onToken: (String) -> Void
  private let onAnswer: (String) -> Void
  private let onEnd: (String) -> Void

  init(
    onToken: @escaping (String) -> Void,
    onAnswer: @escaping (String) -> Void,
    onEnd: @escaping (String) -> Void
  ) {
    self.onToken = onToken
    self.onAnswer = onAnswer
    self.onEnd = onEnd
    let config = CXProviderConfiguration()
    config.supportsVideo = false
    config.maximumCallsPerCallGroup = 1
    config.supportedHandleTypes = [.generic]
    config.includesCallsInRecents = false
    self.provider = CXProvider(configuration: config)
    super.init()
    self.provider.setDelegate(self, queue: DispatchQueue.main)
  }

  func invalidate() {
    provider.invalidate()
    activeCalls.removeAll()
  }

  func reportIncoming(id: String, title: String, body: String, completion: (() -> Void)? = nil) -> String {
    let uuid = activeCalls[id] ?? UUID()
    activeCalls[id] = uuid
    let update = CXCallUpdate()
    update.remoteHandle = CXHandle(type: .generic, value: title.isEmpty ? "Desk" : title)
    update.localizedCallerName = body.isEmpty ? title : "\(title) · \(body)"
    update.hasVideo = false
    provider.reportNewIncomingCall(with: uuid, update: update) { error in
      if error != nil {
        self.activeCalls.removeValue(forKey: id)
      }
      completion?()
    }
    return uuid.uuidString
  }

  func endCall(id: String) {
    guard let uuid = activeCalls.removeValue(forKey: id) else { return }
    let action = CXEndCallAction(call: uuid)
    controller.request(CXTransaction(action: action)) { _ in
      self.provider.reportCall(with: uuid, endedAt: Date(), reason: .remoteEnded)
    }
  }

  // MARK: - PKPushRegistryDelegate

  func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
    guard type == .voIP else { return }
    let hex = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
    onToken(hex)
  }

  func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
    guard type == .voIP else { return }
    onToken("")
  }

  func pushRegistry(
    _ registry: PKPushRegistry,
    didReceiveIncomingPushWith payload: PKPushPayload,
    for type: PKPushType,
    completion: @escaping () -> Void
  ) {
    guard type == .voIP else {
      completion()
      return
    }
    let dict = payload.dictionaryPayload
    let ringId = (dict["ringId"] as? String) ?? UUID().uuidString
    let title = (dict["title"] as? String) ?? "Desk"
    let body = (dict["body"] as? String) ?? "Agent dzwoni"
    // Apple requires reporting a CallKit call synchronously on every VoIP push.
    _ = reportIncoming(id: ringId, title: title, body: body, completion: completion)
  }

  // MARK: - CXProviderDelegate

  func providerDidReset(_ provider: CXProvider) {
    activeCalls.removeAll()
  }

  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    if let ringId = activeCalls.first(where: { $0.value == action.callUUID })?.key {
      onAnswer(ringId)
    }
    action.fulfill()
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    if let ringId = activeCalls.first(where: { $0.value == action.callUUID })?.key {
      activeCalls.removeValue(forKey: ringId)
      onEnd(ringId)
    }
    action.fulfill()
  }
}
