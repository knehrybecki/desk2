package expo.modules.deskcalls

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * End-to-end Android emulator matrix for incoming call ringing:
 * foreground, background, delayed alarm after leaving app, locked screen (with and without
 * USE_FULL_SCREEN_INTENT), deep Doze, and Do Not Disturb (never bypassed).
 */
@RunWith(AndroidJUnit4::class)
class DeskCallsEmulatorTest {
  private val inst = InstrumentationRegistry.getInstrumentation()
  private val context: Context = inst.targetContext
  private val pkg: String = context.packageName
  private val nm: NotificationManager
    get() = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
  private val pm: PowerManager
    get() = context.getSystemService(Context.POWER_SERVICE) as PowerManager

  private fun sh(cmd: String): String {
    val pfd = inst.uiAutomation.executeShellCommand(cmd)
    pfd.use {
      return java.io.FileInputStream(it.fileDescriptor).bufferedReader().readText()
    }
  }

  private fun clearCalls() {
    nm.cancelAll()
    context.sendBroadcast(Intent(DeskCallsModule.ACTION_DISMISS_RING).setPackage(pkg))
    Thread.sleep(300)
  }

  private fun findCallNotification(tag: String = "desk-call:test-ring") =
    nm.activeNotifications.firstOrNull { it.tag == tag }

  private fun scheduleDelayedTestAlarm(delayMs: Long) {
    val intent = Intent(context, DeskTestRingReceiver::class.java).apply {
      action = DeskCallsModule.ACTION_TEST_RING
      putExtra("title", "Desk")
      putExtra("body", "Delayed test ring")
      putExtra("channelName", "Calls from the agent")
    }
    val pending = PendingIntent.getBroadcast(
      context, 4299, intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + delayMs, pending)
  }

  @Before
  fun setUp() {
    sh("pm grant $pkg android.permission.POST_NOTIFICATIONS")
    sh("cmd notification set_dnd off")
    sh("dumpsys deviceidle unforce")
    sh("dumpsys battery reset")
    sh("input keyevent KEYCODE_WAKEUP")
    sh("wm dismiss-keyguard")
    clearCalls()
  }

  @After
  fun tearDown() {
    clearCalls()
    sh("cmd notification set_dnd off")
    sh("dumpsys deviceidle unforce")
    sh("dumpsys battery reset")
  }

  @Test
  fun fullSixStateIncomingCallMatrix() {
    // State 1: Foreground — ringing notification on dedicated channel with CATEGORY_CALL + FLAG_INSISTENT + ringtone.
    sh("appops set $pkg USE_FULL_SCREEN_INTENT allow")
    val fgResult = DeskCallsModule.presentCall(context, "fg-1", "Desk", "Agent calls", "Calls from the agent")
    Thread.sleep(500)
    assertEquals("full-screen", fgResult)
    val fgNotif = findCallNotification("desk-call:fg-1")
    assertNotNull("foreground notification posted", fgNotif)
    assertEquals(DeskCallsModule.CALL_CHANNEL_ID, fgNotif!!.notification.channelId)
    assertEquals(Notification.CATEGORY_CALL, fgNotif.notification.category)
    assertTrue("FLAG_INSISTENT set", (fgNotif.notification.flags and Notification.FLAG_INSISTENT) != 0)
    assertEquals(60_000L, fgNotif.notification.timeoutAfter)
    val ch = nm.getNotificationChannel(DeskCallsModule.CALL_CHANNEL_ID)
    assertNotNull(ch)
    assertEquals(NotificationManager.IMPORTANCE_HIGH, ch!!.importance)
    assertFalse("never bypasses DND programmatically", ch.canBypassDnd())
    Log.i("DeskCallsMatrix", "STATE_1_FOREGROUND=OK channel=${ch.id} importance=${ch.importance} flags=${fgNotif.notification.flags}")
    clearCalls()

    // State 2: Background (Home) + delayed alarm (covers background & leaving app before ring).
    sh("input keyevent KEYCODE_HOME")
    Thread.sleep(500)
    scheduleDelayedTestAlarm(3_000L)
    var bgNotif = findCallNotification()
    val deadline2 = SystemClock.elapsedRealtime() + 10_000L
    while (bgNotif == null && SystemClock.elapsedRealtime() < deadline2) {
      Thread.sleep(250)
      bgNotif = findCallNotification()
    }
    assertNotNull("background delayed alarm posted ring", bgNotif)
    assertTrue("background ring is insistent", (bgNotif!!.notification.flags and Notification.FLAG_INSISTENT) != 0)
    Log.i("DeskCallsMatrix", "STATE_2_BACKGROUND_ALARM=OK tag=${bgNotif.tag} flags=${bgNotif.notification.flags}")
    clearCalls()

    // State 3A: Screen locked with USE_FULL_SCREEN_INTENT DENIED (Android 14+ default for non-dialer apps).
    sh("appops set $pkg USE_FULL_SCREEN_INTENT deny")
    sh("input keyevent KEYCODE_SLEEP")
    Thread.sleep(1_500)
    assertFalse("screen is asleep before 3A", pm.isInteractive)
    val deniedResult = DeskCallsModule.presentCall(context, "lock-deny", "Desk", "Agent calls", "Calls from the agent")
    Thread.sleep(1_000)
    assertEquals("notification", deniedResult)
    val deniedNotif = findCallNotification("desk-call:lock-deny")
    assertNotNull("locked screen without FSI still posts insistent call notification", deniedNotif)
    assertNull("no fullScreenIntent when denied", deniedNotif!!.notification.fullScreenIntent)
    assertFalse("screen stays off when USE_FULL_SCREEN_INTENT is denied", pm.isInteractive)
    Log.i("DeskCallsMatrix", "STATE_3A_LOCKED_FSI_DENIED=OK result=$deniedResult interactive=${pm.isInteractive}")
    clearCalls()

    // State 3B: Screen locked with USE_FULL_SCREEN_INTENT ALLOWED -> wakes screen & launches DeskRingActivity!
    sh("appops set $pkg USE_FULL_SCREEN_INTENT allow")
    if (pm.isInteractive) {
      sh("input keyevent KEYCODE_SLEEP")
      Thread.sleep(1_500)
    }
    assertFalse("screen is asleep before 3B", pm.isInteractive)
    val allowedResult = DeskCallsModule.presentCall(context, "lock-allow", "Desk", "Agent calls", "Calls from the agent")
    Thread.sleep(2_000)
    assertEquals("full-screen", allowedResult)
    val allowedNotif = findCallNotification("desk-call:lock-allow")
    assertNotNull("locked screen with FSI posts notification", allowedNotif)
    assertNotNull("fullScreenIntent attached", allowedNotif!!.notification.fullScreenIntent)
    val topActivities = sh("dumpsys activity activities | grep -E 'topResumedActivity|DeskRingActivity'")
    Log.i("DeskCallsMatrix", "STATE_3B_LOCKED_FSI_ALLOWED=OK interactive=${pm.isInteractive} top=$topActivities")
    assertTrue("DeskRingActivity woke screen over lock screen", pm.isInteractive)
    assertTrue("DeskRingActivity is on top", topActivities.contains("DeskRingActivity"))
    clearCalls()

    // State 4: Deep Doze (`dumpsys deviceidle force-idle`) + `setAndAllowWhileIdle` alarm fires & wakes phone!
    sh("input keyevent KEYCODE_HOME")
    sh("input keyevent KEYCODE_SLEEP")
    Thread.sleep(1_000)
    sh("dumpsys battery unplug")
    sh("dumpsys deviceidle force-idle")
    Thread.sleep(1_000)
    assertTrue("device entered deep Doze", pm.isDeviceIdleMode)
    scheduleDelayedTestAlarm(3_000L)
    var dozeNotif = findCallNotification()
    val deadline4 = SystemClock.elapsedRealtime() + 12_000L
    while (dozeNotif == null && SystemClock.elapsedRealtime() < deadline4) {
      Thread.sleep(250)
      dozeNotif = findCallNotification()
    }
    assertNotNull("setAndAllowWhileIdle alarm fired during Deep Doze", dozeNotif)
    Thread.sleep(1_500)
    val dozeTop = sh("dumpsys activity activities | grep -E 'topResumedActivity|DeskRingActivity'")
    Log.i("DeskCallsMatrix", "STATE_4_DOZE=OK interactive=${pm.isInteractive} top=$dozeTop")
    assertTrue("Doze alarm woke phone for ring", pm.isInteractive)
    sh("dumpsys deviceidle unforce")
    sh("dumpsys battery reset")
    clearCalls()

    // State 5: Do Not Disturb (priority) — Desk NEVER bypasses DND; Android intercepts and silences it!
    sh("cmd notification set_dnd priority")
    Thread.sleep(800)
    assertTrue("DND active", nm.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL)
    assertFalse("channel does not bypass DND", nm.getNotificationChannel(DeskCallsModule.CALL_CHANNEL_ID)!!.canBypassDnd())
    sh("input keyevent KEYCODE_SLEEP")
    Thread.sleep(1_200)
    DeskCallsModule.presentCall(context, "dnd-on", "Desk", "Agent calls", "Calls from the agent")
    Thread.sleep(1_500)
    assertNotNull("notification record exists under DND", findCallNotification("desk-call:dnd-on"))
    Log.i("DeskCallsMatrix", "STATE_5A_DND_ON=OK filter=${nm.currentInterruptionFilter} canBypassDnd=${nm.getNotificationChannel(DeskCallsModule.CALL_CHANNEL_ID)!!.canBypassDnd()} interactive=${pm.isInteractive}")
    assertFalse("DND prevents full-screen wake without user exception", pm.isInteractive)
    clearCalls()

    // State 5B: DND turned off -> rings and wakes normally again!
    sh("cmd notification set_dnd off")
    Thread.sleep(800)
    assertEquals(NotificationManager.INTERRUPTION_FILTER_ALL, nm.currentInterruptionFilter)
    if (pm.isInteractive) {
      sh("input keyevent KEYCODE_SLEEP")
      Thread.sleep(1_200)
    }
    DeskCallsModule.presentCall(context, "dnd-off", "Desk", "Agent calls", "Calls from the agent")
    Thread.sleep(1_500)
    val offTop = sh("dumpsys activity activities | grep -E 'topResumedActivity'")
    Log.i("DeskCallsMatrix", "STATE_5B_DND_OFF=OK filter=${nm.currentInterruptionFilter} interactive=${pm.isInteractive} top=${offTop.trim()}")
    assertTrue("wakes screen again when DND is off", pm.isInteractive)
    assertTrue("DeskRingActivity launches when DND is off", offTop.contains("DeskRingActivity"))
  }
}
