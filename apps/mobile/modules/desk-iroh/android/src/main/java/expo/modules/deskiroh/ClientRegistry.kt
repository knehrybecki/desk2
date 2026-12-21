package expo.modules.deskiroh

/** Handles are local to a module. A close retires a handle before freeing the last lease. */
internal class ClientRegistry(private val free: (Long) -> Unit) {
  private data class Entry(val pointer: Long, var users: Int = 0, var retired: Boolean = false)
  private val lock = Any()
  private val entries = mutableMapOf<Int, Entry>()
  private var next = 1
  private var destroyed = false

  fun register(pointer: Long): Int {
    val handle = synchronized(lock) {
      if (destroyed || next == Int.MAX_VALUE) null
      else next++.also { entries[it] = Entry(pointer) }
    }
    if (handle == null) {
      free(pointer)
      throw IllegalStateException("closed")
    }
    return handle
  }

  fun <T> use(handle: Int, block: (Long) -> T): T {
    val entry = synchronized(lock) {
      entries[handle]?.also { it.users++ } ?: throw IllegalStateException("not connected")
    }
    try {
      return block(entry.pointer)
    } finally {
      val release = synchronized(lock) { --entry.users == 0 && entry.retired }
      if (release) free(entry.pointer)
    }
  }

  /** Called on a worker; in-flight requests release the retired entry themselves. */
  fun close(handle: Int) {
    val release = synchronized(lock) {
      entries.remove(handle)?.also { it.retired = true }?.takeIf { it.users == 0 }
    }
    release?.let { free(it.pointer) }
  }

  /** Synchronous invalidation only: the caller frees idle clients off the UI thread. */
  fun destroy(): List<Long> = synchronized(lock) {
    destroyed = true
    val idle = entries.values.onEach { it.retired = true }.filter { it.users == 0 }.map { it.pointer }
    entries.clear()
    idle
  }
}
