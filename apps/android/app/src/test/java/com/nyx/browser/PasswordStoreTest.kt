package com.nyx.browser

import com.nyx.browser.passwords.KeyValueStorage
import com.nyx.browser.passwords.PasswordStore
import com.nyx.browser.passwords.SaveDecision
import com.nyx.browser.passwords.SecretCipher
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PasswordStoreTest {

    private class MemoryStorage : KeyValueStorage {
        val map = HashMap<String, String>()
        override fun get(key: String): String? = map[key]
        override fun put(key: String, value: String?) {
            if (value == null) map.remove(key) else map[key] = value
        }
    }

    /** Reversible fake so tests can check that plaintext is never stored. */
    private class FakeCipher : SecretCipher {
        override fun encrypt(plain: String) = "enc:" + plain.reversed()
        override fun decrypt(encoded: String) =
            if (encoded.startsWith("enc:")) encoded.removePrefix("enc:").reversed() else null
    }

    @Test
    fun savesUpdatesAndDetectsDuplicates() {
        val storage = MemoryStorage()
        val store = PasswordStore(storage, FakeCipher())
        val o = "https://accounts.example.com"

        assertEquals(SaveDecision.NEW, store.decide(o, "san", "hunter2"))
        store.save(o, "san", "hunter2")
        assertEquals(SaveDecision.ALREADY_SAVED, store.decide(o, "san", "hunter2"))
        assertEquals(SaveDecision.UPDATE, store.decide(o, "san", "hunter3"))
        assertEquals(SaveDecision.NEW, store.decide(o, "other", "hunter2"))

        store.save(o, "san", "hunter3")
        assertEquals(listOf("hunter3"), store.loginsFor(o).map { it.password })
        assertTrue(store.hasLoginsFor(o))
        assertFalse(store.hasLoginsFor("https://evil.example"))
        assertFalse("plaintext must never be persisted", storage.map.values.any { it.contains("hunter3") })

        // Survives a reload from storage.
        val reloaded = PasswordStore(storage, FakeCipher())
        assertEquals("hunter3", reloaded.loginsFor(o).single().password)

        reloaded.delete(o, "san")
        assertFalse(reloaded.hasLoginsFor(o))
    }

    @Test
    fun neverSaveIsRemembered() {
        val storage = MemoryStorage()
        val store = PasswordStore(storage, FakeCipher())
        store.neverSaveFor("https://bank.example")
        assertEquals(SaveDecision.NEVER, PasswordStore(storage, FakeCipher()).decide("https://bank.example", "u", "p"))
    }

    @Test
    fun originsAreHttpsOnlyAndNormalized() {
        assertEquals("https://accounts.google.com", PasswordStore.originOf("https://Accounts.Google.com/signin?x=1"))
        assertEquals("https://example.com:8443", PasswordStore.originOf("https://example.com:8443/login"))
        assertEquals("https://example.com", PasswordStore.originOf("https://example.com:443/"))
        assertNull(PasswordStore.originOf("http://example.com/login"))
        assertNull(PasswordStore.originOf("javascript:alert(1)"))
        assertNull(PasswordStore.originOf(null))
    }
}
