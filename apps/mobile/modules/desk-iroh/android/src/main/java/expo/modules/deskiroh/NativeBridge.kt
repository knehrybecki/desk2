package expo.modules.deskiroh

/** JNI uses UTF-8 byte arrays, not JNI modified UTF-8 (which breaks emoji and NUL). */
internal object NativeBridge {
  init { System.loadLibrary("desk_iroh_android") }
  external fun generateSecretKey(): ByteArray
  external fun publicId(secret: ByteArray): ByteArray
  external fun connect(secret: ByteArray, node: ByteArray, relay: ByteArray?, addrs: ByteArray): Long
  external fun request(pointer: Long, json: ByteArray): ByteArray
  external fun close(pointer: Long)
}
