package expo.modules.deskiroh

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class ClientRegistryTest {
  @Test fun handlesCannotCloseAnotherClientsConnection() {
    val freed = mutableListOf<Long>()
    val store = ClientRegistry { freed.add(it) }
    val first = store.register(10); val second = store.register(20)
    store.close(first)
    assertEquals(listOf(10L), freed)
    assertEquals(20L, store.use(second) { it })
    store.close(first)
    assertEquals(1, freed.size)
  }

  @Test fun closeWaitsForTheLastInflightRequestWithoutBlockingTheCaller() {
    val freed = mutableListOf<Long>()
    val store = ClientRegistry { synchronized(freed) { freed.add(it) } }
    val handle = store.register(10)
    val started = CountDownLatch(1); val finish = CountDownLatch(1)
    val worker = Thread {
      store.use(handle) {
        started.countDown()
        assertTrue(finish.await(2, TimeUnit.SECONDS))
        assertEquals(10L, it)
      }
    }
    worker.start()
    assertTrue(started.await(2, TimeUnit.SECONDS))
    store.close(handle)
    assertTrue(freed.isEmpty())
    try { store.use(handle) { it }; fail("retired handle accepted") } catch (_: IllegalStateException) {}
    finish.countDown(); worker.join(2000)
    assertEquals(listOf(10L), freed)
  }

  @Test fun destructionInvalidatesHandlesAndFreesALateConnect() {
    val freed = mutableListOf<Long>()
    val store = ClientRegistry { freed.add(it) }
    val handle = store.register(10)
    assertEquals(listOf(10L), store.destroy())
    assertTrue(store.destroy().isEmpty())
    try { store.use(handle) { it }; fail("destroyed handle accepted") } catch (_: IllegalStateException) {}
    try { store.register(20); fail("late connect accepted") } catch (_: IllegalStateException) {}
    assertEquals(listOf(20L), freed)
  }

  @Test fun exceptionsReleaseTheRequestLease() {
    val freed = mutableListOf<Long>()
    val store = ClientRegistry { freed.add(it) }
    val handle = store.register(10)
    try { store.use<Unit>(handle) { throw IllegalArgumentException("fixture") } } catch (_: IllegalArgumentException) {}
    store.close(handle)
    assertEquals(listOf(10L), freed)
  }

  @Test fun destructionDuringARequestReleasesExactlyOnce() {
    val freed = mutableListOf<Long>()
    val store = ClientRegistry { freed.add(it) }
    val handle = store.register(10)
    store.use(handle) {
      assertTrue(store.destroy().isEmpty())
      assertTrue(freed.isEmpty())
    }
    assertEquals(listOf(10L), freed)
  }
}
