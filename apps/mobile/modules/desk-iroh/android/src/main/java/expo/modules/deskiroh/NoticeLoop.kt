package expo.modules.deskiroh

import org.json.JSONArray
import org.json.JSONObject

internal class Notice(val id: String, val kind: String, val text: String)

internal enum class LinkState { ON, OFF, OLD_DESK, AWAY }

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
    fun show(notice: Notice)
    fun state(loop: NoticeLoop, state: LinkState)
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
    var ack = emptyList<String>()
    try {
      while (!stopped) {
        val allowed = settings.notices && host.canShow()
        if (!allowed && told == false) {
          host.stayAwake(this, false)
          pause(60_000)
          continue
        }
        host.stayAwake(this, true)
        try {
          if (pointer == 0L) pointer = DeskClients.shared.acquire(settings.link)
          val data = ask(pointer, ack, allowed, told == allowed)
          if (stopped) return
          failures = 0
          told = allowed
          host.state(this, if (allowed && data.optBoolean("on", true)) LinkState.ON else LinkState.OFF)
          val list = data.getJSONArray("notices")
          ack = List(list.length()) { i ->
            val item = list.getJSONObject(i)
            val id = item.getString("id")
            // The same notice comes again when the confirmation was lost.
            if (isNew(id)) host.show(Notice(id, item.getString("kind"), item.getString("text")))
            id
          }
        } catch (e: Refused) {
          host.state(this, if (e.code == "bad_request") LinkState.OLD_DESK else LinkState.AWAY)
          rest(if (e.code == "bad_request" || e.code == "unauthorized") 600_000 else 30_000)
        } catch (e: Exception) {
          if (stopped) return
          failures++
          // A few tries on the same client first: it dials again by itself.
          if (pointer != 0L && failures % 3 == 0) {
            DeskClients.shared.release(pointer)
            pointer = 0L
          }
          if (failures >= 3) host.state(this, LinkState.AWAY)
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

  private companion object {
    /** Of all loops: a changed setting starts a new one, before the old one confirmed its last notice. */
    val shown = LinkedHashSet<String>()

    fun isNew(id: String): Boolean = synchronized(shown) {
      shown.add(id).also { if (shown.size > 200) shown.remove(shown.first()) }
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
