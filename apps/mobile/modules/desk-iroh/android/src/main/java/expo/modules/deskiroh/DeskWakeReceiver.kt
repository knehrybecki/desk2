package expo.modules.deskiroh

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Brings notifications back after a restart of the phone or an update of the app, without opening it. */
class DeskWakeReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == ACTION_POKE && DeskKeepAliveService.poke()) return
    if (DeskKeepAliveService.mayRun(context)) DeskKeepAliveService.launch(context)
  }

  companion object {
    const val ACTION_POKE = "expo.modules.deskiroh.action.POKE"
  }
}
