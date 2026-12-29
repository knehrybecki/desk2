import UserNotifications

/// Writes the name of the computer over a notification that came through Apple. The server and Apple know only
/// a random tag; which name belongs to it is kept in this phone (`setNoticeNames` in `modules/desk-iroh`).
/// Without a name, for example with a single computer, the notification stays as it came.
final class NoticeNames: UNNotificationServiceExtension {
  private var show: ((UNNotificationContent) -> Void)?
  private var original: UNNotificationContent?

  override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
    show = contentHandler
    original = request.content
    guard
      let tag = (request.content.userInfo["body"] as? [String: Any])?["from"] as? String,
      let name = Self.names()[tag], !name.isEmpty,
      let content = request.content.mutableCopy() as? UNMutableNotificationContent
    else { return finish(request.content) }
    content.title = name
    // Notifications of one computer stand together.
    content.threadIdentifier = tag
    finish(content)
  }

  override func serviceExtensionTimeWillExpire() {
    if let original { finish(original) }
  }

  private func finish(_ content: UNNotificationContent) {
    show?(content)
    show = nil
  }

  private static func names() -> [String: String] {
    guard let id = Bundle.main.bundleIdentifier, id.hasSuffix(".notices") else { return [:] }
    let group = "group.\(id.dropLast(".notices".count))"
    return UserDefaults(suiteName: group)?.dictionary(forKey: "noticeNames") as? [String: String] ?? [:]
  }
}
