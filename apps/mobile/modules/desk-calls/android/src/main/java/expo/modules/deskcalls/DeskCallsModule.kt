package expo.modules.deskcalls

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.Ringtone
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.functions.Queues

/** Only presents already authenticated pending calls. This module never pairs or answers a call. */
class DeskCallsModule : Module() {
  private val handler = Handler(Looper.getMainLooper())
  private var tone: Ringtone? = null
  private val stop = Runnable { stopTone() }

  override fun definition() = ModuleDefinition {
    Name("DeskCalls")
    AsyncFunction("startRing") {
      stopTone()
      appContext.reactContext?.let { context ->
        tone = RingtoneManager.getRingtone(context, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE))
        tone?.play()
        handler.postDelayed(stop, 60_000)
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("stopRing") { stopTone() }.runOnQueue(Queues.MAIN)
    AsyncFunction("present") { id: String, title: String, body: String, channelName: String ->
      val context = appContext.reactContext ?: return@AsyncFunction "unavailable"
      if (id.isEmpty() || id.length > 200) return@AsyncFunction "unavailable"
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (Build.VERSION.SDK_INT >= 33 &&
          context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
        return@AsyncFunction "unavailable"
      if (!manager.areNotificationsEnabled()) return@AsyncFunction "unavailable"
      val channel = "desk-incoming-call-v1"
      val audio = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build()
      manager.createNotificationChannel(NotificationChannel(channel, channelName.take(100), NotificationManager.IMPORTANCE_HIGH).apply {
        lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        enableVibration(true)
        vibrationPattern = longArrayOf(0, 400, 200, 400)
        setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), audio)
      })
      // An immutable launch intent only foregrounds the existing app. The JS side must
      // re-read pendingCalls over the paired transport; no caller or approval is trusted here.
      val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
        ?: return@AsyncFunction "unavailable"
      launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      val pending = PendingIntent.getActivity(context, id.hashCode(), launch,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
      val fullScreen = Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent()
      // The status bar shows only the shape: the app icon would be a white dot there.
      @Suppress("DiscouragedApi")
      val shape = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
      val notification = Notification.Builder(context, channel)
        .setSmallIcon(if (shape != 0) shape else context.applicationInfo.icon)
        .setContentTitle(title.take(160))
        .setContentText(body.take(300))
        .setCategory(Notification.CATEGORY_CALL)
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .setContentIntent(pending)
        .setAutoCancel(true)
        .setTimeoutAfter(60_000)
        .setOnlyAlertOnce(true)
      if (fullScreen) notification.setFullScreenIntent(pending, true)
      manager.notify("desk-call:" + id, 1, notification.build())
      // Android 14+ can require user-controlled special access. Never bypass it.
      if (fullScreen) "full-screen" else "notification"
    }
    AsyncFunction("dismiss") { id: String ->
      appContext.reactContext?.let { context ->
        (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel("desk-call:" + id, 1)
      }
    }
    OnDestroy { handler.post { stopTone() } }
  }
  private fun stopTone() {
    handler.removeCallbacks(stop)
    tone?.stop()
    tone = null
  }
}
