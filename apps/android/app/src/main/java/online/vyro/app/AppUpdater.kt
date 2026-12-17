package online.vyro.app

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.widget.Toast
import androidx.core.content.FileProvider
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/** Downloads a public GitHub release, verifies its SHA-256, and hands it to Android's installer. */
class AppUpdater(private val activity: Activity) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(3, TimeUnit.MINUTES)
        .build()
    private val manifestUrl = "https://github.com/mahehasan69/VYRO/releases/latest/download/update.json"
    private var pendingApk: File? = null
    @Volatile private var checking = false

    fun checkForUpdate() {
        if (checking || activity.isFinishing) return
        checking = true
        Thread {
            try {
                val request = Request.Builder().url(manifestUrl)
                    .header("Accept", "application/json")
                    .header("Cache-Control", "no-cache").build()
                client.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) return@use
                    val json = JSONObject(response.body?.string().orEmpty())
                    val remoteCode = json.optInt("versionCode", 0)
                    val apkUrl = json.optString("apkUrl")
                    val digest = json.optString("sha256").lowercase()
                    if (remoteCode <= BuildConfig.VERSION_CODE ||
                        !apkUrl.startsWith("https://github.com/") ||
                        !digest.matches(Regex("[a-f0-9]{64}"))) return@use
                    val version = json.optString("versionName", "new version")
                    val notes = json.optString("releaseNotes", "Performance and stability improvements.")
                    activity.runOnUiThread {
                        if (!activity.isFinishing) AlertDialog.Builder(activity)
                            .setTitle("TiazenTalk update available")
                            .setMessage("Version $version is ready.\n\n$notes\n\nDownload and verify the update now?")
                            .setNegativeButton("Later", null)
                            .setPositiveButton("Update") { _, _ -> downloadAndVerify(apkUrl, digest) }
                            .show()
                    }
                }
            } catch (_: Exception) {
                // Best-effort check: network failures must not affect normal app use.
            } finally {
                checking = false
            }
        }.start()
    }

    private fun downloadAndVerify(url: String, expectedDigest: String) {
        Toast.makeText(activity, "Downloading TiazenTalk update…", Toast.LENGTH_LONG).show()
        Thread {
            try {
                val request = Request.Builder().url(url).build()
                client.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) error("Download failed (HTTP ${response.code})")
                    val body = response.body ?: error("Empty APK response")
                    val folder = File(activity.cacheDir, "updates").apply { mkdirs() }
                    val apk = File(folder, "tiazentalk-update.apk")
                    body.byteStream().use { input -> apk.outputStream().use { output -> input.copyTo(output) } }
                    val digest = MessageDigest.getInstance("SHA-256")
                    FileInputStream(apk).use { input ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val count = input.read(buffer)
                            if (count < 0) break
                            digest.update(buffer, 0, count)
                        }
                    }
                    val actual = digest.digest().joinToString("") { "%02x".format(it) }
                    if (actual != expectedDigest) {
                        apk.delete()
                        error("APK integrity check failed")
                    }
                    pendingApk = apk
                    activity.runOnUiThread { installPendingUpdateIfReady() }
                }
            } catch (failure: Exception) {
                activity.runOnUiThread {
                    if (!activity.isFinishing) Toast.makeText(
                        activity, "Update could not be prepared: ${failure.message}", Toast.LENGTH_LONG
                    ).show()
                }
            }
        }.start()
    }

    fun installPendingUpdateIfReady() {
        val apk = pendingApk?.takeIf { it.exists() } ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !activity.packageManager.canRequestPackageInstalls()) {
            AlertDialog.Builder(activity)
                .setTitle("Allow app updates")
                .setMessage("Android needs permission to install updates downloaded by TiazenTalk. Allow installs for TiazenTalk, then return to the app.")
                .setNegativeButton("Not now", null)
                .setPositiveButton("Continue") { _, _ ->
                    activity.startActivity(Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:${activity.packageName}")
                    ))
                }.show()
            return
        }
        try {
            val contentUri = FileProvider.getUriForFile(
                activity, "${activity.packageName}.fileprovider", apk
            )
            activity.startActivity(Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(contentUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            })
            pendingApk = null
        } catch (failure: Exception) {
            Toast.makeText(activity, "Android could not open the installer: ${failure.message}", Toast.LENGTH_LONG).show()
        }
    }
}
