package org.himaya.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.app.AppOpsManager
import android.content.Intent
import android.os.Build
import android.os.IBinder
import org.himaya.R
import org.himaya.presentation.MainActivity
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class PrivacyMonitorService : Service() {
    private lateinit var appOps: AppOpsManager
    private var watching = false
    private val listener = AppOpsManager.OnOpActiveChangedListener { op, _, packageName, active ->
        if (active && (op == AppOpsManager.OPSTR_CAMERA || op == AppOpsManager.OPSTR_RECORD_AUDIO)) {
            val sensor = if (op == AppOpsManager.OPSTR_CAMERA) "الكاميرا" else "الميكروفون"
            val time = SimpleDateFormat("HH:mm:ss", Locale.ROOT).format(Date())
            val message = "استخدام $sensor بواسطة $packageName — $time"
            val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
            synchronized(this) {
                val events = prefs.getString(KEY_EVENT_LOG, "").orEmpty()
                    .lines()
                    .filter { it.isNotBlank() }
                    .takeLast(19)
                    .toMutableList()
                events += message
                prefs.edit()
                    .putString(KEY_LAST_EVENT, message)
                    .putString(KEY_EVENT_LOG, events.joinToString("\n"))
                    .apply()
            }
            getSystemService(NotificationManager::class.java)
                .notify(NOTIFICATION_ID, notification(message))
        }
    }

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        startForeground(NOTIFICATION_ID, notification("الحارس يعمل؛ مراقبة AppOps أفضل جهد فقط."))
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(KEY_WATCHING, true).apply()
        appOps = getSystemService(APP_OPS_SERVICE) as AppOpsManager
        try {
            appOps.startWatchingActive(
                arrayOf(AppOpsManager.OPSTR_CAMERA, AppOpsManager.OPSTR_RECORD_AUDIO),
                listener
            )
            watching = true
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putBoolean(KEY_MONITORING, true)
                .apply()
            getSystemService(NotificationManager::class.java)
                .notify(NOTIFICATION_ID, notification("الحارس يعمل؛ لا يضمن Android مراقبة التطبيقات الأخرى."))
        } catch (error: SecurityException) {
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putBoolean(KEY_MONITORING, false)
                .putString(KEY_LAST_EVENT, "رفض Android مراقبة AppOps: ${error.message ?: "صلاحية غير متاحة"}")
                .apply()
            getSystemService(NotificationManager::class.java)
                .notify(NOTIFICATION_ID, notification("الحارس محدود: Android منع مراقبة استخدام التطبيقات الأخرى."))
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_STICKY

    override fun onDestroy() {
        if (watching) appOps.stopWatchingActive(listener)
        getSharedPreferences(PREFS, MODE_PRIVATE).edit()
            .putBoolean(KEY_WATCHING, false)
            .putBoolean(KEY_MONITORING, false)
            .apply()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "حارس الكاميرا والميكروفون",
                NotificationManager.IMPORTANCE_HIGH
            ).apply { description = "تنبيه عند رصد نشاط AppOps للكاميرا أو الميكروفون" }
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    private fun notification(message: String): Notification {
        val openApp = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("درع أمن طه")
                .setContentText(message)
                .setStyle(Notification.BigTextStyle().bigText(message))
                .setContentIntent(openApp)
                .setOngoing(true)
                .build()
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("درع أمن طه")
                .setContentText(message)
                .setContentIntent(openApp)
                .setOngoing(true)
                .build()
        }
    }

    companion object {
        const val PREFS = "privacy_monitor"
        const val KEY_WATCHING = "watching"
        const val KEY_MONITORING = "monitoring"
        const val KEY_LAST_EVENT = "last_event"
        const val KEY_EVENT_LOG = "event_log"
        private const val CHANNEL_ID = "privacy_monitor"
        private const val NOTIFICATION_ID = 412
    }
}
