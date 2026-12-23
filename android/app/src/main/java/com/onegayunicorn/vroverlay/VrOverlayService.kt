package com.onegayunicorn.vroverlay

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.graphics.PixelFormat
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.app.NotificationCompat

class VrOverlayService : Service() {
    private val channelId = "vr_overlay_status"
    private var windowManager: WindowManager? = null
    private var overlayView: View? = null
    private var webView: WebView? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var wakeLock: PowerManager.WakeLock? = null
    private var created = false

    override fun onCreate() {
        super.onCreate()
        createChannel()
        startForeground(NOTIFICATION_ID, buildNotification())
        if (!Settings.canDrawOverlays(this)) {
            stopSelf()
            return
        }
        try {
            createOverlay()
            created = true
        } catch (_: RuntimeException) {
            stopSelf()
        }
    }

    private fun createOverlay() {
        val manager = getSystemService(WINDOW_SERVICE) as WindowManager
        val view = LayoutInflater.from(this).inflate(R.layout.overlay_layout, null)
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            type,
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
                WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
            PixelFormat.TRANSLUCENT
        )
        params.gravity = Gravity.TOP or Gravity.START
        val browser = view.findViewById<WebView>(R.id.vr_webview)
        browser.setLayerType(View.LAYER_TYPE_HARDWARE, null)
        browser.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            setSupportMultipleWindows(false)
        }
        browser.webChromeClient = WebChromeClient()
        browser.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val target = request?.url ?: return true
                val allowed = android.net.Uri.parse(BuildConfig.VR_APP_URL)
                return target.scheme != "https" || target.host != allowed.host || target.port != allowed.port
            }
        }
        browser.addJavascriptInterface(OverlayBridge(), "AndroidInterface")
        windowManager = manager
        overlayView = view
        webView = browser
        manager.addView(view, params)
        val url = BuildConfig.VR_APP_URL
        val base = android.net.Uri.parse(url)
        require(base.scheme == "https" && !base.host.isNullOrBlank()) { "HTTPS app URL required" }
        val separator = if (base.query == null) "?" else "&"
        browser.loadUrl("$url${separator}nativeOverlay=1#overlay")
        val power = getSystemService(POWER_SERVICE) as PowerManager
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SovereignVr:Overlay").apply {
            setReferenceCounted(false)
            acquire(10 * 60 * 1000L)
        }
    }

    private fun buildNotification(): Notification {
        val openIntent = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val exitIntent = PendingIntent.getService(
            this, 1, Intent(this, VrOverlayService::class.java).setAction(ACTION_EXIT),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, channelId)
            .setSmallIcon(R.drawable.ic_vr)
            .setContentTitle(getString(R.string.notification_title))
            .setContentText(getString(R.string.notification_text))
            .setContentIntent(openIntent)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .addAction(0, getString(R.string.notification_exit), exitIntent)
            .build()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                channelId,
                getString(R.string.channel_name),
                NotificationManager.IMPORTANCE_LOW
            )
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_EXIT) stopSelf()
        return START_NOT_STICKY
    }

    private fun removeOverlay() {
        val view = overlayView
        val manager = windowManager
        val browser = webView
        overlayView = null
        windowManager = null
        webView = null
        if (view != null && manager != null) {
            try { manager.removeViewImmediate(view) }
            catch (_: IllegalArgumentException) { /* view was already detached */ }
        }
        browser?.destroy()
        created = false
        try { if (wakeLock?.isHeld == true) wakeLock?.release() }
        catch (_: RuntimeException) { /* lock was already released */ }
        wakeLock = null
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        removeOverlay()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    inner class OverlayBridge {
        @JavascriptInterface
        fun exitVR() {
            mainHandler.post { stopSelf() }
        }
    }

    companion object {
        private const val NOTIFICATION_ID = 4102
        private const val ACTION_EXIT = "com.onegayunicorn.vroverlay.EXIT"
    }
}
