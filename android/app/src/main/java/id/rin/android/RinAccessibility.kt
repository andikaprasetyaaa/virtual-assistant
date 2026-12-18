package id.rin.android

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ComponentName
import android.content.Context
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Rin's hands: reads the front app as a numbered list (what a screen reader would hear), clicks,
 * types and presses system keys. Never sends a message by itself: chat apps get Enter refused, and
 * press_send (DeviceActions) runs only after the Worker saw Andika say "kirim".
 */
class RinAccessibility : AccessibilityService() {
    data class Item(val node: AccessibilityNodeInfo, val role: String, val label: String, val bounds: Rect)

    @Volatile var frontPackage: String = ""
        private set

    private var lastItems: List<Item> = emptyList()

    override fun onServiceConnected() {
        instance = this
        RinLog.add("Tangan Rin aktif")
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event?.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            val pkg = event.packageName?.toString().orEmpty()
            if (pkg.isNotEmpty() && pkg != packageName && pkg != "com.android.systemui") frontPackage = pkg
        }
    }

    override fun onInterrupt() {}

    override fun onDestroy() {
        if (instance === this) instance = null
        super.onDestroy()
    }

    // ---- reading ----

    /** The front app's window, never Rin's own pop-up. */
    fun activeRoot(): AccessibilityNodeInfo? {
        rootInActiveWindow?.takeIf { it.packageName?.toString() != packageName }?.let { return it }
        return windows
            .filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
            .sortedByDescending { it.layer }
            .firstNotNullOfOrNull { w -> w.root?.takeIf { it.packageName?.toString() != packageName } }
    }

    fun activePackage(): String = activeRoot()?.packageName?.toString() ?: frontPackage

    fun readScreen(): JSONObject {
        val root = activeRoot() ?: return JSONObject().put("error", "Tidak bisa membaca layar sekarang (layar terkunci atau kosong).")
        lastItems = walk(root, 70)
        val pkg = root.packageName?.toString().orEmpty()
        val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.let { "field: ${label(it).ifEmpty { "(kosong)" }}" }.orEmpty()
        val title = windows.firstOrNull { it.isActive }?.title?.toString().orEmpty()
        return JSONObject()
            .put("app", appLabel(pkg))
            .put("package", pkg)
            .put("window", title)
            .put("focused", focused)
            .put("items", JSONArray(lastItems.mapIndexed { i, it -> "${i + 1}. ${it.role}: ${it.label}" }))
    }

    private fun walk(root: AccessibilityNodeInfo, limit: Int): List<Item> {
        val items = mutableListOf<Item>()
        var texts = 0
        var visited = 0
        // Each entry: node, and whether an ancestor row already spoke for its texts.
        val queue = ArrayDeque<Pair<AccessibilityNodeInfo, Boolean>>()
        queue.add(root to false)
        while (queue.isNotEmpty() && items.size < limit && visited < 2_500) {
            val (n, covered) = queue.removeFirst()
            visited++
            if (!n.isVisibleToUser) continue
            val own = label(n)
            val bounds = Rect().also(n::getBoundsInScreen)
            var coversChildren = covered
            when {
                n.isEditable -> items.add(Item(n, "field", own.ifEmpty { "(kosong)" }, bounds))
                n.isClickable || n.isCheckable -> {
                    val text = own.ifEmpty { childText(n) }
                    if (text.isNotEmpty()) {
                        items.add(Item(n, roleOf(n), text, bounds))
                        if (own.isEmpty()) coversChildren = true
                    }
                }
                !covered && own.length >= 2 && n.text != null && texts < 25 -> {
                    items.add(Item(n, "text", own, bounds))
                    texts++
                }
            }
            for (i in 0 until n.childCount) n.getChild(i)?.let { queue.add(it to coversChildren) }
        }
        return items
    }

    private fun roleOf(n: AccessibilityNodeInfo): String {
        val cls = n.className?.toString().orEmpty()
        return when {
            cls.endsWith("CheckBox") -> "checkbox"
            cls.endsWith("Switch") || cls.endsWith("ToggleButton") -> "switch"
            cls.endsWith("RadioButton") -> "option"
            cls.endsWith("Button") || cls.endsWith("ImageButton") || cls.endsWith("ImageView") -> "button"
            cls.endsWith("TextView") -> "link"
            else -> "row"
        }
    }

    private fun label(n: AccessibilityNodeInfo): String {
        val showingHint = n.isShowingHintText
        val raw = if (showingHint) {
            (n.hintText ?: n.text)?.toString()?.takeIf { it.isNotBlank() }?.let { "$it (kosong)" }
        } else {
            n.text?.toString()?.takeIf { it.isNotBlank() }
                ?: n.contentDescription?.toString()?.takeIf { it.isNotBlank() }
                ?: n.hintText?.toString()
        } ?: ""
        val s = raw.replace('\n', ' ').trim()
        return if (s.length > 90) s.take(90) + "…" else s
    }

    private fun childText(n: AccessibilityNodeInfo, depth: Int = 0, out: MutableList<String> = mutableListOf()): String {
        if (depth > 4 || out.sumOf { it.length } > 90) return out.joinToString(" · ")
        for (i in 0 until n.childCount) {
            val c = n.getChild(i) ?: continue
            if (!c.isVisibleToUser) continue
            val t = c.text?.toString()?.trim().orEmpty().ifEmpty { c.contentDescription?.toString()?.trim().orEmpty() }
            if (t.isNotEmpty()) out.add(t.replace('\n', ' ')) else childText(c, depth + 1, out)
        }
        val s = out.joinToString(" · ")
        return if (s.length > 90) s.take(90) + "…" else s
    }

    // ---- acting ----

    /** Clicks item [index] (1-based, from the last read) or the best match for [text]. */
    fun click(index: Int?, text: String?): JSONObject {
        var target: Item? = null
        if (index != null && index >= 1 && index <= lastItems.size) {
            target = lastItems[index - 1]
        } else if (!text.isNullOrBlank()) {
            val root = activeRoot() ?: return JSONObject().put("clicked", false).put("error", "Layar tidak terbaca")
            target = bestMatch(walk(root, 400), text)
        }
        target ?: return JSONObject().put("clicked", false)
            .put("error", "Tidak ketemu di layar. Panggil read_screen dulu lalu klik pakai nomornya.")
        val via = press(target.node, target.bounds) ?: return JSONObject().put("clicked", false).put("error", "Elemen itu tidak bisa diklik")
        Thread.sleep(350)
        return JSONObject().put("clicked", true).put("target", target.label).apply { if (via != "click") put("via", via) }
    }

    fun bestMatch(items: List<Item>, text: String): Item? {
        val q = text.lowercase().trim()
        return items.firstOrNull { it.label.lowercase() == q }
            ?: items.firstOrNull { it.label.lowercase().startsWith(q) && it.role != "text" }
            ?: items.firstOrNull { it.label.lowercase().contains(q) && it.role != "text" }
            ?: items.firstOrNull { it.label.lowercase().contains(q) }
    }

    /** ACTION_CLICK on the node or its nearest clickable parent, else a tap on its middle. */
    fun press(node: AccessibilityNodeInfo, bounds: Rect? = null): String? {
        var n: AccessibilityNodeInfo? = node
        var depth = 0
        val fresh = runCatching { node.refresh() }.getOrDefault(false)
        if (fresh) {
            while (n != null && depth < 6) {
                if (n.isClickable && n.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return "click"
                n = n.parent
                depth++
            }
        }
        val r = if (fresh) Rect().also(node::getBoundsInScreen) else bounds ?: return null
        if (r.isEmpty) return null
        return if (tap(r.exactCenterX(), r.exactCenterY())) "tap" else null
    }

    fun tap(x: Float, y: Float): Boolean = gesture(Path().apply { moveTo(x, y) }, 60)

    private fun gesture(path: Path, durationMs: Long): Boolean {
        val done = CountDownLatch(1)
        var ok = false
        val g = GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, durationMs)).build()
        val started = dispatchGesture(g, object : GestureResultCallback() {
            override fun onCompleted(gestureDescription: GestureDescription?) {
                ok = true
                done.countDown()
            }

            override fun onCancelled(gestureDescription: GestureDescription?) = done.countDown()
        }, null)
        if (!started) return false
        done.await(3, TimeUnit.SECONDS)
        return ok
    }

    /** The focused text field, or the first visible one. */
    fun inputField(root: AccessibilityNodeInfo? = activeRoot()): AccessibilityNodeInfo? {
        root ?: return null
        root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.isEditable }?.let { return it }
        val queue = ArrayDeque<AccessibilityNodeInfo>().apply { add(root) }
        var visited = 0
        while (queue.isNotEmpty() && visited < 2_000) {
            val n = queue.removeFirst()
            visited++
            if (n.isEditable && n.isVisibleToUser) return n
            for (i in 0 until n.childCount) n.getChild(i)?.let(queue::add)
        }
        return null
    }

    /** Types at the end of the field's text (like typing, not replacing). */
    fun typeText(text: String, replace: Boolean = false): JSONObject {
        val field = inputField() ?: return JSONObject().put("typed", false)
            .put("error", "Tidak ada kolom teks di layar. Klik kolomnya dulu (read_screen lalu click).")
        setText(field, text, replace)
        return JSONObject().put("typed", true).put("chars", text.length)
    }

    fun setText(field: AccessibilityNodeInfo, text: String, replace: Boolean): Boolean {
        val current = if (replace || field.isShowingHintText) "" else field.text?.toString().orEmpty()
        val value = current + text
        val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value) }
        if (!field.isFocused) field.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        val ok = field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        val sel = Bundle().apply {
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, value.length)
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, value.length)
        }
        field.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, sel)
        return ok
    }

    /** Submit / search in the focused field (the keyboard's action key). */
    fun imeEnter(): Boolean {
        if (Build.VERSION.SDK_INT < 30) return false
        val field = inputField() ?: return false
        return field.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
    }

    fun scroll(forward: Boolean): Boolean {
        val root = activeRoot() ?: return false
        val queue = ArrayDeque<AccessibilityNodeInfo>().apply { add(root) }
        var visited = 0
        while (queue.isNotEmpty() && visited < 2_000) {
            val n = queue.removeFirst()
            visited++
            if (n.isScrollable && n.isVisibleToUser) {
                val action = if (forward) AccessibilityNodeInfo.ACTION_SCROLL_FORWARD else AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
                if (n.performAction(action)) return true
            }
            for (i in 0 until n.childCount) n.getChild(i)?.let(queue::add)
        }
        // Nothing scrollable reported: swipe in the middle of the screen.
        val m = resources.displayMetrics
        val x = m.widthPixels / 2f
        val (from, to) = if (forward) m.heightPixels * 0.7f to m.heightPixels * 0.3f else m.heightPixels * 0.3f to m.heightPixels * 0.7f
        return gesture(Path().apply { moveTo(x, from); lineTo(x, to) }, 300)
    }

    /** A node whose view id ends with one of [ids], or whose label matches [labels]. Lowest on screen wins. */
    fun findButton(ids: List<String>, labels: Regex): AccessibilityNodeInfo? {
        val root = activeRoot() ?: return null
        val found = mutableListOf<Pair<AccessibilityNodeInfo, Rect>>()
        val queue = ArrayDeque<AccessibilityNodeInfo>().apply { add(root) }
        var visited = 0
        while (queue.isNotEmpty() && visited < 3_000) {
            val n = queue.removeFirst()
            visited++
            if (n.isVisibleToUser) {
                val id = n.viewIdResourceName.orEmpty()
                val text = (n.contentDescription ?: n.text)?.toString()?.trim().orEmpty()
                if (ids.any { id.endsWith(it) } || (text.isNotEmpty() && labels.matches(text))) {
                    found.add(n to Rect().also(n::getBoundsInScreen))
                }
            }
            for (i in 0 until n.childCount) n.getChild(i)?.let(queue::add)
        }
        return found.maxByOrNull { it.second.bottom }?.first
    }

    fun nodeById(id: String): AccessibilityNodeInfo? =
        activeRoot()?.findAccessibilityNodeInfosByViewId(id)?.firstOrNull { it.isVisibleToUser }

    /** Visible nodes (not text fields) whose text contains [text], top first. */
    fun nodesWithText(text: String): List<AccessibilityNodeInfo> {
        val root = activeRoot() ?: return emptyList()
        return root.findAccessibilityNodeInfosByText(text)
            .filter { it.isVisibleToUser && !it.isEditable }
            .sortedBy { Rect().also(it::getBoundsInScreen).top }
    }

    fun appLabel(pkg: String): String = runCatching {
        packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
    }.getOrDefault(pkg)

    companion object {
        @Volatile var instance: RinAccessibility? = null
            private set

        fun isEnabled(context: Context): Boolean {
            val me = ComponentName(context, RinAccessibility::class.java).flattenToString()
            val enabled = Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES).orEmpty()
            return enabled.split(':').any { it.equals(me, ignoreCase = true) }
        }

        val notEnabled: JSONObject
            get() = JSONObject().put(
                "error",
                "Tangan Rin (Accessibility) belum dinyalakan di HP ini. Minta Andika membuka app Rin lalu menyalakan \"Tangan Rin\".",
            )
    }
}
