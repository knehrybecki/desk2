package expo.modules.deskiroh

/** Which computer, and the key this phone shows it. */
internal data class Link(val secret: String, val node: String, val relay: String?, val addrs: List<String>)

/**
 * One native client per computer for everyone in this process. The app and the background service
 * use the same key, and two clients with one key would push each other off the relay.
 */
internal class SharedClients(private val open: (Link) -> Long, private val free: (Long) -> Unit) {
  private class Slot { @Volatile var pointer = 0L; var users = 0 }
  private val slots = HashMap<Link, Slot>()
  /** Every slot in use, also one whose place a fresh client has taken. */
  private val all = HashSet<Slot>()

  /**
   * Dials, or waits for the one who is dialing. Every success needs one `release`. `fresh` does not
   * take the client there is: it may hang on a computer that was away, and learns of it only after 30 s.
   */
  fun acquire(link: Link, fresh: Boolean = false): Long {
    val slot = synchronized(slots) {
      if (fresh) slots.remove(link)
      slots.getOrPut(link) { Slot().also { all += it } }.also { it.users++ }
    }
    synchronized(slot) {
      if (slot.pointer == 0L) {
        try {
          slot.pointer = open(link)
        } catch (e: Throwable) {
          synchronized(slots) { if (--slot.users == 0) forget(slot) }
          throw e
        }
      }
      return slot.pointer
    }
  }

  fun release(pointer: Long) {
    val last = synchronized(slots) {
      val slot = all.firstOrNull { it.pointer == pointer } ?: return
      (--slot.users == 0).also { if (it) forget(slot) }
    }
    if (last) free(pointer)
  }

  private fun forget(slot: Slot) {
    all.remove(slot)
    slots.values.remove(slot)
  }

  /** False when a fresh client has taken its place: let go of this one and `acquire` again. */
  fun isCurrent(pointer: Long): Boolean = synchronized(slots) { slots.values.any { it.pointer == pointer } }
}

internal object DeskClients {
  /** `NativeBridge.prepare` comes first. */
  val shared = SharedClients({ link ->
    NativeBridge.connect(
      link.secret.toByteArray(Charsets.UTF_8), link.node.toByteArray(Charsets.UTF_8),
      link.relay?.toByteArray(Charsets.UTF_8), link.addrs.joinToString(",").toByteArray(Charsets.UTF_8)
    )
  }, { NativeBridge.close(it) })
}
