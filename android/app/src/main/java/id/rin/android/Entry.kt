package id.rin.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/**
 * Every way to call Rin lands here: long-press home/power (once Rin is the default assistant), the
 * Quick Settings tile, the notification button and the app shortcut. Android only lets an app open
 * the microphone in the background if it started while one of its screens was visible, so this
 * invisible screen starts the call and closes at once.
 */
class AssistActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Config.init(this)
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } else {
            val listen = intent?.getBooleanExtra(EXTRA_LISTEN, false) == true
            RinService.start(this, if (listen) RinService.ACTION_LISTEN else RinService.ACTION_CALL)
        }
        finish()
        @Suppress("DEPRECATION")
        overridePendingTransition(0, 0)
    }

    companion object {
        /** Only start listening for "Hai Rin" (after a reboot), no call. */
        const val EXTRA_LISTEN = "listen"
    }
}

/** A "Rin" button in Quick Settings. */
class RinTile : TileService() {
    override fun onStartListening() {
        qsTile?.apply {
            state = Tile.STATE_INACTIVE
            label = getString(R.string.app_name)
            updateTile()
        }
    }

    @SuppressLint("StartActivityAndCollapseDeprecated") // the old call only runs below Android 14
    override fun onClick() {
        val intent = Intent(this, AssistActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (Build.VERSION.SDK_INT >= 34) {
            startActivityAndCollapse(PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE))
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(intent)
        }
    }
}

/**
 * After a reboot Android does not let Rin open the microphone by herself, so she asks with a
 * notification: one tap and "Hai Rin" listens again.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        Config.init(context)
        if (!Config.wakeWord || !WakeWord(context).modelReady) return
        val tap = PendingIntent.getActivity(
            context, 4,
            Intent(context, AssistActivity::class.java).putExtra(AssistActivity.EXTRA_LISTEN, true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val n = Notification.Builder(context, RinApp.CHANNEL)
            .setSmallIcon(R.drawable.ic_rin)
            .setContentTitle("Nyalakan \"Hai Rin\"")
            .setContentText("Ketuk sekali supaya Rin mendengarkan lagi setelah HP menyala ulang.")
            .setContentIntent(tap)
            .setAutoCancel(true)
            .build()
        runCatching { context.getSystemService(NotificationManager::class.java).notify(8, n) }
    }
}

/**
 * Test hook for adb only (the receiver needs android.permission.DUMP, which only the shell holds):
 *   adb shell am broadcast -a id.rin.android.TEST -n id.rin.android/.TestReceiver --es text "bukain kalkulator"
 * Extras: server, key, text (sends a typed turn in the current call, or starts one), end.
 */
class TestReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        Config.init(context)
        intent.getStringExtra("server")?.let {
            Config.server = it
            RinLog.add("Server: $it")
        }
        intent.getStringExtra("key")?.let {
            Config.ownerKey = it
            RinLog.add("Kunci disimpan")
        }
        if (intent.hasExtra("wake")) Config.wakeWord = intent.getBooleanExtra("wake", true)
        val service = RinService.instance
        if (intent.hasExtra("end")) service?.endCall()
        if (intent.hasExtra("download")) {
            Thread {
                WakeWord(context).download { _, _ -> }
                    .onSuccess { RinLog.add("Tes: model Hai Rin terpasang") }
                    .onFailure { RinLog.add("Tes: unduhan gagal: ${it.message}") }
            }.start()
        }
        // A 16 kHz mono PCM16 WAV in the app's external files dir, fed to the "Hai Rin" listener.
        intent.getStringExtra("wav")?.let { name ->
            val file = java.io.File(context.getExternalFilesDir(null), name)
            service?.testWake(file) ?: RinLog.add("Tes: layanan Rin belum jalan")
        }
        intent.getStringExtra("text")?.let { text ->
            // The service must already run (open the app once): Android blocks starting it from a broadcast.
            service?.call(text) ?: RinLog.add("Tes: buka app Rin dulu supaya layanannya jalan")
        }
    }
}
