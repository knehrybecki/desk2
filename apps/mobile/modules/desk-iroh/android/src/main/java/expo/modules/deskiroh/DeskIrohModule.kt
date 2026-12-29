package expo.modules.deskiroh

import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.RejectedExecutionException
import org.json.JSONArray

/** The same Rust desk/1 client as iOS, with bounded concurrent background requests. */
class DeskIrohModule : Module() {
  private val clientRegistry = ClientRegistry { DeskClients.shared.release(it) }
  private val lanes = Lanes()
  @Volatile private var destroyed = false
  @Volatile private var activeAudio: CallAudioEngine? = null

  override fun definition() = ModuleDefinition {
    Name("DeskIroh")
    Events("onCallAudioEvent", "onCallAudioLevel")
    Function("generateSecretKey") {
      try { NativeBridge.generateSecretKey().toString(Charsets.UTF_8) }
      catch (_: LinkageError) { throw CodedException("ERR_IROH_NATIVE", "Brak natywnego modułu połączenia. Zainstaluj pełną wersję Desk.", null) }
    }
    AsyncFunction("publicId") { secret: String, promise: Promise ->
      io(promise) { NativeBridge.publicId(secret.toByteArray(Charsets.UTF_8)).toString(Charsets.UTF_8) }
    }
    AsyncFunction("connect") { secret: String, node: String, relay: String?, addrs: List<String>, fresh: Boolean, promise: Promise ->
      io(promise) {
        NativeBridge.prepare(appContext.reactContext ?: throw IllegalStateException("closed"))
        clientRegistry.register(DeskClients.shared.acquire(Link(secret, node, relay, addrs), fresh)).also(lanes::open)
      }
    }
    AsyncFunction("request") { handle: Int, json: String, promise: Promise ->
      io(promise, handle) {
        clientRegistry.use(handle) { pointer ->
          NativeBridge.request(pointer, json.toByteArray(Charsets.UTF_8)).toString(Charsets.UTF_8)
        }
      }
    }
    AsyncFunction("close") { handle: Int, promise: Promise ->
      io(promise) {
        try { clientRegistry.close(handle) } finally { lanes.close(handle) }
        null
      }
    }
    AsyncFunction("wake") { mac: String, targets: List<String>, promise: Promise ->
      io(promise) {
        NativeBridge.wake(mac.toByteArray(Charsets.UTF_8), targets.joinToString(",").toByteArray(Charsets.UTF_8))
        null
      }
    }
    AsyncFunction("startKeepAlive") { secret: String, places: String, notices: Boolean, english: Boolean ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      DeskKeepAliveService.start(context, Places(Places.read(secret, JSONArray(places)), notices, english))
    }
    AsyncFunction("clearNotices") { node: String ->
      appContext.reactContext?.let { DeskKeepAliveService.clearNotices(it, node) }
    }
    Function("setOpenChat") { node: String?, chat: String? ->
      DeskKeepAliveService.openChat = chat
      DeskKeepAliveService.openNode = node
    }
    Function("noticesStopped") { appContext.reactContext?.let { LinkStore(it).stopped } ?: false }
    Function("keepAliveRunning") { DeskKeepAliveService.isRunning() }
    Function("packageName") { appContext.reactContext?.packageName }
    Function("clearStop") { appContext.reactContext?.let { DeskKeepAliveService.clearStop(it) } }
    AsyncFunction("stopKeepAlive") {
      appContext.reactContext?.let { DeskKeepAliveService.stop(it) }
    }
    AsyncFunction("startCallAudio") { handle: Int, callId: String, speaker: Boolean, phoneEars: Boolean, promise: Promise ->
      io(promise, handle) {
        val context = appContext.reactContext ?: throw IllegalStateException("closed")
        activeAudio?.stop()
        activeAudio = null
        val streamPtr = clientRegistry.use(handle) { pointer ->
          NativeBridge.audioOpen(pointer, callId.toByteArray(Charsets.UTF_8))
        }
        val engine = CallAudioEngine(
          context = context,
          streamPtr = streamPtr,
          initialSpeaker = speaker,
          phoneEars = phoneEars,
          onEvent = { json -> sendEvent("onCallAudioEvent", mapOf("json" to json)) },
          onLevel = { level, source -> sendEvent("onCallAudioLevel", mapOf("level" to level, "source" to source)) },
        )
        try {
          engine.start()
          activeAudio = engine
        } catch (e: Throwable) {
          engine.stop()
          throw e
        }
        true
      }
    }
    Function("setCallAudioSpeaker") { speaker: Boolean -> activeAudio?.setSpeaker(speaker) }
    Function("setCallAudioMuted") { muted: Boolean -> activeAudio?.setMuted(muted) }
    Function("bargeInCallAudio") { activeAudio?.bargeIn() }
    AsyncFunction("stopCallAudio") {
      activeAudio?.stop()
      activeAudio = null
    }
    OnDestroy {
      destroyed = true
      activeAudio?.stop()
      activeAudio = null
      val idle = clientRegistry.destroy()
      // Cleanup must not wait for a network timeout on the UI thread.
      Thread({ idle.forEach(DeskClients.shared::release) }, "desk-iroh-close").start()
      lanes.end()
    }
  }

  private fun io(promise: Promise, handle: Int? = null, block: () -> Any?) {
    if (destroyed) { promise.reject("ERR_IROH_CLOSED", "closed", null); return }
    try {
      lanes.execute(handle) {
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
