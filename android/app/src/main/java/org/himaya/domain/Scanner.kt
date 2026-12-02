package org.himaya.domain

import android.content.Context

interface Scanner {
    val id: String
    fun scan(context: Context): CheckResult
}
