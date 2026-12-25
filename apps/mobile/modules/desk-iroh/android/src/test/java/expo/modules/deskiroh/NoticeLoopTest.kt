package expo.modules.deskiroh

import java.io.IOException
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The real loop with a phone and a computer that only write down what happens. Every pause ends at once. */
class NoticeLoopTest {
  private val log = mutableListOf<String>()
  @Volatile private var clock = 1_000_000L
  private var slept = 0L
  private var front = false
  private var network = true
  private var busy = false
  private var ringBlocked = false
  private val states = mutableListOf<LinkState>()
  private lateinit var loop: NoticeLoop
  /** A long pause has begun. */
  private val resting = Semaphore(0)

  private val phone = object : NoticeLoop.Host {
    override fun canShow() = true
    override fun isRingBlocked() = ringBlocked
    override fun show(notice: Notice) = true.also { log += "show ${notice.id}" }
    override fun hide(group: String) { if (group == ALARM || group == CALL) log += "hide $group" }
    override fun state(loop: NoticeLoop, state: LinkState) { if (states.lastOrNull() != state) states += state }
    override fun told(shows: Boolean) {}
    override fun done(loop: NoticeLoop) {}
    override fun stayAwake(loop: NoticeLoop, ms: Long) { log += "awake $ms" }
    override fun wakeLater(delay: Long) { log += "alarm $delay"; if (delay >= 600_000) resting.release() }
    override fun inFront() = front
    override fun hasNetwork() = network.also { if (!it) { log += "no network"; network = true; loop.poke() } }
    override fun clock() = clock
    override fun slept() = slept
  }

  /** Runs the loop until the answers are used up. */
  private fun run(vararg answers: () -> Answer): List<String> {
    val left = ArrayDeque(answers.toList())
    val desk = object : NoticeLoop.Desk {
      override fun acquire(link: Link) = 7L.also { log += "dial" }
      override fun release(pointer: Long) { log += "release" }
      override fun isCurrent(pointer: Long) = true
      override fun sleep(pointer: Long): Boolean { log += "hang up"; loop.poke(); return !busy }
      override fun ask(pointer: Long, ack: List<String>, allowed: Boolean, wait: Boolean, english: Boolean, ringBlocked: Boolean): Answer {
        log += (if (wait) "wait" else "ask") + (if (ringBlocked) " blocked" else "") + ack.joinToString("") { " $it" }
        loop.poke()
        val next = left.removeFirstOrNull()
        if (next == null) { loop.finish(); throw IOException("the end") }
        return next()
      }
    }
    loop = NoticeLoop(LinkSettings(Link("s", "n", null, emptyList()), notices = true, english = false), phone, desk)
    loop.start()
    loop.join(TimeUnit.SECONDS.toMillis(10))
    assertFalse("the loop ends", loop.isAlive)
    return log
  }

  private fun answer(rest: Int = 0, call: Boolean = false, vararg notices: Notice): () -> Answer =
    { Answer(true, notices.toList(), 0, 0, rest, call) }
  /** What held the processor when each waiting question went out. */
  private fun holds(): List<String> = log.indices.filter { log[it].startsWith("wait") }.map { i -> log.take(i).last { it.startsWith("awake") } }

  @Test fun whileAQuestionWaitsThePhoneMaySleep() {
    run(answer(), answer(), answer(notices = arrayOf(Notice("loop-1", "desk-finished", "text"))))
    assertEquals(listOf("awake $SEND_MS"), holds().distinct())
    val shown = log.indexOf("show loop-1")
    assertEquals("awake to show it", "awake $WORK_MS", log.take(shown).last { it.startsWith("awake") })
    assertTrue("confirmed with the next question", "wait loop-1" in log)
    assertFalse("the connection stays", "hang up" in log)
    assertEquals("one alarm guards it", 1, log.count { it == "alarm $GUARD_MS" })
    assertEquals("the processor is let go at the end", "awake 0", log.last { it.startsWith("awake") })
  }

  @Test fun withNothingToExpectThePhoneHangsUpAndLooksAgainLater() {
    run(answer(rest = 600), answer(rest = 600), answer())
    val steps = log.filterNot { it.startsWith("awake") && it != "awake 0" }
    assertEquals(listOf("dial", "ask", "hang up", "alarm 600000", "awake 0", "ask", "hang up", "alarm 600000", "awake 0", "ask", "alarm $GUARD_MS", "wait"), steps.take(12))
    assertEquals(listOf(LinkState.QUIET, LinkState.ON), states)
  }

  @Test fun noRestWithTheAppOnTheScreenNorInTheMiddleOfItsRequest() {
    front = true
    run(answer(rest = 600), answer(rest = 600))
    assertFalse("hang up" in log)
    front = false
    busy = true
    log.clear()
    run(answer(rest = 700), answer(rest = 700))
    assertTrue("it has asked whether it may", "hang up" in log)
    assertFalse("alarm 700000" in log)
    assertEquals(LinkState.ON, states.last())
  }

  @Test fun anAlarmOfTheNightStaysUntilItIsOver() {
    val alarm = { Answer(true, listOf(Notice("loop-alarm", ALARM, "text")), 0, 0, silent = true) }
    run(alarm, answer())
    assertTrue("show loop-alarm" in log)
    assertFalse("it is still on, or an older Desk does not say", "hide $ALARM" in log)
    log.clear()
    run(alarm, { Answer(true, emptyList(), 0, 0, silent = false) })
    assertTrue("hide $ALARM" in log)
  }

  @Test fun aCallRingLeavesAsSoonAsTheDesktopStopsRinging() {
    val ring = { Answer(true, listOf(Notice("loop-call", CALL, "text")), 0, 0, ringing = true) }
    run(ring, answer())
    assertTrue("show loop-call" in log)
    assertFalse("still ringing or older Desk", "hide $CALL" in log)
    log.clear()
    run(ring, { Answer(true, emptyList(), 0, 0, ringing = false) })
    assertTrue("hide $CALL" in log)
  }

  @Test fun anOpenCallKeepsThePhoneAwake() {
    run(answer(call = true), answer(call = true), answer())
    assertEquals(listOf("awake $WORK_MS", "awake $WORK_MS", "awake $SEND_MS"), holds())
  }

  @Test fun aPhoneThatDoesNotHearInItsSleepStaysAwakeWithItsQuestions() {
    val deaf = { slept += 500_000; clock += 530_000; throw IOException("lost") }
    run(answer(), deaf, answer(), answer(), { clock += awakeFor(1); Answer(true, emptyList(), 0, 0) }, answer())
    // The fourth one left before the half hour was over.
    assertEquals(listOf(SEND_MS, WORK_MS, WORK_MS, WORK_MS, SEND_MS).map { "awake $it" }, holds().take(5))
    assertEquals(listOf(30L, 60, 120, 240, 480, 480), (1..6).map { awakeFor(it) / 60_000 })
  }

  @Test fun aConnectionLostWhileAwakeSaysNothingAboutTheSleep() {
    run(answer(), { clock += 30_000; throw IOException("lost") }, answer(), answer())
    assertEquals(listOf("awake $SEND_MS"), holds().distinct())
  }

  @Test fun aComputerThatIsOffIsLookedForLessAndLess() {
    val off = { throw IOException("off") }
    run(*Array(LONG_AWAY + 7) { off })
    assertEquals(listOf<Long>(60, 60) + List(6) { 600L } + listOf(1_800L), log.filter { it.startsWith("alarm") }.map { it.substringAfter(' ').toLong() / 1000 }.take(9))
    for (i in log.indices.filter { log[it].startsWith("alarm") }) assertEquals("asleep meanwhile", "awake 0", log[i + 1])
    assertEquals(listOf(LinkState.AWAY), states)
  }

  @Test fun theScreenEndsARestThatHasLastedAWhile() {
    val asked = Semaphore(0)
    val desk = object : NoticeLoop.Desk {
      override fun acquire(link: Link) = 7L
      override fun release(pointer: Long) {}
      override fun isCurrent(pointer: Long) = true
      override fun sleep(pointer: Long) = true
      override fun ask(pointer: Long, ack: List<String>, allowed: Boolean, wait: Boolean, english: Boolean, ringBlocked: Boolean) =
        Answer(true, emptyList(), 0, 0, rest = 600).also { asked.release() }
    }
    fun comesBack(ms: Long) = asked.tryAcquire(ms, TimeUnit.MILLISECONDS)
    fun rests() {
      assertTrue(resting.tryAcquire(5, TimeUnit.SECONDS))
      while (!loop.isResting()) Thread.sleep(5)
    }
    loop = NoticeLoop(LinkSettings(Link("s", "n", null, emptyList()), notices = true, english = false), phone, desk)
    loop.start()
    assertTrue(comesBack(5_000))
    rests()
    loop.look(network = false)
    assertFalse("it has just been there", comesBack(300))
    clock += 61_000
    loop.look(network = true)
    assertFalse("the computer is there, only the network has changed", comesBack(300))
    loop.look(network = false)
    assertTrue("the owner looks at the phone", comesBack(5_000))
    rests()
    loop.poke()
    assertTrue("the alarm, or the app was opened", comesBack(5_000))
    loop.finish()
    loop.join(5_000)
    assertFalse(loop.isAlive)
  }

  @Test fun withoutANetworkNobodyIsDialed() {
    network = false
    run(answer())
    assertEquals(listOf("no network", "alarm 1800000", "awake 0"), log.filterNot { it == "awake $WORK_MS" }.take(3))
    assertTrue(log.indexOf("dial") > log.indexOf("alarm 1800000"))
  }

  @Test fun reportsRingBlockedWhenSystemSilencesCalls() {
    ringBlocked = true
    run(answer(notices = arrayOf(Notice("loop-dnd", CALL, "text"))), answer())
    assertTrue("ack carries ringBlocked flag", "wait blocked loop-dnd" in log)
  }
}
