package expo.modules.deskiroh

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** The real service with a computer that never answers: port 9 is silent, and the keys are made here. */
@RunWith(AndroidJUnit4::class)
class KeepAliveTest {
  private val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
  private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext
  private val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
  private val store = LinkStore(context)
  private val blocked = InstrumentationRegistry.getArguments().getString("blocked") == "true"
  private lateinit var settings: Places

  @Before fun prepare() {
    if (Build.VERSION.SDK_INT >= 33 && !blocked) automation.grantRuntimePermission(context.packageName, "android.permission.POST_NOTIFICATIONS")
    val absent = NativeBridge.publicId(NativeBridge.generateSecretKey()).toString(Charsets.UTF_8)
    val secret = NativeBridge.generateSecretKey().toString(Charsets.UTF_8)
    settings = Places(listOf(Place(Link(secret, absent, null, listOf("127.0.0.1:9")), "")), notices = true, english = true)
  }

  @After fun clean() {
    DeskKeepAliveService.stop(context)
    await("the service ends") { !runs() }
  }

  /** The update of the app finds the one computer of the version before, also before the app is opened. */
  @Test fun theOnlyComputerOfAnOlderAppStaysAndSeveralComeBackAsTheyWere() {
    val old = org.json.JSONObject().put("secret", "s").put("node", "n").put("relay", org.json.JSONObject.NULL).put("addrs", org.json.JSONArray(listOf("10.0.0.1:1"))).put("notices", true).put("english", false)
    assertEquals(Places(listOf(Place(Link("s", "n", null, listOf("10.0.0.1:1")), "")), notices = true, english = false), Places.from(old))
    val two = Places(listOf(Place(Link("s", "n", "https://r", emptyList()), "Mac w biurze"), Place(Link("s", "m", null, emptyList()), "Windows w domu")), notices = true, english = false)
    store.save(two)
    assertEquals(two, store.load())
  }

  @Test fun aStopFromTheNotificationHoldsUntilTheUserResumes() {
    assertTrue(DeskKeepAliveService.start(context, settings))
    await("the ongoing notification") { shown(DeskKeepAliveService.NOTIFICATION_ID) != null }
    tap(DeskKeepAliveService.NOTIFICATION_ID, "Stop")
    await("the other notification takes its place", 5_000) { shown(DeskKeepAliveService.NOTIFICATION_ID) == null && shown(DeskKeepAliveService.STOPPED_ID) != null }
    assertEquals("the phone stays paired", settings, store.load())
    await("the service ends although the computer is silent") { !runs() }

    assertFalse("the app was opened", DeskKeepAliveService.start(context, settings))
    DeskWakeReceiver().onReceive(context, Intent(Intent.ACTION_BOOT_COMPLETED))
    DeskWakeReceiver().onReceive(context, Intent(DeskWakeReceiver.ACTION_POKE))
    SystemClock.sleep(1_500)
    assertNull(shown(DeskKeepAliveService.NOTIFICATION_ID))

    tap(DeskKeepAliveService.STOPPED_ID, "Resume")
    await("it runs again") { shown(DeskKeepAliveService.NOTIFICATION_ID) != null && shown(DeskKeepAliveService.STOPPED_ID) == null }
    assertFalse(store.stopped)
  }

  @Test fun aResumeInTheAppTakesTheNotificationAway() {
    DeskKeepAliveService.start(context, settings)
    await("the ongoing notification") { shown(DeskKeepAliveService.NOTIFICATION_ID) != null }
    tap(DeskKeepAliveService.NOTIFICATION_ID, "Stop")
    await("stopped") { shown(DeskKeepAliveService.STOPPED_ID) != null }
    DeskKeepAliveService.clearStop(context)
    assertTrue(DeskKeepAliveService.start(context, settings))
    await("it runs again") { shown(DeskKeepAliveService.NOTIFICATION_ID) != null && shown(DeskKeepAliveService.STOPPED_ID) == null }
  }

  @Test fun withNotificationsOffThereIsNoServiceInTheBackground() {
    DeskKeepAliveService.start(context, settings)
    await("the ongoing notification") { shown(DeskKeepAliveService.NOTIFICATION_ID) != null }
    assertFalse("the switch in Options", DeskKeepAliveService.start(context, settings.copy(notices = false)))
    await("the service ends") { !runs() }
    assertNull(shown(DeskKeepAliveService.NOTIFICATION_ID))
  }

  /** Taking the permission back ends the process, so this one runs alone, after `pm revoke`, with `-e blocked true`. */
  @Test fun blockedByThePhoneItDoesNotStart() {
    assumeTrue(blocked)
    assertFalse(manager.areNotificationsEnabled())
    assertFalse(DeskKeepAliveService.start(context, settings))
    DeskWakeReceiver().onReceive(context, Intent(Intent.ACTION_BOOT_COMPLETED))
    SystemClock.sleep(1_500)
    assertFalse(runs())
  }

  private fun shown(id: Int): Notification? = manager.activeNotifications.firstOrNull { it.id == id }?.notification

  private fun tap(id: Int, label: String) {
    val action = shown(id)!!.actions.single()
    assertEquals(label, action.title.toString())
    action.actionIntent.send()
  }

  @Suppress("DEPRECATION")
  private fun runs(): Boolean = (context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager)
    .getRunningServices(50).any { it.service.className == DeskKeepAliveService::class.java.name }

  private fun await(what: String, ms: Long = 25_000, done: () -> Boolean) {
    val end = SystemClock.elapsedRealtime() + ms
    while (!done()) {
      assertTrue("in time: $what", SystemClock.elapsedRealtime() < end)
      SystemClock.sleep(100)
    }
  }
}
