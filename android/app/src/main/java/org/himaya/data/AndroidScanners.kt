package org.himaya.data

import android.Manifest
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.provider.Settings
import android.view.accessibility.AccessibilityManager
import org.himaya.domain.CheckResult
import org.himaya.domain.Finding
import org.himaya.domain.Scanner
import org.himaya.service.PrivacyMonitorService

private object Apps {
    fun installed(context: Context): List<PackageInfo> {
        val pm = context.packageManager
        return if (Build.VERSION.SDK_INT >= 33) {
            pm.getInstalledPackages(PackageManager.PackageInfoFlags.of(PackageManager.GET_PERMISSIONS.toLong()))
        } else {
            @Suppress("DEPRECATION")
            pm.getInstalledPackages(PackageManager.GET_PERMISSIONS)
        }
    }

    fun isUserApp(info: PackageInfo): Boolean =
        info.applicationInfo?.flags?.and(ApplicationInfo.FLAG_SYSTEM) == 0

    fun name(context: Context, packageName: String): String = try {
        val info = if (Build.VERSION.SDK_INT >= 33) {
            context.packageManager.getApplicationInfo(
                packageName,
                PackageManager.ApplicationInfoFlags.of(0)
            )
        } else {
            @Suppress("DEPRECATION")
            context.packageManager.getApplicationInfo(packageName, 0)
        }
        context.packageManager.getApplicationLabel(info).toString()
    } catch (_: PackageManager.NameNotFoundException) {
        packageName
    }

    fun grantedPermissions(info: PackageInfo): Set<String> {
        val permissions = info.requestedPermissions ?: return emptySet()
        val flags = info.requestedPermissionsFlags ?: return emptySet()
        return permissions.indices
            .filter { ((flags.getOrNull(it) ?: 0) and PackageInfo.REQUESTED_PERMISSION_GRANTED) != 0 }
            .map { permissions[it] }
            .toSet()
    }
}

private fun result(id: String, title: String, summary: String, findings: List<Finding>) =
    CheckResult(id, title, summary, findings)

class AccessibilityScanner : Scanner {
    override val id = "accessibility"
    override fun scan(context: Context): CheckResult {
        val manager = context.getSystemService(Context.ACCESSIBILITY_SERVICE) as AccessibilityManager
        val services = manager.getEnabledAccessibilityServiceList(-1)
        val findings = services.map { service ->
            val pkg = service.resolveInfo.serviceInfo.packageName
            Finding(
                title = "خدمة إمكانية وصول مفعّلة",
                detail = "الخدمة: ${service.resolveInfo.loadLabel(context.packageManager)}. راجع سبب حاجتها للوصول إلى محتوى الشاشة.",
                severity = "تحذير",
                appName = Apps.name(context, pkg),
                packageName = pkg,
                riskScore = 35,
                scoreImpact = 10
            )
        }
        return result(
            id, "خدمات إمكانية الوصول",
            if (findings.isEmpty()) "لم تُعثر على خدمات إمكانية وصول مفعّلة." else "عدد الخدمات المفعّلة: ${findings.size}.",
            findings
        )
    }
}

class DeviceAdminScanner : Scanner {
    override val id = "device_admin"
    override fun scan(context: Context): CheckResult {
        val manager = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        val findings = manager.activeAdmins.orEmpty().map { component ->
            val pkg = component.packageName
            Finding(
                "تطبيق لديه صلاحية مسؤول الجهاز",
                "المكوّن النشط: ${component.className}. قد تكون الصلاحية مشروعة؛ تحقّق من هوية التطبيق.",
                "تحذير",
                Apps.name(context, pkg),
                pkg,
                riskScore = 30,
                scoreImpact = 8
            )
        }
        return result(
            id, "مسؤولو الجهاز",
            if (findings.isEmpty()) "لا توجد تطبيقات مسؤول جهاز نشطة." else "عدد مسؤولي الجهاز النشطين: ${findings.size}.",
            findings
        )
    }
}

class RiskyPermissionsScanner : Scanner {
    override val id = "risky_permissions"
    override fun scan(context: Context): CheckResult {
        val camera = Manifest.permission.CAMERA
        val mic = Manifest.permission.RECORD_AUDIO
        val locations = setOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        val sms = setOf(Manifest.permission.READ_SMS, Manifest.permission.RECEIVE_SMS)
        val findings = Apps.installed(context)
            .filter { it.packageName != context.packageName }
            .flatMap { info ->
                val granted = Apps.grantedPermissions(info)
                val hasCamera = camera in granted
                val combinations = mutableListOf<Triple<String, Int, String>>()
                if (hasCamera && mic in granted && granted.any { it in locations }) {
                    combinations += Triple("كاميرا + ميكروفون + موقع", 60, "وصول متزامن إلى الكاميرا والميكروفون والموقع.")
                }
                if (hasCamera && granted.any { it in sms }) {
                    combinations += Triple("رسائل SMS + كاميرا", 45, "وصول متزامن إلى الرسائل النصية والكاميرا.")
                }
                combinations.map { (title, risk, detail) ->
                    Finding(title, detail, "مرتفع", Apps.name(context, info.packageName), info.packageName, risk, risk / 5)
                }
            }
        return result(
            id, "تركيبات الصلاحيات الخطرة",
            if (findings.isEmpty()) "لم تُكتشف التركيبات المحددة بين الصلاحيات الممنوحة." else "تُعرض التطبيقات التي مُنحت صلاحيات التركيبة، لا التطبيقات التي طلبتها فقط.",
            findings
        )
    }
}

class SideloadedAppsScanner : Scanner {
    override val id = "sideloaded_apps"
    override fun scan(context: Context): CheckResult {
        val pm = context.packageManager
        val findings = Apps.installed(context).filter { Apps.isUserApp(it) }.mapNotNull { info ->
            val installer = try {
                if (Build.VERSION.SDK_INT >= 30) {
                    pm.getInstallSourceInfo(info.packageName).installingPackageName
                } else {
                    @Suppress("DEPRECATION")
                    pm.getInstallerPackageName(info.packageName)
                }
            } catch (_: PackageManager.NameNotFoundException) {
                null
            }
            if (installer == "com.android.vending") return@mapNotNull null
            val knownSource = installer != null
            Finding(
                if (knownSource) "مصدر التثبيت ليس Google Play" else "مصدر التثبيت غير معروف",
                if (knownSource) {
                    "المثبّت المسجّل: $installer. قد يكون هذا متجرًا بديلًا موثوقًا؛ تحقّق يدويًا من المصدر."
                } else {
                    "لم يوفّر النظام مصدر تثبيت موثوقًا لهذا التطبيق؛ تعذّر تحديد ما إذا كان قد ثُبّت من Google Play."
                },
                if (knownSource) "تحقّق" else "غير معروف",
                Apps.name(context, info.packageName),
                info.packageName,
                riskScore = if (knownSource) 30 else 0,
                scoreImpact = if (knownSource) 4 else 0
            )
        }
        return result(
            id, "مصادر تثبيت التطبيقات",
            "تُعرض التطبيقات التي سجّل النظام لها مثبّتًا غير Google Play. المصدر المفقود لا يُصنّف تلقائيًا كتحميل جانبي.",
            findings
        )
    }
}

class NoLauncherAppsScanner : Scanner {
    override val id = "no_launcher_apps"
    override fun scan(context: Context): CheckResult {
        val findings = Apps.installed(context)
            .filter { Apps.isUserApp(it) && it.packageName != context.packageName }
            .filter { context.packageManager.getLaunchIntentForPackage(it.packageName) == null }
            .map { info ->
                Finding(
                    "تطبيق بلا أيقونة تشغيل",
                    "قد يكون مكوّنًا مساعدًا أو تطبيقًا مخفيًا؛ عدم وجود أيقونة وحده لا يثبت الضرر.",
                    "تحقّق",
                    Apps.name(context, info.packageName),
                    info.packageName,
                    riskScore = 20,
                    scoreImpact = 3
                )
            }
        return result(
            id, "التطبيقات بلا أيقونة",
            if (findings.isEmpty()) "لم يُعثر على تطبيقات مستخدم بلا أيقونة تشغيل." else "عدد التطبيقات: ${findings.size}. قد تكون بعض النتائج مكوّنات مشروعة.",
            findings
        )
    }
}

class UserCertificatesScanner : Scanner {
    override val id = "user_certificates"
    override fun scan(context: Context): CheckResult = result(
        id,
        "شهادات CA التي ثبّتها المستخدم",
        "يتعذّر على تطبيق عادي تعداد مخزن شهادات النظام. افتح إعدادات الأمان ثم «التشفير وبيانات الاعتماد» وراجع «بيانات اعتماد المستخدم» يدويًا.",
        listOf(
            Finding(
                "يلزم فحص يدوي",
                "Android لا يتيح لتطبيق عادي قراءة قائمة شهادات CA التي ثبّتها المستخدم. لم تُفحص الشهادات.",
                "معلومة",
                scoreImpact = 0
            )
        )
    )
}

class BackgroundLocationScanner : Scanner {
    override val id = "background_location"
    override fun scan(context: Context): CheckResult {
        val findings = Apps.installed(context)
            .filter { it.packageName != context.packageName }
            .filter { Manifest.permission.ACCESS_BACKGROUND_LOCATION in Apps.grantedPermissions(it) }
            .map {
                Finding(
                    "صلاحية الموقع في الخلفية ممنوحة",
                    "راجع إعداد الموقع في الخلفية من إعدادات Android للتأكد من أن الوصول ضروري.",
                    "تحذير",
                    Apps.name(context, it.packageName),
                    it.packageName,
                    riskScore = 25,
                    scoreImpact = 5
                )
            }
        return result(
            id, "الوصول إلى الموقع في الخلفية",
            if (findings.isEmpty()) "لم يُعثر على تطبيقات بصلاحية الموقع في الخلفية ممنوحة." else "عدد التطبيقات: ${findings.size}.",
            findings
        )
    }
}

class NetworkPrivacyScanner : Scanner {
    override val id = "network_privacy"
    override fun scan(context: Context): CheckResult {
        val findings = mutableListOf<Finding>()
        val connectivity = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val vpnActive = connectivity.allNetworks.any { network ->
            connectivity.getNetworkCapabilities(network)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
        }
        findings += Finding(
            if (vpnActive) "اتصال VPN نشط" else "لا يظهر اتصال VPN نشط",
            "هذه قراءة لحالة الشبكة التي يعرضها Android لهذا التطبيق؛ لا تتحقق من موثوقية مزوّد VPN.",
            "معلومة",
            scoreImpact = 0
        )

        val proxy = Settings.Global.getString(context.contentResolver, Settings.Global.HTTP_PROXY)
        if (!proxy.isNullOrBlank()) {
            findings += Finding(
                "إعداد وكيل شبكة موجود",
                "القيمة: $proxy. تحقّق من أن إعداد الوكيل معروف لك.",
                "تحقّق",
                scoreImpact = 2
            )
        }

        val mode = Settings.Global.getString(context.contentResolver, "private_dns_mode")
        val specifier = Settings.Global.getString(context.contentResolver, "private_dns_specifier")
        val dnsDetail = when (mode) {
            "hostname" -> "اسم مضيف DNS الخاص: ${specifier.orEmpty()}."
            "off" -> "وضع DNS الخاص متوقف حسب الإعداد الظاهر."
            else -> "الوضع الظاهر: ${mode ?: "افتراضي/غير متاح"}."
        }
        findings += Finding("إعداد DNS الخاص", dnsDetail, "معلومة", scoreImpact = 0)
        return result(id, "VPN والوكيل وDNS الخاص", "معلومات إعداد الشبكة الحالية.", findings)
    }
}

class DeviceChecksScanner : Scanner {
    override val id = "device_checks"
    override fun scan(context: Context): CheckResult {
        val findings = mutableListOf<Finding>()
        val keyguard = context.getSystemService(Context.KEYGUARD_SERVICE) as android.app.KeyguardManager
        val secure = keyguard.isDeviceSecure
        findings += Finding(
            if (secure) "قفل شاشة آمن مفعّل" else "لا يظهر قفل شاشة آمن",
            if (secure) "يتطلب الجهاز بيانات اعتماد آمنة لفتح القفل." else "يُنصح بإعداد PIN أو كلمة مرور أو نمط آمن.",
            if (secure) "سليم" else "تحذير",
            scoreImpact = if (secure) 0 else 15
        )

        val adb = Settings.Global.getInt(context.contentResolver, Settings.Global.ADB_ENABLED, 0) == 1
        findings += Finding(
            if (adb) "تصحيح USB مفعّل" else "تصحيح USB غير مفعّل",
            if (adb) "أوقفه من خيارات المطوّر إذا لم تكن تحتاجه." else "إعداد تصحيح USB غير مفعّل.",
            if (adb) "تحذير" else "سليم",
            scoreImpact = if (adb) 8 else 0
        )

        val patch = Build.VERSION.SECURITY_PATCH
        findings += Finding(
            "تاريخ تصحيح الأمان",
            if (patch.isNullOrBlank()) "لم يوفّر النظام تاريخ تصحيح الأمان." else "آخر تصحيح أمان معلن: $patch. قارن التاريخ بتحديثات الشركة المصنّعة.",
            if (patch.isNullOrBlank()) "غير متاح" else "معلومة",
            scoreImpact = 0
        )

        val encryptionStatus = (context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager)
            .storageEncryptionStatus
        val encrypted = encryptionStatus == DevicePolicyManager.ENCRYPTION_STATUS_ACTIVE
        findings += Finding(
            if (encrypted) "تشفير التخزين نشط" else "حالة التشفير غير مؤكدة",
            when (encryptionStatus) {
                DevicePolicyManager.ENCRYPTION_STATUS_ACTIVE -> "النظام يبلغ أن تشفير التخزين نشط."
                DevicePolicyManager.ENCRYPTION_STATUS_INACTIVE -> "النظام يبلغ أن تشفير التخزين غير نشط."
                else -> "تعذّر تأكيد حالة التشفير من واجهة Android المتاحة."
            },
            if (encrypted) "سليم" else "تحقّق",
            scoreImpact = if (encryptionStatus == DevicePolicyManager.ENCRYPTION_STATUS_INACTIVE) 15 else 0
        )
        return result(id, "فحوص الجهاز", "قراءات من إعدادات النظام؛ لم يتم تغيير أي إعداد.", findings)
    }
}

class CameraMicGuardScanner : Scanner {
    override val id = "camera_mic_guard"
    override fun scan(context: Context): CheckResult {
        val prefs = context.getSharedPreferences(PrivacyMonitorService.PREFS, Context.MODE_PRIVATE)
        val serviceRunning = prefs.getBoolean(PrivacyMonitorService.KEY_WATCHING, false)
        val monitoring = prefs.getBoolean(PrivacyMonitorService.KEY_MONITORING, false)
        val eventLog = prefs
            .getString(PrivacyMonitorService.KEY_EVENT_LOG, "")
            .orEmpty()
        val findings = mutableListOf(
            Finding(
                when {
                    !serviceRunning -> "الحارس متوقف"
                    monitoring -> "خدمة مراقبة AppOps تعمل"
                    else -> "الخدمة تعمل لكن مراقبة AppOps غير متاحة"
                },
                when {
                    !serviceRunning -> "شغّل الحارس من الواجهة إذا أردت تجربة مراقبة AppOps."
                    monitoring -> "تم الاشتراك في أحداث Android؛ قد تظل بعض أنواع الاستخدام غير مرئية."
                    else -> "Android لم يسمح بالاشتراك في أحداث AppOps للتطبيقات الأخرى."
                },
                "معلومة",
                scoreImpact = 0
            ),
            Finding(
                "قيود Android",
                "مؤشرات الخصوصية في النظام هي المرجع الموثوق. لا يضمن هذا التطبيق التقاط كل استخدام للكاميرا أو الميكروفون.",
                "معلومة",
                scoreImpact = 0
            )
        )
        if (eventLog.isNotBlank()) {
            findings += Finding(
                "أحداث الكاميرا والميكروفون المرصودة",
                eventLog,
                "سجل محلي",
                scoreImpact = 0
            )
        }
        return result(
            id,
            "حارس الكاميرا والميكروفون",
            "تعمل المراقبة بأفضل جهد عبر AppOps أثناء تشغيل الخدمة. Android قد يمنع التطبيقات العادية من مراقبة استخدام تطبيقات أخرى؛ تحقق من حالة الخدمة والإشعار قبل الاعتماد عليها.",
            findings
        )
    }
}
