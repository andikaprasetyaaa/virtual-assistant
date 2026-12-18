package id.rin.android

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class RinApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Config.init(this)
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Rin", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Rin mendengarkan \"Hai Rin\" dan panggilan yang sedang berjalan"
                setShowBadge(false)
            },
        )
    }

    companion object {
        const val CHANNEL = "rin"
    }
}

/** A short in-memory log shown on the setup screen (and in logcat under the tag "Rin"). */
object RinLog {
    private val lines = ArrayDeque<String>()
    private val main = Handler(Looper.getMainLooper())
    private val clock = SimpleDateFormat("HH:mm:ss", Locale.US)

    /** Called on the main thread after each new line. */
    var listener: (() -> Unit)? = null

    fun add(message: String) {
        Log.i("Rin", message)
        synchronized(lines) {
            lines.addLast("${clock.format(Date())}  $message")
            while (lines.size > 80) lines.removeFirst()
        }
        main.post { listener?.invoke() }
    }

    fun text(): String = synchronized(lines) { lines.reversed().joinToString("\n") }
}
