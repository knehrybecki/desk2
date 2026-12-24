package expo.modules.deskiroh

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONArray
import org.json.JSONObject

/** What the background service needs to work without the app: `notices` and `english` as set in the app. */
internal data class LinkSettings(val link: Link, val notices: Boolean, val english: Boolean)

/** The only rule for the service in the background: without a notice to show it has no reason to run. */
internal fun mayRun(settings: LinkSettings?, stopped: Boolean, canShow: Boolean): Boolean = settings?.notices == true && !stopped && canShow

/** Kept for the time after a restart of the phone or of the process. A key in Android Keystore encrypts it. */
internal class LinkStore(context: Context) {
  private val prefs = context.applicationContext.getSharedPreferences("desk-link", Context.MODE_PRIVATE)

  fun save(value: LinkSettings) {
    val json = JSONObject()
      .put("secret", value.link.secret).put("node", value.link.node).put("relay", value.link.relay ?: JSONObject.NULL)
      .put("addrs", JSONArray(value.link.addrs)).put("notices", value.notices).put("english", value.english)
    val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, key()) }
    val sealed = cipher.iv + cipher.doFinal(json.toString().toByteArray(Charsets.UTF_8))
    prefs.edit().putString(NAME, Base64.encodeToString(sealed, Base64.NO_WRAP)).apply()
  }

  fun load(): LinkSettings? = try {
    prefs.getString(NAME, null)?.let { text ->
      val sealed = Base64.decode(text, Base64.NO_WRAP)
      val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 0, IV)) }
      val json = JSONObject(String(cipher.doFinal(sealed, IV, sealed.size - IV), Charsets.UTF_8))
      val addrs = json.getJSONArray("addrs")
      val link = Link(
        json.getString("secret"), json.getString("node"),
        if (json.isNull("relay")) null else json.getString("relay"), List(addrs.length()) { addrs.getString(it) }
      )
      LinkSettings(link, json.getBoolean("notices"), json.getBoolean("english"))
    }
  } catch (_: Exception) {
    null
  }

  /** "Stop" was tapped in the notification. Only the user starts the service again; the link stays. */
  var stopped: Boolean
    get() = prefs.getBoolean("stopped", false)
    set(value) = prefs.edit().putBoolean("stopped", value).apply()

  /** Desk still counts on this phone to show its notices, so it has to hear when that ends. */
  var expected: Boolean
    get() = prefs.getBoolean("expected", false)
    set(value) = prefs.edit().putBoolean("expected", value).apply()

  fun clear() = prefs.edit().clear().apply()

  private fun key(): SecretKey {
    val store = KeyStore.getInstance(PROVIDER).apply { load(null) }
    (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER).apply { init(spec) }.generateKey()
  }

  private companion object {
    const val NAME = "link"
    const val ALIAS = "desk-link"
    const val PROVIDER = "AndroidKeyStore"
    const val TRANSFORMATION = "AES/GCM/NoPadding"
    const val IV = 12
  }
}
