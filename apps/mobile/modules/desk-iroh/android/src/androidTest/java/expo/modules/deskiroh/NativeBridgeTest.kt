package expo.modules.deskiroh

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Real JNI/ABI smoke checks on an emulator. No desktop, peer, relay or user key is used. */
@RunWith(AndroidJUnit4::class)
class NativeBridgeTest {
  @Test fun nativeLibraryLoadsAndKeysRoundTrip() {
    val key = NativeBridge.generateSecretKey()
    assertEquals(64, key.size)
    val id = NativeBridge.publicId(key)
    assertTrue(id.isNotEmpty())
    assertArrayEquals(id, NativeBridge.publicId(key))
  }

  @Test fun invalidArgumentsFailWithoutAnyNetworkConnection() {
    try {
      NativeBridge.publicId("invalid".toByteArray())
      fail("invalid key accepted")
    } catch (e: IllegalStateException) { assertTrue(e.message!!.contains("bad secret key")) }
    try {
      NativeBridge.connect("invalid".toByteArray(), "invalid".toByteArray(), null, byteArrayOf())
      fail("invalid connect accepted")
    } catch (e: IllegalStateException) { assertNotNull(e.message) }
  }
}
