package id.rin.android

import android.Manifest
import android.accessibilityservice.AccessibilityService
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Rect
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.AlarmClock
import android.provider.ContactsContract
import android.provider.MediaStore
import android.provider.Settings
import android.provider.Telephony
import android.view.KeyEvent
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import kotlin.math.roundToInt

/**
 * Runs the device tools Rin calls (see frontend/worker/device.ts) on this phone, one at a time,
 * off the main thread. Messages: compose_message only prepares a draft; press_send clicks Send,
 * and the Worker lets it through only after Andika said "kirim".
 */
class DeviceActions(private val context: Context) {
    private val executor = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val pm: PackageManager = context.packageManager

    private data class Draft(val pkg: String, val at: Long, val to: String)

    @Volatile private var draft: Draft? = null

    private val a11y get() = RinAccessibility.instance

    fun run(name: String, args: JSONObject, done: (JSONObject) -> Unit) {
        executor.execute {
            val result = runCatching { perform(name, args) }
                .getOrElse { JSONObject().put("error", "${name} gagal: ${it.message ?: it.javaClass.simpleName}") }
            RinLog.add("$name → ${summary(result)}")
            main.post { done(result) }
        }
    }

    private fun summary(result: JSONObject): String =
        result.optString("error").takeIf { it.isNotEmpty() }?.let { "gagal: ${it.take(80)}" } ?: "ok"

    private fun perform(name: String, args: JSONObject): JSONObject {
        val s = { key: String -> args.optString(key).trim() }
        val num = { key: String -> (args.opt(key) as? Number)?.toInt() }
        return when (name) {
            "open_app" -> openApp(s("name"))
            "open_url" -> openUrl(s("url"))
            "read_screen" -> a11y?.readScreen() ?: RinAccessibility.notEnabled
            "click" -> a11y?.click(num("index"), s("text")) ?: RinAccessibility.notEnabled
            "type_text" -> a11y?.typeText(args.optString("text")) ?: RinAccessibility.notEnabled
            "press_keys" -> pressKeys(s("keys").lowercase())
            "compose_message" -> compose(s("app").lowercase(), s("to"), args.optString("text").trim())
            "press_send" -> pressSend()
            "media_control" -> media(s("action"), num("level"))
            "run_shortcut" -> JSONObject().put("ran", false).put("error", "Shortcuts only exist on the Mac, not on this phone.")
            else -> JSONObject().put("error", "Unknown device action $name")
        }
    }

    // ---- apps and links ----

    /** Activities started from the accessibility service are allowed from the background. */
    private fun launch(intent: Intent): Boolean {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return try {
            (a11y ?: context).startActivity(intent)
            true
        } catch (_: ActivityNotFoundException) {
            false
        } catch (_: SecurityException) {
            false
        }
    }

    private fun <T> waitFor(ms: Long, step: Long = 200, probe: () -> T?): T? {
        val end = SystemClock.uptimeMillis() + ms
        while (true) {
            probe()?.let { return it }
            if (SystemClock.uptimeMillis() > end) return null
            Thread.sleep(step)
        }
    }

    private fun label(pkg: String) = runCatching { pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString() }.getOrDefault(pkg)

    private fun installed(pkgs: List<String>) = pkgs.firstOrNull { pm.getLaunchIntentForPackage(it) != null }

    private fun opened(pkg: String?, intent: Intent, name: String): JSONObject {
        if (!launch(intent)) return JSONObject().put("opened", false).put("error", "$name tidak bisa dibuka di HP ini.")
        val svc = a11y
        if (pkg == null || svc == null) {
            Thread.sleep(900)
            return JSONObject().put("opened", true).put("app", pkg?.let(::label) ?: name)
        }
        val front = waitFor(3_500) { svc.activePackage().takeIf { it == pkg } }
        return JSONObject().put("opened", true).put("app", label(pkg)).apply {
            if (front == null) put("note", "Asked Android to open it, but it is not in front yet. Check with read_screen.")
        }
    }

    private fun openApp(raw: String): JSONObject {
        val q = raw.lowercase().removeSuffix(" app").removePrefix("aplikasi ").trim()
        if (q.isEmpty()) return JSONObject().put("opened", false).put("error", "No app name")
        special(q)?.let { return opened(null, it, raw) }
        installed(KNOWN_APPS[q].orEmpty())?.let { pkg -> return opened(pkg, pm.getLaunchIntentForPackage(pkg)!!, raw) }

        val names = listOf(q) + ALIASES[q].orEmpty()
        val apps = pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
            .map { it.activityInfo.packageName to it.loadLabel(pm).toString().lowercase() }
            .filter { it.first != context.packageName }
        val hit = names.firstNotNullOfOrNull { n -> apps.firstOrNull { it.second == n } }
            ?: names.firstNotNullOfOrNull { n -> apps.firstOrNull { it.second.startsWith(n) } }
            ?: names.firstNotNullOfOrNull { n -> apps.firstOrNull { n.length >= 3 && it.second.contains(n) } }
        if (hit != null) {
            pm.getLaunchIntentForPackage(hit.first)?.let { return opened(hit.first, it, raw) }
        }
        WEB_FALLBACK[q]?.let { url ->
            return openUrl(url).put("note", "The $raw app is not installed on this phone, so its website was opened.")
        }
        return JSONObject().put("opened", false).put("error", "$raw tidak terpasang di HP ini.")
    }

    private fun special(q: String): Intent? = when (q) {
        "kamera", "camera" -> Intent(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA)
        "pengaturan", "setelan", "settings", "setting" -> Intent(Settings.ACTION_SETTINGS)
        "wifi", "wi-fi" -> Intent(Settings.ACTION_WIFI_SETTINGS)
        "bluetooth" -> Intent(Settings.ACTION_BLUETOOTH_SETTINGS)
        "telepon", "phone", "dialer", "panggilan" -> Intent(Intent.ACTION_DIAL)
        "jam", "clock", "alarm" -> Intent(AlarmClock.ACTION_SHOW_ALARMS)
        "kontak", "contacts" -> Intent(Intent.ACTION_VIEW, ContactsContract.Contacts.CONTENT_URI)
        else -> null
    }

    private fun openUrl(raw: String): JSONObject {
        if (raw.isEmpty()) return JSONObject().put("opened", false).put("error", "No URL")
        val text = if (raw.contains(":")) raw else "https://$raw"
        val ok = launch(Intent(Intent.ACTION_VIEW, Uri.parse(text)))
        Thread.sleep(700)
        return if (ok) JSONObject().put("opened", true).put("url", text)
        else JSONObject().put("opened", false).put("error", "Tidak ada aplikasi di HP ini yang bisa membuka tautan itu.")
    }

    // ---- keys ----

    private fun pressKeys(keys: String): JSONObject {
        val svc = a11y ?: return RinAccessibility.notEnabled
        val k = keys.replace('_', ' ').replace('-', ' ').trim()
        val global = when (k) {
            "back", "kembali", "esc", "escape" -> AccessibilityService.GLOBAL_ACTION_BACK
            "home", "beranda" -> AccessibilityService.GLOBAL_ACTION_HOME
            "recents", "recent", "recent apps", "apps", "multitasking" -> AccessibilityService.GLOBAL_ACTION_RECENTS
            "notifications", "notification", "notifikasi" -> AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS
            "quick settings", "quicksettings" -> AccessibilityService.GLOBAL_ACTION_QUICK_SETTINGS
            "power", "power menu" -> AccessibilityService.GLOBAL_ACTION_POWER_DIALOG
            "screenshot", "tangkapan layar" -> if (Build.VERSION.SDK_INT >= 28) AccessibilityService.GLOBAL_ACTION_TAKE_SCREENSHOT else null
            "lock", "lock screen", "kunci layar" -> if (Build.VERSION.SDK_INT >= 28) AccessibilityService.GLOBAL_ACTION_LOCK_SCREEN else null
            else -> null
        }
        if (global != null) {
            val ok = svc.performGlobalAction(global)
            Thread.sleep(400)
            return if (ok) JSONObject().put("pressed", keys) else JSONObject().put("pressed", false).put("error", "Android refused \"$keys\"")
        }
        return when (k) {
            "enter", "return", "search", "go", "done", "cari" -> {
                if (svc.activePackage() in CHAT_APPS) {
                    JSONObject().put("pressed", false).put(
                        "error",
                        "Enter is blocked in chat apps. Use compose_message, read it back, and press_send after Andika says to send.",
                    )
                } else if (svc.imeEnter()) {
                    Thread.sleep(500)
                    JSONObject().put("pressed", keys)
                } else {
                    JSONObject().put("pressed", false).put("error", "No focused text field to submit (or Android older than 11).")
                }
            }
            "down", "scroll down", "page down", "pagedown", "bawah", "scroll" -> scrolled(svc.scroll(true), keys)
            "up", "scroll up", "page up", "pageup", "atas" -> scrolled(svc.scroll(false), keys)
            else -> JSONObject().put("pressed", false).put(
                "error",
                "Unknown key \"$keys\" on Android. Use back, home, recents, notifications, quick settings, enter, scroll down, scroll up, screenshot, lock.",
            )
        }
    }

    private fun scrolled(ok: Boolean, keys: String): JSONObject {
        Thread.sleep(450)
        return if (ok) JSONObject().put("pressed", keys) else JSONObject().put("pressed", false).put("error", "Nothing to scroll here")
    }

    // ---- messages ----

    private sealed interface Contact {
        data class Found(val name: String, val number: String) : Contact
        data class Many(val names: List<String>) : Contact
        data object None : Contact
        data object NoPermission : Contact
    }

    private val contactsAllowed get() = context.checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED

    private fun lookupContact(name: String): Contact {
        if (!contactsAllowed) return Contact.NoPermission
        data class Person(val name: String, val numbers: MutableList<Pair<String, Int>>)
        val people = LinkedHashMap<Long, Person>()
        context.contentResolver.query(
            ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
            arrayOf(
                ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
                ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                ContactsContract.CommonDataKinds.Phone.NUMBER,
                ContactsContract.CommonDataKinds.Phone.TYPE,
            ),
            "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} LIKE ?",
            arrayOf("%${name.replace("%", "").replace("_", "")}%"),
            null,
        )?.use { c ->
            while (c.moveToNext()) {
                val id = c.getLong(0)
                val display = c.getString(1) ?: continue
                val number = normalizeNumber(c.getString(2) ?: continue) ?: continue
                people.getOrPut(id) { Person(display, mutableListOf()) }.numbers.add(number to c.getInt(3))
            }
        }
        val q = name.lowercase().trim()
        val tiers: List<(Person) -> Boolean> = listOf(
            { it.name.lowercase() == q },
            { it.name.lowercase().startsWith(q) },
            { p -> p.name.lowercase().split(' ').any { it == q } },
            { it.name.lowercase().contains(q) },
        )
        for (tier in tiers) {
            val hits = people.values.filter(tier)
            if (hits.isEmpty()) continue
            val best = hits.map { p ->
                val mobile = p.numbers.firstOrNull { it.second == ContactsContract.CommonDataKinds.Phone.TYPE_MOBILE } ?: p.numbers.first()
                p.name to mobile.first
            }
            if (best.map { it.second }.distinct().size == 1) return Contact.Found(best[0].first, best[0].second)
            return Contact.Many(best.map { it.first }.distinct().take(6))
        }
        return Contact.None
    }

    private fun compose(app: String, to: String, text: String): JSONObject {
        if (to.isEmpty() || text.isEmpty()) return JSONObject().put("composed", false).put("error", "Need both a recipient and a text")
        var number = phoneDigits(to)
        var who = to
        var contactNote: String? = null
        if (number == null && !to.startsWith("@")) {
            when (val c = lookupContact(to)) {
                is Contact.Found -> {
                    number = c.number
                    who = c.name
                }
                is Contact.Many -> return JSONObject().put("composed", false)
                    .put("error", "Several contacts match \"$to\". Ask Andika which one, then call compose_message with the full name.")
                    .put("candidates", JSONArray(c.names))
                Contact.NoPermission -> contactNote = "Rin cannot read contacts on this phone (permission off)."
                Contact.None -> contactNote = "No contact named \"$to\" in the phone's contacts."
            }
        }
        return when (app) {
            "whatsapp", "wa" -> composeWhatsApp(number, who, text, contactNote)
            "telegram" -> composeTelegram(number, who, text)
            "messages", "sms", "imessage" -> composeSms(number, who, text, contactNote)
            else -> JSONObject().put("composed", false)
                .put("error", "compose_message supports whatsapp, telegram and messages. For other apps use open_app, click and type_text.")
        }
    }

    private fun composeWhatsApp(number: String?, who: String, text: String, contactNote: String?): JSONObject {
        val pkg = installed(listOf("com.whatsapp", "com.whatsapp.w4b"))
            ?: return JSONObject().put("composed", false).put("error", "WhatsApp tidak terpasang di HP ini.")
        val svc = a11y
        if (number != null) {
            val uri = Uri.parse("https://api.whatsapp.com/send?phone=$number&text=${Uri.encode(text)}")
            if (!launch(Intent(Intent.ACTION_VIEW, uri).setPackage(pkg))) {
                return JSONObject().put("composed", false).put("error", "WhatsApp tidak bisa dibuka.")
            }
            if (svc == null) {
                Thread.sleep(2_500)
                draft = Draft(pkg, SystemClock.uptimeMillis(), who)
                return JSONObject().put("composed", true).put("to", who)
                    .put("note", "Draft prefilled by WhatsApp, not sent. Tangan Rin is off, so press_send cannot work: Andika must tap Send himself.")
            }
            val entry = waitFor(7_000) { svc.nodeById("$pkg:id/entry")?.takeIf { svc.activePackage() == pkg } }
                ?: return JSONObject().put("composed", false)
                    .put("error", "WhatsApp did not open the chat with $who. The number may not be on WhatsApp; call read_screen to see what is on screen.")
            if (entry.text?.toString()?.contains(text.take(24)) != true) svc.setText(entry, text, replace = true)
            draft = Draft(pkg, SystemClock.uptimeMillis(), who)
            return JSONObject().put("composed", true).put("to", who).put("number", "+$number")
                .put("chat_title", chatTitle(svc, pkg))
                .put("note", "Draft typed in the chat, not sent.")
        }
        // No number: search WhatsApp's own chat list by name.
        svc ?: return RinAccessibility.notEnabled
        if (!launch(pm.getLaunchIntentForPackage(pkg)!!)) return JSONObject().put("composed", false).put("error", "WhatsApp tidak bisa dibuka.")
        waitFor(5_000) { svc.activePackage().takeIf { it == pkg } }
        Thread.sleep(500)
        val search = svc.findButton(listOf(":id/menuitem_search", ":id/my_search_bar", ":id/search_bar"), SEARCH_LABEL)
            ?: return JSONObject().put("composed", false)
                .put("error", listOfNotNull(contactNote, "Could not find WhatsApp's search box. Ask Andika for the phone number.").joinToString(" "))
        svc.press(search)
        val field = waitFor(2_500) { svc.inputField() }
            ?: return JSONObject().put("composed", false).put("error", "WhatsApp's search box did not open.")
        svc.setText(field, who, replace = true)
        Thread.sleep(1_500)
        val fieldTop = Rect().also(field::getBoundsInScreen).bottom
        val hit = svc.nodesWithText(who).firstOrNull { Rect().also(it::getBoundsInScreen).top >= fieldTop }
            ?: return JSONObject().put("composed", false)
                .put("error", listOfNotNull(contactNote, "No WhatsApp chat named \"$who\". Ask Andika for the number or the exact name.").joinToString(" "))
        svc.press(hit)
        val entry = waitFor(4_000) { svc.nodeById("$pkg:id/entry") }
            ?: return JSONObject().put("composed", false).put("error", "Opened a search result, but it is not a chat. Call read_screen to check.")
        svc.setText(entry, text, replace = true)
        draft = Draft(pkg, SystemClock.uptimeMillis(), who)
        return JSONObject().put("composed", true).put("to", who).put("chat_title", chatTitle(svc, pkg))
            .put("note", "Opened the first WhatsApp search result for \"$who\" and typed the draft, not sent. Check chat_title matches before asking Andika.")
    }

    private fun chatTitle(svc: RinAccessibility, pkg: String): String =
        svc.nodeById("$pkg:id/conversation_contact_name")?.text?.toString().orEmpty()

    private fun composeTelegram(number: String?, who: String, text: String): JSONObject {
        val pkg = installed(listOf("org.telegram.messenger", "org.telegram.messenger.web", "org.thunderdog.challegram"))
            ?: return JSONObject().put("composed", false).put("error", "Telegram tidak terpasang di HP ini.")
        val svc = a11y ?: return RinAccessibility.notEnabled
        val link = when {
            who.startsWith("@") -> "tg://resolve?domain=${Uri.encode(who.drop(1))}"
            number != null -> "tg://resolve?phone=$number"
            else -> null
        }
        if (link != null) {
            launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(pkg))
        } else {
            launch(pm.getLaunchIntentForPackage(pkg)!!)
            waitFor(5_000) { svc.activePackage().takeIf { it == pkg } }
            Thread.sleep(500)
            val search = svc.findButton(emptyList(), SEARCH_LABEL)
                ?: return JSONObject().put("composed", false).put("error", "Could not find Telegram's search. Ask Andika for the @username.")
            svc.press(search)
            val field = waitFor(2_500) { svc.inputField() }
                ?: return JSONObject().put("composed", false).put("error", "Telegram's search box did not open.")
            svc.setText(field, who, replace = true)
            Thread.sleep(1_500)
            val top = Rect().also(field::getBoundsInScreen).bottom
            val hit = svc.nodesWithText(who).firstOrNull { Rect().also(it::getBoundsInScreen).top >= top }
                ?: return JSONObject().put("composed", false).put("error", "No Telegram chat named \"$who\".")
            svc.press(hit)
        }
        Thread.sleep(1_200)
        val field = waitFor(5_000) { svc.inputField()?.takeIf { svc.activePackage() == pkg } }
            ?: return JSONObject().put("composed", false).put("error", "Telegram did not open a chat with $who. Call read_screen to check.")
        svc.setText(field, text, replace = true)
        draft = Draft(pkg, SystemClock.uptimeMillis(), who)
        return JSONObject().put("composed", true).put("to", who).put("note", "Draft typed in Telegram, not sent. Check with read_screen that it is the right chat.")
    }

    private fun composeSms(number: String?, who: String, text: String, contactNote: String?): JSONObject {
        number ?: return JSONObject().put("composed", false)
            .put("error", listOfNotNull(contactNote, "SMS needs a phone number. Ask Andika for it.").joinToString(" "))
        val intent = Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:+$number")).putExtra("sms_body", text)
        if (!launch(intent)) return JSONObject().put("composed", false).put("error", "Tidak ada aplikasi SMS di HP ini.")
        val svc = a11y
        val fallback = Telephony.Sms.getDefaultSmsPackage(context).orEmpty()
        val pkg = svc?.let { s -> waitFor(4_000) { s.activePackage().takeIf { it == fallback || it in CHAT_APPS } } } ?: fallback
        Thread.sleep(800)
        draft = Draft(pkg, SystemClock.uptimeMillis(), who)
        return JSONObject().put("composed", true).put("to", who).put("number", "+$number").put("note", "SMS draft prefilled, not sent.")
    }

    private fun pressSend(): JSONObject {
        val svc = a11y ?: return RinAccessibility.notEnabled
        val d = draft?.takeIf { SystemClock.uptimeMillis() - it.at < 5 * 60_000 }
            ?: return JSONObject().put("sent", false).put("error", "No recent draft on this phone. Use compose_message first.")
        val front = svc.activePackage()
        if (front != d.pkg) {
            return JSONObject().put("sent", false)
                .put("error", "The chat app is no longer in front (now ${svc.appLabel(front)}). Compose the message again.")
        }
        val button = svc.findButton(listOf(":id/send", ":id/send_button", ":id/chat_send_button", "send_message_button_icon", "Compose:Draft:Send"), SEND_LABEL)
            ?: return JSONObject().put("sent", false).put("error", "Could not find the Send button. Call read_screen to check.")
        svc.press(button) ?: return JSONObject().put("sent", false).put("error", "The Send button did not respond.")
        draft = null
        Thread.sleep(700)
        return JSONObject().put("sent", true).put("to", d.to)
    }

    // ---- media ----

    private fun media(action: String, level: Int?): JSONObject {
        val am = context.getSystemService(AudioManager::class.java)
        fun key(code: Int) {
            am.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, code))
            am.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
        }
        val stream = AudioManager.STREAM_MUSIC
        val max = am.getStreamMaxVolume(stream)
        fun percent() = (am.getStreamVolume(stream) * 100f / max).roundToInt()
        when (action) {
            "play_pause" -> key(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE)
            "next" -> key(KeyEvent.KEYCODE_MEDIA_NEXT)
            "previous" -> key(KeyEvent.KEYCODE_MEDIA_PREVIOUS)
            "mute" -> am.adjustStreamVolume(stream, AudioManager.ADJUST_TOGGLE_MUTE, AudioManager.FLAG_SHOW_UI)
            "volume_up", "volume_down", "set_volume" -> {
                val current = am.getStreamVolume(stream)
                val step = maxOf(1, (max * 0.12f).roundToInt())
                val target = when (action) {
                    "set_volume" -> ((level ?: 50).coerceIn(0, 100) * max / 100f).roundToInt()
                    "volume_up" -> current + step
                    else -> current - step
                }.coerceIn(0, max)
                am.setStreamVolume(stream, target, AudioManager.FLAG_SHOW_UI)
                return JSONObject().put("done", action).put("volume", percent())
            }
            else -> return JSONObject().put("done", false).put("error", "Unknown media action")
        }
        return JSONObject().put("done", action)
    }

    companion object {
        /** What the pop-up says while an action runs. */
        fun describe(name: String, args: JSONObject): String {
            val s = { key: String -> args.optString(key) }
            return when (name) {
                "open_app" -> "Membuka ${s("name")}…"
                "open_url" -> "Membuka tautan…"
                "read_screen" -> "Melihat layar…"
                "click" -> "Mengeklik ${s("text").ifEmpty { "#" + args.optString("index") }}…"
                "type_text" -> "Mengetik…"
                "press_keys" -> "Menekan ${s("keys")}…"
                "compose_message" -> "Menulis pesan ke ${s("to")}…"
                "press_send" -> "Mengirim pesan…"
                "media_control" -> "Mengatur musik…"
                "create_reminder" -> "Bikin pengingat…"
                "create_ticket" -> "Mencatat tugas…"
                "get_daily_triage" -> "Cek prioritas hari ini…"
                "web_search" -> "Mencari di web…"
                "read_url" -> "Membaca halaman…"
                "search_past_chats" -> "Mengingat obrolan lama…"
                "remember_fact", "save_knowledge" -> "Menyimpan ke ingatan…"
                "complete_ticket" -> "Menandai tugas selesai…"
                else -> "Sebentar…"
            }
        }

        /** A phone number as WhatsApp wants it: digits with country code (Indonesian 08… → 628…). */
        fun phoneDigits(to: String): String? {
            if (!to.all { it.isDigit() || it in " +-()." }) return null
            return normalizeNumber(to)
        }

        fun normalizeNumber(raw: String): String? {
            val digits = raw.filter(Char::isDigit)
            if (digits.length < 8) return null
            return when {
                raw.trim().startsWith("+") -> digits
                digits.startsWith("0") -> "62" + digits.drop(1)
                else -> digits
            }
        }

        private val SEARCH_LABEL = Regex("(?i)(search|cari|telusuri)( .*)?")
        private val SEND_LABEL = Regex("(?i)(send|kirim)( sms| message| pesan| mms)?")

        /** Apps whose Enter key sends a message: press_keys never presses Enter in them. */
        val CHAT_APPS = setOf(
            "com.whatsapp", "com.whatsapp.w4b", "org.telegram.messenger", "org.telegram.messenger.web",
            "org.thunderdog.challegram", "com.google.android.apps.messaging", "com.samsung.android.messaging",
            "com.android.mms", "jp.naver.line.android", "com.facebook.orca", "com.discord", "com.Slack",
            "com.instagram.android", "com.microsoft.teams",
        )

        private val KNOWN_APPS: Map<String, List<String>> = buildMap {
            fun add(names: List<String>, pkgs: List<String>) = names.forEach { put(it, pkgs) }
            add(listOf("whatsapp", "wa", "whatsap", "watsap"), listOf("com.whatsapp", "com.whatsapp.w4b"))
            add(listOf("whatsapp business", "wa business"), listOf("com.whatsapp.w4b"))
            add(listOf("telegram"), listOf("org.telegram.messenger", "org.telegram.messenger.web", "org.thunderdog.challegram"))
            add(listOf("youtube", "yt"), listOf("com.google.android.youtube"))
            add(listOf("youtube music", "yt music"), listOf("com.google.android.apps.youtube.music"))
            add(listOf("spotify"), listOf("com.spotify.music"))
            add(listOf("chrome", "google chrome", "browser"), listOf("com.android.chrome", "com.sec.android.app.sbrowser"))
            add(listOf("gmail", "email", "surel"), listOf("com.google.android.gm"))
            add(listOf("maps", "google maps", "peta"), listOf("com.google.android.apps.maps"))
            add(listOf("kalender", "calendar", "google calendar"), listOf("com.google.android.calendar", "com.samsung.android.calendar"))
            add(listOf("instagram", "ig"), listOf("com.instagram.android"))
            add(listOf("tiktok"), listOf("com.zhiliaoapp.musically", "com.ss.android.ugc.trill"))
            add(listOf("facebook", "fb"), listOf("com.facebook.katana"))
            add(listOf("x", "twitter"), listOf("com.twitter.android"))
            add(listOf("shopee"), listOf("com.shopee.id"))
            add(listOf("tokopedia"), listOf("com.tokopedia.tkpd"))
            add(listOf("gojek"), listOf("com.gojek.app"))
            add(listOf("grab"), listOf("com.grabtaxi.passenger"))
            add(listOf("play store", "playstore"), listOf("com.android.vending"))
            add(listOf("google"), listOf("com.google.android.googlequicksearchbox"))
            add(listOf("foto", "photos", "google photos", "galeri", "gallery"), listOf("com.google.android.apps.photos", "com.sec.android.gallery3d", "com.miui.gallery"))
            add(listOf("keep", "google keep", "catatan", "notes"), listOf("com.google.android.keep", "com.samsung.android.app.notes", "com.miui.notes"))
            add(listOf("pesan", "messages", "sms"), listOf("com.google.android.apps.messaging", "com.samsung.android.messaging"))
            add(listOf("kalkulator", "calculator"), listOf("com.google.android.calculator", "com.sec.android.app.popupcalculator", "com.miui.calculator"))
            add(listOf("file", "files", "berkas", "file manager"), listOf("com.google.android.apps.nbu.files", "com.sec.android.app.myfiles", "com.mi.android.globalFileexplorer"))
            add(listOf("netflix"), listOf("com.netflix.mediaclient"))
            add(listOf("zoom"), listOf("us.zoom.videomeetings"))
            add(listOf("discord"), listOf("com.discord"))
            add(listOf("line"), listOf("jp.naver.line.android"))
            add(listOf("chatgpt"), listOf("com.openai.chatgpt"))
            add(listOf("claude"), listOf("com.anthropic.claude"))
            add(listOf("drive", "google drive"), listOf("com.google.android.apps.docs"))
        }

        /** Indonesian and English names for the same app label, both ways. */
        private val ALIASES: Map<String, List<String>> = run {
            val pairs = listOf(
                "kalkulator" to "calculator", "kalender" to "calendar", "pengaturan" to "settings", "setelan" to "settings",
                "kamera" to "camera", "galeri" to "gallery", "foto" to "photos", "jam" to "clock", "catatan" to "notes",
                "kontak" to "contacts", "pesan" to "messages", "telepon" to "phone", "musik" to "music", "peta" to "maps",
                "berkas" to "files", "cuaca" to "weather", "perekam" to "recorder", "perekam suara" to "voice recorder",
            )
            val map = mutableMapOf<String, MutableList<String>>()
            for ((id, en) in pairs) {
                map.getOrPut(id) { mutableListOf() }.add(en)
                map.getOrPut(en) { mutableListOf() }.add(id)
            }
            map
        }

        private val WEB_FALLBACK = mapOf(
            "youtube" to "https://m.youtube.com", "gmail" to "https://mail.google.com", "instagram" to "https://www.instagram.com",
            "chatgpt" to "https://chatgpt.com", "google" to "https://www.google.com", "maps" to "https://maps.google.com",
            "github" to "https://github.com", "notion" to "https://www.notion.so", "x" to "https://x.com", "twitter" to "https://x.com",
            "claude" to "https://claude.ai", "spotify" to "https://open.spotify.com",
        )
    }
}
