package org.himaya.domain

data class Finding(
    val title: String,
    val detail: String,
    val severity: String,
    val appName: String? = null,
    val packageName: String? = null,
    val riskScore: Int = 0,
    val scoreImpact: Int = 0
)

data class CheckResult(
    val checkId: String,
    val title: String,
    val summary: String,
    val findings: List<Finding>,
    val completedAtEpochMillis: Long = System.currentTimeMillis()
)

data class ScanReport(
    val generatedAtEpochMillis: Long,
    val score: Int,
    val checks: List<CheckResult>
) {
    companion object {
        fun create(checks: List<CheckResult>): ScanReport {
            val impact = checks.flatMap { it.findings }.sumOf { it.scoreImpact }
            return ScanReport(
                generatedAtEpochMillis = System.currentTimeMillis(),
                score = (100 - impact).coerceIn(0, 100),
                checks = checks
            )
        }
    }
}
