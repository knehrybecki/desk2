package expo.modules.deskiroh

import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Android stub. The same Rust library (native/desk-iroh) can be built for
 * aarch64-linux-android with the NDK and called through JNI; that is not done yet
 * (no Android SDK/NDK on the build machine), so every call fails with a clear message.
 */
class DeskIrohModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DeskIroh")

    Function("generateSecretKey") { throw unavailable() }
    AsyncFunction("publicId") { _: String -> throw unavailable() }
    AsyncFunction("connect") { _: String, _: String, _: String?, _: List<String> -> throw unavailable() }
    AsyncFunction("request") { _: Int, _: String -> throw unavailable() }
    AsyncFunction("close") { _: Int -> }
  }

  private fun unavailable() =
    CodedException("ERR_IROH_ANDROID", "Połączenie iroh na Androidzie wkrótce", null)
}
