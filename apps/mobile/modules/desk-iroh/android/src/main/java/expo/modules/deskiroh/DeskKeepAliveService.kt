package expo.modules.deskiroh

import android.app.ActivityManager
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.net.Uri
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock

/**
 * Android Foreground Service that keeps the P2P iroh tunnel alive in the background and shows what
 * Desk has to say (`NoticeLoop`), without Firebase / cloud push and without the app's JavaScript.
 */
class DeskKeepAliveService : Service() {
  companion object {
    const val CHANNEL_ID = "desk-p2p-keepalive-v1"
    const val NOTIFICATION_ID = 4201
    const val ACTION_START = "expo.modules.deskiroh.action.START_KEEPALIVE"
    const val ACTION_STOP = "expo.modules.deskiroh.action.STOP_KEEPALIVE"
    /** "Stop" and "Resume" in the notifications. */
    const val ACTION_PAUSE = "expo.modules.deskiroh.action.PAUSE"
    const val ACTION_RESUME = "expo.modules.deskiroh.action.RESUME"
    /** Notices are off: tells Desk so and ends. */
    const val ACTION_QUIET = "expo.modules.deskiroh.action.QUIET"
    const val STOPPED_ID = 4203
    private const val GOODBYE_MS = 15_000L
    /** The same channel as `APPROVAL_NOTIFICATION_CHANNEL` in the app, so there is one switch for all of them. */
    const val NOTICE_CHANNEL_ID = "approval_requests"
    /** Dedicated ringing channel, matching `DeskCallsModule.kt`, so calls ring with ringtone + full-screen intent. */
    const val CALL_CHANNEL_ID = "desk-incoming-call-v1"
    const val NOTICE_ID = 4202
    @Volatile private var running: DeskKeepAliveService? = null
    /** The conversation open in the app, as Desk names it. */
    @Volatile var openChat: String? = null

    /** The app says what is set there. It cannot undo a stop: only `clearStop` or "Resume" does. */
    internal fun start(context: Context, settings: LinkSettings): Boolean {
      val store = LinkStore(context)
      store.save(settings)
      if (mayRun(context)) return launch(context)
      if (running != null || store.expected) {
        try {
          context.startService(Intent(context, DeskKeepAliveService::class.java).setAction(ACTION_QUIET))
        } catch (_: Exception) {
          // Not in front any more: the next return to the app says it.
        }
      }
      return false
    }

    internal fun mayRun(context: Context): Boolean = LinkStore(context).let { mayRun(it.load(), it.stopped, canShow(context)) }

    /** Notifications of Desk are allowed in the settings of the phone. */
    private fun canShow(context: Context): Boolean {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      return manager.areNotificationsEnabled() && (Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
        manager.getNotificationChannel(NOTICE_CHANNEL_ID)?.importance != NotificationManager.IMPORTANCE_NONE)
    }

    private fun canShowCall(context: Context): Boolean {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      return manager.areNotificationsEnabled() && (Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
        manager.getNotificationChannel(CALL_CHANNEL_ID)?.importance != NotificationManager.IMPORTANCE_NONE)
    }

    /** True when system settings (DND without channel bypass, muted/blocked call channel, or notifications off) silence incoming calls. */
    internal fun isCallSilenced(context: Context): Boolean {
      if (!canShowCall(context)) return true
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val ch = manager.getNotificationChannel(CALL_CHANNEL_ID)
        if (ch != null && ch.importance < NotificationManager.IMPORTANCE_DEFAULT) return true
        if (manager.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL && ch?.canBypassDnd() != true) {
          return true
        }
      } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        if (manager.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL) return true
      }
      return false
    }

    internal fun isRunning(): Boolean = running != null

    /** The user has decided in the app what happens after a stop; the app then calls `start`. */
    fun clearStop(context: Context) {
      LinkStore(context).stopped = false
      (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(STOPPED_ID)
    }

    internal fun launch(context: Context): Boolean {
      val intent = Intent(context, DeskKeepAliveService::class.java).apply { action = ACTION_START }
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

    /** False when the service does not run. */
    internal fun poke(): Boolean {
      val service = running ?: return false
      val loop = service.loop ?: return false
      if (loop.isResting()) {
        // Before the alarm's own hold on the processor ends; the loop lets go when it rests again.
        service.hold(loop, WORK_MS)
        loop.poke()
      } else {
        // Only awake does the phone learn that the connection is gone, and then the loop dials.
        if (loop.isLost()) service.hold(loop, WORK_MS)
        service.wakeLater(GUARD_MS)
      }
      return true
    }

    /** The user is in the app and sees everything there. */
    fun clearNotices(context: Context) {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      manager.activeNotifications.filter { it.id == NOTICE_ID }.forEach { manager.cancel(it.tag, it.id) }
    }

    fun stop(context: Context) {
      clearStop(context)
      LinkStore(context).clear()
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

  @Volatile private var loop: NoticeLoop? = null
  private var awake: PowerManager.WakeLock? = null
  private var state: LinkState? = null
  private var english = false
  /** Saying goodbye, without a notification of its own. */
  @Volatile private var quiet = false
  private var lastId = 0
  private val main = Handler(Looper.getMainLooper())

  private val screen = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) { loop?.look(network = false) }
  }
  private val network = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) {
      val loop = loop ?: return
      // From Wi-Fi to the mobile network: the old connection is silent, and only awake does the phone notice.
      if (!loop.isResting()) hold(loop, WORK_MS)
      loop.look(network = true)
    }
  }
  private val networks get() = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    registerReceiver(screen, IntentFilter(Intent.ACTION_SCREEN_ON))
    networks.registerDefaultNetworkCallback(network)
  }

  override fun onDestroy() {
    unregisterReceiver(screen)
    networks.unregisterNetworkCallback(network)
    running = null
    end()
    super.onDestroy()
  }

  /** Swiping Desk out of Recents on OEM builds (e.g. Xiaomi/MIUI) can stop the service; schedule a clean restart. */
  override fun onTaskRemoved(rootIntent: Intent?) {
    if (mayRun(this)) wakeLater(2_000L)
    super.onTaskRemoved(rootIntent)
  }

  private fun end() {
    val old = loop
    loop = null
    old?.finish()
    synchronized(this) { awake?.takeIf { it.isHeld }?.release() }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    lastId = startId
    if (intent?.action == ACTION_STOP) {
      end()
      stopForeground(STOP_FOREGROUND_REMOVE)
      // Only up to this command: a plain stopSelf() also drops a start that came right after it, and
      // Android ends an app whose foreground service was asked for and never started.
      stopSelf(startId)
      return START_NOT_STICKY
    }

    // Without an intent Android has restarted the service after ending the process.
    val store = LinkStore(this)
    val settings = store.load()
    english = settings?.english ?: false
    ensureChannels()
    if (intent?.action == ACTION_PAUSE) {
      store.stopped = true
      manager.notify(STOPPED_ID, stoppedNotification())
      return goQuiet(settings)
    }
    if (intent?.action == ACTION_QUIET) return goQuiet(settings)
    if (intent?.action == ACTION_RESUME) clearStop(this)
    quiet = false
    val notification = buildNotification(stateText())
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
      stopSelf(startId)
      return START_NOT_STICKY
    }
    // Something may have changed between the call and now, or Android has brought the service back.
    if (settings == null || !mayRun(settings, store.stopped, canShow(this))) return goQuiet(settings)
    follow(settings)
    return START_STICKY
  }

  private fun follow(settings: LinkSettings) {
    running = this
    val old = loop
    if (old != null && old.settings == settings && old.isAlive) {
      old.poke()
      return
    }
    end()
    try {
      NativeBridge.prepare(this)
      // Started only once it is the current one, or its first call for the wake lock would be ignored.
      NoticeLoop(settings, Hands()).let { loop = it; it.start() }
    } catch (_: LinkageError) {
      // A build without the native library has no connection at all.
    }
  }

  /** The notification goes at once. Desk hears of it in the next seconds, and then the service ends. */
  private fun goQuiet(settings: LinkSettings?): Int {
    quiet = true
    stopForeground(STOP_FOREGROUND_REMOVE)
    if (settings != null) follow(settings.copy(notices = false))
    val goodbye = loop
    if (settings == null || goodbye == null) {
      end()
      stopSelf(lastId)
    } else {
      // Dialing a computer that is off takes over a minute. Desk hears it then at the next opening of the app.
      main.postDelayed({ leave(goodbye) }, GOODBYE_MS)
    }
    return START_NOT_STICKY
  }

  /** On the main thread, where a new start would have replaced this loop. */
  private fun leave(done: NoticeLoop) {
    if (done !== loop) return
    end()
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf(lastId)
  }

  /** Always with an end: whatever happens to the loop, the phone falls asleep again. */
  @Synchronized private fun hold(loop: NoticeLoop, ms: Long) {
    if (loop !== this.loop || !loop.isAlive) return
    val lock = awake ?: (getSystemService(Context.POWER_SERVICE) as PowerManager)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "desk:notices").apply { setReferenceCounted(false) }.also { awake = it }
    // Without counting: a new time takes the place of the old one, also a shorter one.
    if (ms > 0) lock.acquire(ms) else if (lock.isHeld) lock.release()
  }

  private fun wakeLater(delay: Long) {
    val intent = Intent(this, DeskWakeReceiver::class.java).setAction(DeskWakeReceiver.ACTION_POKE)
    val alarm = PendingIntent.getBroadcast(this, 3, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    (getSystemService(Context.ALARM_SERVICE) as AlarmManager)
      .setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + delay, alarm)
  }

  private fun isInFront(): Boolean {
    val power = getSystemService(Context.POWER_SERVICE) as PowerManager
    if (!power.isInteractive) return false
    return ActivityManager.RunningAppProcessInfo().also { ActivityManager.getMyMemoryState(it) }
      .importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  private val manager get() = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  /** What the loop needs from Android. */
  private inner class Hands : NoticeLoop.Host {
    override fun canShow(): Boolean = canShow(this@DeskKeepAliveService)

    override fun isRingBlocked(): Boolean = isCallSilenced(this@DeskKeepAliveService)

    override fun told(shows: Boolean) { LinkStore(this@DeskKeepAliveService).expected = shows }

    override fun done(loop: NoticeLoop) { main.post { leave(loop) } }

    override fun show(notice: Notice): Boolean {
      val inFront = isInFront()
      if (notice.kind == CALL) {
        // When the app is awake on screen, `useLiveCall` shows the incoming call screen and plays the ringtone itself.
        if (inFront) return true
        if (!canShowCall(this@DeskKeepAliveService)) return false
        val open = packageManager.getLaunchIntentForPackage(packageName)
        val tap = open?.let { pending(it, 2) }
        val ringScreenIntent = Intent("expo.modules.deskcalls.action.RING")
          .setPackage(packageName)
          .putExtra("title", "Desk")
          .putExtra("body", notice.text)
          .putExtra("tag", notice.kind)
          .putExtra("notificationId", NOTICE_ID)
        val fullScreenTarget = if (packageManager.resolveActivity(ringScreenIntent, 0) != null) {
          pending(ringScreenIntent, 4)
        } else {
          tap
        }
        val builder = builder(CALL_CHANNEL_ID)
          .setContentTitle("Desk")
          .setContentText(notice.text)
          .setStyle(Notification.BigTextStyle().bigText(notice.text))
          .setAutoCancel(true)
          .setCategory(Notification.CATEGORY_CALL)
          .setVisibility(Notification.VISIBILITY_PUBLIC)
          .setTimeoutAfter(60_000)
        if (tap != null) {
          builder.setContentIntent(tap)
        }
        if (fullScreenTarget != null && (Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent())) {
          builder.setFullScreenIntent(fullScreenTarget, true)
        }
        val notification = builder.build()
        notification.flags = notification.flags or Notification.FLAG_INSISTENT
        manager.notify(notice.kind, NOTICE_ID, notification)
        return true
      }
      if (notice.isOnScreen(inFront, openChat)) return true
      // Switched off while the question waited: Android would drop it without a word.
      if (!canShow()) return false
      val missed = notice.kind == MISSED_CALL && notice.chat.isNotEmpty()
      val open = if (missed) {
        Intent(Intent.ACTION_VIEW, Uri.parse("desk://open?chat=" + Uri.encode(notice.chat))).setPackage(packageName)
      } else {
        Intent(Intent.ACTION_VIEW, Uri.parse("desk://notifications")).setPackage(packageName)
      }
      val builder = builder(NOTICE_CHANNEL_ID)
        .setContentTitle("Desk")
        .setContentText(notice.text)
        .setStyle(Notification.BigTextStyle().bigText(notice.text))
        .setAutoCancel(true)
        .setCategory(Notification.CATEGORY_MESSAGE)
        // The text names nothing, so it may stand on a locked screen.
        .setVisibility(Notification.VISIBILITY_PUBLIC)
      builder.setContentIntent(pending(open, if (missed) 3 else 1))
      // A newer one of the same kind takes the place of the older, as on the iPhone, and sounds again.
      // Android drops everything above 50 notifications of one app.
      manager.notify(notice.kind, NOTICE_ID, builder.build())
      return true
    }

    override fun hide(group: String) {
      manager.cancel(group, NOTICE_ID)
      if (group == CALL) {
        sendBroadcast(Intent("expo.modules.deskcalls.action.DISMISS_RING").setPackage(packageName))
      }
    }

    override fun state(loop: NoticeLoop, state: LinkState) {
      if (quiet || loop !== this@DeskKeepAliveService.loop || this@DeskKeepAliveService.state == state) return
      this@DeskKeepAliveService.state = state
      manager.notify(NOTIFICATION_ID, buildNotification(stateText()))
    }

    override fun stayAwake(loop: NoticeLoop, ms: Long) = hold(loop, ms)

    override fun wakeLater(delay: Long) = this@DeskKeepAliveService.wakeLater(delay)

    override fun inFront(): Boolean = isInFront()

    override fun hasNetwork(): Boolean = networks.activeNetwork != null

    override fun clock(): Long = SystemClock.elapsedRealtime()

    override fun slept(): Long = SystemClock.elapsedRealtime() - SystemClock.uptimeMillis()
  }

  private fun stateText(): String = when (state) {
    LinkState.ON -> inAppLanguage("Połączono z komputerem, powiadomienia działają", "Connected to the computer, notifications work")
    LinkState.OFF -> inAppLanguage("Połączono z komputerem, powiadomienia wyłączone", "Connected to the computer, notifications are off")
    LinkState.OLD_DESK -> inAppLanguage("Zaktualizuj Desk na komputerze, żeby dostawać powiadomienia", "Update Desk on the computer to get notifications")
    LinkState.QUIET -> inAppLanguage("Na komputerze nic nie pracuje, sprawdzam co kilka minut", "Nothing works on the computer, checking every few minutes")
    LinkState.AWAY -> inAppLanguage("Brak połączenia z komputerem", "No connection to the computer")
    null -> inAppLanguage("Łączę z komputerem", "Connecting to the computer")
  }

  // ------------------------------------------------------- notifications ----

  private fun inAppLanguage(polish: String, english: String): String = if (this.english) english else polish

  private fun ensureChannels() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    if (manager.getNotificationChannel(NOTICE_CHANNEL_ID) == null) {
      manager.createNotificationChannel(NotificationChannel(
        NOTICE_CHANNEL_ID, inAppLanguage("Zgody, boty i koniec pracy", "Approvals, bots and finished work"), NotificationManager.IMPORTANCE_HIGH
      ))
    }
    if (manager.getNotificationChannel(CALL_CHANNEL_ID) == null) {
      val audio = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build()
      manager.createNotificationChannel(NotificationChannel(
        CALL_CHANNEL_ID, inAppLanguage("Połączenia od agenta", "Calls from the agent"), NotificationManager.IMPORTANCE_HIGH
      ).apply {
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        enableVibration(true)
        vibrationPattern = longArrayOf(0, 400, 200, 400)
        setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), audio)
      })
    }
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(
      CHANNEL_ID,
      inAppLanguage("Połączenie z komputerem", "Connection to the computer"),
      NotificationManager.IMPORTANCE_LOW
    ).apply {
      setShowBadge(false)
      enableVibration(false)
      setSound(null, null)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    manager.createNotificationChannel(channel)
  }

  private fun pending(intent: Intent, code: Int): PendingIntent = PendingIntent.getActivity(
    this, code, intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
  )

  private fun builder(channel: String): Notification.Builder {
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, channel)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }
    // The status bar shows only the shape: the app icon would be a white dot there.
    @Suppress("DiscouragedApi")
    val shape = resources.getIdentifier("notification_icon", "drawable", packageName)
    return builder.setSmallIcon(if (shape != 0) shape else applicationInfo.icon)
  }

  private fun buildNotification(body: String): Notification {
    val builder = builder(CHANNEL_ID)
      .setContentTitle("Desk")
      .setContentText(body)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_SERVICE)
      .addAction(button(inAppLanguage("Zatrzymaj", "Stop"), ACTION_PAUSE))
    packageManager.getLaunchIntentForPackage(packageName)?.let { builder.setContentIntent(pending(it, NOTIFICATION_ID)) }
    return builder.build()
  }

  /** In the place of the ongoing one, in case the tap was a mistake. It can be swiped away. */
  private fun stoppedNotification(): Notification {
    val text = inAppLanguage("Powiadomienia zatrzymane. Nie dowiesz się o zgodach ani o skończonej pracy.", "Notifications stopped. You will not hear about approvals or finished work.")
    val builder = builder(CHANNEL_ID)
      .setContentTitle("Desk")
      .setContentText(text)
      .setStyle(Notification.BigTextStyle().bigText(text))
      .setAutoCancel(true)
      .addAction(button(inAppLanguage("Wznów", "Resume"), ACTION_RESUME))
    packageManager.getLaunchIntentForPackage(packageName)?.let { builder.setContentIntent(pending(it, STOPPED_ID)) }
    return builder.build()
  }

  private fun button(label: String, action: String): Notification.Action {
    val intent = Intent(this, DeskKeepAliveService::class.java).setAction(action)
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    // Only a resume starts the service from nothing, and then Android wants its notification at once.
    val tap = if (action == ACTION_RESUME && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) PendingIntent.getForegroundService(this, 0, intent, flags)
      else PendingIntent.getService(this, 0, intent, flags)
    return Notification.Action.Builder(null as Icon?, label, tap).build()
  }
}
