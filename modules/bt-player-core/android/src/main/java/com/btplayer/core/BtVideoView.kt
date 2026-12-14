// ─── ENGINE 2 + ENGINE 6 surface: native media3 PlayerView hosted in RN ───────
// The view is a thin SurfaceView host; VideoEngine owns the ExoPlayer (FFmpeg
// renderers). Prop "active" binds/unbinds. Progress is streamed through module
// events (onVideoState) — no view-level JS event plumbing.

package com.btplayer.core

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.LayoutInflater
import android.widget.FrameLayout
import androidx.media3.ui.PlayerView
import androidx.media3.ui.AspectRatioFrameLayout
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
class BtVideoView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  // Inflate the layout XML so PlayerView is built on a TextureView
  // (app:surface_type="texture_view"). A SurfaceView would punch through the
  // window and break under the theater's animated transforms — audio plays,
  // picture vanishes. Fall back to a stock SurfaceView PlayerView if the
  // layout resource is missing so playback never dies.
  private val playerView: PlayerView = try {
    LayoutInflater.from(context)
      .inflate(R.layout.bt_video_player_view, this, false) as PlayerView
  } catch (t: Throwable) {
    Log.w("BtVideoView", "layout inflate failed, using stock PlayerView", t)
    PlayerView(context).apply {
      useController = false
      setShowBuffering(PlayerView.SHOW_BUFFERING_ALWAYS)
    }
  }
  private val ticker = Handler(Looper.getMainLooper())
  private val tickRunnable = object : Runnable {
    override fun run() {
      VideoEngine.emitState()
      ticker.postDelayed(this, 250L)
    }
  }

  init {
    addView(
      playerView,
      LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
    )
  }

  fun setFit(fit: String) {
    try {
      playerView.resizeMode =
        if (fit == "cover") AspectRatioFrameLayout.RESIZE_MODE_ZOOM else AspectRatioFrameLayout.RESIZE_MODE_FIT
    } catch (t: Throwable) {
      Log.w("BtVideoView", "setFit failed", t)
    }
  }

  fun bind(active: Boolean) {
    try {
      if (active) {
        val engine = VideoEngine.ensure(context)
        playerView.player = engine
        VideoEngine.boundView = WeakReference(this)
        if (!ticker.hasCallbacks(tickRunnable)) ticker.post(tickRunnable)
      } else {
        playerView.player = null
        VideoEngine.boundView = null
        ticker.removeCallbacks(tickRunnable)
      }
    } catch (t: Throwable) {
      Log.w("BtVideoView", "bind failed", t)
    }
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    ticker.removeCallbacks(tickRunnable)
    try { playerView.player = null } catch (_: Throwable) {}
  }
}

private typealias WeakReference = java.lang.ref.WeakReference<BtVideoView>
