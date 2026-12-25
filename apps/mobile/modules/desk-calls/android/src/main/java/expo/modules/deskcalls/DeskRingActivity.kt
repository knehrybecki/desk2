package expo.modules.deskcalls

import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Lock-screen-safe full-screen incoming call prompt. Shows only the generic call text
 * (never chats, transcripts, or approvals) and requires keyguard unlock before opening Desk.
 */
class DeskRingActivity : Activity() {
  private val handler = Handler(Looper.getMainLooper())
  private val autoFinish = Runnable { finish() }
  private var tag: String? = null
  private var notificationId: Int = 1
  private val dismissReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.action == DeskCallsModule.ACTION_DISMISS_RING) finish()
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(
        WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
          WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
          WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
      )
    }
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

    tag = intent.getStringExtra("tag")
    notificationId = intent.getIntExtra("notificationId", 1)
    val titleText = intent.getStringExtra("title").orEmpty().ifBlank { "Desk" }
    val bodyText = intent.getStringExtra("body").orEmpty().ifBlank { "Połączenie przychodzące." }
    val polish = resources.configuration.locales[0]?.language == "pl"

    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setBackgroundColor(Color.parseColor("#111317"))
      setPadding(dp(28), dp(48), dp(28), dp(48))
    }

    val badge = TextView(this).apply {
      text = titleText
      setTextColor(Color.parseColor("#8FA1B3"))
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
      gravity = Gravity.CENTER
    }
    val headline = TextView(this).apply {
      text = bodyText
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 24f)
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
      setPadding(0, dp(16), 0, dp(40))
    }
    val buttons = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
    }
    val openBtn = pillButton(if (polish) "Otwórz Desk" else "Open Desk", Color.parseColor("#2E7D32")) {
      dismissNotification()
      val launch = packageManager.getLaunchIntentForPackage(packageName)?.apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      }
      val km = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && km.isKeyguardLocked) {
        km.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
          override fun onDismissSucceeded() {
            if (launch != null) startActivity(launch)
            finish()
          }
          override fun onDismissCancelled() {
            finish()
          }
        })
      } else {
        if (launch != null) startActivity(launch)
        finish()
      }
    }
    val dismissBtn = pillButton(if (polish) "Zamknij" else "Dismiss", Color.parseColor("#C62828")) {
      dismissNotification()
      finish()
    }
    buttons.addView(dismissBtn, LinearLayout.LayoutParams(0, dp(52), 1f).apply { marginEnd = dp(12) })
    buttons.addView(openBtn, LinearLayout.LayoutParams(0, dp(52), 1f).apply { marginStart = dp(12) })

    root.addView(badge)
    root.addView(headline)
    root.addView(buttons, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
    setContentView(root)
    val filter = IntentFilter(DeskCallsModule.ACTION_DISMISS_RING)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      registerReceiver(dismissReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      @Suppress("UnspecifiedRegisterReceiverFlag")
      registerReceiver(dismissReceiver, filter)
    }
    handler.postDelayed(autoFinish, 60_000L)
  }

  override fun onDestroy() {
    try { unregisterReceiver(dismissReceiver) } catch (_: Exception) {}
    handler.removeCallbacks(autoFinish)
    super.onDestroy()
  }

  private fun dismissNotification() {
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val t = tag
    if (t != null) nm.cancel(t, notificationId)
  }

  private fun pillButton(label: String, color: Int, onClick: () -> Unit): Button = Button(this).apply {
    text = label
    setTextColor(Color.WHITE)
    isAllCaps = false
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
    background = GradientDrawable().apply {
      setColor(color)
      cornerRadius = dp(26).toFloat()
    }
    setOnClickListener { onClick() }
  }

  private fun dp(value: Int): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()
}
