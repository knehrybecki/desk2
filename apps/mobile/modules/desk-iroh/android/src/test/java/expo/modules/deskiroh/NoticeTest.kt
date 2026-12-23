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
    override fun stayAwake(loop: NoticeLoop, on: Boolean) {}
    override fun wakeLater(delay: Long) {}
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
