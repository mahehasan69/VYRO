package online.vyro.app

import android.content.Context
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import org.json.JSONArray

/** Persists the API session cookie in app-private storage. */
class PersistentCookieJar(context: Context) : CookieJar {
    private val preferences = context.getSharedPreferences("vyro_http_cookies", Context.MODE_PRIVATE)

    @Synchronized
    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        val current = loadForRequest(url).toMutableList()
        cookies.forEach { incoming ->
            current.removeAll { it.name == incoming.name && it.domain == incoming.domain && it.path == incoming.path }
            if (!incoming.persistent || incoming.expiresAt > System.currentTimeMillis()) current.add(incoming)
        }
        val serialized = JSONArray()
        current.forEach { serialized.put(it.toString()) }
        preferences.edit().putString(url.host, serialized.toString()).apply()
    }

    @Synchronized
    override fun loadForRequest(url: HttpUrl): List<Cookie> {
        val raw = preferences.getString(url.host, null) ?: return emptyList()
        val stored = runCatching { JSONArray(raw) }.getOrNull() ?: return emptyList()
        val valid = mutableListOf<Cookie>()
        for (index in 0 until stored.length()) {
            val cookie = Cookie.parse(url, stored.optString(index)) ?: continue
            if (cookie.matches(url) && (!cookie.persistent || cookie.expiresAt > System.currentTimeMillis())) valid.add(cookie)
        }
        return valid
    }

    @Synchronized
    fun clear() { preferences.edit().clear().apply() }
}
