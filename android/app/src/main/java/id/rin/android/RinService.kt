package id.rin.android

import android.Manifest
import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import org.json.JSONObject
import java.io.ByteArrayOutputStream

/**
 * The conductor, a foreground service with the microphone: waits for "Hai Rin" (or the assistant
 * button, the Quick Settings tile, the notification), opens a live call with Rin, streams the mic,
 * plays her voice, runs the phone actions she asks for, and ends the call after a quiet moment or
 * when Andika says "makasih" / "udah".
 */
class RinService : Service(), LiveListener {
    private enum class Phase { IDLE, CONNECTING, LIVE }
    private enum class MicMode { OFF, BUFFER, STREAM }

    private val main = Handler(Looper.getMainLooper())
    private lateinit var audio: AudioIO
    private lateinit var wake: WakeWord
    private lateinit var orb: OrbWindow
    private lateinit var actions: DeviceActions

    @Volatile private var client: LiveClient? = null
    private var phase = Phase.IDLE
    private var pendingText: String? = null
    private var endAfterSpeaking = false
    private var loading = false

    // Touched from the capture thread, guarded by micLock.
    private val micLock = Any()
    private var micMode = MicMode.OFF
    private val pending = ByteArrayOutputStream()
    private val outgoing = ByteArrayOutputStream()

    private val idleTimeout = Runnable { onIdleTimeout() }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        Config.init(this)
        instance = this
        audio = AudioIO(this)
        wake = WakeWord(this)
        actions = DeviceActions(this)
        orb = OrbWindow(this) { endCall() }
        audio.onPcm = { buf, n, mode -> if (mode == AudioIO.Mode.WAKE) wake.accept(buf, n) else micChunk(buf, n) }
        audio.onMicLevel = { level -> main.post { if (phase != Phase.IDLE && orb.state == OrbState.LISTENING) orb.level(level) } }
        audio.onVoiceLevel = { level -> main.post { if (orb.state == OrbState.SPEAKING) orb.level(level) } }
        audio.onPlaybackIdle = { rinFinishedSpeaking() }
        wake.onWake = {
            main.post {
                RinLog.add("\"Hai Rin\" terdengar")
                startCall(byWake = true, text = null)
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            // Notification buttons (plain startService): never re-enter the foreground from the background.
            ACTION_END -> {
                endCall()
                if (!foreground) stopSelf()
                return START_NOT_STICKY
            }
            ACTION_STOP -> {
                Config.wakeWord = false
                shutdown()
                return START_NOT_STICKY
            }
        }
        if (!goForeground() && !foreground) {
            stopSelf()
            return START_NOT_STICKY
        }
        when (intent?.action) {
            ACTION_CALL -> call(intent.getStringExtra(EXTRA_TEXT))
            else -> if (phase == Phase.IDLE) enterIdle()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        if (phase != Phase.IDLE) endCall()
        audio.stopCapture()
        wake.close()
        if (instance === this) instance = null
        setStatus("Rin mati")
        super.onDestroy()
    }

    // ---- foreground and status ----

    private var foreground = false

    private fun goForeground(): Boolean = try {
        val n = notification()
        if (Build.VERSION.SDK_INT >= 30) startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        else startForeground(NOTIFICATION_ID, n)
        foreground = true
        true
    } catch (e: Exception) {
        // Android only lets a microphone service start while Rin is on screen.
        RinLog.add("Rin tidak bisa mulai di latar belakang: ${e.javaClass.simpleName}")
        false
    }

    private fun notification(): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val builder = Notification.Builder(this, RinApp.CHANNEL)
            .setSmallIcon(R.drawable.ic_rin)
            .setContentTitle(if (phase == Phase.IDLE) "Rin" else "Ngobrol dengan Rin")
            .setContentText(status)
            .setContentIntent(open)
            .setOngoing(true)
            .setShowWhen(false)
        if (phase == Phase.IDLE) {
            val call = PendingIntent.getActivity(
                this, 1, Intent(this, AssistActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE,
            )
            builder.addAction(Notification.Action.Builder(null, "Panggil Rin", call).build())
            builder.addAction(Notification.Action.Builder(null, "Matikan", serviceIntent(ACTION_STOP, 2)).build())
        } else {
            builder.addAction(Notification.Action.Builder(null, "Akhiri", serviceIntent(ACTION_END, 3)).build())
        }
        return builder.build()
    }

    private fun serviceIntent(action: String, code: Int): PendingIntent =
        PendingIntent.getService(this, code, Intent(this, RinService::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE)

    private fun setStatus(text: String) {
        if (status == text) return
        status = text
        RinLog.add(text)
        if (instance === this) {
            runCatching { getSystemService(android.app.NotificationManager::class.java).notify(NOTIFICATION_ID, notification()) }
        }
    }

    private val micAllowed get() = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    // ---- waiting for "Hai Rin" ----

    private fun enterIdle() {
        phase = Phase.IDLE
        main.removeCallbacks(idleTimeout)
        if (!micAllowed) {
            setStatus("Rin butuh izin mikrofon")
            shutdown()
            return
        }
        if (!Config.wakeWord || !wake.modelReady) {
            // Nothing to listen for: no open mic, no service, until the next call.
            shutdown()
            return
        }
        if (!wake.loaded) {
            if (loading) return
            loading = true
            setStatus("Memuat pendengar \"Hai Rin\"…")
            Thread {
                val ok = wake.load()
                main.post {
                    loading = false
                    if (!ok) setStatus("Pendengar \"Hai Rin\" gagal dimuat")
                    if (phase == Phase.IDLE) {
                        if (ok) enterIdle() else shutdown()
                    }
                }
            }.start()
            return
        }
        wake.reset()
        if (audio.startCapture(AudioIO.Mode.WAKE)) setStatus("Bilang \"Hai Rin\"")
        else setStatus("Mikrofon sedang dipakai aplikasi lain")
    }

    private fun shutdown() {
        audio.stopCapture()
        foreground = false
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    // ---- a call ----

    private fun startCall(byWake: Boolean, text: String?) {
        if (phase != Phase.IDLE) return
        if (!micAllowed) {
            setStatus("Rin butuh izin mikrofon")
            return
        }
        phase = Phase.CONNECTING
        // The words right after "Hai Rin" are in the pre-roll, so one breath is enough.
        val preroll = if (byWake) audio.takePreroll(1.6) else ByteArray(0)
        audio.stopCapture()
        audio.beginCall()
        if (!audio.startCapture(AudioIO.Mode.CALL)) {
            audio.endCall()
            phase = Phase.IDLE
            setStatus("Mikrofon sedang dipakai aplikasi lain")
            main.postDelayed({ if (phase == Phase.IDLE) enterIdle() }, 1_500)
            return
        }
        synchronized(micLock) {
            pending.reset()
            pending.write(preroll)
            outgoing.reset()
            micMode = MicMode.BUFFER
        }
        pendingText = text
        endAfterSpeaking = false
        tone(ToneGenerator.TONE_PROP_BEEP)
        orb.show()
        orb.update(OrbState.LISTENING, if (text != null) "Mengirim ke Rin…" else "Hai! Aku dengar…", text ?: "")
        setStatus("Menyambung ke Rin…")
        client = LiveClient(this).also { it.connect() }
        resetIdle(25_000)
    }

    /** Mic audio from the capture thread: held while connecting, then sent in ~100 ms chunks. */
    private fun micChunk(buf: ByteArray, n: Int) {
        var toSend: ByteArray? = null
        synchronized(micLock) {
            when (micMode) {
                MicMode.OFF -> {}
                MicMode.BUFFER -> {
                    if (pending.size() < AudioIO.RATE_IN * 2 * 10) pending.write(buf, 0, n)
                }
                MicMode.STREAM -> {
                    outgoing.write(buf, 0, n)
                    if (outgoing.size() >= AudioIO.CHUNK) {
                        toSend = outgoing.toByteArray()
                        outgoing.reset()
                    }
                }
            }
        }
        // Without echo cancellation, keep the mic shut while Rin speaks so she does not hear herself.
        toSend?.let { if (!(audio.halfDuplex && audio.isSpeaking)) client?.sendAudio(it) }
    }

    /** adb test: feed a WAV file to the "Hai Rin" listener as if the mic heard it. */
    fun testWake(file: java.io.File) {
        if (phase != Phase.IDLE || !wake.loaded) {
            RinLog.add("Tes: pendengar Hai Rin belum siap")
            return
        }
        Thread {
            val bytes = runCatching { file.readBytes() }.getOrElse {
                RinLog.add("Tes: file tidak terbaca")
                return@Thread
            }
            RinLog.add("Tes: memutar ${file.name} ke pendengar")
            var i = 44
            while (i < bytes.size && phase == Phase.IDLE) {
                val n = minOf(AudioIO.CHUNK, bytes.size - i)
                wake.accept(bytes.copyOfRange(i, i + n), n)
                i += n
                Thread.sleep(20)
            }
        }.start()
    }

    /** Start a call (with a typed first turn), type into the current one, or hang up when called again. */
    fun call(text: String?) {
        val typed = text?.takeIf { it.isNotBlank() }
        when {
            phase == Phase.IDLE -> startCall(byWake = false, text = typed)
            typed != null -> sendText(typed)
            else -> endCall()
        }
    }

    private fun sendText(text: String) {
        val c = client ?: return
        if (phase == Phase.LIVE) {
            RinLog.add("Ketik: ${text.take(80)}")
            c.sendText(text)
            orb.update(OrbState.THINKING, "Sebentar…", text)
            resetIdle(20_000)
        } else {
            pendingText = text
        }
    }

    fun endCall(message: String? = null) {
        if (phase == Phase.IDLE) return
        main.removeCallbacks(idleTimeout)
        endAfterSpeaking = false
        synchronized(micLock) {
            micMode = MicMode.OFF
            pending.reset()
            outgoing.reset()
        }
        client?.close()
        client = null
        audio.stopCapture()
        audio.endCall()
        if (message != null) {
            orb.update(OrbState.ERROR, message, "")
            orb.hide(3_500)
            RinLog.add(message)
        } else {
            orb.hide(400)
        }
        tone(ToneGenerator.TONE_PROP_ACK)
        phase = Phase.IDLE
        setStatus("Panggilan selesai")
        main.postDelayed({ if (phase == Phase.IDLE) enterIdle() }, 800)
    }

    private fun resetIdle(ms: Long) {
        main.removeCallbacks(idleTimeout)
        main.postDelayed(idleTimeout, ms)
    }

    private fun onIdleTimeout() {
        when {
            phase == Phase.CONNECTING -> endCall("Rin tidak menjawab, coba lagi ya")
            phase == Phase.LIVE && !audio.isSpeaking -> endCall()
        }
    }

    private fun rinFinishedSpeaking() {
        if (phase != Phase.LIVE) return
        if (endAfterSpeaking) {
            endCall()
            return
        }
        if (orb.state != OrbState.ACTING) orb.update(OrbState.LISTENING, "Mendengarkan…")
        orb.level(0f)
        resetIdle(12_000)
    }

    private fun tone(kind: Int) {
        runCatching {
            val tg = ToneGenerator(AudioManager.STREAM_SYSTEM, 45)
            tg.startTone(kind, 120)
            main.postDelayed({ tg.release() }, 400)
        }
    }

    // ---- LiveListener ----

    override fun onReady(owner: Boolean, device: String?) {
        if (phase != Phase.CONNECTING) return
        phase = Phase.LIVE
        val early: ByteArray
        synchronized(micLock) {
            early = pending.toByteArray()
            pending.reset()
            micMode = MicMode.STREAM
        }
        var i = 0
        while (i < early.size) {
            val end = minOf(i + AudioIO.CHUNK, early.size)
            client?.sendAudio(early.copyOfRange(i, end))
            i = end
        }
        val text = pendingText
        pendingText = null
        if (text != null) {
            RinLog.add("Ketik: ${text.take(80)}")
            client?.sendText(text)
            orb.update(OrbState.THINKING, "Sebentar…", text)
        } else {
            orb.update(OrbState.LISTENING, if (owner) "Mendengarkan…" else "Mendengarkan… (tanpa kunci: Rin tidak bisa pegang HP)")
        }
        setStatus(if (owner && device == "android") "Sedang ngobrol dengan Rin" else "Ngobrol tanpa akses HP: isi kunci akses Rin")
        resetIdle(if (early.isEmpty() && text == null) 12_000 else 20_000)
    }

    override fun onUserText(text: String) {
        if (orb.state != OrbState.ACTING) orb.update(OrbState.LISTENING, "Mendengarkan…", text)
        else orb.update(text = text)
        resetIdle(15_000)
    }

    override fun onAssistantText(text: String) {
        orb.update(text = text)
    }

    override fun onAudio(pcm: ByteArray, sampleRate: Int) {
        main.removeCallbacks(idleTimeout)
        if (orb.state != OrbState.SPEAKING) orb.update(OrbState.SPEAKING, "Rin")
        audio.play(pcm, sampleRate)
    }

    override fun onTurnComplete(user: String, assistant: String) {
        if (user.isNotBlank()) RinLog.add("Kamu: ${user.trim().take(80)}")
        if (assistant.isNotBlank()) RinLog.add("Rin: ${assistant.trim().take(80)}")
        if (END_PHRASE.containsMatchIn(user)) endAfterSpeaking = true
        if (!audio.isSpeaking) rinFinishedSpeaking()
    }

    override fun onInterrupted() {
        audio.stopPlayback()
        orb.update(OrbState.LISTENING, "Mendengarkan…")
    }

    override fun onToolActivity(name: String, args: JSONObject) {
        main.removeCallbacks(idleTimeout)
        orb.update(OrbState.ACTING, DeviceActions.describe(name, args))
    }

    override fun onDeviceAction(id: String, name: String, args: JSONObject) {
        main.removeCallbacks(idleTimeout)
        orb.update(OrbState.ACTING, DeviceActions.describe(name, args))
        val c = client
        actions.run(name, args) { result ->
            if (phase != Phase.LIVE || client !== c) return@run
            c?.sendResult(id, result)
            orb.update(OrbState.THINKING, "Sebentar…")
            resetIdle(20_000)
        }
    }

    override fun onClosed(reason: String) {
        if (phase == Phase.IDLE) return
        endCall(if (reason == LiveClient.ENDED) null else reason)
    }

    companion object {
        const val ACTION_LISTEN = "id.rin.android.LISTEN"
        const val ACTION_CALL = "id.rin.android.CALL"
        const val ACTION_END = "id.rin.android.END"
        const val ACTION_STOP = "id.rin.android.STOP"
        const val EXTRA_TEXT = "text"
        private const val NOTIFICATION_ID = 7

        @Volatile var instance: RinService? = null
            private set

        @Volatile var status: String = "Rin mati"
            private set

        private val END_PHRASE = Regex(
            """^\s*(udah|sudah|makasih|terima ?kasih|thanks|thank you|stop|bye|dadah|cukup|oke makasih)\b""",
            RegexOption.IGNORE_CASE,
        )

        /** Must be called while one of Rin's screens is visible (Android's rule for the microphone). */
        fun start(context: Context, action: String, text: String? = null) {
            val intent = Intent(context, RinService::class.java).setAction(action)
            text?.let { intent.putExtra(EXTRA_TEXT, it) }
            runCatching { context.startForegroundService(intent) }
                .onFailure { RinLog.add("Rin tidak bisa dimulai: ${it.javaClass.simpleName}") }
        }
    }
}
