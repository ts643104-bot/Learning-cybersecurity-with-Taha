package org.himaya.presentation

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import org.himaya.data.AccessibilityScanner
import org.himaya.data.BackgroundLocationScanner
import org.himaya.data.CameraMicGuardScanner
import org.himaya.data.DeviceAdminScanner
import org.himaya.data.DeviceChecksScanner
import org.himaya.data.NetworkPrivacyScanner
import org.himaya.data.NoLauncherAppsScanner
import org.himaya.data.RiskyPermissionsScanner
import org.himaya.data.SideloadedAppsScanner
import org.himaya.data.UserCertificatesScanner
import org.himaya.domain.CheckResult
import org.himaya.domain.ReportSerializer
import org.himaya.domain.ScanReport
import org.himaya.domain.Scanner
import org.himaya.service.PrivacyMonitorService
import java.util.concurrent.Executors

class MainActivity : Activity() {
    private val executor = Executors.newSingleThreadExecutor()
    private lateinit var resultsContainer: LinearLayout
    private lateinit var guardStatus: TextView
    private lateinit var scanButton: Button
    private lateinit var guardButton: Button
    private var report: ScanReport? = null
    private var exportAsJson = false

    private val scanners: List<Scanner> = listOf(
        AccessibilityScanner(),
        DeviceAdminScanner(),
        RiskyPermissionsScanner(),
        SideloadedAppsScanner(),
        NoLauncherAppsScanner(),
        UserCertificatesScanner(),
        BackgroundLocationScanner(),
        NetworkPrivacyScanner(),
        CameraMicGuardScanner(),
        DeviceChecksScanner()
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        renderShell()
        renderStatus()
    }

    override fun onDestroy() {
        executor.shutdown()
        super.onDestroy()
    }

    override fun onResume() {
        super.onResume()
        if (::guardButton.isInitialized) renderStatus()
    }

    private fun renderShell() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutDirection = View.LAYOUT_DIRECTION_RTL
            setBackgroundColor(0xFFF3F7FA.toInt())
            setPadding(dp(16), dp(12), dp(16), dp(12))
        }
        val scroll = ScrollView(this).apply {
            addView(root)
            isFillViewport = true
        }
        setContentView(scroll)
        root.addView(text("درع أمن طه", 26, 0xFF102A43.toInt(), true))
        root.addView(text("بإشراف المهندس طه سلطان · فحوص دفاعية محلية بلا تعديل للجهاز.", 15))

        scanButton = button("ابدأ الفحص") { runScan() }
        root.addView(scanButton, matchWrap())
        guardButton = button("تشغيل حارس الكاميرا والميكروفون") { toggleGuard() }
        root.addView(guardButton, matchWrap())
        root.addView(button("تصدير التقرير كنص") { export(false) }, matchWrap())
        root.addView(button("تصدير التقرير كـ JSON") { export(true) }, matchWrap())
        guardStatus = text("", 14, 0xFF6B4E00.toInt(), false)
        root.addView(guardStatus, matchWrap())
        resultsContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutDirection = View.LAYOUT_DIRECTION_RTL
        }
        root.addView(resultsContainer, matchWrap())
    }

    private fun renderStatus() {
        val prefs = getSharedPreferences(PrivacyMonitorService.PREFS, MODE_PRIVATE)
        val active = prefs.getBoolean(PrivacyMonitorService.KEY_WATCHING, false)
        guardButton.text = if (active) "إيقاف حارس الكاميرا والميكروفون" else "تشغيل حارس الكاميرا والميكروفون"
        val lastEvent = prefs.getString(PrivacyMonitorService.KEY_LAST_EVENT, null)
        guardStatus.text = lastEvent?.let { "حالة الحارس: $it" }.orEmpty()
    }

    private fun runScan() {
        scanButton.isEnabled = false
        scanButton.text = "جارٍ الفحص..."
        executor.execute {
            val checks = scanners.map { scanner ->
                try {
                    scanner.scan(applicationContext)
                } catch (error: Exception) {
                    CheckResult(
                        scanner.id,
                        scanner.javaClass.simpleName,
                        "تعذّر إكمال هذا الفحص: ${error.message ?: error.javaClass.simpleName}",
                        emptyList()
                    )
                }
            }
            val newReport = ScanReport.create(checks)
            runOnUiThread {
                report = newReport
                scanButton.isEnabled = true
                scanButton.text = "إعادة الفحص"
                renderReport(newReport)
            }
        }
    }

    private fun renderReport(report: ScanReport) {
        resultsContainer.removeAllViews()
        resultsContainer.addView(text("درجة الأمان: ${report.score}/100", 23, 0xFF087F8C.toInt(), true))
        resultsContainer.addView(text("الدرجة تقديرية، وتعكس النتائج التي أمكن قراءتها فقط.", 14))
        report.checks.forEach { check ->
            resultsContainer.addView(text(check.title, 19, 0xFF102A43.toInt(), true))
            resultsContainer.addView(text(check.summary, 14))
            check.findings.forEach { finding ->
                val label = buildString {
                    append("• ${finding.title}")
                    finding.appName?.let { append(" — $it") }
                    append("\n${finding.detail}")
                    finding.packageName?.let { append("\n$it") }
                    if (finding.riskScore > 0) append("\nخطورة التطبيق: ${finding.riskScore}/100")
                }
                resultsContainer.addView(text(label, 14, 0xFF263746.toInt(), false).apply {
                    setPadding(dp(10), dp(8), dp(10), dp(8))
                    setBackgroundColor(0xFFFFFFFF.toInt())
                }, matchWrap())
            }
        }
    }

    private fun toggleGuard() {
        val active = getSharedPreferences(PrivacyMonitorService.PREFS, MODE_PRIVATE)
            .getBoolean(PrivacyMonitorService.KEY_WATCHING, false)
        if (active) {
            stopService(Intent(this, PrivacyMonitorService::class.java))
            guardButton.text = "تشغيل حارس الكاميرا والميكروفون"
        } else if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS)
            Toast.makeText(this, "اسمح بالإشعارات لتشغيل الحارس", Toast.LENGTH_LONG).show()
        } else {
            startGuardService()
        }
    }

    private fun startGuardService() {
        val intent = Intent(this, PrivacyMonitorService::class.java)
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent) else startService(intent)
        guardButton.text = "إيقاف حارس الكاميرا والميكروفون"
        guardButton.postDelayed({ if (!isFinishing) renderStatus() }, 1_000)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode == REQUEST_NOTIFICATIONS && results.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            startGuardService()
        } else if (requestCode == REQUEST_NOTIFICATIONS) {
            Toast.makeText(this, "يلزم السماح بالإشعارات لعرض حالة الخدمة", Toast.LENGTH_LONG).show()
        }
    }

    private fun export(json: Boolean) {
        val current = report
        if (current == null) {
            Toast.makeText(this, "ابدأ الفحص أولًا لإنشاء تقرير", Toast.LENGTH_SHORT).show()
            return
        }
        exportAsJson = json
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = if (json) "application/json" else "text/plain"
            putExtra(Intent.EXTRA_TITLE, if (json) "himaya-report.json" else "himaya-report.txt")
        }
        startActivityForResult(intent, REQUEST_EXPORT)
    }

    @Deprecated("Handled for the Android 8+ document picker.")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQUEST_EXPORT || resultCode != RESULT_OK) return
        val uri: Uri = data?.data ?: return
        val current = report ?: return
        val body = if (exportAsJson) ReportSerializer.toJson(current) else ReportSerializer.toText(current)
        try {
            contentResolver.openOutputStream(uri)?.bufferedWriter(Charsets.UTF_8)?.use { it.write(body) }
                ?: error("تعذّر فتح ملف التصدير")
            Toast.makeText(this, "تم حفظ التقرير", Toast.LENGTH_SHORT).show()
        } catch (error: Exception) {
            Toast.makeText(this, "تعذّر حفظ التقرير: ${error.message}", Toast.LENGTH_LONG).show()
        }
    }

    private fun text(
        value: String,
        size: Int = 15,
        color: Int = 0xFF263746.toInt(),
        bold: Boolean = false
    ) = TextView(this).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(color)
        gravity = Gravity.RIGHT
        textDirection = View.TEXT_DIRECTION_RTL
        if (bold) setTypeface(typeface, android.graphics.Typeface.BOLD)
        setPadding(dp(4), dp(7), dp(4), dp(7))
    }

    private fun button(label: String, action: () -> Unit) =
        Button(this).apply {
            text = label
            setOnClickListener { action() }
        }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun matchWrap() = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT
    ).apply { bottomMargin = dp(6) }

    companion object {
        private const val REQUEST_EXPORT = 200
        private const val REQUEST_NOTIFICATIONS = 201
    }
}
