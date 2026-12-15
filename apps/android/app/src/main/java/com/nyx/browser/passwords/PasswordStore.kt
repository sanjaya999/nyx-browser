package com.nyx.browser.passwords

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Encrypts / decrypts password strings. */
interface SecretCipher {
    fun encrypt(plain: String): String
    /** Returns null when the value cannot be decrypted (e.g. key lost after a restore). */
    fun decrypt(encoded: String): String?
}

/**
 * AES-256-GCM with a key that lives in the Android Keystore: the key never leaves
 * secure hardware (where available) and cannot be extracted from the device.
 */
class KeystoreCipher : SecretCipher {
    private fun key(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    override fun encrypt(plain: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val iv = cipher.iv
        val ct = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(iv + ct, Base64.NO_WRAP)
    }

    override fun decrypt(encoded: String): String? = try {
        val bytes = Base64.decode(encoded, Base64.NO_WRAP)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, IV_LEN))
        String(cipher.doFinal(bytes, IV_LEN, bytes.size - IV_LEN), Charsets.UTF_8)
    } catch (_: Exception) {
        null
    }

    private companion object {
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "nyx_passwords_v1"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_LEN = 12
    }
}

/** Simple string storage so the store logic is testable on the JVM. */
interface KeyValueStorage {
    fun get(key: String): String?
    fun put(key: String, value: String?)
}

class SharedPrefsStorage(context: Context) : KeyValueStorage {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences("nyx_passwords", Context.MODE_PRIVATE)
    override fun get(key: String): String? = prefs.getString(key, null)
    override fun put(key: String, value: String?) {
        prefs.edit().apply { if (value == null) remove(key) else putString(key, value) }.apply()
    }
}

@Serializable
data class StoredLogin(val origin: String, val username: String, val secret: String, val updatedAt: Long)

/** A decrypted login, only ever held briefly in memory. */
data class Login(val origin: String, val username: String, val password: String)

enum class SaveDecision { NEW, UPDATE, ALREADY_SAVED, NEVER }

class PasswordStore(
    private val storage: KeyValueStorage,
    private val cipher: SecretCipher,
    private val clock: () -> Long = { System.currentTimeMillis() }
) {
    private val json = Json { ignoreUnknownKeys = true }
    private val loginsSerializer = ListSerializer(StoredLogin.serializer())
    private val stringsSerializer = ListSerializer(String.serializer())
    private val lock = Any()
    private var cache: MutableList<StoredLogin>? = null
    private var neverCache: MutableSet<String>? = null

    /** What saving this login would do, without saving it. */
    fun decide(origin: String, username: String, password: String): SaveDecision = synchronized(lock) {
        if (password.isEmpty()) return SaveDecision.ALREADY_SAVED
        if (never().contains(origin)) return SaveDecision.NEVER
        val existing = logins().firstOrNull { it.origin == origin && it.username == username }
            ?: return SaveDecision.NEW
        return if (cipher.decrypt(existing.secret) == password) SaveDecision.ALREADY_SAVED else SaveDecision.UPDATE
    }

    fun save(origin: String, username: String, password: String) = synchronized(lock) {
        val list = logins()
        list.removeAll { it.origin == origin && it.username == username }
        list.add(0, StoredLogin(origin, username, cipher.encrypt(password), clock()))
        persist()
    }

    fun loginsFor(origin: String): List<Login> = synchronized(lock) {
        logins().filter { it.origin == origin }.mapNotNull { s ->
            cipher.decrypt(s.secret)?.let { Login(s.origin, s.username, it) }
        }
    }

    fun hasLoginsFor(origin: String): Boolean = synchronized(lock) { logins().any { it.origin == origin } }

    /** All saved logins without passwords (for the manager list). */
    fun allEntries(): List<StoredLogin> = synchronized(lock) { logins().sortedBy { it.origin } }

    fun reveal(entry: StoredLogin): String? = cipher.decrypt(entry.secret)

    fun delete(origin: String, username: String) = synchronized(lock) {
        if (logins().removeAll { it.origin == origin && it.username == username }) persist()
    }

    fun neverSaveFor(origin: String) = synchronized(lock) {
        never().add(origin)
        storage.put(KEY_NEVER, json.encodeToString(stringsSerializer, never().toList()))
    }

    private fun logins(): MutableList<StoredLogin> = cache ?: run {
        val raw = storage.get(KEY_LOGINS)
        val list = try {
            if (raw == null) ArrayList() else json.decodeFromString(loginsSerializer, raw).toMutableList()
        } catch (_: Exception) {
            ArrayList()
        }
        cache = list
        list
    }

    private fun never(): MutableSet<String> = neverCache ?: run {
        val raw = storage.get(KEY_NEVER)
        val set = try {
            if (raw == null) HashSet() else json.decodeFromString(stringsSerializer, raw).toHashSet()
        } catch (_: Exception) {
            HashSet()
        }
        neverCache = set
        set
    }

    private fun persist() {
        storage.put(KEY_LOGINS, json.encodeToString(loginsSerializer, logins()))
    }

    companion object {
        private const val KEY_LOGINS = "logins_v1"
        private const val KEY_NEVER = "never_v1"

        /** `https://accounts.example.com/path` -> `https://accounts.example.com`; null for non-https. */
        fun originOf(url: String?): String? {
            if (url.isNullOrBlank()) return null
            return try {
                val uri = java.net.URI(url)
                if (!uri.scheme.equals("https", ignoreCase = true) || uri.host.isNullOrBlank()) return null
                val port = if (uri.port == -1 || uri.port == 443) "" else ":${uri.port}"
                "https://${uri.host.lowercase()}$port"
            } catch (_: Exception) {
                null
            }
        }
    }
}
