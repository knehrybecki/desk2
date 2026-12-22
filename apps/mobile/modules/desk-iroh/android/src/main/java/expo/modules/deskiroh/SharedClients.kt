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

  /** Dials, or waits for the one who is dialing. Every success needs one `release`. */
  fun acquire(link: Link): Long {
    val slot = synchronized(slots) { slots.getOrPut(link) { Slot() }.also { it.users++ } }
    synchronized(slot) {
      if (slot.pointer == 0L) {
        try {
          slot.pointer = open(link)
        } catch (e: Throwable) {
          synchronized(slots) { if (--slot.users == 0) slots.remove(link) }
          throw e
        }
      }
      return slot.pointer
    }
  }

  fun release(pointer: Long) {
    val last = synchronized(slots) {
      val entry = slots.entries.firstOrNull { it.value.pointer == pointer } ?: return
      (--entry.value.users == 0).also { if (it) slots.remove(entry.key) }
    }
    if (last) free(pointer)
  }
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
