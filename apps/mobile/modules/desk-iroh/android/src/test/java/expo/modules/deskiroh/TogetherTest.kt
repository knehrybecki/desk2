package expo.modules.deskiroh

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TogetherTest {
  private var clock = 1_000_000L
  private val alarms = mutableListOf<Long>()
  private val wakes = Wakes({ clock }) { alarms += it }
  private val minute = 60_000L

  /** The alarm rings when it was set to, as long as somebody has a plan. */
  private fun next(): Set<String> { clock += alarms.last(); return wakes.due() }

  @Test fun fiveComputersWakeThePhoneAsOftenAsOne() {
    val pauses = mapOf("quiet" to 10 * minute, "other" to 10 * minute, "off" to 30 * minute, "gone" to 180 * minute, "guard" to 10 * minute)
    var step = 0L
    for ((node, pause) in pauses) { wakes.plan(node, pause); clock += (++step) * 20_000 }
    val start = clock
    var rings = 0
    val looked = HashMap<String, Int>()
    while (clock - start < 24 * 60 * minute) {
      rings += 1
      next().forEach { looked.merge(it, 1, Int::plus); wakes.plan(it, pauses.getValue(it)) }
    }
    assertTrue("one alarm in ten minutes for all: $rings", rings <= 24 * 6 + 2)
    assertTrue("each is still looked at in time: $looked", looked.getValue("quiet") >= 140 && looked.getValue("off") >= 47 && looked.getValue("gone") >= 7)
    assertTrue("and one that is off no more often than alone: $looked", looked.getValue("off") <= 50 && looked.getValue("gone") <= 9)
  }

  @Test fun aPlanOfOneComputerNeverTakesTheAlarmOfAnother() {
    wakes.plan("mac", 10 * minute)
    wakes.plan("off", 30 * minute)
    assertEquals("the sooner one counts", 10 * minute, alarms.last())
    wakes.forget("mac")
    assertEquals(30 * minute, alarms.last())
  }

  @Test fun theLockLastsAsLongAsTheOneWhoNeedsItLongest() {
    val holds = Holds { clock }
    assertEquals(70_000L, holds.hold("mac", 70_000))
    assertEquals("a short one does not cut the long one", 70_000L, holds.hold("pc", 500))
    clock += 1_000
    assertEquals(69_000L, holds.hold("pc", 0))
    assertEquals(0L, holds.hold("mac", 0))
  }

  @Test fun aCallNamesTheComputerThatRingsAndAnotherOneDoesNotEndIt() {
    val (mac, pc) = "a".repeat(64) to "b".repeat(64)
    assertEquals("$mac/bot-call-1", ringOf(mac, "bot-call-1"))
    assertTrue(isRingOf("$mac/bot-call-1", mac))
    assertFalse(isRingOf("$mac/bot-call-1", pc))
    assertFalse("a name without its end is no name", isRingOf("$mac/bot-call-1", "a".repeat(63)))
  }

  @Test fun theSameConversationOfAnotherComputerIsNotOnTheScreen() {
    val notice = Notice("1", "desk-finished", "text", "app-1")
    assertTrue(notice.isOnScreen(true, "app-1", samePlace = true))
    assertFalse(notice.isOnScreen(true, "app-1", samePlace = false))
  }

  @Test fun theSameNumberOfANoticeFromTwoComputersIsTwoNotices() {
    val shown = mutableListOf<String>()
    fun phone(node: String) = object : NoticeLoop.Host {
      override fun canShow() = true
      override fun show(notice: Notice) = shown.add(node)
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
    val notice = Notice("together-1", "desk-approval", "text")
    for (node in listOf("mac", "pc", "mac")) assertTrue(NoticeLoop.showOnce(notice, phone(node), node))
    assertEquals(listOf("mac", "pc"), shown)
  }

  @Test fun theLineAboutAllComputersIsTrueForAll() {
    val links = Links()
    assertTrue(links.set("mac", LinkState.QUIET))
    assertFalse("nothing new, nothing to draw", links.set("mac", LinkState.QUIET))
    assertEquals(LinkState.QUIET, links.common())
    links.set("pc", LinkState.AWAY)
    assertEquals(null, links.common())
    assertEquals(1, links.there())
    links.keep(setOf("pc"))
    assertEquals(LinkState.AWAY, links.common())
  }
}
