import ExpoModulesCore
import AVFoundation

/// Foreground-only local tone. No microphone, background audio, CallKit or VoIP entitlement.
public class DeskCallsModule: Module {
  private var player: AVAudioPlayer?
  private var timeout: Timer?

  public func definition() -> ModuleDefinition {
    Name("DeskCalls")
    AsyncFunction("startRing") {
      self.stop()
      // .ambient respects the silent switch and does not take audio ownership from another app.
      try AVAudioSession.sharedInstance().setCategory(.ambient, options: [.mixWithOthers])
      self.player = try AVAudioPlayer(data: Self.tone())
      self.player?.numberOfLoops = -1
      self.player?.play()
      self.timeout = Timer.scheduledTimer(withTimeInterval: 60, repeats: false) { [weak self] _ in self?.stop() }
    }.runOnQueue(.main)
    AsyncFunction("stopRing") { self.stop() }.runOnQueue(.main)
    OnDestroy { DispatchQueue.main.async { self.stop() } }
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
    func u32(_ value: UInt32) { var n=value.littleEndian; withUnsafeBytes(of: &n) { data.append(contentsOf: $0) } }
    func u16(_ value: UInt16) { var n=value.littleEndian; withUnsafeBytes(of: &n) { data.append(contentsOf: $0) } }
    u32(UInt32(36 + pcm.count)); data.append(Data("WAVEfmt ".utf8)); u32(16)
    u16(1); u16(1); u32(UInt32(rate)); u32(UInt32(rate * 2)); u16(2); u16(16)
    data.append(Data("data".utf8)); u32(UInt32(pcm.count)); data.append(pcm)
    return data
  }
}
