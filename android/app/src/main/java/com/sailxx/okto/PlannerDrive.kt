package com.sailxx.okto

import android.accounts.AccountManager
import android.app.Activity
import android.system.Os
import android.util.Base64
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import com.google.android.gms.auth.api.identity.Identity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException

/** Native Drive authorization and bounded streaming for the bundled planner only. */
internal class PlannerDrive(private val activity: PlannerActivity) {
    private var authReply: PlannerActivity.Reply? = null
    private var account = ""
    private var temp: File? = null
    private var output: FileOutputStream? = null
    private var received = 0L
    private var download: File? = null
    private var input: FileInputStream? = null
    private val lock = Mutex()

    private val consent = activity.registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        val ok = runCatching { result.resultCode == Activity.RESULT_OK && result.data != null && DriveBackup.granted(Identity.getAuthorizationClient(activity).getAuthorizationResultFromIntent(result.data)) }.getOrDefault(false)
        if (ok && account.isNotBlank()) { DriveBackup.enable(activity, account); authReply?.send(status()) } else authReply?.fail()
        authReply = null
    }
    private val chooser = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        account = result.data?.getStringExtra(AccountManager.KEY_ACCOUNT_NAME).orEmpty()
        if (result.resultCode != Activity.RESULT_OK || account.isBlank()) { authReply?.send(JSONObject.NULL); authReply = null }
        else activity.lifecycleScope.launch {
            try {
                val authorization = Identity.getAuthorizationClient(activity).authorize(DriveBackup.request(account)).await()
                if (authorization.hasResolution()) consent.launch(IntentSenderRequest.Builder(requireNotNull(authorization.pendingIntent).intentSender).build())
                else if (DriveBackup.granted(authorization)) { DriveBackup.enable(activity, account); authReply?.send(status()); authReply = null }
                else { authReply?.fail(); authReply = null }
            } catch (_: Exception) { authReply?.fail(); authReply = null }
        }
    }
    private fun status() = JSONObject().put("account", DriveBackup.email(activity)).put("lastSuccess", DriveBackup.lastSuccess(activity)).put("lastFailure", DriveBackup.lastFailure(activity)).put("needsAuthorization", DriveBackup.needsAuthorization(activity))

    fun handle(msg: JSONObject, reply: PlannerActivity.Reply) {
        when (msg.optString("type")) {
            "driveStatus" -> reply.send(status())
            "driveConnect" -> {
                if (authReply != null) { reply.fail(); return }
                authReply = reply
                runCatching { chooser.launch(AccountManager.newChooseAccountIntent(null, null, arrayOf("com.google"), null, null, null, null)) }.onFailure { authReply = null; reply.fail() }
            }
            "driveDisable" -> { DriveBackup.disable(activity); reply.send(status()) }
            "driveSnapshotFailed" -> { DriveBackup.recordFailure(activity); reply.send(null) }
            "snapshotStart" -> activity.lifecycleScope.launch {
                val ok = withContext(Dispatchers.IO) { lock.withLock {
                    runCatching {
                        if (DriveBackup.email(activity).isBlank() || output != null) throw IOException("Snapshot unavailable")
                        temp = File.createTempFile("okto-snapshot-", ".tmp", activity.filesDir)
                        output = FileOutputStream(requireNotNull(temp))
                        received = 0
                    }.isSuccess
                } }
                if (ok) reply.send(null) else reply.fail()
            }
            "snapshotChunk" -> activity.lifecycleScope.launch {
                val raw = msg.optString("data")
                val ok = withContext(Dispatchers.IO) { lock.withLock {
                    runCatching {
                        if (raw.length > 180_000) throw IOException("Chunk too large")
                        val bytes = Base64.decode(raw, Base64.DEFAULT)
                        received += bytes.size
                        if (received > 1024L * 1024 * 1024) throw IOException("Snapshot too large")
                        requireNotNull(output).write(bytes)
                    }.isSuccess
                } }
                if (ok) reply.send(null) else reply.fail()
            }
            "snapshotFinish" -> activity.lifecycleScope.launch {
                val ok = withContext(Dispatchers.IO) { lock.withLock {
                    runCatching {
                        val out = requireNotNull(output); val file = requireNotNull(temp)
                        out.fd.sync(); out.close(); output = null
                        SnapshotValidator.validate(file)
                        Os.rename(file.absolutePath, File(activity.filesDir, "okto-auto-snapshot.zip").absolutePath)
                        temp = null
                        DriveBackup.schedule(activity)
                    }.isSuccess
                } }
                if (ok) reply.send(null) else { cleanupSnapshot(); reply.fail() }
            }
            "snapshotAbort" -> activity.lifecycleScope.launch { cleanupSnapshot(); reply.send(null) }
            "driveList" -> activity.lifecycleScope.launch {
                try { val files = DriveBackup.list(activity); reply.send(JSONArray().also { a -> files.forEach { a.put(JSONObject().put("id", it.id).put("name", it.name).put("createdAt", it.createdAt).put("size", it.size)) } }) } catch (_: Exception) { reply.fail() }
            }
            "driveDownloadStart" -> activity.lifecycleScope.launch {
                try {
                    val id = msg.getString("id")
                    val selected = DriveBackup.list(activity).firstOrNull { it.id == id } ?: throw IOException("Backup unavailable")
                    val file = DriveBackup.download(activity, selected)
                    lock.withLock { input?.close(); download?.delete(); download = file; input = file.inputStream() }
                    reply.send(selected.size)
                } catch (_: Exception) { reply.fail() }
            }
            "driveDownloadChunk" -> activity.lifecycleScope.launch {
                val chunk = withContext(Dispatchers.IO) { lock.withLock { runCatching {
                    val buffer = ByteArray(128 * 1024); val count = requireNotNull(input).read(buffer)
                    if (count < 0) "" else Base64.encodeToString(buffer, 0, count, Base64.NO_WRAP)
                }.getOrNull() } }
                if (chunk == null) reply.fail() else reply.send(chunk)
            }
            "driveDownloadClose" -> activity.lifecycleScope.launch { cleanupDownload(); reply.send(null) }
        }
    }
    private suspend fun cleanupSnapshot() = withContext(Dispatchers.IO) { lock.withLock { runCatching { output?.close() }; output = null; temp?.delete(); temp = null } }
    private suspend fun cleanupDownload() = withContext(Dispatchers.IO) { lock.withLock { runCatching { input?.close() }; input = null; download?.delete(); download = null } }
    fun close() { activity.lifecycleScope.launch { cleanupSnapshot(); cleanupDownload() } }
}
