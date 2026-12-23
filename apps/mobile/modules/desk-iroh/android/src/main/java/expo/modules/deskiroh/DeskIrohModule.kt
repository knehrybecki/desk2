package expo.modules.deskiroh

import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** The same Rust desk/1 client as iOS, with bounded concurrent background requests. */
class DeskIrohModule : Module() {
  private val clientRegistry = ClientRegistry { DeskClients.shared.release(it) }
  private val executor = ThreadPoolExecutor(6, 6, 30, TimeUnit.SECONDS, LinkedBlockingQueue(128))
  @Volatile private var destroyed = false

  override fun definition() = ModuleDefinition {
    Name("DeskIroh")
    Function("generateSecretKey") {
      try { NativeBridge.generateSecretKey().toString(Charsets.UTF_8) }
      catch (_: LinkageError) { throw CodedException("ERR_IROH_NATIVE", "Brak natywnego modułu połączenia. Zainstaluj pełną wersję Desk.", null) }
    }
    AsyncFunction("publicId") { secret: String, promise: Promise ->
      io(promise) { NativeBridge.publicId(secret.toByteArray(Charsets.UTF_8)).toString(Charsets.UTF_8) }
    }
    AsyncFunction("connect") { secret: String, node: String, relay: String?, addrs: List<String>, promise: Promise ->
      io(promise) {
        NativeBridge.prepare(appContext.reactContext ?: throw IllegalStateException("closed"))
        clientRegistry.register(DeskClients.shared.acquire(Link(secret, node, relay, addrs)))
      }
    }
    AsyncFunction("request") { handle: Int, json: String, promise: Promise ->
      io(promise) {
        clientRegistry.use(handle) { pointer ->
          NativeBridge.request(pointer, json.toByteArray(Charsets.UTF_8)).toString(Charsets.UTF_8)
        }
      }
    }
    AsyncFunction("close") { handle: Int, promise: Promise -> io(promise) { clientRegistry.close(handle); null } }
    AsyncFunction("wake") { mac: String, targets: List<String>, promise: Promise ->
      io(promise) {
        NativeBridge.wake(mac.toByteArray(Charsets.UTF_8), targets.joinToString(",").toByteArray(Charsets.UTF_8))
        null
      }
    }
    AsyncFunction("startKeepAlive") { secret: String, node: String, relay: String?, addrs: List<String>, notices: Boolean, english: Boolean ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      DeskKeepAliveService.start(context, LinkSettings(Link(secret, node, relay, addrs), notices, english))
    }
    AsyncFunction("clearNotices") {
      appContext.reactContext?.let { DeskKeepAliveService.clearNotices(it) }
    }
    Function("setOpenChat") { chat: String? -> DeskKeepAliveService.openChat = chat }
    AsyncFunction("stopKeepAlive") {
      appContext.reactContext?.let { DeskKeepAliveService.stop(it) }
    }
    OnDestroy {
      destroyed = true
      val idle = clientRegistry.destroy()
      // Cleanup must not wait for a network timeout on the UI thread.
      Thread({ idle.forEach(DeskClients.shared::release) }, "desk-iroh-close").start()
      executor.shutdown()
    }
  }

  private fun io(promise: Promise, block: () -> Any?) {
    if (destroyed) { promise.reject("ERR_IROH_CLOSED", "closed", null); return }
    try {
      executor.execute {
        try {
          if (destroyed) throw IllegalStateException("closed")
          promise.resolve(block())
        } catch (e: Exception) {
          promise.reject("ERR_IROH", e.message ?: "connection failed", e)
        } catch (e: LinkageError) {
          promise.reject("ERR_IROH_NATIVE", "Brak natywnego modułu połączenia. Zainstaluj pełną wersję Desk.", null)
        }
      }
    } catch (e: RejectedExecutionException) {
      promise.reject("ERR_IROH_BUSY", "Połączenie jest zajęte. Spróbuj ponownie.", e)
    }
  }
}
