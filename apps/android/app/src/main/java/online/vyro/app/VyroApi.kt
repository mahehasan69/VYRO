package online.vyro.app

import android.content.Context
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

class VyroApi(context: Context) {
    private val cookies = PersistentCookieJar(context)
    private val client = OkHttpClient.Builder().cookieJar(cookies)
        .connectTimeout(15, TimeUnit.SECONDS).readTimeout(25, TimeUnit.SECONDS)
        .callTimeout(35, TimeUnit.SECONDS).build()
    private val baseUrl = BuildConfig.VYRO_API_BASE_URL.trimEnd('/')
    private val jsonType = "application/json; charset=utf-8".toMediaType()

    private fun call(path: String, method: String = "GET", payload: JSONObject? = null): JSONObject {
        val builder = Request.Builder().url(baseUrl + path).header("Accept", "application/json")
        if (method == "POST") builder.post((payload ?: JSONObject()).toString().toRequestBody(jsonType))
        else if (method == "DELETE") builder.delete() else builder.get()
        client.newCall(builder.build()).execute().use { response ->
            val data = runCatching { JSONObject(response.body?.string().orEmpty()) }.getOrElse { JSONObject() }
            if (!response.isSuccessful) {
                val message = data.optJSONObject("error")?.optString("message")
                    ?.takeIf { it.isNotBlank() } ?: ("TiazenTalk request failed (" + response.code + ").")
                throw IOException(message)
            }
            return data
        }
    }

    fun login(email: String, password: String) =
        call("/v1/auth/login", "POST", JSONObject().put("email", email.trim()).put("password", password))
    fun currentUser() = call("/v1/auth/me")
    fun feed(): List<JSONObject> {
        val items: JSONArray = call("/v1/feed?tab=for-you&limit=20").optJSONArray("posts") ?: JSONArray()
        return (0 until items.length()).mapNotNull { items.optJSONObject(it) }
    }
    fun createPost(body: String) = call("/v1/posts", "POST", JSONObject().put("body", body).put("visibility", "public"))
    fun creatorAnalytics(): JSONObject = call("/v1/creator/analytics")
    fun discoverCreators(): List<JSONObject> {
        val items = call("/v1/discovery/creators").optJSONArray("creators") ?: JSONArray()
        return (0 until items.length()).mapNotNull { items.optJSONObject(it) }
    }
    fun myProfile(): JSONObject = call("/v1/profile/me").optJSONObject("profile") ?: JSONObject()
    fun communities(): List<JSONObject> {
        val items = call("/v1/communities").optJSONArray("communities") ?: JSONArray()
        return (0 until items.length()).mapNotNull { items.optJSONObject(it) }
    }
    fun joinCommunity(slug: String) = call("/v1/communities/$slug/join", "POST")
    fun conversations(): List<JSONObject> {
        val items = call("/v1/conversations").optJSONArray("conversations") ?: JSONArray()
        return (0 until items.length()).mapNotNull { items.optJSONObject(it) }
    }
    fun messages(conversationId: String): List<JSONObject> {
        val items = call("/v1/conversations/$conversationId/messages").optJSONArray("messages") ?: JSONArray()
        return (0 until items.length()).mapNotNull { items.optJSONObject(it) }
    }
    fun sendMessage(conversationId: String, body: String) =
        call("/v1/conversations/$conversationId/messages", "POST", JSONObject().put("body", body))
    fun markConversationRead(conversationId: String) =
        call("/v1/conversations/$conversationId/read", "POST")
    fun notifications(): JSONObject = call("/v1/notifications")
    fun markNotificationRead(notificationId: String) = call("/v1/notifications/$notificationId/read", "POST")
    fun follow(username: String) = call("/v1/follows", "POST", JSONObject().put("username", username))
    fun setLike(postId: String, liked: Boolean) = call("/v1/posts/$postId/like", if (liked) "DELETE" else "POST")
    fun setBookmark(postId: String, bookmarked: Boolean) = call("/v1/posts/$postId/bookmark", if (bookmarked) "DELETE" else "POST")
    fun unfollow(username: String) = call("/v1/follows?username=" + java.net.URLEncoder.encode(username, "UTF-8"), "DELETE")
    fun logout() {
        runCatching { call("/v1/auth/logout", "POST") }
        cookies.clear()
    }
}
