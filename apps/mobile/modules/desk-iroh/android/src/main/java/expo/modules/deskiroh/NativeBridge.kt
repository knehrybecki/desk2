package expo.modules.deskiroh

import android.content.Context

/** JNI uses UTF-8 byte arrays, not JNI modified UTF-8 (which breaks emoji and NUL). */
internal object NativeBridge {
  init { System.loadLibrary("desk_iroh_android") }
  private var ready = false

  /** iroh reads the network and DNS settings through the context, and ends the app without it. */
  @Synchronized fun prepare(context: Context) {
    if (ready) return
    install(context.applicationContext)
    ready = true
  }

  private external fun install(context: Context)
  external fun generateSecretKey(): ByteArray
  external fun publicId(secret: ByteArray): ByteArray
  external fun connect(secret: ByteArray, node: ByteArray, relay: ByteArray?, addrs: ByteArray): Long
  external fun request(pointer: Long, json: ByteArray): ByteArray
  /** Hangs up until the next request, which dials again. False when a request is on its way. */
  external fun sleep(pointer: Long): Boolean
  external fun close(pointer: Long)
  /** Throws when no packet left the phone. */
  external fun wake(mac: ByteArray, targets: ByteArray)
}
