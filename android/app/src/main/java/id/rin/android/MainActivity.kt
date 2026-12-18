package id.rin.android

import android.Manifest
import android.app.Activity
import android.app.role.RoleManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView

/** Setup: the owner key, permissions, "Hai Rin", a call button and a box to type to Rin. */
class MainActivity : Activity() {
    private val d by lazy { resources.displayMetrics.density }
    private lateinit var status: TextView
    private lateinit var keyState: TextView
    private lateinit var serverField: EditText
    private lateinit var permsBox: LinearLayout
    private lateinit var wakeSwitch: Switch
    private lateinit var modelState: TextView
    private lateinit var modelButton: Button
    private lateinit var progress: ProgressBar
    private lateinit var log: TextView
    private var downloading = false

    private val wake by lazy { WakeWord(this) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Config.init(this)
        setContentView(buildUi())
    }

    override fun onResume() {
        super.onResume()
        RinLog.listener = { refreshStatus() }
        refresh()
        // While this screen is open Android allows the microphone service to start.
        if (Config.wakeWord && wake.modelReady && micGranted() && RinService.instance == null) {
            RinService.start(this, RinService.ACTION_LISTEN)
        }
    }

    override fun onPause() {
        RinLog.listener = null
        super.onPause()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        refresh()
        if (Config.wakeWord && wake.modelReady && micGranted()) RinService.start(this, RinService.ACTION_LISTEN)
    }

    // ---- state ----

    private fun micGranted() = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun granted(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private data class Perm(val title: String, val why: String, val ok: Boolean, val action: () -> Unit, val extra: Pair<String, () -> Unit>? = null)

    private fun perms(): List<Perm> {
        val list = mutableListOf(
            Perm("Mikrofon", "Untuk mendengar \"Hai Rin\" dan suaramu.", micGranted(), {
                requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 1)
            }),
        )
        if (Build.VERSION.SDK_INT >= 33) {
            list += Perm("Notifikasi", "Tanda Rin sedang mendengarkan.", granted(Manifest.permission.POST_NOTIFICATIONS), {
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 2)
            })
        }
        list += Perm(
            "Tangan Rin (Aksesibilitas)",
            "Supaya Rin bisa buka aplikasi, baca layar, klik, ketik, dan siapkan pesan WA. Kalau tombolnya abu-abu: Info aplikasi → ⋮ → Izinkan setelan terbatas, lalu coba lagi.",
            RinAccessibility.isEnabled(this),
            { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) },
            "Info aplikasi" to {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
            },
        )
        list += Perm("Kontak", "Supaya \"kirim WA ke Budi\" tahu nomornya Budi.", granted(Manifest.permission.READ_CONTACTS), {
            requestPermissions(arrayOf(Manifest.permission.READ_CONTACTS), 3)
        })
        list += Perm("Tampil di atas aplikasi lain", "Pop-up Rin muncul di atas aplikasi apa pun.", Settings.canDrawOverlays(this), {
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
        })
        list += Perm(
            "Baterai tanpa batas",
            "Supaya HP tidak mematikan Rin di latar belakang.",
            getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName),
            {
                @Suppress("BatteryLife")
                startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
            },
        )
        val assistant = Build.VERSION.SDK_INT >= 29 && getSystemService(RoleManager::class.java).isRoleHeld(RoleManager.ROLE_ASSISTANT)
        list += Perm(
            "Asisten bawaan",
            "Opsional: tekan lama tombol power/home untuk memanggil Rin, seperti Google Assistant. Pilih Rin di \"Aplikasi asisten digital\".",
            assistant,
            {
                runCatching { startActivity(Intent(Settings.ACTION_VOICE_INPUT_SETTINGS)) }
                    .onFailure { startActivity(Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)) }
            },
        )
        return list
    }

    private fun refresh() {
        keyState.text = if (Config.ownerKey != null) "Kunci tersimpan ✓ (Rin tahu ini HP kamu)" else "Belum ada kunci: Rin tidak bisa pegang HP"
        keyState.setTextColor(if (Config.ownerKey != null) GOOD else WARN)
        if (!serverField.hasFocus()) serverField.setText(Config.server)
        permsBox.removeAllViews()
        for (p in perms()) permsBox.addView(permRow(p))
        wakeSwitch.isChecked = Config.wakeWord
        val ready = wake.modelReady
        modelState.text = when {
            downloading -> "Mengunduh pendengar \"Hai Rin\"…"
            ready -> "Pendengar \"Hai Rin\" siap (offline, suara tidak dikirim sebelum kamu bilang \"Hai Rin\")."
            else -> "Perlu unduh pendengar \"Hai Rin\" sekali (41 MB)."
        }
        modelButton.visibility = if (ready || downloading) View.GONE else View.VISIBLE
        refreshStatus()
    }

    private fun refreshStatus() {
        status.text = RinService.status
        log.text = RinLog.text()
    }

    // ---- UI ----

    private fun buildUi(): View {
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(px(20), px(16), px(20), px(32))
        }
        column.addView(text("Rin", 30f, Color.WHITE, bold = true))
        status = text("", 14f, MUTED).also { column.addView(it) }

        column.addView(button("Panggil Rin sekarang", primary = true) { RinService.start(this, RinService.ACTION_CALL) }, margin(top = 16))
        column.addView(text("Atau bilang \"Hai Rin\", ketuk tile Rin di Quick Settings, atau tekan lama tombol power kalau Rin asisten bawaan.", 13f, MUTED), margin(top = 6))

        // Typing to Rin.
        column.addView(section("Ketik perintah"))
        val command = input("contoh: bukain WhatsApp", password = false)
        column.addView(command)
        column.addView(button("Kirim ke Rin") {
            val t = command.text.toString().trim()
            if (t.isNotEmpty()) {
                RinService.start(this, RinService.ACTION_CALL, t)
                command.setText("")
            }
        }, margin(top = 6))

        // Owner key and server.
        column.addView(section("Kunci akses Rin"))
        keyState = text("", 13f, MUTED).also { column.addView(it) }
        val key = input("RIN_ACCESS_KEY (sama dengan di Cockpit)", password = true)
        column.addView(key, margin(top = 6))
        val server = input("Server", password = false).apply { setText(Config.server) }
        serverField = server
        column.addView(server, margin(top = 6))
        column.addView(button("Simpan") {
            val k = key.text.toString().trim()
            if (k.isNotEmpty()) Config.ownerKey = k
            val s = server.text.toString().trim()
            if (s.startsWith("http")) Config.server = s
            key.setText("")
            RinLog.add("Pengaturan disimpan")
            refresh()
        }, margin(top = 6))

        // Permissions.
        column.addView(section("Izin"))
        permsBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        column.addView(permsBox)

        // Wake word.
        column.addView(section("\"Hai Rin\""))
        wakeSwitch = Switch(this).apply {
            text = "Dengarkan \"Hai Rin\" di latar belakang"
            setTextColor(Color.WHITE)
            textSize = 15f
            setOnCheckedChangeListener { _, on ->
                if (on == Config.wakeWord) return@setOnCheckedChangeListener
                Config.wakeWord = on
                if (on && wake.modelReady && micGranted()) RinService.start(this@MainActivity, RinService.ACTION_LISTEN)
                if (!on) RinService.instance?.let { startService(Intent(this@MainActivity, RinService::class.java).setAction(RinService.ACTION_STOP)) }
                refresh()
            }
        }
        column.addView(wakeSwitch)
        modelState = text("", 13f, MUTED).also { column.addView(it, margin(top = 4)) }
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 1000
            visibility = View.GONE
        }
        column.addView(progress, margin(top = 6))
        modelButton = button("Unduh pendengar \"Hai Rin\" (41 MB)") { downloadModel() }
        column.addView(modelButton, margin(top = 6))

        // Log.
        column.addView(section("Catatan"))
        log = text("", 11f, MUTED).apply { typeface = Typeface.MONOSPACE }
        column.addView(log)

        val scroll = ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(BG)
            addView(column)
        }
        scroll.setOnApplyWindowInsetsListener { v, insets ->
            val top: Int
            val bottom: Int
            if (Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime())
                top = bars.top
                bottom = bars.bottom
            } else {
                @Suppress("DEPRECATION")
                top = insets.systemWindowInsetTop
                @Suppress("DEPRECATION")
                bottom = insets.systemWindowInsetBottom
            }
            v.setPadding(0, top, 0, bottom)
            insets
        }
        return scroll
    }

    private fun downloadModel() {
        if (downloading) return
        downloading = true
        progress.visibility = View.VISIBLE
        refresh()
        Thread {
            val result = wake.download { done, total ->
                runOnUiThread { progress.progress = (done * 1000 / total).toInt() }
            }
            runOnUiThread {
                downloading = false
                progress.visibility = View.GONE
                result.onSuccess {
                    RinLog.add("Pendengar \"Hai Rin\" terpasang")
                    if (Config.wakeWord && micGranted()) RinService.start(this, RinService.ACTION_LISTEN)
                }.onFailure { RinLog.add("Unduhan gagal: ${it.message}") }
                refresh()
            }
        }.start()
    }

    private fun permRow(p: Perm): View {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(px(14), px(12), px(14), px(12))
            background = GradientDrawable().apply {
                cornerRadius = px(14).toFloat()
                setColor(CARD)
            }
        }
        val head = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        head.addView(text((if (p.ok) "✓  " else "•  ") + p.title, 15f, if (p.ok) GOOD else Color.WHITE, bold = true),
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        if (!p.ok) head.addView(button("Atur", small = true) { p.action() })
        row.addView(head)
        if (!p.ok) {
            row.addView(text(p.why, 13f, MUTED), margin(top = 4))
            p.extra?.let { (label, action) -> row.addView(button(label, small = true) { action() }, margin(top = 6)) }
        }
        return row.also { it.layoutParams = margin(top = 8) }
    }

    private fun section(title: String) = text(title, 17f, Color.WHITE, bold = true).apply {
        layoutParams = margin(top = 28)
    }

    private fun text(value: String, size: Float, color: Int, bold: Boolean = false) = TextView(this).apply {
        text = value
        textSize = size
        setTextColor(color)
        if (bold) typeface = Typeface.DEFAULT_BOLD
    }

    private fun input(hint: String, password: Boolean) = EditText(this).apply {
        this.hint = hint
        setHintTextColor(0x66FFFFFF)
        setTextColor(Color.WHITE)
        textSize = 15f
        isSingleLine = true
        inputType = if (password) InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        else InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        if (!password && hint.startsWith("contoh")) inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        typeface = Typeface.DEFAULT // password fields default to monospace
        setPadding(px(14), px(12), px(14), px(12))
        background = GradientDrawable().apply {
            cornerRadius = px(12).toFloat()
            setColor(CARD)
        }
    }

    private fun button(label: String, primary: Boolean = false, small: Boolean = false, onClick: () -> Unit) = Button(this).apply {
        text = label
        isAllCaps = false
        textSize = if (small) 13f else 15f
        setTextColor(Color.WHITE)
        minHeight = 0
        minimumHeight = 0
        setPadding(px(16), px(if (small) 6 else 12), px(16), px(if (small) 6 else 12))
        background = GradientDrawable().apply {
            cornerRadius = px(if (small) 10 else 14).toFloat()
            if (primary) {
                orientation = GradientDrawable.Orientation.LEFT_RIGHT
                colors = intArrayOf(0xFFFF5FA2.toInt(), 0xFF8B5CF6.toInt(), 0xFF22D3EE.toInt())
            } else {
                setColor(0xFF2A2140.toInt())
            }
        }
        setOnClickListener { onClick() }
    }

    private fun px(dp: Int) = (dp * d).toInt()

    private fun margin(top: Int = 0) = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        topMargin = px(top)
    }

    companion object {
        private const val BG = 0xFF0E0B16.toInt()
        private const val CARD = 0xFF1A1426.toInt()
        private const val MUTED = 0xB3FFFFFF.toInt()
        private const val GOOD = 0xFF4ADE80.toInt()
        private const val WARN = 0xFFFBBF24.toInt()
    }
}
