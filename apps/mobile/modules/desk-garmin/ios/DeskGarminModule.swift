import ExpoModulesCore
import Foundation
#if canImport(ConnectIQ)
import ConnectIQ
#endif

/// Optional Garmin Connect IQ Mobile SDK bridge for iOS.
///
/// Compiles cleanly with zero external SDK dependency when `ConnectIQ.xcframework` is absent from
/// `apps/mobile/modules/desk-garmin/ios/Frameworks/`. Once the XCFramework is added and `pod install`
/// runs, `#if canImport(ConnectIQ)` automatically activates the live SDK delegate.
public class DeskGarminModule: Module {
  private var started = false
  private var connected = false
  private var deviceName: String?
  #if canImport(ConnectIQ)
  private var sdkDelegate: DeskConnectIQDelegate?
  #endif

  public func definition() -> ModuleDefinition {
    Name("DeskGarmin")
    Events("onGarminMessage", "onGarminConnectionChange")

    Function("isSdkLinked") { () -> Bool in
      #if canImport(ConnectIQ)
      return true
      #else
      return false
      #endif
    }

    AsyncFunction("getStatus") { () -> [String: Any?] in
      #if canImport(ConnectIQ)
      let linked = true
      #else
      let linked = false
      #endif
      return [
        "sdkLinked": linked,
        "started": self.started,
        "connected": self.connected,
        "deviceName": self.deviceName,
        "platform": "ios",
      ]
    }.runOnQueue(.main)

    AsyncFunction("start") { (watchAppId: String) -> Bool in
      guard !watchAppId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        return false
      }
      #if canImport(ConnectIQ)
      let delegate = DeskConnectIQDelegate(
        watchAppId: watchAppId.trimmingCharacters(in: .whitespacesAndNewlines),
        onConnection: { [weak self] isConnected, name in
          self?.connected = isConnected
          self?.deviceName = name
          self?.sendEvent("onGarminConnectionChange", [
            "connected": isConnected,
            "deviceName": name as Any,
            "sdkLinked": true,
          ])
        },
        onMessage: { [weak self] json, binaryBase64 in
          var event: [String: Any] = ["json": json]
          if let binaryBase64 {
            event["binaryBase64"] = binaryBase64
          }
          self?.sendEvent("onGarminMessage", event)
        }
      )
      self.sdkDelegate = delegate
      delegate.start()
      self.started = true
      return true
      #else
      self.started = false
      self.connected = false
      self.deviceName = nil
      return false
      #endif
    }.runOnQueue(.main)

    AsyncFunction("stop") {
      #if canImport(ConnectIQ)
      self.sdkDelegate?.stop()
      self.sdkDelegate = nil
      #endif
      self.started = false
      self.connected = false
      self.deviceName = nil
    }.runOnQueue(.main)

    AsyncFunction("sendMessage") { (payloadJson: String) -> Bool in
      #if canImport(ConnectIQ)
      guard let delegate = self.sdkDelegate else { return false }
      return delegate.sendJson(payloadJson)
      #else
      _ = payloadJson
      return false
      #endif
    }.runOnQueue(.main)

    AsyncFunction("handleOpenUrl") { (urlString: String) -> Bool in
      #if canImport(ConnectIQ)
      guard let url = URL(string: urlString), let delegate = self.sdkDelegate else { return false }
      return delegate.handleOpenUrl(url)
      #else
      _ = urlString
      return false
      #endif
    }.runOnQueue(.main)

    OnDestroy {
      DispatchQueue.main.async {
        #if canImport(ConnectIQ)
        self.sdkDelegate?.stop()
        self.sdkDelegate = nil
        #endif
        self.started = false
        self.connected = false
        self.deviceName = nil
      }
    }
  }
}

#if canImport(ConnectIQ)
private final class DeskConnectIQDelegate: NSObject, IQDeviceEventDelegate, IQAppMessageDelegate {
  private let watchAppId: String
  private let onConnection: (Bool, String?) -> Void
  private let onMessage: (String, String?) -> Void
  private var activeDevice: IQDevice?
  private var activeApp: IQApp?

  init(
    watchAppId: String,
    onConnection: @escaping (Bool, String?) -> Void,
    onMessage: @escaping (String, String?) -> Void
  ) {
    self.watchAppId = watchAppId
    self.onConnection = onConnection
    self.onMessage = onMessage
    super.init()
  }

  func start() {
    ConnectIQ.sharedInstance()?.initialize(withUrlScheme: "desk", uiOverrideDelegate: nil)
  }

  func stop() {
    ConnectIQ.sharedInstance()?.unregister(forAllDeviceEvents: self)
    ConnectIQ.sharedInstance()?.unregister(forAllAppMessages: self)
    activeDevice = nil
    activeApp = nil
  }

  func handleOpenUrl(_ url: URL) -> Bool {
    guard let devices = ConnectIQ.sharedInstance()?.parseDeviceSelectionResponse(from: url) as? [IQDevice],
          let first = devices.first else {
      return false
    }
    registerDevice(first)
    return true
  }

  private func registerDevice(_ device: IQDevice) {
    activeDevice = device
    ConnectIQ.sharedInstance()?.register(forDeviceEvents: device, delegate: self)
    if let uuid = UUID(uuidString: watchAppId) {
      let app = IQApp(uuid: uuid, store: nil, device: device)
      activeApp = app
      ConnectIQ.sharedInstance()?.register(forAppMessages: app, delegate: self)
    }
  }

  func deviceStatusChanged(_ device: IQDevice, status: IQDeviceStatus) {
    let isConnected = status == .connected
    if isConnected {
      activeDevice = device
    }
    onConnection(isConnected, device.friendlyName)
  }

  func receivedMessage(_ message: Any, from app: IQApp) {
    guard let dict = message as? [String: Any] else { return }
    var jsonDict: [String: Any] = [:]
    var binaryBase64: String?
    for (key, value) in dict {
      if key == "b", let data = value as? Data {
        binaryBase64 = data.base64EncodedString()
      } else {
        jsonDict[key] = value
      }
    }
    guard JSONSerialization.isValidJSONObject(jsonDict),
          let data = try? JSONSerialization.data(withJSONObject: jsonDict),
          let json = String(data: data, encoding: .utf8) else {
      return
    }
    onMessage(json, binaryBase64)
  }

  func sendJson(_ payloadJson: String) -> Bool {
    guard let app = activeApp,
          let data = payloadJson.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) else {
      return false
    }
    ConnectIQ.sharedInstance()?.sendMessage(obj, to: app, progress: nil, completion: nil)
    return true
  }
}
#endif
