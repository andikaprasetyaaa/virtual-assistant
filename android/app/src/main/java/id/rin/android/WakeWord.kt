package id.rin.android

import android.content.Context
import android.os.SystemClock
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import org.vosk.Model
import org.vosk.Recognizer
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import java.util.zip.ZipInputStream

/**
 * "Hai Rin", heard on the phone itself: Vosk's small English model with a tiny grammar, so it only
 * ever decides between "hi rin" and anything else. No audio leaves the phone until it fires.
 * (Tested on Indonesian speech: "Hai Rin, buka WhatsApp" fires; "Rina lagi makan" and
 * "kemarin ke pasar" do not.)
 */
class WakeWord(private val context: Context) {
    var onWake: (() -> Unit)? = null

    @Volatile private var model: Model? = null
    @Volatile private var recognizer: Recognizer? = null
    private var lastWake = 0L

    private val dir get() = File(context.filesDir, MODEL_NAME)
    val modelReady get() = File(dir, READY_MARK).exists()
    val loaded get() = recognizer != null

    /** Loads the model (about a second); call off the main thread. */
    @Synchronized
    fun load(): Boolean {
        if (recognizer != null) return true
        if (!modelReady) return false
        return runCatching {
            val m = model ?: Model(dir.absolutePath).also { model = it }
            recognizer = Recognizer(m, AudioIO.RATE_IN.toFloat(), GRAMMAR)
            true
        }.getOrElse {
            RinLog.add("Model Hai Rin gagal dimuat: ${it.message}")
            false
        }
    }

    /** Mic audio from the capture thread. */
    fun accept(buf: ByteArray, n: Int) {
        val rec = recognizer ?: return
        val text = synchronized(rec) {
            if (rec.acceptWaveForm(buf, n)) JSONObject(rec.result).optString("text")
            else JSONObject(rec.partialResult).optString("partial")
        }
        if (!PATTERN.containsMatchIn(text)) return
        synchronized(rec) { rec.reset() }
        val now = SystemClock.uptimeMillis()
        if (now - lastWake < 2_500) return
        lastWake = now
        onWake?.invoke()
    }

    fun reset() {
        recognizer?.let { synchronized(it) { it.reset() } }
    }

    fun close() {
        recognizer?.close()
        model?.close()
        recognizer = null
        model = null
    }

    /**
     * Downloads and unpacks the model (about 41 MB) once; checks its SHA-256 first.
     * [progress] gets (bytes so far, total). Call off the main thread.
     */
    fun download(progress: (Long, Long) -> Unit): Result<Unit> = runCatching {
        if (modelReady) return@runCatching
        val zip = File(context.cacheDir, "$MODEL_NAME.zip")
        val http = OkHttpClient.Builder().readTimeout(60, TimeUnit.SECONDS).build()
        http.newCall(Request.Builder().url(MODEL_URL).build()).execute().use { response ->
            check(response.isSuccessful) { "Unduhan gagal (${response.code})" }
            val body = response.body ?: error("Unduhan kosong")
            val total = body.contentLength().takeIf { it > 0 } ?: MODEL_BYTES
            val digest = MessageDigest.getInstance("SHA-256")
            body.byteStream().use { input ->
                zip.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    var done = 0L
                    var lastReport = 0L
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        digest.update(buf, 0, n)
                        done += n
                        if (done - lastReport > 512 * 1024) {
                            lastReport = done
                            progress(done, total)
                        }
                    }
                    progress(done, total)
                }
            }
            val sha = digest.digest().joinToString("") { "%02x".format(it) }
            check(sha == MODEL_SHA256) {
                zip.delete()
                "Isi unduhan tidak cocok (checksum)"
            }
        }
        unzip(zip, context.filesDir)
        zip.delete()
        check(File(dir, "am").isDirectory) { "Model tidak lengkap" }
        File(dir, READY_MARK).writeText("ok")
    }

    private fun unzip(zip: File, into: File) {
        val root = into.canonicalFile
        ZipInputStream(zip.inputStream().buffered()).use { zis ->
            while (true) {
                val entry = zis.nextEntry ?: break
                val target = File(root, entry.name).canonicalFile
                check(target.path.startsWith(root.path + File.separator)) { "Isi zip mencurigakan" }
                if (entry.isDirectory) {
                    target.mkdirs()
                } else {
                    target.parentFile?.mkdirs()
                    target.outputStream().use { zis.copyTo(it) }
                }
            }
        }
    }

    companion object {
        const val MODEL_NAME = "vosk-model-small-en-us-0.15"
        const val MODEL_URL = "https://alphacephei.com/vosk/models/$MODEL_NAME.zip"
        const val MODEL_SHA256 = "30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498"
        const val MODEL_BYTES = 41_205_931L
        private const val READY_MARK = "rin-ready"

        /** "Hai" sounds like "hi"; "rin" is in the model's vocabulary, with near-misses as backups. */
        private val GRAMMAR = JSONArray(
            listOf("hi rin", "hey rin", "hi ren", "hey ren", "hi ryan", "hey ryan", "[unk]"),
        ).toString()
        private val PATTERN = Regex("""\b(hi|hey) (rin|ren|ryan)\b""")
    }
}
