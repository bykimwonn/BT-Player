// ─── ENGINE 6: Floating mini-window (Picture-in-Picture) ──────────────────────
// MainActivity.onUserLeaveHint() (injected by the config plugin) calls
// maybeEnter() — only when a video is actually active (JS sets setPiPContext).
// Aspect comes from the playing item: 16:9 movies / 9:16 reels. Native
// RemoteActions: Rewind 10s, Play/Pause, Next — routed to JS via onPipAction.

package com.btplayer.core

import android.app.Activity
import android.app.PendingIntent
import android.app.PictureInPictureParams
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.drawable.Icon
import android.os.Build
import android.util.Log
import android.util.Rational

object PiPHelper {
  private const val TAG = "BtPiP"
  @Volatile var active: Boolean = false
  @Volatile var aspectW: Int = 16
  @Volatile var aspectH: Int = 9
  var actionListener: ((String) -> Unit)? = null

  fun maybeEnter(activity: Activity?) {
    if (!active || activity == null || activity.isFinishing || activity.isDestroyed) return
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    try {
      // Honor the sensor orientation requested by the video (HUD rotate toggle)
      // by keeping the current orientation inside the PiP frame.
      val params = PictureInPictureParams.Builder()
        .setAspectRatio(Rational(aspectW, aspectH))
        .setActions(remoteActions(activity))
        .build()
      activity.enterPictureInPictureMode(params)
    } catch (t: Throwable) {
      Log.w(TAG, "enterPictureInPictureMode failed", t)
    }
  }

  private fun remoteActions(activity: Activity): List<android.app.RemoteAction> {
    fun pending(action: String, requestCode: Int): PendingIntent {
      val intent = Intent(activity, PiPActionReceiver::class.java).putExtra("pip_action", action)
      return PendingIntent.getBroadcast(
        activity, requestCode, intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    }
    return listOf(
      android.app.RemoteAction(
        Icon.createWithResource(activity, android.R.drawable.ic_media_rewind),
        "Rewind 10s", "Rewind 10 seconds", pending("rewind", 101)
      ),
      android.app.RemoteAction(
        Icon.createWithResource(activity, android.R.drawable.ic_media_pause),
        "Play/Pause", "Toggle playback", pending("toggle", 102)
      ),
      android.app.RemoteAction(
        Icon.createWithResource(activity, android.R.drawable.ic_media_next),
        "Next Video", "Play next video or reel", pending("next", 103)
      )
    )
  }
}

class PiPActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val action = intent.getStringExtra("pip_action") ?: return
    try {
      PiPHelper.actionListener?.invoke(action)
    } catch (t: Throwable) {
      Log.w("BtPiP", "action dispatch failed", t)
    }
  }
}
