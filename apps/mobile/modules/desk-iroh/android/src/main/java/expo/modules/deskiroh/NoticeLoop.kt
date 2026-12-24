package expo.modules.deskiroh

import org.json.JSONArray
import org.json.JSONObject

/** `chat` is the conversation it is about, never shown; empty from an older Desk. */
internal class Notice(val id: String, val kind: String, val text: String, val chat: String = "") {
  /** The owner has this very conversation before their eyes. Being in the app somewhere else is not enough. */
  fun isOnScreen(inFront: Boolean, open: String?): Boolean = inFront && chat.isNotEmpty() && chat == open

  companion object {
    fun from(item: JSONObject) = Notice(item.getString("id"), item.getString("kind"), item.getString("text"), item.optString("chat"))
  }
}

/** The notices to take off the phone: everything of their group has been read or answered elsewhere. */
internal fun settledGroups(waiting: Int, finished: Int, arrived: List<Notice>): List<String> =
  listOf("desk-approval" to waiting, "desk-finished" to finished)
    .filter { (group, count) -> count == 0 && arrived.none { it.kind == group } }.map { it.first }

internal enum class LinkState { ON, OFF, OLD_DESK, AWAY }

/** With notices off: Desk knows it, or does not answer the second time either. */
internal fun isOver(told: Boolean?, tries: Int): Boolean = told == false || tries >= 2

/** How long to wait after so many failures in a row. */
internal fun retryDelay(failures: Int): Long = when {
  failures <= 1 -> 1_000L
  failures == 2 -> 3_000L
  failures == 3 -> 10_000L
  failures < LONG_AWAY -> 60_000L
  else -> 600_000L
}

/** So many failures mean a computer that is off, about ten minutes: the phone may sleep between tries. */
internal const val LONG_AWAY = 12

/**
 * Comes to Desk for notices and shows them, all in Kotlin: React Native stops its timers as soon as
 * the app leaves the screen. One question waits up to 25 s on the computer, so a notice arrives at
 * once. A notice is confirmed with the next question, after it has been shown.
 */
internal class NoticeLoop(val settings: LinkSettings, private val host: Host) : Thread("desk-notices") {
  interface Host {
    /** Notifications are allowed in the phone's settings. */
    fun canShow(): Boolean
    /** False when the phone did not show it, so Desk must not hear that it did. */
    fun show(notice: Notice): Boolean
    /** Takes the notice of this group away, when there is one. */
    fun hide(group: String)
    fun state(loop: NoticeLoop, state: LinkState)
    /** Desk has heard whether this phone shows its notices. */
    fun told(shows: Boolean)
    /** Nothing may be shown any more, so there is nothing left to do. */
    fun done(loop: NoticeLoop)
    /** The processor must stay awake, or the connection dies while the screen is off. */
    fun stayAwake(loop: NoticeLoop, on: Boolean)
    fun wakeLater(delay: Long)
  }
  private class Refused(val code: String) : Exception(code)

  private val lock = Object()
  private var poked = false
  @Volatile private var stopped = false

  fun finish() { stopped = true; poke() }

  /** Tries now instead of at the end of a pause. */
  fun poke() = synchronized(lock) { poked = true; lock.notifyAll() }

  private fun pause(ms: Long) = synchronized(lock) {
    if (!poked && !stopped) lock.wait(ms)
    poked = false
  }

  override fun run() {
    var pointer = 0L
    var failures = 0
    var told: Boolean? = null
    var goodbyes = 0
    var ack = emptyList<String>()
    try {
      while (!stopped) {
        val allowed = settings.notices && host.canShow()
        if (allowed) goodbyes = 0 else if (isOver(told, goodbyes++)) {
          host.done(this)
          return
        }
        host.stayAwake(this, true)
        try {
          // The app has connected anew: two clients with one key would push each other off the relay.
          if (pointer != 0L && !DeskClients.shared.isCurrent(pointer)) {
            DeskClients.shared.release(pointer)
            pointer = 0L
          }
          if (pointer == 0L) pointer = DeskClients.shared.acquire(settings.link)
          // Dialing takes long: a newer loop may have told Desk something else by now.
          if (stopped) return
          val data = ask(pointer, ack, allowed, told == allowed)
          if (stopped) return
          failures = 0
          if (told != allowed) host.told(allowed)
          told = allowed
          host.state(this, if (allowed && data.optBoolean("on", true)) LinkState.ON else LinkState.OFF)
          val list = data.getJSONArray("notices")
          val arrived = List(list.length()) { i -> Notice.from(list.getJSONObject(i)) }
          // An older Desk does not count them: then only the owner takes a notice away.
          data.optJSONObject("open")?.let { open -> settledGroups(open.getInt("waiting"), open.getInt("finished"), arrived).forEach(host::hide) }
          ack = arrived.filter { showOnce(it, host) }.map { it.id }
        } catch (e: Exception) {
          if (stopped) return
          if (!allowed) {
            // Only a goodbye: one more try on a new client, not the long wait for a computer that is off.
            if (pointer != 0L) DeskClients.shared.release(pointer)
            pointer = 0L
            pause(1_000)
            continue
          }
          val code = (e as? Refused)?.code
          if (code == "bad_request" || code == "unauthorized") {
            host.state(this, if (code == "bad_request") LinkState.OLD_DESK else LinkState.AWAY)
            told = null
            rest(600_000)
            continue
          }
          failures++
          // A few tries on the same client first: it dials again by itself.
          if (pointer != 0L && failures % 3 == 0) {
            DeskClients.shared.release(pointer)
            pointer = 0L
          }
          if (failures >= 3) {
            host.state(this, LinkState.AWAY)
            // The next answer comes at once then, and with it the news that the computer is back.
            told = null
          }
          if (failures < LONG_AWAY) pause(retryDelay(failures)) else rest(retryDelay(failures))
        }
      }
    } catch (_: LinkageError) {
      // A build without the native library has no connection at all.
    } finally {
      host.stayAwake(this, false)
      if (pointer != 0L) DeskClients.shared.release(pointer)
    }
  }

  internal companion object {
    /** Of all loops: a changed setting starts a new one, before the old one confirmed its last notice. */
    private val shown = LinkedHashSet<String>()

    /** True when the phone has shown it, now or before: it comes again when the confirmation was lost. */
    fun showOnce(notice: Notice, host: Host): Boolean = synchronized(shown) {
      if (notice.id in shown) return true
      if (!host.show(notice)) return false
      shown.add(notice.id)
      if (shown.size > 200) shown.remove(shown.first())
      true
    }
  }

  /** A long pause in which the phone may sleep; an alarm ends it. */
  private fun rest(ms: Long) {
    host.stayAwake(this, false)
    host.wakeLater(ms)
    pause(ms)
  }

  /** Without `wait` the answer comes at once: the first one tells that the connection works. */
  private fun ask(pointer: Long, ack: List<String>, allowed: Boolean, wait: Boolean): JSONObject {
    val question = JSONObject().put("type", "notices").put("ack", JSONArray(ack)).put("allowed", allowed)
      .put("wait", if (wait) 25 else 0).put("language", if (settings.english) "en" else "pl")
    val answer = JSONObject(NativeBridge.request(pointer, question.toString().toByteArray(Charsets.UTF_8)).toString(Charsets.UTF_8))
    if (answer.getString("type") == "error") throw Refused(answer.optString("code"))
    return answer.getJSONObject("data")
  }
}
