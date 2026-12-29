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
import android.graphics.drawable.Icon
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Only presents already authenticated pending calls and inspects system ring readiness. Never pairs, answers, or bypasses DND. */
class DeskCallsModule : Module() {
  private val handler = Handler(Looper.getMainLooper())
  private var tone: Ringtone? = null
  private val stop = Runnable { stopTone() }

  // Call audio routing, mode-owner retention, and USAGE_VOICE_COMMUNICATION fallback TTS.
  private var callAudioActive = false
  private var desiredSpeaker = false
  private var audioFocusRequest: Any? = null
  private var focusListener: AudioManager.OnAudioFocusChangeListener? = null
  private var modeKeepAliveTrack: AudioTrack? = null
  private var modeChangedListener: Any? = null
  private var audioDeviceCallback: AudioDeviceCallback? = null
  private var lastModeReassertMs = 0L
  private var callTts: CallTts? = null

  private val commAttributes: AudioAttributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
    .build()

  companion object {
    const val CALL_CHANNEL_ID = "desk-incoming-call-v1"
    const val ACTION_RING = "expo.modules.deskcalls.action.RING"
    const val ACTION_DISMISS_RING = "expo.modules.deskcalls.action.DISMISS_RING"
    const val ACTION_DECLINE_CALL = "expo.modules.deskcalls.action.DECLINE_CALL"
    const val ACTION_KEEPALIVE_DECLINE = "expo.modules.deskiroh.action.DECLINE_CALL"
    const val ACTION_TEST_RING = "expo.modules.deskcalls.action.TEST_RING"
    const val KEEPALIVE_CALL_TAG = "desk-call"
    const val KEEPALIVE_NOTICE_ID = 4202
    private const val TEST_RING_REQUEST_CODE = 4299
    private const val ACTION_TTL_MS = 90_000L
    private const val PREFS_NAME = "desk-calls-prefs"
    private const val KEY_LOCALE = "locale"

    internal fun saveAppLocale(context: Context, locale: String) {
      val clean = locale.trim().lowercase()
      if (clean != "pl" && clean != "en") return
      context.applicationContext
        .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putString(KEY_LOCALE, clean)
        .apply()
    }

    internal fun isPolish(context: Context): Boolean {
      val saved = context.applicationContext
        .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .getString(KEY_LOCALE, null)
      return when (saved) {
        "pl" -> true
        "en" -> false
        else -> context.resources.configuration.locales[0]?.language == "pl"
      }
    }

    private data class PendingCallAction(val action: String, val id: String, val atMs: Long)

    @Volatile private var activeInstance: DeskCallsModule? = null
    private val actionLock = Any()
    private var pendingAction: PendingCallAction? = null
    private val recentActions = LinkedHashMap<String, Pair<String, Long>>()

    internal fun recordAndEmitAction(context: Context, action: String, ringId: String): Boolean {
      val now = SystemClock.elapsedRealtime()
      val key = ringId.ifBlank { "__any__" }
      val accepted = synchronized(actionLock) {
        val it = recentActions.entries.iterator()
        while (it.hasNext()) {
          if (now - it.next().value.second > ACTION_TTL_MS) it.remove()
        }
        val prev = recentActions[key]
        if (prev != null && (prev.first == "answer" || prev.first == action)) {
          false
        } else {
          recentActions[key] = action to now
          while (recentActions.size > 32) {
            val oldest = recentActions.entries.firstOrNull()?.key ?: break
            recentActions.remove(oldest)
          }
          pendingAction = PendingCallAction(action, ringId, now)
          true
        }
      }
      if (!accepted) return false
      if (action == "decline" && ringId.isNotBlank()) {
        context.sendBroadcast(
          Intent(ACTION_KEEPALIVE_DECLINE)
            .setPackage(context.packageName)
            .putExtra("ringId", ringId)
        )
      }
      val instance = activeInstance
      if (instance != null) {
        try {
          instance.sendEvent("onCallAction", mapOf("action" to action, "id" to ringId))
        } catch (_: Throwable) {
          // JS listener may not be ready yet; pendingAction will be consumed via consumeCallAction().
        }
      }
      return true
    }

    internal fun consumePendingAction(): Map<String, String>? {
      val now = SystemClock.elapsedRealtime()
      val taken = synchronized(actionLock) {
        val cur = pendingAction
        pendingAction = null
        cur
      } ?: return null
      if (now - taken.atMs > ACTION_TTL_MS) return null
      return mapOf("action" to taken.action, "id" to taken.id)
    }

    /** `<computer>/<ring>`: the computer, or null for a ring that names none (the test ring, an older app). */
    internal fun computerOf(id: String?): String? = id?.substringBefore('/', "")?.ifBlank { null }

    /** With an id only the rings of its computer: another one may be ringing too. Without one all of them. */
    internal fun dismissAllCallNotifications(context: Context, id: String? = null) {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val node = computerOf(id)
      if (!id.isNullOrBlank()) {
        manager.cancel("desk-call:$id", 1)
      }
      manager.cancel(KEEPALIVE_CALL_TAG, KEEPALIVE_NOTICE_ID)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        try {
          for (active in manager.activeNotifications) {
            val tag = active.tag
            val its = node == null || tag == "desk-call:$node" || tag?.startsWith("desk-call:$node/") == true
            if (tag == KEEPALIVE_CALL_TAG || (its && tag != null && tag.startsWith("desk-call:"))) {
              manager.cancel(tag, active.id)
            }
          }
        } catch (_: Throwable) {
          // Best-effort sweep.
        }
      }
      context.sendBroadcast(Intent(ACTION_DISMISS_RING).setPackage(context.packageName).apply { if (node != null) putExtra("node", node) })
      activeInstance?.handler?.post { activeInstance?.stopTone() }
    }

    internal fun handleDeclineFromNotification(context: Context, ringId: String) {
      dismissAllCallNotifications(context, ringId)
      recordAndEmitAction(context, "decline", ringId)
    }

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
      // Replace any older ringing notification (including DeskKeepAliveService's) so two never stack.
      manager.cancel(KEEPALIVE_CALL_TAG, KEEPALIVE_NOTICE_ID)
      computerOf(id)?.let { manager.cancel("desk-call:$it", KEEPALIVE_NOTICE_ID) }
      val polish = isPolish(context)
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
        putExtra("ringId", id)
        putExtra("title", title.take(160))
        putExtra("body", body.take(300))
        putExtra("tag", "desk-call:$id")
        putExtra("notificationId", 1)
        putExtra("polish", polish)
      }
      val fullScreenPending = PendingIntent.getActivity(
        context, (id.hashCode() xor 0x55aa), ringIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      val answerIntent = Intent(context, DeskRingActivity::class.java).apply {
        action = ACTION_RING
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        putExtra("directAction", "answer")
        putExtra("ringId", id)
        putExtra("tag", "desk-call:$id")
        putExtra("notificationId", 1)
        putExtra("polish", polish)
      }
      val answerPending = PendingIntent.getActivity(
        context, (id.hashCode() xor 0x33cc), answerIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      val declineIntent = Intent(context, DeskCallActionReceiver::class.java).apply {
        action = ACTION_DECLINE_CALL
        putExtra("ringId", id)
      }
      val declinePending = PendingIntent.getBroadcast(
        context, (id.hashCode() xor 0x77ee), declineIntent,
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
        .addAction(Notification.Action.Builder(null as Icon?, if (polish) "Odrzuć" else "Decline", declinePending).build())
        .addAction(Notification.Action.Builder(null as Icon?, if (polish) "Odbierz" else "Answer", answerPending).build())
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
    Events("onCallSpeechDone", "onCallSpeechStopped", "onCallSpeechError", "onCallAudioRouteChanged", "onCallAction")
    OnCreate {
      activeInstance = this@DeskCallsModule
    }
    AsyncFunction("consumeCallAction") {
      consumePendingAction()
    }
    Function("setLocale") { locale: String ->
      appContext.reactContext?.let { saveAppLocale(it, locale) }
    }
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
        dismissAllCallNotifications(context, id)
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
    AsyncFunction("setCallAudioRoute") { active: Boolean, speaker: Boolean ->
      val context = appContext.reactContext ?: return@AsyncFunction mapOf(
        "active" to false,
        "route" to "unknown",
        "loudspeaker" to true,
      )
      applyCallAudioRoute(context, active, speaker)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("speakCall") { id: String, text: String, language: String ->
      val context = appContext.reactContext ?: run {
        sendEvent("onCallSpeechError", mapOf("id" to id))
        return@AsyncFunction Unit
      }
      if (callAudioActive) {
        val state = applyCallAudioRoute(context, true, desiredSpeaker)
        sendEvent("onCallAudioRouteChanged", state)
      }
      ensureCallTts(context).speak(id, text, language)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("stopCallSpeech") {
      callTts?.stop()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("getCallSpeechVoices") { promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.resolve(emptyList<Map<String, String>>())
      } else {
        ensureCallTts(context).getVoices(promise)
      }
    }.runOnQueue(Queues.MAIN)
    OnDestroy {
      if (activeInstance === this@DeskCallsModule) activeInstance = null
      handler.post {
        stopTone()
        callTts?.shutdown()
        callTts = null
        appContext.reactContext?.let { applyCallAudioRoute(it, false, false) }
      }
    }
  }

  private fun ensureCallTts(context: Context): CallTts {
    val existing = callTts
    if (existing != null) return existing
    val created = CallTts(
      context = context,
      onDone = { id -> sendEvent("onCallSpeechDone", mapOf("id" to id)) },
      onStopped = { id -> sendEvent("onCallSpeechStopped", mapOf("id" to id)) },
      onError = { id -> sendEvent("onCallSpeechError", mapOf("id" to id)) },
    )
    callTts = created
    return created
  }

  private fun acquireCommunicationFocus(audio: AudioManager) {
    if (focusListener != null) return
    val listener = AudioManager.OnAudioFocusChangeListener { change ->
      if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
        // A real phone call or another audio owner took focus: pause the silent keepalive immediately.
        stopModeKeepAlive()
      }
    }
    focusListener = listener
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
          .setAudioAttributes(commAttributes)
          .setOnAudioFocusChangeListener(listener, handler)
          .build()
        audioFocusRequest = req
        audio.requestAudioFocus(req)
      } else {
        @Suppress("DEPRECATION")
        audio.requestAudioFocus(listener, AudioManager.STREAM_VOICE_CALL, AudioManager.AUDIOFOCUS_GAIN)
      }
    } catch (_: Throwable) {
      // Best-effort on restricted devices.
    }
  }

  private fun abandonCommunicationFocus(audio: AudioManager) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        (audioFocusRequest as? AudioFocusRequest)?.let { audio.abandonAudioFocusRequest(it) }
      } else {
        @Suppress("DEPRECATION")
        focusListener?.let { audio.abandonAudioFocus(it) }
      }
    } catch (_: Throwable) {}
    audioFocusRequest = null
    focusListener = null
  }

  /**
   * Keeps an active zero-PCM static `USAGE_VOICE_COMMUNICATION` AudioTrack owned by this app's UID
   * while a fallback call is live. On Android 12+, `AudioService` drops `setModeOwnerToken` to `null`
   * after ~10 s if the mode owner's UID has no active communication playback/capture (TTS runs under
   * the TTS engine's UID and SpeechRecognizer uses `VOICE_RECOGNITION`). A static looping zero buffer
   * uses 0 CPU wakeups, emits digital silence, and stops immediately on hang-up or real GSM call.
   */
  private fun startModeKeepAlive() {
    if (modeKeepAliveTrack != null) return
    try {
      val sampleRate = 8_000
      val frames = 800 // 100 ms of pure digital silence (1600 bytes)
      val bufBytes = frames * 2
      val fmt = AudioFormat.Builder()
        .setSampleRate(sampleRate)
        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
        .build()
      val track = AudioTrack.Builder()
        .setAudioAttributes(commAttributes)
        .setAudioFormat(fmt)
        .setBufferSizeInBytes(bufBytes)
        .setTransferMode(AudioTrack.MODE_STATIC)
        .build()
      if (track.state != AudioTrack.STATE_INITIALIZED) {
        track.release()
        return
      }
      val silence = ShortArray(frames)
      track.write(silence, 0, silence.size)
      track.setLoopPoints(0, frames, -1)
      track.play()
      modeKeepAliveTrack = track
    } catch (_: Throwable) {
      stopModeKeepAlive()
    }
  }

  private fun stopModeKeepAlive() {
    val track = modeKeepAliveTrack ?: return
    modeKeepAliveTrack = null
    try { track.pause() } catch (_: Throwable) {}
    try { track.stop() } catch (_: Throwable) {}
    try { track.release() } catch (_: Throwable) {}
  }

  private fun registerRouteWatchers(context: Context, audio: AudioManager) {
    if (audioDeviceCallback == null) {
      val cb = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
          if (!callAudioActive) return
          val state = applyCallAudioRoute(context, true, desiredSpeaker)
          sendEvent("onCallAudioRouteChanged", state)
        }
        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
          if (!callAudioActive) return
          val state = applyCallAudioRoute(context, true, desiredSpeaker)
          sendEvent("onCallAudioRouteChanged", state)
        }
      }
      audioDeviceCallback = cb
      try { audio.registerAudioDeviceCallback(cb, handler) } catch (_: Throwable) {}
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && modeChangedListener == null) {
      val listener = AudioManager.OnModeChangedListener { mode ->
        if (!callAudioActive) return@OnModeChangedListener
        // Never fight a real cellular call or incoming ringtone.
        if (mode == AudioManager.MODE_IN_CALL || mode == AudioManager.MODE_RINGTONE) {
          stopModeKeepAlive()
          return@OnModeChangedListener
        }
        if (mode != AudioManager.MODE_IN_COMMUNICATION) {
          val now = SystemClock.elapsedRealtime()
          if (now - lastModeReassertMs >= 400L) {
            lastModeReassertMs = now
            handler.post {
              if (!callAudioActive) return@post
              val state = applyCallAudioRoute(context, true, desiredSpeaker)
              sendEvent("onCallAudioRouteChanged", state)
            }
          }
        }
      }
      modeChangedListener = listener
      try { audio.addOnModeChangedListener({ r -> handler.post(r) }, listener) } catch (_: Throwable) {}
    }
  }

  private fun unregisterRouteWatchers(audio: AudioManager) {
    audioDeviceCallback?.let {
      try { audio.unregisterAudioDeviceCallback(it) } catch (_: Throwable) {}
    }
    audioDeviceCallback = null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      (modeChangedListener as? AudioManager.OnModeChangedListener)?.let {
        try { audio.removeOnModeChangedListener(it) } catch (_: Throwable) {}
      }
    }
    modeChangedListener = null
  }

  private fun classifyDeviceType(type: Int?): String = when (type) {
    AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "earpiece"
    AudioDeviceInfo.TYPE_WIRED_HEADSET,
    AudioDeviceInfo.TYPE_USB_HEADSET -> "headset"
    AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
    AudioDeviceInfo.TYPE_BLE_HEADSET -> "bluetooth"
    AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "speaker"
    else -> "unknown"
  }

  private fun applyCallAudioRoute(context: Context, active: Boolean, speaker: Boolean): Map<String, Any> {
    val audio = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
      ?: return mapOf("active" to false, "route" to "unknown", "loudspeaker" to true)
    try {
      if (!active) {
        if (!callAudioActive) {
          return mapOf("active" to false, "route" to "unknown", "loudspeaker" to false)
        }
        callAudioActive = false
        desiredSpeaker = false
        unregisterRouteWatchers(audio)
        stopModeKeepAlive()
        abandonCommunicationFocus(audio)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          audio.clearCommunicationDevice()
        } else {
          @Suppress("DEPRECATION")
          audio.isSpeakerphoneOn = false
        }
        audio.mode = AudioManager.MODE_NORMAL
        return mapOf("active" to false, "route" to "unknown", "loudspeaker" to false)
      }
      callAudioActive = true
      desiredSpeaker = speaker
      acquireCommunicationFocus(audio)
      registerRouteWatchers(context, audio)
      val curMode = audio.mode
      if (curMode != AudioManager.MODE_IN_CALL && curMode != AudioManager.MODE_RINGTONE) {
        startModeKeepAlive()
        audio.mode = AudioManager.MODE_IN_COMMUNICATION
      }
      val modeOk = audio.mode == AudioManager.MODE_IN_COMMUNICATION
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val devices = audio.availableCommunicationDevices
        val externalHeadset = devices.firstOrNull {
          it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
            it.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
            it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
            it.type == AudioDeviceInfo.TYPE_USB_HEADSET
        }
        val target = when {
          speaker -> devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
          externalHeadset != null -> externalHeadset
          else -> devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }
        }
        val setOk = if (target != null) {
          audio.setCommunicationDevice(target)
        } else {
          audio.clearCommunicationDevice()
          false
        }
        val actual = audio.communicationDevice
        val route = classifyDeviceType(actual?.type)
        val loudspeaker = !modeOk || !setOk || route == "speaker" || route == "unknown"
        return mapOf("active" to true, "route" to route, "loudspeaker" to loudspeaker)
      } else {
        @Suppress("DEPRECATION")
        val hasBt = audio.isBluetoothScoOn
        @Suppress("DEPRECATION")
        val hasWired = audio.isWiredHeadsetOn
        val hasExternal = hasBt || hasWired
        @Suppress("DEPRECATION")
        audio.isSpeakerphoneOn = speaker && !hasExternal
        @Suppress("DEPRECATION")
        val spkOn = audio.isSpeakerphoneOn
        val route = when {
          hasBt -> "bluetooth"
          hasWired -> "headset"
          spkOn -> "speaker"
          modeOk -> "earpiece"
          else -> "unknown"
        }
        val loudspeaker = !modeOk || route == "speaker" || route == "unknown"
        return mapOf("active" to true, "route" to route, "loudspeaker" to loudspeaker)
      }
    } catch (_: Exception) {
      return mapOf("active" to active, "route" to "unknown", "loudspeaker" to true)
    }
  }

  private fun stopTone() {
    handler.removeCallbacks(stop)
    tone?.stop()
    tone = null
  }
}
