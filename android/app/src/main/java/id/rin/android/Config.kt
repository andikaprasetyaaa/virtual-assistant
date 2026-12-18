package id.rin.android

import android.content.Context
import android.content.SharedPreferences
import android.net.Uri
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Where Rin lives and how this phone proves it is Andika's. The owner key (RIN_ACCESS_KEY) is
 * stored encrypted with a key that never leaves the Android Keystore.
 */
object Config {
    const val DEFAULT_SERVER = "https://rin-virtual-assistant.roronoaandikaprasetya.workers.dev"

    /** One session for the phone, so every call continues the last one and nightly reflection learns from it. */
    const val SESSION_ID = "android-phone"

    private lateinit var prefs: SharedPreferences

    fun init(context: Context) {
        if (!::prefs.isInitialized) prefs = context.applicationContext.getSharedPreferences("rin", Context.MODE_PRIVATE)
    }

    var server: String
        get() = prefs.getString("server", null)?.takeIf { it.isNotBlank() } ?: DEFAULT_SERVER
        set(value) = prefs.edit().putString("server", value.trim().trimEnd('/')).apply()

    var voice: String
        get() = prefs.getString("voice", null) ?: "Leda"
        set(value) = prefs.edit().putString("voice", value).apply()

    /** Listen for "Hai Rin" in the background. */
    var wakeWord: Boolean
        get() = prefs.getBoolean("wake", true)
        set(value) = prefs.edit().putBoolean("wake", value).apply()

    var ownerKey: String?
        get() = prefs.getString("key", null)?.let(SecretBox::open)?.takeIf { it.isNotBlank() }
        set(value) {
            val v = value?.trim().orEmpty()
            prefs.edit().apply { if (v.isEmpty()) remove("key") else putString("key", SecretBox.seal(v)) }.apply()
        }

    /** https://host/ws/live/<session>?voice=…&device=android (OkHttp upgrades http(s) to ws(s)). */
    fun liveUrl(): String = Uri.parse(server).buildUpon()
        .path("/ws/live/$SESSION_ID")
        .clearQuery()
        .appendQueryParameter("voice", voice)
        .appendQueryParameter("device", "android")
        .build()
        .toString()
}

/** AES-GCM with a Keystore key: the sealed text is useless off this phone. */
object SecretBox {
    private const val ALIAS = "rin-owner-key"
    private const val TRANSFORM = "AES/GCM/NoPadding"

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return gen.generateKey()
    }

    fun seal(plain: String): String {
        val cipher = Cipher.getInstance(TRANSFORM).apply { init(Cipher.ENCRYPT_MODE, key()) }
        val sealed = cipher.doFinal(plain.toByteArray())
        return b64(cipher.iv) + ":" + b64(sealed)
    }

    fun open(sealed: String): String? = runCatching {
        val (iv, data) = sealed.split(":", limit = 2).map { Base64.decode(it, Base64.NO_WRAP) }
        val cipher = Cipher.getInstance(TRANSFORM).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv)) }
        String(cipher.doFinal(data))
    }.getOrNull()

    private fun b64(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)
}
