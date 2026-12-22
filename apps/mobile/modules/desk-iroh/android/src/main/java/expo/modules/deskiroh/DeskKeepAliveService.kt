package expo.modules.deskiroh

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import java.util.Locale

/**
 * Lightweight Android Foreground Service that keeps the P2P iroh tunnel alive in the background
 * so approvals, bot replies, and full-screen agent calls arrive without Firebase / cloud push.
 */
class DeskKeepAliveService : Service() {
  companion object {
    const val CHANNEL_ID = "desk-p2p-keepalive-v1"
    const val NOTIFICATION_ID = 4201
    const val ACTION_START = "expo.modules.deskiroh.action.START_KEEPALIVE"
    const val ACTION_STOP = "expo.modules.deskiroh.action.STOP_KEEPALIVE"
    const val EXTRA_TITLE = "title"
    const val EXTRA_BODY = "body"

    fun start(context: Context, title: String, body: String): Boolean {
      val intent = Intent(context, DeskKeepAliveService::class.java).apply {
        action = ACTION_START
        putExtra(EXTRA_TITLE, title.take(120))
        putExtra(EXTRA_BODY, body.take(240))
      }
      return try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
        true
      } catch (_: Exception) {
        false
      }
    }

    fun stop(context: Context) {
      try {
        val intent = Intent(context, DeskKeepAliveService::class.java).apply {
          action = ACTION_STOP
        }
        context.startService(intent)
      } catch (_: Exception) {
        try {
          context.stopService(Intent(context, DeskKeepAliveService::class.java))
        } catch (_: Exception) {
          // Service already stopped.
        }
      }
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        stopForeground(STOP_FOREGROUND_REMOVE)
      } else {
        @Suppress("DEPRECATION")
        stopForeground(true)
      }
      stopSelf()
      return START_NOT_STICKY
    }

    val title = intent?.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() } ?: "Desk P2P"
    val body = intent?.getStringExtra(EXTRA_BODY)?.takeIf { it.isNotBlank() }
      ?: inPhoneLanguage("Połączono z komputerem", "Connected to the computer")

    ensureChannel()
    val notification = buildNotification(title, body)
    try {
      if (Build.VERSION.SDK_INT >= 34) {
        startForeground(
          NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING
        )
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
    } catch (_: Exception) {
      stopSelf()
      return START_NOT_STICKY
    }
    return START_STICKY
  }

  private fun inPhoneLanguage(polish: String, english: String): String =
    if (Locale.getDefault().language == "pl") polish else english

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(
      CHANNEL_ID,
      inPhoneLanguage("Połączenie z komputerem", "Connection to the computer"),
      NotificationManager.IMPORTANCE_LOW
    ).apply {
      setShowBadge(false)
      enableVibration(false)
      setSound(null, null)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    manager.createNotificationChannel(channel)
  }

  private fun buildNotification(title: String, body: String): Notification {
    val launch = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
    val pending = launch?.let {
      PendingIntent.getActivity(
        this,
        NOTIFICATION_ID,
        it,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    }
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }
    // The status bar shows only the shape: the app icon would be a white dot there.
    @Suppress("DiscouragedApi")
    val shape = resources.getIdentifier("notification_icon", "drawable", packageName)
    builder
      .setSmallIcon(if (shape != 0) shape else applicationInfo.icon)
      .setContentTitle(title)
      .setContentText(body)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_SERVICE)
    if (pending != null) {
      builder.setContentIntent(pending)
    }
    return builder.build()
  }
}
