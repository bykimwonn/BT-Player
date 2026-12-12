package com.btplayer.core

import android.app.Activity
import android.app.AppOpsManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat

/**
 * HyperOS / stock-Android anti-kill checks and the "Fix Now" intents the
 * Settings → Anti-Kill Center opens.
 */
object AntiKillEngine {

  fun status(context: Context): Map<String, Any?> {
    val pm = context.getSystemService(PowerManager::class.java)
    val ignoringBattery = try {
      pm.isIgnoringBatteryOptimizations(context.packageName)
    } catch (_: Exception) {
      false
    }
    val notifications = NotificationManagerCompat.from(context).areNotificationsEnabled()
    val autostart = autostartStatus(context)
    return mapOf(
      "batteryOptimizationIgnored" to ignoringBattery,
      "notificationsEnabled" to notifications,
      "autostartStatus" to autostart,
      "isXiaomi" to isXiaomi()
    )
  }

  private fun isXiaomi(): Boolean {
    val brand = Build.MANUFACTURER?.lowercase() ?: ""
    val market = Build.BRAND?.lowercase() ?: ""
    return brand.contains("xiaomi") || brand.contains("redmi") || brand.contains("poco") ||
      market.contains("xiaomi") || market.contains("redmi")
  }

  /**
   * MIUI/HyperOS registers a custom AppOps "android:auto_start". On other ROMs
   * the op does not exist and we report "unknown" (surfaced as an unchecked
   * section in the UI rather than a fake grant).
   */
  private fun autostartStatus(context: Context): String {
    return try {
      val appOps = context.getSystemService(AppOpsManager::class.java)
      val mode = appOps.checkOpNoThrow("android:auto_start", android.os.Process.myUid(), context.packageName)
      when (mode) {
        AppOpsManager.MODE_ALLOWED -> "granted"
        AppOpsManager.MODE_ERRORED, AppOpsManager.MODE_IGNORED -> "denied"
        else -> "unknown"
      }
    } catch (_: Exception) {
      "unknown"
    }
  }

  private fun launch(activity: Activity?, intent: Intent) {
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    val target: Context = activity ?: return
    try {
      target.startActivity(intent)
    } catch (_: ActivityNotFoundException) {
      // Fall back to app details where the user can reach the same toggle.
      target.startActivity(
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${target.packageName}"))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      )
    }
  }

  fun openBatteryOptimization(activity: Activity?, context: Context) {
    val intent = try {
      Intent(
        Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
        Uri.parse("package:${context.packageName}")
      )
    } catch (_: Exception) {
      Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
    }
    launch(activity, intent)
  }

  fun openNotificationSettings(activity: Activity?) {
    launch(activity, Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(
      "android.provider.extra.APP_PACKAGE", activity?.packageName
    ))
  }

  fun openAutostartSettings(activity: Activity?, context: Context) {
    // MIUI / HyperOS autostart manager first, generic app-details fallback.
    val miui = Intent().apply {
      component = android.content.ComponentName(
        "com.miui.securitycenter",
        "com.miui.permcenter.autostart.AutoStartManagementActivity"
      )
    }
    try {
      launch(activity, miui)
    } catch (_: Exception) {
      launch(activity, Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}")))
    }
  }

  fun openBatterySaverSettings(activity: Activity?, context: Context) {
    // MIUI power center first, stock battery settings fallback.
    val miui = Intent().apply {
      component = android.content.ComponentName(
        "com.miui.powerkeeper",
        "com.miui.powercenter.PowerCenter"
      )
    }
    try {
      launch(activity, miui)
    } catch (_: Exception) {
      launch(activity, Intent(Settings.ACTION_BATTERY_SAVER_SETTINGS))
    }
  }
}
