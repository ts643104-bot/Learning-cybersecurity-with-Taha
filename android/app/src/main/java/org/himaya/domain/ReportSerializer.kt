package org.himaya.domain

import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

object ReportSerializer {
    fun toJson(report: ScanReport): String {
        val root = JSONObject()
            .put("generatedAt", report.generatedAtEpochMillis)
            .put("securityScore", report.score)
        val checks = JSONArray()
        report.checks.forEach { check ->
            val findings = JSONArray()
            check.findings.forEach { finding ->
                findings.put(
                    JSONObject()
                        .put("title", finding.title)
                        .put("detail", finding.detail)
                        .put("severity", finding.severity)
                        .put("appName", finding.appName ?: JSONObject.NULL)
                        .put("packageName", finding.packageName ?: JSONObject.NULL)
                        .put("riskScore", finding.riskScore)
                        .put("scoreImpact", finding.scoreImpact)
                )
            }
            checks.put(
                JSONObject()
                    .put("id", check.checkId)
                    .put("title", check.title)
                    .put("summary", check.summary)
                    .put("completedAt", check.completedAtEpochMillis)
                    .put("findings", findings)
            )
        }
        return root.put("checks", checks).toString(2)
    }

    fun toText(report: ScanReport): String {
        val date = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.ROOT)
            .format(Date(report.generatedAtEpochMillis))
        return buildString {
            appendLine("درع أمن طه - تقرير فحص الجهاز")
            appendLine("بإشراف المهندس طه سلطان")
            appendLine("وقت الفحص: $date")
            appendLine("درجة الأمان: ${report.score}/100")
            report.checks.forEach { check ->
                appendLine()
                appendLine("## ${check.title}")
                appendLine(check.summary)
                check.findings.forEach { finding ->
                    append("- [${finding.severity}] ${finding.title}")
                    finding.appName?.let { append(" — $it") }
                    appendLine()
                    appendLine("  ${finding.detail}")
                    finding.packageName?.let { appendLine("  package: $it") }
                    if (finding.riskScore > 0) appendLine("  درجة خطورة التطبيق: ${finding.riskScore}/100")
                }
            }
            appendLine()
            appendLine("هذا التقرير للمعلومات فقط. لم يغيّر التطبيق إعدادات الجهاز أو تطبيقاته.")
        }
    }
}
