package expo.modules.deskiroh

import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * Each connection has threads of its own. A computer that is silent holds every one of them for
 * minutes, and a request to another computer must not stand in line behind it.
 */
internal class Lanes(private val width: Int = 6, private val waiting: Int = 128, dials: Int = 32) {
  /** Dialing, closing and what needs no connection: never in line behind anything. */
  private val common = ThreadPoolExecutor(0, dials, 30, TimeUnit.SECONDS, SynchronousQueue())
  private val lanes = HashMap<Int, ThreadPoolExecutor>()
  private var ended = false

  fun open(handle: Int) = synchronized(lanes) {
    if (!ended) lanes[handle] = ThreadPoolExecutor(width, width, 30, TimeUnit.SECONDS, LinkedBlockingQueue(waiting)).apply { allowCoreThreadTimeOut(true) }
  }

  /** Throws `RejectedExecutionException` when there is no room. An unknown handle gets its refusal from the registry. */
  fun execute(handle: Int?, job: Runnable) {
    // Inside the lock, or `close` could shut the lane down in between.
    synchronized(lanes) { (handle?.let { lanes[it] } ?: common).execute(job) }
  }

  /** What still waits runs, and is refused at once: the registry has let go of the handle before. */
  fun close(handle: Int) = synchronized(lanes) { lanes.remove(handle)?.shutdown(); Unit }

  fun end() = synchronized(lanes) {
    ended = true
    lanes.values.forEach { it.shutdown() }
    lanes.clear()
    common.shutdown()
  }
}
