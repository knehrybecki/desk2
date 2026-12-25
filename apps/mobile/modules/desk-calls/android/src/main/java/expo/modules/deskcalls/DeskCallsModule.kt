package expo.modules.deskcalls

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Only presents already authenticated pending calls and inspects system ring readiness. Never pairs, answers, or bypasses DND. */
class DeskCallsModule : Module() {
  private val handler = Handler(Looper.getMainLooper())
  private var tone: Ringtone? = null
  private val stop = Runnable { stopTone() }

  companion object {
    const val CALL_CHANNEL_ID = "desk-incoming-call-v1"
    const val ACTION_RING = "expo.modules.deskcalls.action.RING"
    const val ACTION_DISMISS_RING = "expo.modules.deskcalls.action.DISMISS_RING"
    const val ACTION_TEST_RING = "expo.modules.deskcalls.action.TEST_RING"
    private const val TEST_RING_REQUEST_CODE = 4299

    internal fun ensureCallChannel(context: Context, channelName: String): NotificationChannel? {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val existing = manager.getNotificationChannel(CALL_CHANNEL_ID)
      if (existing != null) return existing
      val audio = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build()
      val created = NotificationChannel(CALL_CHANNEL_ID, channelName.take(100), NotificationManager.IMPORTANCE_HIGH).apply {
        lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        enableVibration(true)
        vibrationPattern = longArrayOf(0, 400, 200, 400)
        setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), audio)
      }
      manager.createNotificationChannel(created)
      return manager.getNotificationChannel(CALL_CHANNEL_ID)
    }

    internal fun presentCall(context: Context, id: String, title: String, body: String, channelName: String): String {
      if (id.isEmpty() || id.length > 200) return "unavailable"
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (Build.VERSION.SDK_INT >= 33 &&
          context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
        return "unavailable"
      if (!manager.areNotificationsEnabled()) return "unavailable"
      ensureCallChannel(context, channelName)
      // An immutable launch intent only foregrounds the existing app. The JS side must
      // re-read pendingCalls over the paired transport; no caller or approval is trusted here.
      val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
        ?: Intent(context, DeskRingActivity::class.java).setAction(ACTION_RING)
      launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      val tapPending = PendingIntent.getActivity(
        context, id.hashCode(), launch,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      val ringIntent = Intent(context, DeskRingActivity::class.java).apply {
        action = ACTION_RING
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        putExtra("title", title.take(160))
        putExtra("body", body.take(300))
        putExtra("tag", "desk-call:$id")
        putExtra("notificationId", 1)
      }
      val fullScreenPending = PendingIntent.getActivity(
        context, (id.hashCode() xor 0x55aa), ringIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      val fullScreen = Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent()
      // The status bar shows only the shape: the app icon would be a white dot there.
      @Suppress("DiscouragedApi")
      val shape = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
      val smallIcon = when {
        shape != 0 -> shape
        context.applicationInfo.icon != 0 -> context.applicationInfo.icon
        else -> android.R.drawable.sym_action_call
      }
      val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Notification.Builder(context, CALL_CHANNEL_ID)
      } else {
        @Suppress("DEPRECATION")
        Notification.Builder(context)
      }
      builder
        .setSmallIcon(smallIcon)
        .setContentTitle(title.take(160))
        .setContentText(body.take(300))
        .setCategory(Notification.CATEGORY_CALL)
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .setContentIntent(tapPending)
        .setAutoCancel(true)
        .setTimeoutAfter(60_000)
      if (fullScreen) builder.setFullScreenIntent(fullScreenPending, true)
      val built = builder.build()
      built.flags = built.flags or Notification.FLAG_INSISTENT
      manager.notify("desk-call:$id", 1, built)
      // Android 14+ can require user-controlled special access. Never bypass it.
      return if (fullScreen) "full-screen" else "notification"
    }

    internal fun isXiaomiDevice(): Boolean {
      val m = (Build.MANUFACTURER ?: "").lowercase()
      val b = (Build.BRAND ?: "").lowercase()
      return listOf("xiaomi", "redmi", "poco", "blackshark").any { m.contains(it) || b.contains(it) }
    }
  }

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
      presentCall(context, id, title, body, channelName)
    }
    AsyncFunction("dismiss") { id: String ->
      appContext.reactContext?.let { context ->
        (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel("desk-call:$id", 1)
        context.sendBroadcast(Intent(ACTION_DISMISS_RING).setPackage(context.packageName))
      }
    }
    AsyncFunction("readiness") { channelName: String ->
      val context = appContext.reactContext ?: return@AsyncFunction mapOf("available" to false)
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val postGranted = Build.VERSION.SDK_INT < 33 ||
        context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
      val notifications = postGranted && manager.areNotificationsEnabled()
      val channel = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        ensureCallChannel(context, channelName.ifBlank { "Calls from the agent" })
      } else {
        null
      }
      val importance = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        channel?.importance ?: -1
      } else {
        NotificationManager.IMPORTANCE_HIGH
      }
      val callChannelOk = notifications && (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || importance >= NotificationManager.IMPORTANCE_HIGH)
      val callChannelSilent = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && importance in 1 until NotificationManager.IMPORTANCE_DEFAULT
      val fullScreen = Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent()
      val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      val batteryUnrestricted = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || power.isIgnoringBatteryOptimizations(context.packageName)
      val dndFilter = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        manager.currentInterruptionFilter
      } else {
        NotificationManager.INTERRUPTION_FILTER_ALL
      }
      val dndOn = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && dndFilter != NotificationManager.INTERRUPTION_FILTER_ALL
      val dndBypass = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && channel?.canBypassDnd() == true
      val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      val ringerMode = when (audio.ringerMode) {
        AudioManager.RINGER_MODE_SILENT -> "silent"
        AudioManager.RINGER_MODE_VIBRATE -> "vibrate"
        else -> "normal"
      }
      mapOf(
        "available" to true,
        "platform" to "android",
        "sdkInt" to Build.VERSION.SDK_INT,
        "manufacturer" to (Build.MANUFACTURER ?: ""),
        "brand" to (Build.BRAND ?: ""),
        "xiaomi" to isXiaomiDevice(),
        "notifications" to notifications,
        "callChannelImportance" to importance,
        "callChannelOk" to callChannelOk,
        "callChannelSilent" to callChannelSilent,
        "fullScreen" to fullScreen,
        "batteryUnrestricted" to batteryUnrestricted,
        "dndOn" to dndOn,
        "dndBypass" to dndBypass,
        "ringerMode" to ringerMode
      )
    }
    AsyncFunction("openCallSetting") { target: String, channelName: String ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      val pkg = context.packageName
      val appDetails = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$pkg"))
      val candidates = when (target) {
        "notifications" -> listOf(
          Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, pkg),
          appDetails
        )
        "callChannel" -> {
          ensureCallChannel(context, channelName.ifBlank { "Calls from the agent" })
          listOf(
            Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
              .putExtra(Settings.EXTRA_APP_PACKAGE, pkg)
              .putExtra(Settings.EXTRA_CHANNEL_ID, CALL_CHANNEL_ID),
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, pkg),
            appDetails
          )
        }
        "fullScreen" -> buildList {
          if (Build.VERSION.SDK_INT >= 34) {
            add(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:$pkg")))
          }
          add(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, pkg))
          add(appDetails)
        }
        "battery" -> listOf(
          Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
          appDetails
        )
        "dnd" -> listOf(
          Intent("android.settings.ZEN_MODE_SETTINGS"),
          Intent(Settings.ACTION_SOUND_SETTINGS),
          appDetails
        )
        "autostart" -> listOf(
          Intent().setComponent(ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity")),
          Intent("miui.intent.action.APP_PERM_EDITOR").putExtra("extra_pkgname", pkg),
          appDetails
        )
        "lockscreen" -> listOf(
          Intent("miui.intent.action.APP_PERM_EDITOR").putExtra("extra_pkgname", pkg),
          Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, pkg),
          appDetails
        )
        else -> listOf(appDetails)
      }
      for (intent in candidates) {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
          context.startActivity(intent)
          return@AsyncFunction true
        } catch (_: Exception) {
          // Try next fallback screen.
        }
      }
      false
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("scheduleTestRing") { delaySeconds: Int, title: String, body: String, channelName: String ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      val clamped = delaySeconds.coerceIn(3, 30)
      ensureCallChannel(context, channelName.ifBlank { "Calls from the agent" })
      val intent = Intent(context, DeskTestRingReceiver::class.java).apply {
        action = ACTION_TEST_RING
        putExtra("title", title.take(160))
        putExtra("body", body.take(300))
        putExtra("channelName", channelName.take(100))
      }
      val pending = PendingIntent.getBroadcast(
        context, TEST_RING_REQUEST_CODE, intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      val alarm = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
      val triggerAt = SystemClock.elapsedRealtime() + clamped * 1_000L
      try {
        alarm.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pending)
        true
      } catch (_: Exception) {
        handler.postDelayed({ presentCall(context, "test-ring", title, body, channelName) }, clamped * 1_000L)
        true
      }
    }
    AsyncFunction("cancelTestRing") {
      val context = appContext.reactContext ?: return@AsyncFunction Unit
      val intent = Intent(context, DeskTestRingReceiver::class.java).setAction(ACTION_TEST_RING)
      val pending = PendingIntent.getBroadcast(
        context, TEST_RING_REQUEST_CODE, intent,
        PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
      )
      if (pending != null) {
        (context.getSystemService(Context.ALARM_SERVICE) as AlarmManager).cancel(pending)
        pending.cancel()
      }
      (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel("desk-call:test-ring", 1)
    }
    OnDestroy { handler.post { stopTone() } }
  }

  private fun stopTone() {
    handler.removeCallbacks(stop)
    tone?.stop()
    tone = null
  }
}
