package expo.modules.deskiroh

import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class LanesTest {
  private fun soon(latch: CountDownLatch) = assertTrue("did not run", latch.await(2, TimeUnit.SECONDS))

  @Test fun aSilentComputerHoldsUpNeitherDialingNorAnotherComputer() {
    val lanes = Lanes(width = 2, waiting = 50)
    val silence = CountDownLatch(1)
    val busy = CountDownLatch(2)
    lanes.open(1)
    repeat(50) { lanes.execute(1) { busy.countDown(); silence.await() } }
    soon(busy)
    val dialed = CountDownLatch(1)
    lanes.execute(null) { dialed.countDown() }
    soon(dialed)
    lanes.open(2)
    val answered = CountDownLatch(1)
    lanes.execute(2) { answered.countDown() }
    soon(answered)
    silence.countDown()
    lanes.end()
  }

  @Test fun closingLeavesTheRunningOnesAndRefusesTheWaitingOnes() {
    val freed = ConcurrentLinkedQueue<Long>()
    val registry = ClientRegistry { freed += it }
    val lanes = Lanes(width = 1)
    val handle = registry.register(7L).also(lanes::open)
    val silence = CountDownLatch(1)
    val running = CountDownLatch(1)
    val refused = CountDownLatch(2)
    lanes.execute(handle) { registry.use(handle) { running.countDown(); silence.await() } }
    val ask = Runnable { runCatching { registry.use(handle) {} }.onFailure { refused.countDown() } }
    lanes.execute(handle, ask)
    soon(running)
    registry.close(handle)
    lanes.close(handle)
    // Asked after the close: no lane is left, and the refusal comes at once.
    lanes.execute(handle, ask)
    assertTrue("still in use", freed.isEmpty())
    silence.countDown()
    soon(refused)
    lanes.end()
    assertEquals(listOf(7L), freed.toList())
  }

  @Test fun aFullLaneRefusesInsteadOfWaiting() {
    val lanes = Lanes(width = 1, waiting = 1)
    val silence = CountDownLatch(1)
    lanes.open(1)
    repeat(2) { lanes.execute(1) { silence.await() } }
    assertThrows(RejectedExecutionException::class.java) { lanes.execute(1) {} }
    silence.countDown()
    lanes.end()
    assertThrows(RejectedExecutionException::class.java) { lanes.execute(null) {} }
  }
}
