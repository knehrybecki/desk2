package expo.modules.deskiroh

import org.json.JSONArray
import org.json.JSONObject

/** `chat` is the conversation it is about, never shown; empty from an older Desk. */
internal class Notice(val id: String, val kind: String, val text: String, val chat: String = "") {
  /** The owner has this very conversation before their eyes. Being in the app somewhere else is not enough. */
  fun isOnScreen(inFront: Boolean, open: String?, samePlace: Boolean = true): Boolean = inFront && samePlace && chat.isNotEmpty() && chat == open

  companion object {
    fun from(item: JSONObject) = Notice(item.getString("id"), item.getString("kind"), item.getString("text"), item.optString("chat"))
  }
}

/** The notices to take off the phone: everything of their group has been read or answered elsewhere. */
internal fun settledGroups(waiting: Int, finished: Int, arrived: List<Notice>): List<String> =
  listOf("desk-approval" to waiting, "desk-finished" to finished)
    .filter { (group, count) -> count == 0 && arrived.none { it.kind == group } }.map { it.first }

/** What Desk has said during "Done for today" is old news once that is over. */
internal const val ALARM = "desk-alarm"
/** An incoming call notification; dismissed as soon as the desktop stops ringing. */
internal const val CALL = "desk-call"
/** A missed-call notification; stays until read and opens the conversation that called. */
internal const val MISSED_CALL = "desk-missed-call"

/** A ring as the app and `desk-calls` know it: two computers may name their rings the same. */
internal fun ringOf(node: String, ringId: String): String = "$node/$ringId"
internal fun isRingOf(ring: String, node: String): Boolean = ring.startsWith("$node/")

/** `QUIET`: nothing works on the computer, so the phone has hung up and looks again later. */
internal enum class LinkState { ON, OFF, OLD_DESK, AWAY, QUIET }

/** What Desk says to one question. `rest`: seconds in which nothing is to be expected, 0 from an older Desk. `silent`: "Done for today" is on, or an older Desk does not say. `ringing`: a call is still ringing on Desk, or an older Desk does not say. */
internal class Answer(val on: Boolean, val notices: List<Notice>, val waiting: Int?, val finished: Int?, val rest: Int = 0, val call: Boolean = false, val silent: Boolean = true, val ringing: Boolean = true) {
  companion object {
    fun from(data: JSONObject): Answer {
      val list = data.getJSONArray("notices")
      // An older Desk does not count them: then only the owner takes a notice away.
      val open = data.optJSONObject("open")
      return Answer(
        data.optBoolean("on", true), List(list.length()) { i -> Notice.from(list.getJSONObject(i)) },
        open?.getInt("waiting"), open?.getInt("finished"), data.optInt("rest"), data.optBoolean("call"),
        data.optBoolean("silent", true), data.optBoolean("ringing", true)
      )
    }
  }
}

/** With notices off: Desk knows it, or does not answer the second time either. */
internal fun isOver(told: Boolean?, tries: Int): Boolean = told == false || tries >= 2

/** How long to wait after so many failures in a row. */
internal fun retryDelay(failures: Int): Long = when {
  failures <= 1 -> 1_000L
  failures == 2 -> 3_000L
  failures == 3 -> 10_000L
  failures < LONG_AWAY -> 60_000L
  failures < LONG_AWAY + 6 -> 600_000L
  // Off since an hour. The screen and a new network bring a try at once (`look`).
  failures < DAY_AWAY -> 1_800_000L
  else -> 10_800_000L
}

/** So many failures mean a computer that is off. */
internal const val LONG_AWAY = 6
/** Off for about a day: a computer that is rarely used must not cost as much as one that works. */
internal const val DAY_AWAY = LONG_AWAY + 6 + 48
/** Such a computer is not dialed at every look at the phone either, only after so long. */
internal const val DAY_AWAY_REST_MS = 1_800_000L

/** For how long this phone stays awake with its questions, after it slept through an answer so often. */
internal fun awakeFor(missed: Int): Long = minOf(1_800_000L shl (missed - 1).coerceIn(0, 4), 28_800_000L)

/** One question or one dial takes less, also with a computer that is silent. */
internal const val WORK_MS = 70_000L
/** Till a question has left the phone. */
internal const val SEND_MS = 500L
/** While connected, an alarm looks so often whether the connection is still there. */
internal const val GUARD_MS = 600_000L

/**
 * Comes to Desk for notices and shows them, all in Kotlin: React Native stops its timers as soon as
 * the app leaves the screen. One question waits up to 25 s on the computer, so a notice arrives at
 * once. A notice is confirmed with the next question, after it has been shown.
 *
 * The phone sleeps while a question waits: a foreground service keeps its network in Doze, and the
 * packet with the answer wakes the processor. With nothing to expect (`Answer.rest`) it hangs up, for the
 * connection alone sends a packet every 5 s, both ways.
 */
internal class NoticeLoop(val settings: LinkSettings, private val host: Host, private val desk: Desk = NativeDesk) : Thread("desk-notices") {
  interface Host {
    /** Notifications are allowed in the phone's settings. */
    fun canShow(): Boolean
    /** True when system settings (e.g. DND without channel bypass or muted call channel) silence call rings. */
    fun isRingBlocked(): Boolean = false
    /** False when the phone did not show it, so Desk must not hear that it did. */
    fun show(notice: Notice): Boolean
    /** Takes the notice of this group away, when there is one. */
    fun hide(group: String)
    fun state(loop: NoticeLoop, state: LinkState)
    /** Desk has heard whether this phone shows its notices. */
    fun told(shows: Boolean)
    /** Nothing may be shown any more, so there is nothing left to do. */
    fun done(loop: NoticeLoop)
    /** The processor may not sleep for so long; 0 ends it. */
    fun stayAwake(loop: NoticeLoop, ms: Long)
    fun wakeLater(delay: Long)
    /** The app is on the screen, and asks for itself every few seconds. */
    fun inFront(): Boolean
    fun hasNetwork(): Boolean
    /** Since the start of the phone, with its sleep. */
    fun clock(): Long
    /** How much of `clock` the processor has slept. */
    fun slept(): Long
  }
  /** The connection. */
  interface Desk {
    fun acquire(link: Link): Long
    fun release(pointer: Long)
    fun isCurrent(pointer: Long): Boolean
    /** Hangs up until the next question. False while the app has a request on its way. */
    fun sleep(pointer: Long): Boolean
    /** Without `wait` the answer comes at once: the first one tells that the connection works. */
    fun ask(pointer: Long, ack: List<String>, allowed: Boolean, wait: Boolean, english: Boolean, ringBlocked: Boolean = false): Answer
  }
  internal class Refused(val code: String) : Exception(code)

  private val lock = Object()
  private var poked = false
  @Volatile private var stopped = false

  fun finish() { stopped = true; poke() }

  /** In a pause in which the phone may sleep, and since when; `away` when the computer did not answer. */
  @Volatile private var restingSince = 0L
  @Volatile private var away = false
  @Volatile private var longGone = false
  /** When the last question left. A computer that is there answers it within 25 s. */
  @Volatile private var askedAt = 0L

  fun isResting(): Boolean = restingSince != 0L

  /** Not at rest, and yet no answer for longer than one may take. */
  fun isLost(): Boolean = restingSince == 0L && host.clock() - askedAt > 60_000

  /** A good moment to look: the screen went on (`network` false) or the phone has a network again. */
  fun look(network: Boolean) {
    val since = restingSince
    if (since == 0L) return
    val rested = host.clock() - since
    if (if (longGone) rested > DAY_AWAY_REST_MS else if (network) away else rested > 60_000) poke()
  }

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
    /** After a rest the first answer comes at once, and may send the phone to rest again. */
    var rested = false
    var guardedTill = 0L
    /** This phone has slept through so many answers, and stays awake with its questions until then. */
    var missed = 0
    var awakeTill = 0L
    var call = false
    try {
      while (!stopped) {
        val allowed = settings.notices && host.canShow()
        if (allowed) goodbyes = 0 else if (isOver(told, goodbyes++)) {
          host.done(this)
          return
        }
        host.stayAwake(this, WORK_MS)
        val slept = host.slept()
        var waits = false
        try {
          if (allowed && !host.hasNetwork()) {
            host.state(this, LinkState.AWAY)
            told = null
            if (pointer != 0L) desk.sleep(pointer)
            // The phone is offline, which says nothing about the computer: not the pause of one that is off for a day.
            rest(retryDelay(DAY_AWAY - 1), true)
            continue
          }
          // The app has connected anew: two clients with one key would push each other off the relay.
          if (pointer != 0L && !desk.isCurrent(pointer)) {
            desk.release(pointer)
            pointer = 0L
          }
          if (pointer == 0L) pointer = desk.acquire(settings.link)
          // Dialing takes long: a newer loop may have told Desk something else by now.
          if (stopped) return
          waits = told == allowed && !rested
          if (waits) {
            if (host.clock() >= guardedTill) {
              host.wakeLater(GUARD_MS)
              guardedTill = host.clock() + GUARD_MS
            }
            // A call that is open stays awake as a whole.
            if (!call && host.clock() >= awakeTill) host.stayAwake(this, SEND_MS)
          }
          askedAt = host.clock()
          val data = desk.ask(pointer, ack, allowed, waits, settings.english, host.isRingBlocked())
          host.stayAwake(this, WORK_MS)
          if (stopped) return
          failures = 0
          longGone = false
          rested = false
          call = data.call
          // It slept and heard the answer all the same.
          if (waits && host.slept() - slept > 1_000) missed = 0
          if (told != allowed) host.told(allowed)
          told = allowed
          val quiet = allowed && data.rest > 0 && data.notices.isEmpty() && !host.inFront() && desk.sleep(pointer)
          host.state(this, if (!allowed || !data.on) LinkState.OFF else if (quiet) LinkState.QUIET else LinkState.ON)
          if (data.waiting != null && data.finished != null) settledGroups(data.waiting, data.finished, data.notices).forEach(host::hide)
          if (!data.silent) host.hide(ALARM)
          if (!data.ringing && data.notices.none { it.kind == CALL }) host.hide(CALL)
          ack = data.notices.filter { showOnce(it, host, settings.link.node) }.map { it.id }
          if (quiet) {
            rest(data.rest.coerceIn(60, 1_800) * 1_000L, false)
            guardedTill = 0L
            rested = true
          }
        } catch (e: Exception) {
          host.stayAwake(this, WORK_MS)
          if (stopped) return
          rested = false
          call = false
          if (!allowed) {
            // Only a goodbye: one more try on a new client, not the long wait for a computer that is off.
            if (pointer != 0L) desk.release(pointer)
            pointer = 0L
            pause(1_000)
            continue
          }
          val code = (e as? Refused)?.code
          if (code == "bad_request" || code == "unauthorized") {
            host.state(this, if (code == "bad_request") LinkState.OLD_DESK else LinkState.AWAY)
            told = null
            guardedTill = 0L
            if (pointer != 0L) desk.sleep(pointer)
            rest(600_000, true)
            continue
          }
          // The computer spoke and the phone did not wake up, or the network was gone and nothing said so.
          if (waits && host.slept() - slept > 30_000) awakeTill = host.clock() + awakeFor(++missed)
          failures++
          longGone = failures >= DAY_AWAY
          // A few tries on the same client first: it dials again by itself.
          if (pointer != 0L && failures % 3 == 0) {
            // Also what the app may still hold: it would look for the computer all the time.
            desk.sleep(pointer)
            desk.release(pointer)
            pointer = 0L
          }
          if (failures >= 3) {
            host.state(this, LinkState.AWAY)
            // The next answer comes at once then, and with it the news that the computer is back.
            told = null
          }
          if (failures <= 3) pause(retryDelay(failures)) else {
            guardedTill = 0L
            if (pointer != 0L) desk.sleep(pointer)
            rest(retryDelay(failures), true)
          }
        }
      }
    } catch (_: LinkageError) {
      // A build without the native library has no connection at all.
    } finally {
      host.stayAwake(this, 0)
      if (pointer != 0L) desk.release(pointer)
    }
  }

  internal companion object {
    /** Of all loops: a changed setting starts a new one, before the old one confirmed its last notice. */
    private val shown = LinkedHashSet<String>()

    /** True when the phone has shown it, now or before: it comes again when the confirmation was lost. */
    fun showOnce(notice: Notice, host: Host, node: String = ""): Boolean = synchronized(shown) {
      // Each computer counts its notices by itself.
      val id = "$node ${notice.id}"
      if (id in shown) return true
      if (!host.show(notice)) return false
      shown.add(id)
      if (shown.size > 200) shown.remove(shown.first())
      true
    }
  }

  /** A long pause in which the phone may sleep; an alarm ends it. */
  private fun rest(ms: Long, away: Boolean) {
    this.away = away
    restingSince = host.clock()
    host.wakeLater(ms)
    host.stayAwake(this, 0)
    pause(ms)
    restingSince = 0L
  }
}

/** The client that the app uses too. */
internal object NativeDesk : NoticeLoop.Desk {
  override fun acquire(link: Link): Long = DeskClients.shared.acquire(link)
  override fun release(pointer: Long) = DeskClients.shared.release(pointer)
  override fun isCurrent(pointer: Long): Boolean = DeskClients.shared.isCurrent(pointer)
  override fun sleep(pointer: Long): Boolean = NativeBridge.sleep(pointer)
  override fun ask(pointer: Long, ack: List<String>, allowed: Boolean, wait: Boolean, english: Boolean, ringBlocked: Boolean): Answer {
    val question = JSONObject()
      .put("type", "notices")
      .put("ack", JSONArray(ack))
      .put("allowed", allowed)
      .put("wait", if (wait) 25 else 0)
      .put("language", if (english) "en" else "pl")
      .put("ringCap", true)
      .put("ringBlocked", ringBlocked)
    val answer = JSONObject(NativeBridge.request(pointer, question.toString().toByteArray(Charsets.UTF_8)).toString(Charsets.UTF_8))
    if (answer.getString("type") == "error") throw NoticeLoop.Refused(answer.optString("code"))
    return Answer.from(answer.getJSONObject("data"))
  }
}
