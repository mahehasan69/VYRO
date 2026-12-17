package online.vyro.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

private val Ink = Color(0xFF080B12)
private val Panel = Color(0xFF121B27)
private val Mint = Color(0xFF9BF3D0)
private val Muted = Color(0xFF9AA8B8)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val api = VyroApi(applicationContext)
        setContent {
            MaterialTheme(colorScheme = darkColorScheme(
                primary = Mint, onPrimary = Color(0xFF082018),
                background = Ink, surface = Panel,
                onBackground = Color(0xFFF4F7FB), onSurface = Color(0xFFF4F7FB)
            )) { TiazenTalkApp(api) }
        }
    }
}

@Composable
private fun TiazenTalkApp(api: VyroApi) {
    var user by remember { mutableStateOf<JSONObject?>(null) }
    var posts by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var creators by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var communities by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var conversations by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var messages by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var selectedConversation by remember { mutableStateOf<JSONObject?>(null) }
    var messageDraft by remember { mutableStateOf("") }
    var postDraft by remember { mutableStateOf("") }
    var analytics by remember { mutableStateOf<JSONObject?>(null) }
    var profile by remember { mutableStateOf<JSONObject?>(null) }
    var notifications by remember { mutableStateOf<JSONObject?>(null) }
    var activeTab by remember { mutableStateOf("feed") }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var checking by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()

    suspend fun refreshFeed() {
        posts = withContext(Dispatchers.IO) { api.feed() }
    }
    suspend fun refreshExtras() {
        withContext(Dispatchers.IO) {
            creators = api.discoverCreators()
            communities = api.communities()
            conversations = api.conversations()
            profile = api.myProfile()
            analytics = api.creatorAnalytics()
            notifications = api.notifications()
        }
    }

    LaunchedEffect(Unit) {
        try {
            val response = withContext(Dispatchers.IO) { api.currentUser() }
            user = response.optJSONObject("user")
            if (user != null) {
                refreshFeed()
                refreshExtras()
            }
        } catch (_: Exception) {
            user = null
        } finally {
            checking = false
        }
    }

    Surface(modifier = Modifier.fillMaxSize(), color = Ink) {
        when {
            checking -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = Mint)
            }
            user == null -> LoginScreen(
                email = email, onEmail = { email = it },
                password = password, onPassword = { password = it },
                busy = busy, message = message,
                onLogin = {
                    scope.launch {
                        busy = true
                        message = ""
                        try {
                            withContext(Dispatchers.IO) { api.login(email, password) }
                            val response = withContext(Dispatchers.IO) { api.currentUser() }
                            user = response.optJSONObject("user")
                                ?: throw IllegalStateException("Your TiazenTalk profile could not be loaded.")
                            refreshFeed()
                            refreshExtras()
                        } catch (error: Exception) {
                            message = error.message ?: "Could not sign in."
                        } finally {
                            busy = false
                        }
                    }
                }
            )
            else -> HomeScreen(
                user = user!!, posts = posts, message = message,
                creators = creators, communities = communities, conversations = conversations, messages = messages,
                selectedConversation = selectedConversation, messageDraft = messageDraft, postDraft = postDraft,
                analytics = analytics, profile = profile, notifications = notifications,
                activeTab = activeTab, onTab = { activeTab = it; if (it == "messages") selectedConversation = null },
                onMessageDraft = { messageDraft = it }, onPostDraft = { postDraft = it },
                onFollow = { username ->
                    scope.launch {
                        try {
                            withContext(Dispatchers.IO) { api.follow(username) }
                            creators = creators.filterNot { it.optString("username") == username }
                        } catch (error: Exception) {
                            message = error.message ?: "Could not follow this creator."
                        }
                    }
                },
                onLike = { postId, currentlyLiked ->
                    scope.launch {
                        try {
                            withContext(Dispatchers.IO) { api.setLike(postId, currentlyLiked) }
                            posts.firstOrNull { it.optString("id") == postId }?.let { post ->
                                post.put("liked", !currentlyLiked)
                                post.put("like_count", (post.optInt("like_count") + if (currentlyLiked) -1 else 1).coerceAtLeast(0))
                            }
                            posts = posts.toList()
                        } catch (error: Exception) {
                            message = error.message ?: "Could not update reaction."
                        }
                    }
                },
                onBookmark = { postId, currentlyBookmarked ->
                    scope.launch {
                        try {
                            withContext(Dispatchers.IO) { api.setBookmark(postId, currentlyBookmarked) }
                            posts.firstOrNull { it.optString("id") == postId }?.put("bookmarked", !currentlyBookmarked)
                            posts = posts.toList()
                        } catch (error: Exception) {
                            message = error.message ?: "Could not update bookmark."
                        }
                    }
                },
                onCreatePost = {
                    if (postDraft.isNotBlank()) scope.launch {
                        val draft = postDraft
                        try {
                            withContext(Dispatchers.IO) { api.createPost(draft) }
                            postDraft = ""
                            refreshFeed()
                            message = "Your post is published and queued for safety review."
                        } catch (error: Exception) {
                            message = error.message ?: "Could not publish your post."
                        }
                    }
                },
                onJoinCommunity = { slug ->
                    scope.launch {
                        try {
                            val result = withContext(Dispatchers.IO) { api.joinCommunity(slug) }
                            communities.firstOrNull { it.optString("slug") == slug }?.put("membership_status", result.optString("membership_status", "active"))
                            communities = communities.toList()
                        } catch (error: Exception) {
                            message = error.message ?: "Could not join this community."
                        }
                    }
                },
                onOpenConversation = { conversation ->
                    scope.launch {
                        selectedConversation = conversation
                        try {
                            val id = conversation.optString("id")
                            messages = withContext(Dispatchers.IO) { api.messages(id) }
                            withContext(Dispatchers.IO) { api.markConversationRead(id) }
                        } catch (error: Exception) {
                            message = error.message ?: "Could not load this conversation."
                        }
                    }
                },
                onSendMessage = {
                    val current = selectedConversation
                    if (current != null && messageDraft.isNotBlank()) scope.launch {
                        val draft = messageDraft
                        try {
                            withContext(Dispatchers.IO) { api.sendMessage(current.optString("id"), draft) }
                            messageDraft = ""
                            messages = withContext(Dispatchers.IO) { api.messages(current.optString("id")) }
                            conversations = withContext(Dispatchers.IO) { api.conversations() }
                        } catch (error: Exception) {
                            message = error.message ?: "Message could not be sent."
                        }
                    }
                },
                onMarkNotificationRead = { notificationId ->
                    scope.launch {
                        try {
                            withContext(Dispatchers.IO) { api.markNotificationRead(notificationId) }
                            notifications?.optJSONArray("notifications")?.let { list ->
                                for (i in 0 until list.length()) {
                                    val item = list.optJSONObject(i)
                                    if (item?.optString("id") == notificationId) item.put("read_at", "read")
                                }
                            }
                            notifications?.put("unread_count", ((notifications?.optInt("unread_count") ?: 0) - 1).coerceAtLeast(0))
                            notifications = notifications?.let { JSONObject(it.toString()) }
                        } catch (error: Exception) {
                            message = error.message ?: "Could not mark notification as read."
                        }
                    }
                },
                onRefresh = {
                    scope.launch {
                        busy = true
                        message = ""
                        try {
                            refreshFeed()
                            if (activeTab != "feed") refreshExtras()
                        }
                        catch (error: Exception) { message = error.message ?: "Feed unavailable." }
                        finally { busy = false }
                    }
                },
                onLogout = {
                    scope.launch {
                        withContext(Dispatchers.IO) { api.logout() }
                        user = null
                        posts = emptyList()
                        password = ""
                    }
                }
            )
        }
    }
}

@Composable
private fun LoginScreen(
    email: String, onEmail: (String) -> Unit,
    password: String, onPassword: (String) -> Unit,
    busy: Boolean, message: String, onLogin: () -> Unit
) {
    Column(
        modifier = Modifier.fillMaxSize().padding(horizontal = 26.dp),
        verticalArrangement = Arrangement.Center
    ) {
        Text("TiazenTalk", color = Mint, fontSize = 16.sp, fontWeight = FontWeight.Bold, letterSpacing = 5.sp)
        Spacer(Modifier.height(18.dp))
        Text("Your world,\nin motion.", fontSize = 38.sp, lineHeight = 42.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(10.dp))
        Text("Sign in to find your people and ideas.", color = Muted)
        Spacer(Modifier.height(30.dp))
        OutlinedTextField(
            value = email, onValueChange = onEmail, label = { Text("Email") },
            singleLine = true, modifier = Modifier.fillMaxWidth(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email)
        )
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = password, onValueChange = onPassword, label = { Text("Password") },
            singleLine = true, modifier = Modifier.fillMaxWidth(),
            visualTransformation = PasswordVisualTransformation()
        )
        if (message.isNotBlank()) {
            Spacer(Modifier.height(12.dp))
            Text(message, color = Color(0xFFFF9D9D), fontSize = 13.sp)
        }
        Spacer(Modifier.height(20.dp))
        Button(
            onClick = onLogin, enabled = !busy && email.isNotBlank() && password.isNotBlank(),
            modifier = Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(14.dp),
            colors = ButtonDefaults.buttonColors(containerColor = Mint, contentColor = Color(0xFF082018))
        ) {
            if (busy) CircularProgressIndicator(modifier = Modifier.height(20.dp), strokeWidth = 2.dp)
            else Text("Continue", fontWeight = FontWeight.Bold)
        }
        Spacer(Modifier.height(14.dp))
        Text("Secure session · TiazenTalk staging", color = Muted, fontSize = 11.sp)
    }
}

@Composable
private fun HomeScreen(
    user: JSONObject, posts: List<JSONObject>, message: String,
    creators: List<JSONObject>, communities: List<JSONObject>, conversations: List<JSONObject>,
    messages: List<JSONObject>, selectedConversation: JSONObject?, messageDraft: String, postDraft: String,
    analytics: JSONObject?, profile: JSONObject?, notifications: JSONObject?,
    activeTab: String, onTab: (String) -> Unit, onMessageDraft: (String) -> Unit, onPostDraft: (String) -> Unit,
    onFollow: (String) -> Unit,
    onLike: (String, Boolean) -> Unit, onBookmark: (String, Boolean) -> Unit,
    onMarkNotificationRead: (String) -> Unit, onJoinCommunity: (String) -> Unit, onCreatePost: () -> Unit,
    onOpenConversation: (JSONObject) -> Unit, onSendMessage: () -> Unit,
    onRefresh: () -> Unit, onLogout: () -> Unit
) {
    Scaffold(
        containerColor = Ink,
        topBar = {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 16.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column {
                    Text("TiazenTalk", color = Mint, fontWeight = FontWeight.Bold, letterSpacing = 4.sp)
                    Text("YOUR NETWORK", color = Muted, fontSize = 9.sp, letterSpacing = 2.sp)
                }
                TextButton(onClick = onLogout) { Text("Log out", color = Mint) }
            }
        }
    ) { padding ->
        LazyColumn(
            modifier = Modifier.fillMaxSize().padding(padding).padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(13.dp)
        ) {
            item {
                Card(
                    colors = CardDefaults.cardColors(containerColor = Panel),
                    shape = RoundedCornerShape(20.dp), modifier = Modifier.fillMaxWidth()
                ) {
                    Column(Modifier.padding(20.dp)) {
                        Text("GOOD TO SEE YOU", color = Mint, fontSize = 10.sp, letterSpacing = 2.sp)
                        Spacer(Modifier.height(7.dp))
                        Text(
                            user.optString("display_name", user.optString("username", "Creator")),
                            fontSize = 25.sp, fontWeight = FontWeight.Bold
                        )
                        Text("Discover people, ideas and moments.", color = Muted, fontSize = 12.sp)
                    }
                }
            }
            item {
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                    listOf("feed" to "For you", "discover" to "Discover", "communities" to "Groups", "messages" to "Inbox", "notifications" to "Alerts", "profile" to "Profile").forEach { (tab, label) ->
                        TextButton(onClick = { onTab(tab) }) {
                            Text(label, color = if (activeTab == tab) Mint else Muted, fontWeight = if (activeTab == tab) FontWeight.Bold else FontWeight.Normal)
                        }
                    }
                    Spacer(Modifier.weight(1f))
                    TextButton(onClick = onRefresh) { Text("Refresh", color = Mint) }
                }
            }
            if (message.isNotBlank()) item { Text(message, color = Color(0xFFFF9D9D), fontSize = 12.sp) }
            if (activeTab == "discover") {
                item { Text("Creators to discover", fontSize = 20.sp, fontWeight = FontWeight.Bold) }
                if (creators.isEmpty()) item {
                    Card(colors = CardDefaults.cardColors(containerColor = Panel), shape = RoundedCornerShape(18.dp), modifier = Modifier.fillMaxWidth()) {
                        Text("No new creators to show right now. Check back soon.", modifier = Modifier.padding(20.dp), color = Muted)
                    }
                }
                items(creators, key = { it.optString("username") }) { creator ->
                    CreatorCard(creator, onFollow)
                }
            } else if (activeTab == "communities") {
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                        Text("Communities", fontSize = 20.sp, fontWeight = FontWeight.Bold)
                        Text("Find spaces built around shared interests.", color = Muted, fontSize = 12.sp)
                    }
                }
                if (communities.isEmpty()) item { Text("No public communities are available yet.", color = Muted, modifier = Modifier.padding(16.dp)) }
                items(communities, key = { it.optString("id") }) { community ->
                    CommunityCard(community, onJoinCommunity)
                }
            } else if (activeTab == "messages") {
                if (selectedConversation == null) {
                    item { Text("Inbox", fontSize = 20.sp, fontWeight = FontWeight.Bold) }
                    if (conversations.isEmpty()) item { Text("Your conversations will appear here.", color = Muted, modifier = Modifier.padding(16.dp)) }
                    items(conversations, key = { it.optString("id") }) { conversation ->
                        Card(colors = CardDefaults.cardColors(containerColor = Panel), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                            TextButton(onClick = { onOpenConversation(conversation) }, modifier = Modifier.fillMaxWidth()) {
                                Column(Modifier.fillMaxWidth().padding(8.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                    Text(conversation.optString("display_name", conversation.optString("username", "Conversation")), color = Color.White, fontWeight = FontWeight.SemiBold)
                                    Text("@"+conversation.optString("username"), color = Muted, fontSize = 11.sp)
                                    Text(conversation.optString("last_message").ifBlank { "Start the conversation" }, color = Muted, fontSize = 12.sp, maxLines = 1)
                                }
                            }
                        }
                    }
                } else {
                    item {
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            TextButton(onClick = { onTab("messages") }) { Text("← Inbox", color = Mint) }
                            Text(selectedConversation.optString("display_name", selectedConversation.optString("username")), fontWeight = FontWeight.SemiBold)
                        }
                    }
                    items(messages, key = { it.optString("id") }) { item ->
                        val mine = item.optString("sender_id") == user.optString("id")
                        Card(colors = CardDefaults.cardColors(containerColor = if (mine) Color(0xFF17352F) else Panel), shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
                            Column(Modifier.padding(13.dp)) {
                                Text(item.optString("display_name", item.optString("username", "Creator")), color = Mint, fontSize = 10.sp)
                                Text(item.optString("body"), fontSize = 14.sp)
                                Text(item.optString("created_at"), color = Muted, fontSize = 9.sp)
                            }
                        }
                    }
                    item {
                        OutlinedTextField(value = messageDraft, onValueChange = onMessageDraft, modifier = Modifier.fillMaxWidth(), label = { Text("Write a message") }, maxLines = 3)
                        Button(onClick = onSendMessage, enabled = messageDraft.isNotBlank(), modifier = Modifier.fillMaxWidth(), colors = ButtonDefaults.buttonColors(containerColor = Mint, contentColor = Color(0xFF082018))) { Text("Send message") }
                    }
                }
            } else if (activeTab == "notifications") {
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                        Text("Your notifications", fontSize = 20.sp, fontWeight = FontWeight.Bold)
                        Text((notifications?.optInt("unread_count") ?: 0).toString()+" unread", color = Mint, fontSize = 12.sp)
                    }
                }
                val notificationItems = notifications?.optJSONArray("notifications")
                if (notificationItems == null || notificationItems.length() == 0) {
                    item { Text("You’re all caught up.", color = Muted, modifier = Modifier.padding(16.dp)) }
                } else {
                    items(notificationItems.length()) { index ->
                        val notice = notificationItems.optJSONObject(index)
                        if (notice != null) {
                            Card(colors = CardDefaults.cardColors(containerColor = Panel), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                                Row(Modifier.fillMaxWidth().padding(15.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Text(notice.optString("display_name", notice.optString("username", "Someone")), fontWeight = FontWeight.SemiBold)
                                        Text(notice.optString("type").replace('_', ' ').replaceFirstChar { it.uppercase() }, color = Muted, fontSize = 12.sp)
                                        Text(notice.optString("created_at"), color = Muted, fontSize = 10.sp)
                                    }
                                    if (notice.isNull("read_at")) {
                                        TextButton(onClick = { onMarkNotificationRead(notice.optString("id")) }) { Text("Mark read", color = Mint) }
                                    } else {
                                        Text("Read", color = Muted, fontSize = 11.sp)
                                    }
                                }
                            }
                        }
                    }
                }
            } else if (activeTab == "profile") {
                item {
                    val p = profile
                    Card(colors = CardDefaults.cardColors(containerColor = Panel), shape = RoundedCornerShape(20.dp), modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("YOUR PROFILE", color = Mint, fontSize = 10.sp, letterSpacing = 2.sp)
                            Text(p?.optString("display_name", user.optString("display_name", "Creator")) ?: user.optString("display_name", "Creator"), fontSize = 24.sp, fontWeight = FontWeight.Bold)
                            Text("@"+(p?.optString("username") ?: user.optString("username")), color = Muted)
                            Text(p?.optString("bio").orEmpty().ifBlank { "Add a bio to introduce yourself to the TiazenTalk community." }, color = Muted)
                            Row(horizontalArrangement = Arrangement.spacedBy(22.dp)) {
                                ProfileStat("Posts", p?.optInt("posts") ?: 0)
                                ProfileStat("Followers", p?.optInt("followers") ?: 0)
                                ProfileStat("Following", p?.optInt("following") ?: 0)
                            }
                            Text("Notifications · "+(notifications?.optInt("unread_count") ?: 0)+" unread", color = Mint, fontSize = 13.sp)
                            Text("Creator Studio", color = Mint, fontWeight = FontWeight.SemiBold)
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                ProfileStat("Views", analytics?.optJSONObject("summary")?.optInt("views") ?: 0)
                                ProfileStat("Likes", analytics?.optJSONObject("summary")?.optInt("likes") ?: 0)
                                ProfileStat("Comments", analytics?.optJSONObject("summary")?.optInt("comments") ?: 0)
                            }
                        }
                    }
                }
            } else {
                item {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("For you", fontSize = 20.sp, fontWeight = FontWeight.Bold)
                        Text("Organic discovery", color = Muted, fontSize = 10.sp)
                    }
                }
                item {
                    Card(colors = CardDefaults.cardColors(containerColor = Panel), shape = RoundedCornerShape(18.dp), modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(15.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text("Share a thought", color = Mint, fontWeight = FontWeight.SemiBold)
                            OutlinedTextField(value = postDraft, onValueChange = onPostDraft, modifier = Modifier.fillMaxWidth(), placeholder = { Text("What’s happening in your world?") }, minLines = 2, maxLines = 5)
                            Button(onClick = onCreatePost, enabled = postDraft.isNotBlank(), modifier = Modifier.align(Alignment.End), colors = ButtonDefaults.buttonColors(containerColor = Mint, contentColor = Color(0xFF082018))) { Text("Publish") }
                        }
                    }
                }
                if (posts.isEmpty()) item {
                    Card(colors = CardDefaults.cardColors(containerColor = Panel), shape = RoundedCornerShape(18.dp), modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(20.dp)) {
                            Text("Your signal starts here.", fontWeight = FontWeight.Bold, fontSize = 18.sp)
                            Text("When people publish, their posts will appear here.", color = Muted, fontSize = 13.sp)
                        }
                    }
                }
                items(posts, key = { it.optString("id") }) { post ->
                    NativePostCard(post, onLike, onBookmark)
                }
            }
            item { Spacer(Modifier.height(24.dp)) }
        }
    }
}

@Composable
private fun NativePostCard(
    post: JSONObject,
    onLike: (String, Boolean) -> Unit,
    onBookmark: (String, Boolean) -> Unit
) {
    Card(colors = CardDefaults.cardColors(containerColor = Panel), shape = RoundedCornerShape(18.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(18.dp)) {
            Text(post.optString("display_name", post.optString("username", "TiazenTalk creator")), fontWeight = FontWeight.SemiBold)
            Text("@" + post.optString("username"), color = Muted, fontSize = 11.sp)
            Spacer(Modifier.height(12.dp))
            Text(post.optString("body"), fontSize = 15.sp, lineHeight = 22.sp)
            Spacer(Modifier.height(14.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { onLike(post.optString("id"), post.optBoolean("liked")) }) {
                    Text((if (post.optBoolean("liked")) "♥ " else "♡ ") + post.optInt("like_count"), color = if (post.optBoolean("liked")) Mint else Muted)
                }
                Text("Comments " + post.optInt("comment_count"), color = Muted, fontSize = 12.sp)
                TextButton(onClick = { onBookmark(post.optString("id"), post.optBoolean("bookmarked")) }) {
                    Text(if (post.optBoolean("bookmarked")) "Saved" else "Save", color = Mint)
                }
            }
        }
    }
}
@Composable
private fun CreatorCard(creator: JSONObject, onFollow: (String) -> Unit) {
    Card(colors = CardDefaults.cardColors(containerColor = Panel), shape = RoundedCornerShape(18.dp), modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(creator.optString("display_name", creator.optString("username", "Creator")), fontWeight = FontWeight.SemiBold)
                Text("@"+creator.optString("username"), color = Muted, fontSize = 11.sp)
                Text(creator.optString("bio").ifBlank { "Sharing ideas on TiazenTalk." }, color = Muted, fontSize = 12.sp, maxLines = 2)
                Text(creator.optInt("followers").toString()+" followers", color = Mint, fontSize = 11.sp)
            }
            Button(onClick = { onFollow(creator.optString("username")) }, colors = ButtonDefaults.buttonColors(containerColor = Mint, contentColor = Color(0xFF082018))) {
                Text("Follow")
            }
        }
    }
}

@Composable
private fun ProfileStat(label: String, value: Int) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(value.toString(), fontWeight = FontWeight.Bold, fontSize = 18.sp)
        Text(label, color = Muted, fontSize = 10.sp)
    }
}
@Composable
private fun CommunityCard(community: JSONObject, onJoin: (String) -> Unit) {
    val status = community.optString("membership_status")
    Card(colors = CardDefaults.cardColors(containerColor = Panel), shape = RoundedCornerShape(18.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(17.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
            Text(community.optString("name", "TiazenTalk Community"), fontWeight = FontWeight.SemiBold, fontSize = 17.sp)
            Text(community.optString("description").ifBlank { "A community for people who share ideas." }, color = Muted, fontSize = 12.sp)
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                Text(community.optInt("member_count").toString()+" members · "+community.optString("visibility"), color = Muted, fontSize = 10.sp)
                when (status) {
                    "active" -> Text("Joined", color = Mint, fontSize = 12.sp)
                    "pending" -> Text("Request pending", color = Muted, fontSize = 12.sp)
                    else -> Button(onClick = { onJoin(community.optString("slug")) }, colors = ButtonDefaults.buttonColors(containerColor = Mint, contentColor = Color(0xFF082018))) { Text(if (community.optString("visibility") == "private") "Request to join" else "Join") }
                }
            }
        }
    }
}
