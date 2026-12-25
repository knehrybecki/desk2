package expo.modules.deskiroh

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NoticeTest {
  private class Phone(var shows: Boolean = true) : NoticeLoop.Host {
    val shown = mutableListOf<String>()
    override fun canShow() = shows
    override fun show(notice: Notice): Boolean = shows.also { if (it) shown += notice.id }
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

  @Test fun onlyTheConversationOnTheScreenNeedsNoNotice() {
    val notice = Notice("1", "desk-finished", "text", "app-1")
    assertTrue(notice.isOnScreen(true, "app-1"))
    assertFalse("another conversation is open", notice.isOnScreen(true, "app-2"))
    assertFalse("the list of sessions is open", notice.isOnScreen(true, null))
    assertFalse("the app is behind another one", notice.isOnScreen(false, "app-1"))
    assertFalse("an older Desk does not say which one", Notice("1", "desk-finished", "text").isOnScreen(true, null))
  }

  @Test fun whatWasReadOnTheComputerLeavesThePhone() {
    assertEquals(listOf("desk-approval", "desk-finished"), settledGroups(0, 0, emptyList()))
    assertEquals("something of it still waits", listOf("desk-finished"), settledGroups(2, 0, emptyList()))
    assertEquals("a new one has just come", listOf("desk-approval"), settledGroups(0, 0, listOf(Notice("1", "desk-finished", "text"))))
    assertEquals(emptyList<String>(), settledGroups(1, 1, emptyList()))
  }

  @Test fun theServiceRunsOnlyWithSomethingToShow() {
    val on = LinkSettings(Link("secret", "node", null, emptyList()), notices = true, english = false)
    for (notices in listOf(true, false)) for (stopped in listOf(true, false)) for (canShow in listOf(true, false)) {
      assertEquals("$notices $stopped $canShow", notices && !stopped && canShow, mayRun(on.copy(notices = notices), stopped, canShow))
    }
    assertFalse("not paired", mayRun(null, stopped = false, canShow = true))
  }

  @Test fun theGoodbyeIsSaidOnceAndDoesNotWaitForASilentComputer() {
    assertFalse("Desk still counts on the phone", isOver(true, 0))
    assertFalse("nothing has been said yet", isOver(null, 0))
    assertTrue(isOver(false, 1))
    assertFalse("one more try", isOver(null, 1))
    assertTrue(isOver(null, 2))
  }

  @Test fun aNoticeIsShownOnceAndOneNotShownIsNotConfirmed() {
    val phone = Phone(shows = false)
    val notice = Notice("once-1", "desk-approval", "text")
    assertFalse(NoticeLoop.showOnce(notice, phone))
    phone.shows = true
    assertTrue(NoticeLoop.showOnce(notice, phone))
    assertTrue("it came again, because the confirmation was lost", NoticeLoop.showOnce(notice, phone))
    assertEquals(listOf("once-1"), phone.shown)
  }
}
