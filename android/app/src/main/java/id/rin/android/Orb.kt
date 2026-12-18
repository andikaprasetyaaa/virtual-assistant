package id.rin.android

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RadialGradient
import android.graphics.Shader
import android.graphics.SweepGradient
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

enum class OrbState { LISTENING, THINKING, SPEAKING, ACTING, ERROR }

/** Rin's glowing orb: four colour blobs swirling in a halo, a white core that breathes with the voice. */
class OrbView(context: Context) : View(context) {
    var state = OrbState.LISTENING
    var level = 0f
    private var shown = 0f
    private val start = SystemClock.uptimeMillis()
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val clip = Path()

    private val colors = intArrayOf(0xFFFF5FA2.toInt(), 0xFF8B5CF6.toInt(), 0xFF22D3EE.toInt(), 0xFFFBBF24.toInt())
    private val errorColors = IntArray(4) { Color.rgb(239, 68 + it * 20, 68) }

    // Gradients of radius 1 at the origin, scaled and moved each frame: no allocation while drawing.
    private fun unit(center: Int) = RadialGradient(0f, 0f, 1f, center, Color.TRANSPARENT, Shader.TileMode.CLAMP)
    private val haloNormal = unit(withAlpha(colors[1], 110))
    private val haloError = unit(withAlpha(Color.rgb(239, 68, 68), 110))
    private val blobs = Array(4) { unit(withAlpha(colors[it], 235)) }
    private val blobsError = Array(4) { unit(withAlpha(errorColors[it], 235)) }
    private val core = unit(Color.WHITE)
    private val m = Matrix()
    private var spin: SweepGradient? = null
    private var spinFor = 0f

    private fun place(shader: Shader, x: Float, y: Float, radius: Float): Shader {
        m.setScale(radius, radius)
        m.postTranslate(x, y)
        shader.setLocalMatrix(m)
        return shader
    }

    override fun onDraw(canvas: Canvas) {
        val t = (SystemClock.uptimeMillis() - start) / 1000f
        shown += (level - shown) * 0.25f
        val cx = width / 2f
        val cy = height / 2f
        val max = min(width, height) / 2f
        val speed = when (state) {
            OrbState.THINKING, OrbState.ACTING -> 2.2f
            OrbState.SPEAKING -> 1.4f
            else -> 0.8f
        }
        val error = state == OrbState.ERROR
        val pulse = 1f + 0.16f * shown + 0.03f * sin(t * 2.4f)
        val r = max * 0.66f * pulse

        // Halo.
        paint.shader = place(if (error) haloError else haloNormal, cx, cy, max)
        canvas.drawCircle(cx, cy, max, paint)

        // Blobs, clipped to the orb.
        canvas.save()
        clip.reset()
        clip.addCircle(cx, cy, r, Path.Direction.CW)
        canvas.clipPath(clip)
        paint.shader = null
        paint.color = 0xFF1B1030.toInt()
        canvas.drawCircle(cx, cy, r, paint)
        val set = if (error) blobsError else blobs
        for (i in set.indices) {
            val a = t * speed * (0.6f + i * 0.17f) + i * 1.57f
            val bx = cx + cos(a) * r * 0.42f
            val by = cy + sin(a * 1.13f) * r * 0.42f
            paint.shader = place(set[i], bx, by, r * 0.95f)
            canvas.drawCircle(bx, by, r * 0.95f, paint)
        }
        // White core.
        val coreR = r * (0.32f + 0.3f * shown)
        paint.shader = place(core, cx, cy, coreR)
        canvas.drawCircle(cx, cy, coreR, paint)
        canvas.restore()
        paint.shader = null

        // Spinning ring while Rin is doing something.
        if (state == OrbState.ACTING || state == OrbState.THINKING) {
            ring.strokeWidth = max * 0.09f
            if (spin == null || spinFor != cx) {
                spin = SweepGradient(cx, cy, intArrayOf(Color.TRANSPARENT, colors[2], colors[0], Color.TRANSPARENT), null)
                spinFor = cx
            }
            ring.shader = spin
            canvas.save()
            canvas.rotate(t * 300f % 360f, cx, cy)
            canvas.drawCircle(cx, cy, r + ring.strokeWidth, ring)
            canvas.restore()
        }
        postInvalidateOnAnimation()
    }

    private fun withAlpha(color: Int, alpha: Int) = (color and 0x00FFFFFF) or (alpha shl 24)
}

/**
 * The pop-up: a small pill at the top of the screen, over any app, with the orb and what Rin hears
 * or says. Drawn by Rin's accessibility service when it is on (no extra permission), otherwise as an
 * overlay ("Tampil di atas aplikasi lain"). Tapping it ends the call.
 */
class OrbWindow(private val service: Context, private val onTap: () -> Unit) {
    private val main = Handler(Looper.getMainLooper())
    private var root: LinearLayout? = null
    private var orb: OrbView? = null
    private var title: TextView? = null
    private var caption: TextView? = null
    private var manager: WindowManager? = null
    private val hideRunnable = Runnable { remove() }

    var state: OrbState = OrbState.LISTENING
        private set

    fun show() {
        main.removeCallbacks(hideRunnable)
        if (root != null) return
        val (ctx, type) = host() ?: run {
            RinLog.add("Pop-up Rin tidak bisa tampil: nyalakan Tangan Rin atau izin tampil di atas aplikasi lain")
            return
        }
        val d = ctx.resources.displayMetrics.density
        val orbView = OrbView(ctx)
        val titleView = TextView(ctx).apply {
            setTextColor(Color.WHITE)
            textSize = 14f
            typeface = Typeface.DEFAULT_BOLD
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        val captionView = TextView(ctx).apply {
            setTextColor(0xCCFFFFFF.toInt())
            textSize = 13f
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.START
            visibility = View.GONE
        }
        val texts = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            addView(titleView)
            addView(captionView)
            setPadding((10 * d).toInt(), 0, (6 * d).toInt(), 0)
        }
        texts.layoutParams = LinearLayout.LayoutParams((230 * d).toInt(), LinearLayout.LayoutParams.WRAP_CONTENT)
        val pill = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = GradientDrawable().apply {
                cornerRadius = 32 * d
                setColor(0xE6120E1C.toInt())
                setStroke((1 * d).toInt(), 0x338B5CF6)
            }
            setPadding((8 * d).toInt(), (8 * d).toInt(), (14 * d).toInt(), (8 * d).toInt())
            addView(orbView, LinearLayout.LayoutParams((52 * d).toInt(), (52 * d).toInt()))
            addView(texts)
            setOnClickListener { onTap() }
            alpha = 0f
            scaleX = 0.85f
            scaleY = 0.85f
        }
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            type,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            y = (44 * d).toInt()
        }
        val wm = ctx.getSystemService(WindowManager::class.java)
        if (runCatching { wm.addView(pill, params) }.isFailure) {
            RinLog.add("Pop-up Rin gagal ditampilkan")
            return
        }
        pill.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(220).start()
        manager = wm
        root = pill
        orb = orbView
        title = titleView
        caption = captionView
        orbView.state = state
    }

    fun update(state: OrbState? = null, status: String? = null, text: String? = null) {
        state?.let {
            this.state = it
            orb?.state = it
        }
        status?.let { title?.text = it }
        text?.let {
            caption?.text = it
            caption?.visibility = if (it.isBlank()) View.GONE else View.VISIBLE
        }
    }

    fun level(value: Float) {
        orb?.level = value
    }

    fun hide(afterMs: Long = 0) {
        main.removeCallbacks(hideRunnable)
        main.postDelayed(hideRunnable, afterMs)
    }

    private fun remove() {
        val view = root ?: return
        val wm = manager
        root = null
        orb = null
        title = null
        caption = null
        manager = null
        view.animate().alpha(0f).scaleX(0.85f).scaleY(0.85f).setDuration(180).withEndAction {
            runCatching { wm?.removeView(view) }
        }.start()
    }

    private fun host(): Pair<Context, Int>? {
        RinAccessibility.instance?.let { return it to WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY }
        if (Settings.canDrawOverlays(service)) return service to WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        return null
    }
}
