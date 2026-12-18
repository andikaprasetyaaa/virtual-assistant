package id.rin.android

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * The one microphone and speaker Rin uses. WAKE mode feeds "Hai Rin" detection and keeps the last
 * two seconds, so the words right after "Hai Rin" reach the call. CALL mode records with echo
 * cancellation, in communication mode on the loudspeaker (or a headset), so Andika can talk over Rin.
 */
class AudioIO(context: Context) {
    enum class Mode { WAKE, CALL }

    private val am = context.getSystemService(AudioManager::class.java)
    private val main = Handler(Looper.getMainLooper())

    /** Mic audio (16 kHz mono PCM16), on the capture thread. The buffer is reused: copy what you keep. */
    var onPcm: ((ByteArray, Int, Mode) -> Unit)? = null
    var onMicLevel: ((Float) -> Unit)? = null
    var onVoiceLevel: ((Float) -> Unit)? = null

    /** Rin stopped talking (main thread). */
    var onPlaybackIdle: (() -> Unit)? = null

    /** No echo canceller: the mic must stay shut while Rin speaks, or she hears herself. */
    @Volatile var halfDuplex = false
        private set

    // ---- capture ----
    private var record: AudioRecord? = null
    private var thread: Thread? = null
    private var echo: AcousticEchoCanceler? = null
    private var noise: NoiseSuppressor? = null
    @Volatile private var capturing = false
    @Volatile var mode = Mode.WAKE
        private set

    private val ring = ByteArray(RATE_IN * 2 * 2)
    private var ringPos = 0
    private var ringFill = 0

    @SuppressLint("MissingPermission")
    fun startCapture(mode: Mode): Boolean {
        if (capturing && this.mode == mode) return true
        stopCapture()
        val source = if (mode == Mode.CALL) MediaRecorder.AudioSource.VOICE_COMMUNICATION else MediaRecorder.AudioSource.VOICE_RECOGNITION
        val min = AudioRecord.getMinBufferSize(RATE_IN, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val rec = runCatching {
            AudioRecord(source, RATE_IN, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, max(min * 2, CHUNK * 4))
        }.getOrNull() ?: return false
        if (rec.state != AudioRecord.STATE_INITIALIZED) {
            rec.release()
            return false
        }
        if (mode == Mode.CALL) {
            echo = if (AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(rec.audioSessionId)?.apply { enabled = true } else null
            noise = if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(rec.audioSessionId)?.apply { enabled = true } else null
            halfDuplex = echo == null
        }
        runCatching { rec.startRecording() }
        if (rec.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
            rec.release()
            releaseEffects()
            return false
        }
        record = rec
        this.mode = mode
        capturing = true
        thread = Thread({ captureLoop(rec, mode) }, "rin-mic").apply {
            priority = Thread.MAX_PRIORITY
            start()
        }
        return true
    }

    private fun captureLoop(rec: AudioRecord, mode: Mode) {
        val buf = ByteArray(CHUNK)
        var lastLevel = 0L
        while (capturing) {
            val n = rec.read(buf, 0, buf.size)
            if (n < 0) break
            if (n == 0) continue
            if (mode == Mode.WAKE) keep(buf, n)
            val now = SystemClock.uptimeMillis()
            if (now - lastLevel > 60) {
                lastLevel = now
                onMicLevel?.invoke(level(buf, n))
            }
            onPcm?.invoke(buf, n, mode)
        }
    }

    fun stopCapture() {
        capturing = false
        thread?.let { if (it !== Thread.currentThread()) it.join(600) }
        thread = null
        record?.let {
            runCatching { it.stop() }
            it.release()
        }
        record = null
        releaseEffects()
    }

    private fun releaseEffects() {
        echo?.release()
        noise?.release()
        echo = null
        noise = null
    }

    private fun keep(buf: ByteArray, n: Int) = synchronized(ring) {
        for (i in 0 until n) {
            ring[ringPos] = buf[i]
            ringPos = (ringPos + 1) % ring.size
        }
        ringFill = min(ring.size, ringFill + n)
    }

    /** The last [seconds] of WAKE audio, oldest first. */
    fun takePreroll(seconds: Double): ByteArray = synchronized(ring) {
        val want = min(ringFill, ((RATE_IN * 2 * seconds).toInt() / 2) * 2)
        val out = ByteArray(want)
        var p = (ringPos - want + ring.size) % ring.size
        for (i in 0 until want) {
            out[i] = ring[p]
            p = (p + 1) % ring.size
        }
        ringFill = 0
        out
    }

    // ---- playback and call routing ----
    @Volatile private var track: AudioTrack? = null
    @Volatile private var trackRate = 0
    private var player: Thread? = null
    private val queue = LinkedBlockingQueue<ByteArray>()
    @Volatile private var inCall = false
    @Volatile private var speakingUntil = 0L
    private var focus: AudioFocusRequest? = null
    private var wasSpeaking = false

    val isSpeaking: Boolean
        get() = queue.isNotEmpty() || SystemClock.uptimeMillis() < speakingUntil

    private val idleWatch = object : Runnable {
        override fun run() {
            if (!inCall) return
            val speaking = isSpeaking
            if (wasSpeaking && !speaking) onPlaybackIdle?.invoke()
            wasSpeaking = speaking
            main.postDelayed(this, 120)
        }
    }

    /** Communication mode on the loudspeaker (or headset), music ducked. */
    fun beginCall() {
        if (inCall) return
        inCall = true
        am.mode = AudioManager.MODE_IN_COMMUNICATION
        route()
        val attrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(attrs).build()
            .also { am.requestAudioFocus(it) }
        player = Thread({ playLoop() }, "rin-voice").apply { start() }
        wasSpeaking = false
        main.post(idleWatch)
    }

    fun endCall() {
        if (!inCall) return
        inCall = false
        main.removeCallbacks(idleWatch)
        queue.clear()
        speakingUntil = 0
        player?.interrupt()
        player?.join(600)
        player = null
        track?.let {
            runCatching { it.pause(); it.flush(); it.stop() }
            it.release()
        }
        track = null
        trackRate = 0
        focus?.let { am.abandonAudioFocusRequest(it) }
        focus = null
        if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice() else @Suppress("DEPRECATION") { am.isSpeakerphoneOn = false }
        am.mode = AudioManager.MODE_NORMAL
    }

    private fun route() {
        val headsets = setOf(
            AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET,
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET,
        )
        if (Build.VERSION.SDK_INT >= 31) {
            val devices = am.availableCommunicationDevices
            val target = devices.firstOrNull { it.type in headsets } ?: devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
            target?.let { runCatching { am.setCommunicationDevice(it) } }
        } else {
            val wired = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { it.type in headsets }
            @Suppress("DEPRECATION")
            am.isSpeakerphoneOn = !wired
        }
    }

    /** Rin's voice: PCM16 mono at [sampleRate] (24 kHz from Gemini Live). */
    fun play(pcm: ByteArray, sampleRate: Int) {
        if (!inCall || pcm.isEmpty()) return
        trackRate = sampleRate
        val ms = pcm.size / 2 * 1000L / sampleRate
        speakingUntil = max(SystemClock.uptimeMillis(), speakingUntil) + ms + 150
        queue.put(pcm)
    }

    fun stopPlayback() {
        queue.clear()
        speakingUntil = 0
        track?.let { runCatching { it.pause(); it.flush(); it.play() } }
    }

    private fun playLoop() {
        var rate = 0
        try {
            while (inCall) {
                val chunk = queue.poll(200, TimeUnit.MILLISECONDS) ?: continue
                val want = trackRate.takeIf { it > 0 } ?: RATE_OUT
                if (track == null || rate != want) {
                    track?.release()
                    track = buildTrack(want)
                    rate = want
                }
                onVoiceLevel?.invoke(level(chunk, chunk.size))
                track?.write(chunk, 0, chunk.size)
            }
        } catch (_: InterruptedException) {
        }
    }

    private fun buildTrack(rate: Int): AudioTrack {
        val min = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        return AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setSampleRate(rate)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .build(),
            )
            .setBufferSizeInBytes(max(min * 2, rate / 5 * 2))
            .setTransferMode(AudioTrack.MODE_STREAM)
            .build()
            .apply { play() }
    }

    companion object {
        const val RATE_IN = 16_000
        const val RATE_OUT = 24_000

        /** 100 ms of 16 kHz PCM16. */
        const val CHUNK = 3_200

        /** Loudness 0..1 of a PCM16 buffer. */
        fun level(buf: ByteArray, n: Int): Float {
            var sum = 0.0
            var count = 0
            var i = 0
            while (i + 1 < n) {
                val s = (buf[i].toInt() and 0xff) or (buf[i + 1].toInt() shl 8)
                sum += (s * s).toDouble()
                count++
                i += 8 // every 4th sample is plenty
            }
            if (count == 0) return 0f
            return min(1f, (sqrt(sum / count) / 4_000.0).toFloat())
        }
    }
}
