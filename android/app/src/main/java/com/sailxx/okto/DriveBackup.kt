package com.sailxx.okto

import android.accounts.Account
import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.Scope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.TimeUnit

/** Uses Drive's per-file scope, separate from the Okto sign-in account. */
object DriveBackup {
    data class SavedCopy(val id: String, val name: String, val size: Long, val md5: String, val createdAt: String)
    private const val PREFS = "drive_backup"
    private const val FOLDER = "Okto backups"
    private const val API = "https://www.googleapis.com/drive/v3/files"
    private val scope = Scope("https://www.googleapis.com/auth/drive.file")
    fun granted(result: com.google.android.gms.auth.api.identity.AuthorizationResult): Boolean = !result.accessToken.isNullOrBlank() && result.grantedScopes.contains(scope.scopeUri)
    private val backupLock = Mutex()
    private fun prefs(c: Context) = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    fun email(c: Context): String = prefs(c).getString("account", "").orEmpty()
    fun lastSuccess(c: Context): Long = prefs(c).getLong("lastSuccess", 0)
    fun lastFailure(c: Context): Long = prefs(c).getLong("lastFailure", 0)
    fun recordFailure(c: Context) { prefs(c).edit().putLong("lastFailure", System.currentTimeMillis()).apply() }
    fun needsAuthorization(c: Context): Boolean = prefs(c).getBoolean("needsAuthorization", false)
    fun request(email: String): AuthorizationRequest = AuthorizationRequest.builder().setAccount(Account(email, "com.google")).setRequestedScopes(listOf(scope)).build()
    fun enable(c: Context, email: String) {
        require(email.isNotBlank())
        val old = this.email(c)
        val editor = prefs(c).edit().putString("account", email).putBoolean("needsAuthorization", false)
        if (old != email) editor.remove("hash").remove("fileId").remove("folder").remove("lastSuccess")
        editor.apply()
        val network = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        val periodic = PeriodicWorkRequestBuilder<DriveBackupWorker>(6, TimeUnit.HOURS).setConstraints(network).build()
        WorkManager.getInstance(c).enqueueUniquePeriodicWork("okto-drive-backup", ExistingPeriodicWorkPolicy.KEEP, periodic)
        schedule(c)
    }
    fun schedule(c: Context) {
        if (email(c).isBlank()) return
        val network = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        val once = OneTimeWorkRequestBuilder<DriveBackupWorker>().setInitialDelay(10, TimeUnit.SECONDS).setConstraints(network).build()
        WorkManager.getInstance(c).enqueueUniqueWork("okto-drive-backup-now", ExistingWorkPolicy.KEEP, once)
    }
    fun disable(c: Context) {
        prefs(c).edit().clear().apply()
        WorkManager.getInstance(c).cancelUniqueWork("okto-drive-backup")
        WorkManager.getInstance(c).cancelUniqueWork("okto-drive-backup-now")
    }
    private suspend fun token(c: Context, account: String): String {
        val result = Identity.getAuthorizationClient(c).authorize(request(account)).await()
        if (result.hasResolution()) { prefs(c).edit().putBoolean("needsAuthorization", true).apply(); throw IOException("Authorization required") }
        if (!granted(result)) throw IOException("Drive scope not granted")
        return result.accessToken!!
    }
    private fun encode(s: String) = URLEncoder.encode(s, "UTF-8")
    private fun request(url: String, token: String, method: String = "GET", body: ByteArray? = null): JSONObject {
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = method; connectTimeout = 30_000; readTimeout = 60_000
            setRequestProperty("Authorization", "Bearer $token")
            if (body != null) { doOutput = true; setRequestProperty("Content-Type", "application/json; charset=utf-8") }
        }
        return try {
            if (body != null) connection.outputStream.use { it.write(body) }
            if (connection.responseCode !in 200..299) throw IOException("Drive request failed")
            JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
        } finally { connection.disconnect() }
    }
    private fun folder(c: Context, token: String): String {
        val p = prefs(c)
        p.getString("folder", null)?.let { id ->
            try {
                val metadata = request("$API/${encode(id)}?fields=id,mimeType,trashed", token)
                if (!metadata.optBoolean("trashed") && metadata.optString("mimeType") == "application/vnd.google-apps.folder") return id
            } catch (_: IOException) { /* create a new folder; never delete existing data */ }
        }
        val q = "name = '$FOLDER' and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
        val found = request("$API?q=${encode(q)}&fields=files(id,name)&pageSize=100", token).optJSONArray("files")
        val id = if (found != null && found.length() > 0) found.getJSONObject(0).getString("id") else {
            val metadata = JSONObject().put("name", FOLDER).put("mimeType", "application/vnd.google-apps.folder")
            request("$API?fields=id", token, "POST", metadata.toString().toByteArray(Charsets.UTF_8)).getString("id")
        }
        p.edit().putString("folder", id).apply()
        return id
    }
    private fun digest(file: File, algorithm: String): String {
        val hash = MessageDigest.getInstance(algorithm)
        file.inputStream().use { input -> val b = ByteArray(64 * 1024); while (true) { val n = input.read(b); if (n < 0) break; hash.update(b, 0, n) } }
        return hash.digest().joinToString("") { "%02x".format(it) }
    }
    private fun upload(file: File, folder: String, token: String): String {
        val boundary = "okto-${UUID.randomUUID()}"
        val meta = JSONObject().put("name", "okto-backup-${System.currentTimeMillis()}.zip").put("parents", org.json.JSONArray().put(folder))
        val prefix = ("--$boundary\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n$meta\r\n--$boundary\r\nContent-Type: application/zip\r\n\r\n").toByteArray(Charsets.UTF_8)
        val suffix = "\r\n--$boundary--\r\n".toByteArray(Charsets.UTF_8)
        val conn = (URL("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,size,md5Checksum").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"; connectTimeout = 30_000; readTimeout = 120_000; doOutput = true
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Content-Type", "multipart/related; boundary=$boundary")
            setFixedLengthStreamingMode(prefix.size.toLong() + file.length() + suffix.size)
        }
        try {
            conn.outputStream.use { out -> out.write(prefix); file.inputStream().use { it.copyTo(out) }; out.write(suffix) }
            if (conn.responseCode !in 200..299) throw IOException("Drive upload failed")
            val result = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
            if (result.optString("id").isBlank() || result.optLong("size", -1) != file.length() || !result.optString("md5Checksum").equals(digest(file, "MD5"), ignoreCase = true)) throw IOException("Drive verification failed")
            return result.getString("id")
        } finally { conn.disconnect() }
    }
    suspend fun list(c: Context): List<SavedCopy> = withContext(Dispatchers.IO) {
        val account = email(c).takeIf { it.isNotBlank() } ?: throw IOException("Backup account not configured")
        val access = token(c, account)
        val folderId = folder(c, access)
        val q = "'$folderId' in parents and trashed = false and mimeType = 'application/zip'"
        val arr = request("$API?q=${encode(q)}&fields=files(id,name,size,md5Checksum,createdTime)&pageSize=100&orderBy=createdTime%20desc", access).getJSONArray("files")
        if (email(c) != account) throw IOException("Backup account changed")
        (0 until arr.length()).mapNotNull { i ->
            val f = arr.getJSONObject(i)
            val name = f.optString("name")
            val size = f.optLong("size", -1)
            val md5 = f.optString("md5Checksum")
            val id = f.optString("id")
            if (!name.matches(Regex("okto-backup-[0-9]+\\.zip")) || size !in 22..(1024L * 1024 * 1024) || !md5.matches(Regex("[0-9a-fA-F]{32}")) || id.isBlank()) null
            else SavedCopy(id, name, size, md5, f.optString("createdTime"))
        }
    }
    suspend fun download(c: Context, copy: SavedCopy): File = withContext(Dispatchers.IO) {
        val account = email(c).takeIf { it.isNotBlank() } ?: throw IOException("Backup account not configured")
        val access = token(c, account)
        val tmp = File.createTempFile("okto-download-", ".zip", c.cacheDir)
        try {
            val conn = (URL("$API/${encode(copy.id)}?alt=media").openConnection() as HttpURLConnection).apply {
                connectTimeout = 30_000; readTimeout = 120_000; setRequestProperty("Authorization", "Bearer $access")
            }
            try {
                if (conn.responseCode !in 200..299) throw IOException("Drive download failed")
                conn.inputStream.use { input -> tmp.outputStream().use { out ->
                    val buffer = ByteArray(64 * 1024); var total = 0L
                    while (true) { val n = input.read(buffer); if (n < 0) break; total += n; if (total > copy.size) throw IOException("Invalid download size"); out.write(buffer, 0, n) }
                } }
            } finally { conn.disconnect() }
            if (email(c) != account || tmp.length() != copy.size || !digest(tmp, "MD5").equals(copy.md5, ignoreCase = true)) throw IOException("Drive download verification failed")
            tmp
        } catch (e: Exception) { tmp.delete(); throw e }
    }
    suspend fun backup(c: Context): Boolean = backupLock.withLock { withContext(Dispatchers.IO) {
        val account = email(c).takeIf { it.isNotBlank() } ?: return@withContext true
        val source = File(c.filesDir, "okto-auto-snapshot.zip")
        if (!source.isFile) return@withContext true
        val tmp = File.createTempFile("okto-backup-", ".zip", c.cacheDir)
        try {
            source.inputStream().use { input -> tmp.outputStream().use { input.copyTo(it) } }
            SnapshotValidator.validate(tmp)
            val hash = digest(tmp, "SHA-256")
            val p = prefs(c)
            val access = token(c, account)
            if (email(c) != account) throw IOException("Backup account changed")
            val previousId = p.getString("fileId", "").orEmpty()
            val present = if (hash == p.getString("hash", "") && previousId.isNotBlank()) runCatching {
                val metadata = request("$API/${encode(previousId)}?fields=id,size,md5Checksum,trashed", access)
                !metadata.optBoolean("trashed") && metadata.optLong("size", -1) == tmp.length() && metadata.optString("md5Checksum").equals(digest(tmp, "MD5"), ignoreCase = true)
            }.getOrDefault(false) else false
            val id = if (present) previousId else upload(tmp, folder(c, access), access)
            if (email(c) != account) throw IOException("Backup account changed")
            p.edit().putString("hash", hash).putString("fileId", id).putLong("lastSuccess", System.currentTimeMillis()).putBoolean("needsAuthorization", false).apply()
            if (!source.isFile) true else digest(source, "SHA-256") == hash
        } finally { tmp.delete() }
    } }
}

class DriveBackupWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = try { if (DriveBackup.email(applicationContext).isBlank() || DriveBackup.backup(applicationContext)) Result.success() else Result.retry() } catch (e: CancellationException) { throw e } catch (_: Exception) { DriveBackup.recordFailure(applicationContext); Result.retry() }
}
