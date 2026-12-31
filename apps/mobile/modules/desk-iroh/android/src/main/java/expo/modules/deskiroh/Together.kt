package expo.modules.deskiroh

/**
 * What the loops of several computers have in common, so that more computers do not mean more wake-ups:
 * one alarm for all of them. `now`: since the start of the phone, with its sleep. `set`: the alarm goes off after so long.
 */
internal class Wakes(private val now: () -> Long, private val set: (Long) -> Unit) {
  private class Plan(val from: Long, val at: Long)
  private val plans = HashMap<String, Plan>()

  /** This computer wants to be looked at after `delay`. A later plan takes the place of an earlier one. */
  @Synchronized fun plan(node: String, delay: Long) {
    val from = now()
    plans[node] = Plan(from, from + delay)
    arm()
  }

  @Synchronized fun forget(node: String) {
    if (plans.remove(node) != null) arm()
  }

  /**
   * The alarm went off: whom to look at now. Also those who would come in the next minutes: the phone is awake and its
   * radio is on, and from then on they come together. Not sooner: looking for a computer that is off costs the most.
   */
  @Synchronized fun due(): Set<String> {
    val moment = now()
    val due = plans.filterValues { it.at - moment <= minOf((it.at - it.from) / 2, JOIN_MS) }.keys.toSet()
    // Android may ring early by a moment, and then nobody is due yet.
    if (due.isEmpty()) arm()
    due.forEach(plans::remove)
    if (due.isNotEmpty() && plans.isNotEmpty()) arm()
    return due
  }

  private fun arm() {
    val next = plans.values.minOfOrNull { it.at } ?: return
    set((next - now()).coerceAtLeast(1_000))
  }

  private companion object { const val JOIN_MS = 300_000L }
}

/** One wake lock for all loops: it lasts as long as the one who needs it longest, never the sum of them. */
internal class Holds(private val now: () -> Long) {
  private val until = HashMap<String, Long>()

  /** What the lock has to last from now on; 0: nobody needs it. */
  @Synchronized fun hold(node: String, ms: Long): Long {
    if (ms > 0) until[node] = now() + ms else until.remove(node)
    return left()
  }

  @Synchronized fun left(): Long {
    val moment = now()
    until.values.removeAll { it <= moment }
    return (until.values.maxOrNull() ?: return 0L) - moment
  }
}

/** One line about all computers in the ongoing notification. Null: say it as for a single computer. */
internal class Links {
  private val states = LinkedHashMap<String, LinkState>()

  @Synchronized fun set(node: String, state: LinkState): Boolean = states.put(node, state) != state
  @Synchronized fun keep(nodes: Set<String>): Boolean = states.keys.retainAll(nodes)
  @Synchronized fun of(node: String): LinkState? = states[node]
  /** The state they all share, when there is one. */
  @Synchronized fun common(): LinkState? = states.values.distinct().singleOrNull()
  /** Those who are there: working now, or resting because nothing happens on them. */
  @Synchronized fun there(): Int = states.values.count { it == LinkState.ON || it == LinkState.OFF || it == LinkState.QUIET }
}
