package expo.modules.deskiroh

import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SharedClientsTest {
  private val home = Link("key", "home", null, listOf("127.0.0.1:1"))
  private val freed = mutableListOf<Long>()

  @Test fun theAppAndTheServiceShareOneClientUntilBothLetGo() {
    val dials = AtomicInteger()
    val clients = SharedClients({ dials.incrementAndGet().toLong() }, { freed += it })
    val app = clients.acquire(home)
    assertEquals(app, clients.acquire(home.copy()))
    assertEquals(2L, clients.acquire(home.copy(node = "work")))
    clients.release(app)
    assertTrue(freed.isEmpty())
    clients.release(app)
    assertEquals(listOf(app), freed)
    clients.release(app)
    assertEquals("a second release does nothing", listOf(app), freed)
    assertEquals("a new client after the last one let go", 3L, clients.acquire(home))
  }

  @Test fun aFreshClientTakesThePlaceOfOneThatMayHang() {
    val dials = AtomicInteger()
    val clients = SharedClients({ dials.incrementAndGet().toLong() }, { freed += it })
    val service = clients.acquire(home)
    val app = clients.acquire(home, fresh = true)
    assertEquals(2L, app)
    assertEquals("the service moves over to it", listOf(false, true), listOf(service, app).map(clients::isCurrent))
    assertEquals(app, clients.acquire(home))
    clients.release(service)
    assertEquals("only the old one is freed", listOf(service), freed)
    assertTrue(clients.isCurrent(app))
    repeat(2) { clients.release(app) }
    assertEquals(listOf(service, app), freed)
  }

  @Test fun aFreshClientDoesNotWaitForTheOneThatStillDials() {
    val dialing = CountDownLatch(1)
    val gate = CountDownLatch(1)
    val dials = AtomicInteger()
    val clients = SharedClients({ dials.incrementAndGet().toLong().also { if (it == 1L) { dialing.countDown(); gate.await(); error("away") } } }, { freed += it })
    val old = thread { runCatching { clients.acquire(home) } }
    dialing.await()
    assertEquals(2L, clients.acquire(home, fresh = true))
    gate.countDown()
    old.join()
    assertTrue("a late failure of the old one leaves the fresh one", clients.isCurrent(2L))
    clients.release(2L)
    assertEquals(listOf(2L), freed)
  }

  @Test fun twoAtOnceDialOnceAndAFailureIsNotKept() {
    val dials = AtomicInteger()
    val gate = CountDownLatch(1)
    val clients = SharedClients({ gate.await(); if (dials.incrementAndGet() == 1) error("away") else 7L }, { freed += it })
    val got = java.util.Collections.synchronizedList(mutableListOf<Any>())
    val both = List(2) { thread { got += runCatching { clients.acquire(home) }.getOrElse { "failed" } } }
    gate.countDown()
    both.forEach { it.join() }
    assertEquals(setOf<Any>("failed", 7L), got.toSet())
    clients.release(7L)
    assertEquals(listOf(7L), freed)
    val broken = SharedClients({ error("away") }, { freed += it })
    repeat(2) { assertThrows(IllegalStateException::class.java) { broken.acquire(home) } }
  }

  @Test fun confirmsOnlyWhatThePhoneHasShownAndShowsItOnce() {
    var allowed = false
    val seen = mutableListOf<String>()
    val host = object : NoticeLoop.Host {
      override fun canShow() = allowed
      override fun show(notice: Notice) = allowed.also { if (it) seen += notice.id }
      override fun hide(group: String) {}
      override fun state(loop: NoticeLoop, state: LinkState) {}
      override fun told(shows: Boolean) {}
      override fun done(loop: NoticeLoop) {}
      override fun stayAwake(loop: NoticeLoop, ms: Long) {}
      override fun wakeLater(delay: Long) {}
      override fun inFront() = false
      override fun hasNetwork() = true
      override fun clock() = 0L
      override fun slept() = 0L
    }
    val notice = Notice("only-here", "test", "x")
    assertEquals("not shown, so not confirmed", false, NoticeLoop.showOnce(notice, host))
    allowed = true
    assertTrue(NoticeLoop.showOnce(notice, host))
    assertTrue("a lost confirmation is given again", NoticeLoop.showOnce(notice, host))
    assertEquals(listOf("only-here"), seen)
  }

  @Test fun waitsLongerAfterEachFailure() {
    val delays = (1..LONG_AWAY).map(::retryDelay)
    assertEquals(delays.sorted(), delays)
    assertEquals(1_000L, delays.first())
    assertEquals(600_000L, delays.last())
  }
}
