package expo.modules.deskcalls

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.PowerManager

/** Fires a local delayed test call notification even while the phone is locked or asleep. */
class DeskTestRingReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != DeskCallsModule.ACTION_TEST_RING) return
    val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    val wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "desk:test-ring").apply { setReferenceCounted(false) }
    try {
      wake.acquire(5_000L)
      val title = intent.getStringExtra("title").orEmpty().ifBlank { "Desk" }
      val body = intent.getStringExtra("body").orEmpty().ifBlank { "Próbny dzwonek z Deska." }
      val channelName = intent.getStringExtra("channelName").orEmpty().ifBlank { "Połączenia od agenta" }
      DeskCallsModule.presentCall(context, "test-ring", title, body, channelName)
    } finally {
      if (wake.isHeld) wake.release()
    }
  }
}
