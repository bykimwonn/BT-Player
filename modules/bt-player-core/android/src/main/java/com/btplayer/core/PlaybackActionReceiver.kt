package com.btplayer.core

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper

/**
 * Notification action buttons (play/pause, next, previous) are delivered here
 * and forwarded to the running [BTPlaybackService].
 */
class PlaybackActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val service = BTPlaybackService.instance ?: return
    val handler = Handler(Looper.getMainLooper())
    handler.post {
      when (intent.action) {
        ACTION_PLAY_PAUSE -> {
          if (service.getState()["playing"] == true) service.pause() else service.play()
        }
        ACTION_NEXT -> service.next()
        ACTION_PREVIOUS -> service.previous()
      }
    }
  }

  companion object {
    const val ACTION_PLAY_PAUSE = "com.btplayer.core.PLAY_PAUSE"
    const val ACTION_NEXT = "com.btplayer.core.NEXT"
    const val ACTION_PREVIOUS = "com.btplayer.core.PREVIOUS"
  }
}
