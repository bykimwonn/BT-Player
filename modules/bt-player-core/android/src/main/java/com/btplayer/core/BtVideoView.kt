// ─── ENGINE 2 + ENGINE 6 surface: native media3 PlayerView hosted in RN ───────
// The view is a thin SurfaceView host; VideoEngine owns the ExoPlayer (FFmpeg
// renderers). Prop "active" binds/unbinds. Progress is streamed through module
// events (onVideoState) — no view-level JS event plumbing.

package com.btplayer.core

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Gravity
import android.view.LayoutInflater
import android.widget.FrameLayout
import androidx.media3.common.VideoSize
import androidx.media3.ui.PlayerView
import androidx.media3.ui.AspectRatioFrameLayout
import expo.modules.kotlin.AppContext
import kotlin.math.roundToInt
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
      ticker.postDelayed(this, 500L)
    }
  }

  init {
    addView(
      playerView,
      LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
    )
  }

  private enum class DisplayMode { FIT, CROP, ORIGINAL }
  private var displayMode = DisplayMode.FIT

  fun setFit(fit: String) {
    try {
      displayMode = when (fit.lowercase()) {
        "contain", "fit" -> DisplayMode.FIT
        "cover", "fill", "crop" -> DisplayMode.CROP
        "original", "100%" -> DisplayMode.ORIGINAL
        else -> DisplayMode.FIT
      }
      // FIT shows the whole frame; CROP fills while preserving its ratio.
      // ORIGINAL renders at decoder pixel dimensions, centered and unclipped
      // by scaling (the parent viewport may naturally show only part of it).
      playerView.resizeMode = if (displayMode == DisplayMode.CROP) {
        AspectRatioFrameLayout.RESIZE_MODE_ZOOM
      } else {
        AspectRatioFrameLayout.RESIZE_MODE_FIT
      }
      applyRotation()
    } catch (t: Throwable) {
      Log.w("BtVideoView", "setFit failed", t)
    }
  }

  private var manualRotationDeg = 0
  private var videoOrientation: VideoOrientation? = null
  private var displayAspectRatio: Float? = null

  /**
   * User rotation is additive to decoder-reported unapplied metadata rotation.
   * Setting this to zero therefore restores the original metadata orientation.
   */
  fun setRotationDeg(deg: Int) {
    manualRotationDeg = VideoOrientation.normalizeDegrees(deg)
    applyRotation()
  }

  /** Called by the shared engine; VideoSize is the sole automatic orientation source. */
  fun updateVideoSize(videoSize: VideoSize) {
    videoOrientation = if (videoSize.width <= 0 || videoSize.height <= 0) {
      null
    } else {
      VideoOrientation.from(videoSize)
    }
    applyRotation()
  }

  private fun applyRotation() {
    try {
      val orientation = videoOrientation
      val combinedRotation = orientation?.totalRotationDegrees(manualRotationDeg)
        ?: manualRotationDeg
      // Compute the displayed frame ratio from decoder dimensions and pixel
      // aspect ratio. PlayerView continues to size the renderer-reported output;
      // only unapplied metadata rotation (if any) and the user rotation are added
      // here, in one transform.
      displayAspectRatio = orientation?.displayAspectRatio(manualRotationDeg)
      val hasFrameGeometry = orientation == null || displayAspectRatio != null
      val w = width
      val h = height
      val lp = playerView.layoutParams as LayoutParams
      playerView.rotation = combinedRotation.toFloat()
      if (displayMode == DisplayMode.ORIGINAL && orientation != null && hasFrameGeometry) {
        val pixelRatio = orientation.pixelWidthHeightRatio.takeIf { it.isFinite() && it > 0f } ?: 1f
        lp.width = (orientation.width * pixelRatio).roundToInt().coerceAtLeast(1)
        lp.height = orientation.height.coerceAtLeast(1)
        lp.gravity = Gravity.CENTER
        playerView.layoutParams = lp
      } else if (
        (combinedRotation == 90 || combinedRotation == 270) &&
        hasFrameGeometry &&
        w > 0 &&
        h > 0
      ) {
        // The view is measured in the transposed host bounds, then one view
        // rotation restores the host's footprint. PlayerView FIT/ZOOM continues
        // to operate on the renderer-reported frame aspect ratio.
        lp.width = h
        lp.height = w
        lp.gravity = Gravity.CENTER
        playerView.layoutParams = lp
      } else {
        if (lp.width != LayoutParams.MATCH_PARENT || lp.height != LayoutParams.MATCH_PARENT || lp.gravity != Gravity.CENTER) {
          lp.width = LayoutParams.MATCH_PARENT
          lp.height = LayoutParams.MATCH_PARENT
          lp.gravity = Gravity.CENTER
          playerView.layoutParams = lp
        }
      }
      playerView.translationX = 0f
      playerView.translationY = 0f
      playerView.scaleX = 1f
      playerView.scaleY = 1f
    } catch (t: Throwable) {
      Log.w("BtVideoView", "applyRotation failed", t)
    }
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    applyRotation()
  }

  fun bind(active: Boolean) {
    try {
      if (active) {
        val engine = VideoEngine.ensure(context)
        playerView.player = engine
        VideoEngine.boundView = WeakReference(this)
        updateVideoSize(engine.videoSize)
        if (!ticker.hasCallbacks(tickRunnable)) ticker.post(tickRunnable)
      } else {
        playerView.player = null
        VideoEngine.boundView = null
        updateVideoSize(VideoSize.UNKNOWN)
        ticker.removeCallbacks(tickRunnable)
      }
    } catch (t: Throwable) {
      Log.w("BtVideoView", "bind failed", t)
    }
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    ticker.removeCallbacks(tickRunnable)
    if (VideoEngine.boundView?.get() === this) {
      VideoEngine.boundView = null
      updateVideoSize(VideoSize.UNKNOWN)
    }
    try { playerView.player = null } catch (_: Throwable) {}
  }
}

private typealias WeakReference = java.lang.ref.WeakReference<BtVideoView>
