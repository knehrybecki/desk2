package expo.modules.deskcalls

import android.animation.ValueAnimator
import android.app.Activity
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.animation.LinearInterpolator
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.PI
import kotlin.math.max
import kotlin.math.sin

/**
 * Lock-screen-safe full-screen incoming call prompt. Shows only the generic call text
 * (never chats, transcripts, or approvals), requires keyguard unlock before opening Desk,
 * renders Desk's calm sage-green ringing aura and 11 vertical light bars (honoring reduced
 * motion and stopping immediately on answer, decline, timeout, or pause), and delivers a
 * single answer/decline decision so the app starts the call directly without a second "Answer".
 */
class DeskRingActivity : Activity() {
  private val handler = Handler(Looper.getMainLooper())
  private val autoFinish = Runnable {
    stopGlowAnimation()
    finish()
  }
  private var ringId: String = ""
  private var acted = false
  private var topMeta: TextView? = null
  private var headline: TextView? = null
  private var answerBtn: Button? = null
  private var declineBtn: Button? = null
  private var auraView: DeskRingAuraView? = null
  private var barsView: DeskRingBarsView? = null
  private var glowAnimator: ValueAnimator? = null
  private val dismissReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      val node = intent.getStringExtra("node")
      // Another computer has stopped ringing, this one still does.
      if (node != null && ringId.isNotBlank() && !ringId.startsWith("$node/")) return
      if (intent.action == DeskCallsModule.ACTION_DISMISS_RING) {
        stopGlowAnimation()
        finish()
      }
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

    ringId = intent.getStringExtra("ringId").orEmpty()
    val filter = IntentFilter(DeskCallsModule.ACTION_DISMISS_RING)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      registerReceiver(dismissReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      @Suppress("UnspecifiedRegisterReceiverFlag")
      registerReceiver(dismissReceiver, filter)
    }
    handler.postDelayed(autoFinish, 60_000L)

    if (intent.getStringExtra("directAction") == "answer") {
      performAnswer()
      return
    }

    val polish = if (intent.hasExtra("polish")) intent.getBooleanExtra("polish", false) else DeskCallsModule.isPolish(this)

    val stage = FrameLayout(this).apply {
      setBackgroundColor(Color.parseColor("#0A0A0B"))
    }

    val aura = DeskRingAuraView(this)
    auraView = aura
    stage.addView(
      aura,
      FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
    )

    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setPadding(dp(20), dp(40), dp(20), dp(36))
    }

    val topMeta = TextView(this).apply {
      setTextColor(Color.parseColor("#8FA1B3"))
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
      gravity = Gravity.CENTER
    }
    this.topMeta = topMeta
    root.addView(topMeta, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))

    val center = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setPadding(dp(12), dp(24), dp(12), dp(24))
    }
    val headline = TextView(this).apply {
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 24f)
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
    }
    this.headline = headline
    showWho()
    center.addView(headline)
    root.addView(center, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))

    val bars = DeskRingBarsView(this)
    barsView = bars
    root.addView(
      bars,
      LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(52)).apply {
        bottomMargin = dp(12)
      }
    )

    val buttons = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
    }
    val openBtn = pillButton(if (polish) "Odbierz" else "Answer", Color.parseColor("#5BB98C"), Color.parseColor("#0A0A0B")) {
      performAnswer()
    }
    val dismissBtn = pillButton(if (polish) "Odrzuć" else "Decline", Color.parseColor("#E07A76"), Color.parseColor("#0A0A0B")) {
      performDecline()
    }
    answerBtn = openBtn
    declineBtn = dismissBtn
    buttons.addView(dismissBtn, LinearLayout.LayoutParams(0, dp(56), 1f).apply { marginEnd = dp(8) })
    buttons.addView(openBtn, LinearLayout.LayoutParams(0, dp(56), 1f).apply { marginStart = dp(8) })
    root.addView(buttons, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))

    stage.addView(
      root,
      FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
    )
    setContentView(stage)
  }

  /** Who rings, as the last intent says it. */
  private fun showWho() {
    topMeta?.text = intent.getStringExtra("title").orEmpty().ifBlank { "Desk" }
    headline?.text = intent.getStringExtra("body").orEmpty().ifBlank { "Połączenie przychodzące." }
  }

  override fun onResume() {
    super.onResume()
    startGlowAnimation()
  }

  override fun onPause() {
    stopGlowAnimation()
    super.onPause()
  }

  override fun onStop() {
    stopGlowAnimation()
    super.onStop()
  }

  override fun onNewIntent(intent: Intent?) {
    super.onNewIntent(intent)
    if (intent == null) return
    setIntent(intent)
    val nextId = intent.getStringExtra("ringId").orEmpty()
    if (nextId.isNotBlank()) ringId = nextId
    if (intent.getStringExtra("directAction") == "answer") {
      performAnswer()
      return
    }
    // Another computer rings over the first one: the buttons answer it now, so its name has to stand here.
    showWho()
  }

  private fun isReducedMotion(): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ValueAnimator.areAnimatorsEnabled()) {
      return true
    }
    val scale = try {
      Settings.Global.getFloat(contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
    } catch (_: Throwable) {
      1f
    }
    return scale == 0f
  }

  private fun startGlowAnimation() {
    val aura = auraView ?: return
    val bars = barsView ?: return
    if (acted || isReducedMotion()) {
      stopGlowAnimation()
      aura.setStatic()
      bars.setStatic()
      return
    }
    if (glowAnimator?.isRunning == true) return
    glowAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
      duration = 2_000L
      repeatCount = ValueAnimator.INFINITE
      interpolator = LinearInterpolator()
      addUpdateListener { anim ->
        val phase = anim.animatedValue as Float
        aura.setPhase(phase)
        bars.setPhase(phase)
      }
      start()
    }
  }

  private fun stopGlowAnimation() {
    glowAnimator?.cancel()
    glowAnimator = null
  }

  private fun setButtonsEnabled(enabled: Boolean) {
    answerBtn?.isEnabled = enabled
    declineBtn?.isEnabled = enabled
    val alpha = if (enabled) 1f else 0.5f
    answerBtn?.alpha = alpha
    declineBtn?.alpha = alpha
  }

  private fun performAnswer() {
    if (acted) return
    acted = true
    stopGlowAnimation()
    setButtonsEnabled(false)
    // One call at a time: whoever else rings leaves a missed call.
    DeskCallsModule.dismissAllCallNotifications(this)
    val launch = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
    }
    val finishAnswer = {
      DeskCallsModule.recordAndEmitAction(this, "answer", ringId)
      if (launch != null) startActivity(launch)
      finish()
    }
    val km = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && km.isKeyguardLocked) {
      km.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
        override fun onDismissSucceeded() {
          finishAnswer()
        }
        override fun onDismissCancelled() {
          if (intent.getStringExtra("directAction") == "answer") {
            finish()
          } else {
            acted = false
            setButtonsEnabled(true)
            startGlowAnimation()
          }
        }
        override fun onDismissError() {
          if (intent.getStringExtra("directAction") == "answer") {
            finish()
          } else {
            acted = false
            setButtonsEnabled(true)
            startGlowAnimation()
          }
        }
      })
    } else {
      finishAnswer()
    }
  }

  private fun performDecline() {
    if (acted) return
    acted = true
    stopGlowAnimation()
    setButtonsEnabled(false)
    DeskCallsModule.handleDeclineFromNotification(this, ringId)
    finish()
  }

  override fun onDestroy() {
    stopGlowAnimation()
    try { unregisterReceiver(dismissReceiver) } catch (_: Exception) {}
    handler.removeCallbacks(autoFinish)
    super.onDestroy()
  }

  private fun pillButton(label: String, bgColor: Int, textColor: Int, onClick: () -> Unit): Button = Button(this).apply {
    text = label
    setTextColor(textColor)
    typeface = Typeface.DEFAULT_BOLD
    isAllCaps = false
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
    background = GradientDrawable().apply {
      setColor(bgColor)
      cornerRadius = dp(24).toFloat()
    }
    setOnClickListener { onClick() }
  }

  private fun dp(value: Int): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()
}

/**
 * Wide atmospheric sage-green Desk ringing aura rising smoothly from the bottom of the lock screen.
 * Mirrors `CallAura` in `ring` mode with zero per-frame allocations.
 */
private class DeskRingAuraView(context: Context) : View(context) {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  private var breath = 0.5f

  fun setPhase(phase: Float) {
    breath = (0.5f - 0.5f * kotlin.math.cos(phase * 2.0 * PI).toFloat())
    invalidate()
  }

  fun setStatic() {
    breath = 0.5f
    invalidate()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    if (w <= 0 || h <= 0) return
    val radius = max(w, h) * 0.62f
    paint.shader = RadialGradient(
      w * 0.5f,
      h.toFloat(),
      radius,
      intArrayOf(
        Color.argb(112, 91, 185, 140),  // #5BB98C ~0.44
        Color.argb(70, 82, 110, 162),   // #526EA2 ~0.27
        Color.argb(32, 43, 98, 72),     // #2B6248 ~0.12
        Color.TRANSPARENT,
      ),
      floatArrayOf(0f, 0.34f, 0.64f, 1f),
      Shader.TileMode.CLAMP,
    )
  }

  override fun onDraw(canvas: Canvas) {
    val w = width.toFloat()
    val h = height.toFloat()
    if (w <= 0f || h <= 0f) return
    val scaleY = 0.94f + breath * 0.12f
    paint.alpha = (255f * (0.76f + breath * 0.24f)).toInt()
    canvas.save()
    canvas.scale(1f, scaleY, w * 0.5f, h)
    canvas.drawRect(0f, 0f, w, h, paint)
    canvas.restore()
  }
}

/**
 * Desk's 11 symmetric vertical sage-green ringing light bars above the lock-screen Answer/Decline dock.
 * Mirrors `DeskLightBars` in `ring` mode (`BAR_WEIGHTS`, 6 dp bars, soft back glow) without per-frame allocations.
 */
private class DeskRingBarsView(context: Context) : View(context) {
  companion object {
    private val BAR_WEIGHTS = floatArrayOf(0.22f, 0.42f, 0.62f, 0.82f, 0.94f, 1.0f, 0.94f, 0.82f, 0.62f, 0.42f, 0.22f)
  }

  private val density = context.resources.displayMetrics.density
  private val backGlowPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val barPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val barRect = RectF()
  private var phase = 0f
  private var staticMode = true

  fun setPhase(p: Float) {
    staticMode = false
    phase = p
    invalidate()
  }

  fun setStatic() {
    staticMode = true
    invalidate()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    if (w <= 0 || h <= 0) return
    backGlowPaint.shader = RadialGradient(
      w * 0.5f,
      h * 0.72f,
      max(w * 0.42f, h.toFloat()),
      intArrayOf(
        Color.argb(145, 91, 185, 140),
        Color.argb(56, 43, 98, 72),
        Color.TRANSPARENT,
      ),
      floatArrayOf(0f, 0.45f, 1f),
      Shader.TileMode.CLAMP,
    )
    barPaint.shader = LinearGradient(
      0f, h.toFloat(), 0f, 0f,
      intArrayOf(
        Color.parseColor("#2B6248"),
        Color.parseColor("#5BB98C"),
        Color.parseColor("#94E0BA"),
      ),
      floatArrayOf(0f, 0.48f, 1f),
      Shader.TileMode.CLAMP,
    )
  }

  override fun onDraw(canvas: Canvas) {
    val w = width.toFloat()
    val h = height.toFloat()
    if (w <= 0f || h <= 0f) return
    canvas.drawRect(0f, 0f, w, h, backGlowPaint)

    val barW = 6f * density
    val gap = 8f * density
    val count = BAR_WEIGHTS.size
    val totalW = count * barW + (count - 1) * gap
    val startX = (w - totalW) * 0.5f
    val maxBar = max(8f * density, h - 10f * density)
    val radius = barW * 0.5f

    for (i in 0 until count) {
      val baseH = max(6f * density, 5f * density + BAR_WEIGHTS[i] * maxBar)
      val wave = if (staticMode) {
        0.62f
      } else {
        val angle = (phase * 2.0 * PI) - (i * 0.42)
        0.5f + 0.5f * sin(angle).toFloat()
      }
      val scaleY = 0.56f + wave * 0.58f
      val drawH = (baseH * scaleY).coerceAtMost(h - 2f * density)
      val left = startX + i * (barW + gap)
      val top = h - drawH
      barPaint.alpha = (255f * (0.70f + wave * 0.30f)).toInt()
      barRect.set(left, top, left + barW, h)
      canvas.drawRoundRect(barRect, radius, radius, barPaint)
    }
  }
}
