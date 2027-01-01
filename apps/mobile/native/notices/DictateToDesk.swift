import AppIntents
import DeskIroh

struct DictateToDesk: AppIntent {
  static var title: LocalizedStringResource = "Dyktuj do agenta"
  static var openAppWhenRun: Bool = true
  static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  func perform() async throws -> some IntentResult {
    DeskDictationLink.request()
    return .result()
  }
}

struct DeskShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: DictateToDesk(),
      phrases: ["Dyktuj do agenta w \(.applicationName)"],
      shortTitle: "Dyktuj do agenta",
      systemImageName: "mic.fill"
    )
  }
}
