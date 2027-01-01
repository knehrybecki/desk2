package expo.modules.deskgarmin

import android.content.Context
import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.reflect.Proxy
import org.json.JSONArray
import org.json.JSONObject

/**
 * Optional Garmin Connect IQ Mobile SDK bridge for Android.
 *
 * Compiles with zero compile-time dependency on the Garmin AAR so CI and store builds stay green
 * without proprietary binaries. Dropping `connectiq-android-sdk-*.aar` into
 * `apps/mobile/modules/desk-garmin/android/libs/` enables live BLE watch messaging via reflection.
 */
class DeskGarminModule : Module() {
  private val lock = Any()
  private var bridge: OptionalConnectIqBridge? = null
  @Volatile private var started = false
  @Volatile private var connected = false
  @Volatile private var connectedDeviceName: String? = null

  override fun definition() = ModuleDefinition {
    Name("DeskGarmin")
    Events("onGarminMessage", "onGarminConnectionChange")

    Function("isSdkLinked") {
      OptionalConnectIqBridge.isSdkPresent()
    }

    AsyncFunction("getStatus") {
      mapOf(
        "sdkLinked" to OptionalConnectIqBridge.isSdkPresent(),
        "started" to started,
        "connected" to connected,
        "deviceName" to connectedDeviceName,
        "platform" to "android",
      )
    }

    AsyncFunction("start") { watchAppId: String ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      if (watchAppId.isBlank() || !OptionalConnectIqBridge.isSdkPresent()) {
        return@AsyncFunction false
      }
      synchronized(lock) {
        bridge?.shutdown(context)
        val created = OptionalConnectIqBridge(
          appId = watchAppId.trim(),
          onConnection = { isConnected, name ->
            connected = isConnected
            connectedDeviceName = name
            sendEvent(
              "onGarminConnectionChange",
              mapOf(
                "connected" to isConnected,
                "deviceName" to name,
                "sdkLinked" to true,
              ),
            )
          },
          onMessage = { json, binaryBase64 ->
            val payload = HashMap<String, Any?>()
            payload["json"] = json
            if (binaryBase64 != null) {
              payload["binaryBase64"] = binaryBase64
            }
            sendEvent("onGarminMessage", payload)
          },
        )
        val ok = created.start(context)
        if (ok) {
          bridge = created
          started = true
        } else {
          started = false
          connected = false
          connectedDeviceName = null
        }
        ok
      }
    }

    AsyncFunction("stop") {
      val context = appContext.reactContext
      synchronized(lock) {
        if (context != null) {
          bridge?.shutdown(context)
        }
        bridge = null
        started = false
        connected = false
        connectedDeviceName = null
      }
    }

    AsyncFunction("sendMessage") { payloadJson: String ->
      val active = synchronized(lock) { bridge } ?: return@AsyncFunction false
      active.sendJson(payloadJson)
    }

    OnDestroy {
      val context = appContext.reactContext
      synchronized(lock) {
        if (context != null) {
          bridge?.shutdown(context)
        }
        bridge = null
        started = false
        connected = false
        connectedDeviceName = null
      }
    }
  }
}

/**
 * Reflection-backed adapter for `com.garmin.android.connectiq.ConnectIQ`.
 * Keeps Android builds 100% green when the proprietary Garmin AAR is absent, while wiring real
 * BLE message exchange as soon as the AAR is placed in `android/libs/`.
 */
private class OptionalConnectIqBridge(
  private val appId: String,
  private val onConnection: (Boolean, String?) -> Unit,
  private val onMessage: (String, String?) -> Unit,
) {
  private var connectIq: Any? = null
  private var activeDevice: Any? = null
  private var iqApp: Any? = null

  companion object {
    private const val CONNECT_IQ_CLASS = "com.garmin.android.connectiq.ConnectIQ"
    private const val IQ_APP_CLASS = "com.garmin.android.connectiq.IQApp"
    private const val IQ_DEVICE_CLASS = "com.garmin.android.connectiq.IQDevice"
    private const val IQ_CONN_TYPE_CLASS = "com.garmin.android.connectiq.ConnectIQ\$IQConnectType"
    private const val IQ_LISTENER_CLASS = "com.garmin.android.connectiq.ConnectIQ\$ConnectIQListener"
    private const val IQ_APP_EVENT_CLASS = "com.garmin.android.connectiq.ConnectIQ\$IQApplicationEventListener"
    private const val IQ_SEND_LISTENER_CLASS = "com.garmin.android.connectiq.ConnectIQ\$IQSendMessageListener"

    fun isSdkPresent(): Boolean = try {
      Class.forName(CONNECT_IQ_CLASS)
      true
    } catch (_: Throwable) {
      false
    }
  }

  fun start(context: Context): Boolean {
    return try {
      val ciqClass = Class.forName(CONNECT_IQ_CLASS)
      val connTypeClass = Class.forName(IQ_CONN_TYPE_CLASS)
      val listenerClass = Class.forName(IQ_LISTENER_CLASS)
      val wireless = connTypeClass.enumConstants?.firstOrNull { it.toString() == "WIRELESS" } ?: return false

      val instance = ciqClass
        .getMethod("getInstance", Context::class.java, connTypeClass)
        .invoke(null, context.applicationContext, wireless) ?: return false
      connectIq = instance

      val listener = Proxy.newProxyInstance(
        ciqClass.classLoader,
        arrayOf(listenerClass),
      ) { _, method, _ ->
        when (method.name) {
          "onSdkReady" -> registerFirstConnectedWatch(ciqClass, instance)
          "onSdkShutDown", "onInitializeError" -> {
            activeDevice = null
            onConnection(false, null)
          }
        }
        null
      }

      ciqClass
        .getMethod("initialize", Context::class.java, Boolean::class.javaPrimitiveType, listenerClass)
        .invoke(instance, context.applicationContext, true, listener)
      true
    } catch (_: Throwable) {
      false
    }
  }

  private fun registerFirstConnectedWatch(ciqClass: Class<*>, instance: Any) {
    try {
      val appClass = Class.forName(IQ_APP_CLASS)
      val deviceClass = Class.forName(IQ_DEVICE_CLASS)
      val appEventClass = Class.forName(IQ_APP_EVENT_CLASS)
      val app = appClass.getConstructor(String::class.java).newInstance(appId)
      iqApp = app

      val devices = ciqClass.getMethod("getConnectedDevices").invoke(instance) as? List<*>
      val device = devices?.firstOrNull() ?: run {
        activeDevice = null
        onConnection(false, null)
        return
      }
      activeDevice = device
      val name = try {
        deviceClass.getMethod("getFriendlyName").invoke(device) as? String
      } catch (_: Throwable) {
        null
      }
      onConnection(true, name)

      val msgListener = Proxy.newProxyInstance(
        ciqClass.classLoader,
        arrayOf(appEventClass),
      ) { _, method, args ->
        if (method.name == "onMessageReceived" && args != null && args.size >= 3) {
          val messages = args[2] as? List<*> ?: emptyList<Any?>()
          for (raw in messages) {
            forwardIncomingMessage(raw)
          }
        }
        null
      }

      ciqClass
        .getMethod("registerForAppEvents", deviceClass, appClass, appEventClass)
        .invoke(instance, device, app, msgListener)
    } catch (_: Throwable) {
      activeDevice = null
      onConnection(false, null)
    }
  }

  private fun forwardIncomingMessage(raw: Any?) {
    val map = raw as? Map<*, *> ?: return
    val json = JSONObject()
    var binaryBase64: String? = null
    for ((k, v) in map.entries) {
      val key = k as? String ?: continue
      if (key == "b" && v is ByteArray) {
        binaryBase64 = Base64.encodeToString(v, Base64.NO_WRAP)
      } else {
        json.put(key, toJsonValue(v))
      }
    }
    onMessage(json.toString(), binaryBase64)
  }

  fun sendJson(payloadJson: String): Boolean {
    val instance = connectIq ?: return false
    val device = activeDevice ?: return false
    val app = iqApp ?: return false
    return try {
      val parsed = fromJsonObject(JSONObject(payloadJson))
      val ciqClass = Class.forName(CONNECT_IQ_CLASS)
      val deviceClass = Class.forName(IQ_DEVICE_CLASS)
      val appClass = Class.forName(IQ_APP_CLASS)
      val sendListenerClass = Class.forName(IQ_SEND_LISTENER_CLASS)
      val listener = Proxy.newProxyInstance(
        ciqClass.classLoader,
        arrayOf(sendListenerClass),
      ) { _, _, _ -> null }

      ciqClass
        .getMethod("sendMessage", deviceClass, appClass, Any::class.java, sendListenerClass)
        .invoke(instance, device, app, parsed, listener)
      true
    } catch (_: Throwable) {
      false
    }
  }

  fun shutdown(context: Context) {
    val instance = connectIq ?: return
    connectIq = null
    activeDevice = null
    iqApp = null
    try {
      val ciqClass = Class.forName(CONNECT_IQ_CLASS)
      ciqClass.getMethod("shutdown", Context::class.java).invoke(instance, context.applicationContext)
    } catch (_: Throwable) {
      // Best-effort cleanup.
    }
  }

  private fun toJsonValue(value: Any?): Any = when (value) {
    null -> JSONObject.NULL
    is ByteArray -> Base64.encodeToString(value, Base64.NO_WRAP)
    is Map<*, *> -> JSONObject().apply {
      for ((k, v) in value.entries) {
        if (k is String) put(k, toJsonValue(v))
      }
    }
    is List<*> -> JSONArray().apply {
      for (item in value) put(toJsonValue(item))
    }
    else -> value
  }

  private fun fromJsonObject(obj: JSONObject): Map<String, Any?> {
    val out = HashMap<String, Any?>()
    val keys = obj.keys()
    while (keys.hasNext()) {
      val key = keys.next()
      out[key] = fromJsonValue(obj.get(key))
    }
    return out
  }

  private fun fromJsonValue(value: Any?): Any? = when (value) {
    null, JSONObject.NULL -> null
    is JSONObject -> fromJsonObject(value)
    is JSONArray -> List(value.length()) { idx -> fromJsonValue(value.get(idx)) }
    else -> value
  }
}
