package id.rin.android

import android.os.Handler
import android.os.Looper
import android.util.Base64
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit

/** Events from a live call, delivered on the main thread. */
interface LiveListener {
    fun onReady(owner: Boolean, device: String?)
    fun onUserText(text: String)
    fun onAssistantText(text: String)
    fun onTurnComplete(user: String, assistant: String)
    fun onAudio(pcm: ByteArray, sampleRate: Int)
    fun onInterrupted()
    fun onToolActivity(name: String, args: JSONObject)
    fun onDeviceAction(id: String, name: String, args: JSONObject)
    fun onClosed(reason: String)
}

/**
 * One voice call with Rin over the Worker's /ws/live socket (Gemini Live behind it), as the web app
 * and Rin Desktop do, plus `device_action` / `device_result` for Rin's hands on this phone.
 */
class LiveClient(private val listener: LiveListener) {
    private val main = Handler(Looper.getMainLooper())
    private var socket: WebSocket? = null

    @Volatile var ready = false
        private set

    @Volatile private var finished = false

    private val pinger = object : Runnable {
        override fun run() {
            send(JSONObject().put("type", "ping"))
            main.postDelayed(this, 20_000)
        }
    }

    fun connect() {
        val request = Request.Builder().url(Config.liveUrl()).apply {
            Config.ownerKey?.let { header("X-Rin-Key", it) }
        }.build()
        socket = http.newWebSocket(request, object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) = handle(text)

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                main.post { finish(ENDED) }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                main.post { finish(ENDED) }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                main.post { finish(describe(t, response)) }
            }
        })
        main.postDelayed(pinger, 20_000)
    }

    fun close() {
        if (finished) return
        finished = true
        ready = false
        main.removeCallbacks(pinger)
        socket?.close(1000, null)
    }

    /** 16 kHz mono PCM16 from the mic. Safe from any thread. */
    fun sendAudio(pcm: ByteArray, length: Int = pcm.size) {
        if (!ready || length <= 0) return
        send(
            JSONObject()
                .put("type", "audio_chunk")
                .put("pcm_base64", Base64.encodeToString(pcm, 0, length, Base64.NO_WRAP))
                .put("sample_rate", 16_000),
        )
    }

    fun sendText(text: String) {
        send(JSONObject().put("type", "text_turn").put("text", text))
    }

    fun sendResult(id: String, result: JSONObject) {
        send(JSONObject().put("type", "device_result").put("id", id).put("result", result))
    }

    private fun send(payload: JSONObject) {
        if (!finished) socket?.send(payload.toString())
    }

    private fun handle(text: String) {
        val obj = runCatching { JSONObject(text) }.getOrNull() ?: return
        val type = obj.optString("type")
        main.post {
            if (finished) return@post
            when (type) {
                "live_ready" -> {
                    ready = true
                    listener.onReady(obj.optBoolean("owner"), obj.optString("device").takeIf { it.isNotEmpty() && it != "null" })
                }
                "audio_chunk" -> {
                    val b64 = obj.optString("pcm_base64")
                    if (b64.isNotEmpty()) {
                        val pcm = runCatching { Base64.decode(b64, Base64.DEFAULT) }.getOrNull()
                        if (pcm != null) listener.onAudio(pcm, obj.optInt("sample_rate", 24_000))
                    }
                }
                "user_transcript_delta" -> listener.onUserText(obj.optString("text"))
                "assistant_transcript_delta" -> listener.onAssistantText(obj.optString("text"))
                "turn_complete" -> listener.onTurnComplete(obj.optString("user_text"), obj.optString("assistant_text"))
                "interrupted" -> listener.onInterrupted()
                "tool_activity" -> listener.onToolActivity(obj.optString("name"), obj.optJSONObject("args") ?: JSONObject())
                "device_action" -> {
                    val id = obj.optString("id")
                    val name = obj.optString("name")
                    if (id.isNotEmpty() && name.isNotEmpty()) listener.onDeviceAction(id, name, obj.optJSONObject("args") ?: JSONObject())
                }
                "live_closed" -> finish(ENDED)
                "error" -> finish(obj.optString("message").ifEmpty { "Koneksi ke Rin terputus" })
            }
        }
    }

    private fun finish(reason: String) {
        if (finished) return
        close()
        listener.onClosed(reason)
    }

    companion object {
        const val ENDED = "Panggilan selesai"

        private val http: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(25, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.SECONDS)
            .build()

        private fun describe(t: Throwable, response: Response?): String = when {
            response != null && response.code in listOf(401, 403) -> "Server menolak panggilan (cek kunci akses Rin)"
            response != null && response.code == 503 -> "Server Rin belum siap (GOOGLE_API_KEY)"
            response != null -> "Server menolak panggilan (${response.code})"
            t is UnknownHostException -> "Tidak ada internet"
            else -> "Koneksi ke Rin terputus: ${t.message ?: t.javaClass.simpleName}"
        }
    }
}
