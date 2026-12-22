package expo.modules.deskiroh

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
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

  /** Without the context iroh panics here and takes the whole process down. Port 9 answers nothing. */
  @Test fun dialingAnAbsentComputerIsAnErrorAndNotTheEndOfTheApp() {
    val context = InstrumentationRegistry.getInstrumentation().targetContext
    NativeBridge.prepare(context)
    NativeBridge.prepare(context)
    val key = NativeBridge.generateSecretKey()
    val absent = NativeBridge.publicId(NativeBridge.generateSecretKey())
    try {
      NativeBridge.connect(key, absent, null, "127.0.0.1:9".toByteArray())
      fail("connected to nobody")
    } catch (e: IllegalStateException) { assertNotNull(e.message) }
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
