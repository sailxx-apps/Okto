package com.sailxx.okto

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.zip.CRC32
import java.util.zip.CheckedInputStream
import java.util.zip.ZipFile

/** Checks a complete snapshot before replacing the local staging copy or uploading. */
internal object SnapshotValidator {
    // The restore reader checks stored ZIP entries in slices instead of loading the archive at once.
    private const val MAX_ARCHIVE = 1024L * 1024 * 1024
    private const val MAX_TOTAL = 1024L * 1024 * 1024
    private const val MAX_JSON = 20L * 1024 * 1024
    fun validate(file: File) {
        if (file.length() !in 22..MAX_ARCHIVE) throw IOException("Invalid archive size")
        val sizes = mutableMapOf<String, Long>()
        var data: JSONObject? = null
        var manifest: JSONObject? = null
        var total = 0L
        ZipFile(file).use { zip ->
            val entries = zip.entries()
            while (entries.hasMoreElements()) {
                val e = entries.nextElement()
                if (e.isDirectory || sizes.size >= 10000 || sizes.containsKey(e.name) || !(e.name == "data.json" || e.name == "manifest.json" || e.name.matches(Regex("files/(0|[1-9][0-9]*)")))) throw IOException("Invalid archive entry")
                val jsonEntry = e.name == "data.json" || e.name == "manifest.json"
                val limit = if (jsonEntry) MAX_JSON else MAX_TOTAL
                if (e.size < 0 || e.size > limit) throw IOException("Invalid entry size")
                val bytes = if (jsonEntry) ByteArrayOutputStream() else null
                val crc = CRC32()
                var size = 0L
                CheckedInputStream(zip.getInputStream(e), crc).use { input ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buffer); if (n < 0) break
                        size += n; total += n
                        if (size > limit || total > MAX_TOTAL) throw IOException("Archive too large")
                        bytes?.write(buffer, 0, n)
                    }
                }
                if (e.size != size || e.crc != crc.value) throw IOException("Archive checksum mismatch")
                sizes[e.name] = size
                if (jsonEntry) {
                    val text = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes!!.toByteArray())).toString()
                    if (e.name == "data.json") data = JSONObject(text) else manifest = JSONObject(text)
                }
            }
        }
        val payload = data?.getJSONObject("data") ?: throw IOException("Missing data")
        for (name in listOf("tasks", "lists", "sessions", "counters", "notes", "habits", "health", "money", "settings")) payload.getJSONObject(name)
        val meta = manifest ?: throw IOException("Missing manifest")
        if (meta.optString("format") != "okto-device-backup-v1") throw IOException("Unknown backup format")
        val files = meta.getJSONArray("files")
        val seen = mutableSetOf<String>()
        val ids = mutableSetOf<String>()
        for (i in 0 until files.length()) {
            val f = files.getJSONObject(i)
            val path = f.getString("path")
            val id = f.getString("id")
            if (id.isBlank() || !ids.add(id) || !seen.add(path) || sizes[path] != f.getLong("size")) throw IOException("Invalid attachment")
        }
        if (sizes.keys.count { it.startsWith("files/") } != seen.size) throw IOException("Unlisted attachment")
    }
}
