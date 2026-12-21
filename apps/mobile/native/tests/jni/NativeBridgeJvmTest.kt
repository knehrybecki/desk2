package expo.modules.deskiroh

import org.junit.Assert.*
import org.junit.Test

/** Loads the real C++ JNI bridge with an isolated fake C ABI, never a live peer. */
class NativeBridgeJvmTest {
  @Test fun objectMethodSymbolsAndByteArraysReachJni() {
    val key = NativeBridge.generateSecretKey()
    assertEquals(64, key.size)
    assertEquals("fixture-public-id", NativeBridge.publicId(key).toString(Charsets.UTF_8))
    val handle = NativeBridge.connect(key, "fixture".toByteArray(), null, byteArrayOf())
    assertTrue(handle != 0L)
    try {
      val text = "{\"text\":\"Zażółć 👋, then send \\u0000 as JSON\"}"
      assertEquals(text, NativeBridge.request(handle, text.toByteArray()).toString(Charsets.UTF_8))
    } finally { NativeBridge.close(handle) }
  }
  @Test fun errorsCrossJniWithoutAProcessCrash() {
    try { NativeBridge.publicId(byteArrayOf()); fail("empty key accepted") }
    catch (e: IllegalStateException) { assertEquals("bad secret key", e.message) }
    try { NativeBridge.request(0L, "{}".toByteArray()); fail("null pointer accepted") }
    catch (e: IllegalStateException) { assertEquals("not connected", e.message) }
  }
  @Test fun nulAndOversizedInputAreRejectedBeforeCAbi() {
    for (input in listOf(byteArrayOf(123, 0, 125), ByteArray(1024 * 1024 + 1))) {
      try { NativeBridge.request(0L, input); fail("invalid input accepted") }
      catch (e: IllegalStateException) { assertNotNull(e.message) }
    }
  }
}
