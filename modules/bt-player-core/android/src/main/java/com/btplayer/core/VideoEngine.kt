// ─── ENGINE 2: Universal FFmpeg Decoder Engine (shared video player) ──────────
// NextRenderersFactory (nextlib) with EXTENSION_RENDERER_MODE_PREFER gives the
// bundled FFmpeg decoders priority over platform MediaCodec for every container
// BT Player plays locally (avi/wmv/flv/mkv/m2ts/vob/ogv + dts/ac3/wma/alac/…)
// while setEnableDecoderFallback keeps the platform path as safety net.

package com.btplayer.core

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import io.github.anilbeesetti.nextlib.media3ext.ffdecoder.NextRenderersFactory
import org.json.JSONArray
import org.json.JSONObject
import java.lang.ref.WeakReference

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
object VideoEngine {
  private const val TAG = "BtVideoEngine"
  var listener: ((Map<String, Any?>) -> Unit)? = null
  private var player: ExoPlayer? = null
  internal var boundView: WeakReference<BtVideoView>? = null
  private val mainHandler = Handler(Looper.getMainLooper())

  fun ensure(context: Context): ExoPlayer {
    player?.let { return it }
    val app = context.applicationContext
    val renderers = NextRenderersFactory(app)
      .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER)
      .setEnableDecoderFallback(true)
    val p = ExoPlayer.Builder(app, renderers)
      .setMediaSourceFactory(HybridMediaSourceFactory.create(app))
      .setHandleAudioBecomingNoisy(true)
      .build()
    p.addListener(object : Player.Listener {
      override fun onIsPlayingChanged(isPlaying: Boolean) = emitState()
      override fun onPlaybackStateChanged(state: Int) = emitState()
      override fun onTracksChanged(tracks: Tracks) = emitState()
      override fun onVideoSizeChanged(videoSize: VideoSize) = emitState()
      override fun onPlayerError(error: PlaybackException) {
        listener?.invoke(
          mapOf(
            "type" to "error",
            "message" to (error.message ?: "playback error"),
            "code" to error.errorCodeName
          )
        )
      }
    })
    player = p
    return p
  }

  fun emitState() {
    val p = player ?: return
    // media3 requires main-thread reads (verifyApplicationThread). Listener
    // events can flush on expo's AsyncFunctionQueue — crash-3.log showed
    // getCurrentPosition throwing there. Hop to main before touching the player.
    if (Looper.myLooper() != Looper.getMainLooper()) {
      mainHandler.post { emitState() }
      return
    }
    listener?.invoke(
      mapOf(
        "type" to "state",
        "positionMs" to p.currentPosition,
        "durationMs" to p.duration.coerceAtLeast(0L),
        "isPlaying" to p.isPlaying,
        "ended" to (p.playbackState == Player.STATE_ENDED),
        "videoWidth" to p.videoSize.width,
        "videoHeight" to p.videoSize.height,
        "videoRotationDegrees" to p.videoSize.unappliedRotationDegrees,
        "pixelWidthHeightRatio" to p.videoSize.pixelWidthHeightRatio
      )
    )
  }

  private fun safeUri(raw: String): Uri = when {
    raw.contains("://") -> Uri.parse(raw)
    raw.startsWith("/") -> Uri.fromFile(java.io.File(raw))
    else -> Uri.parse(raw)
  }

  fun open(context: Context, uri: String, autoplay: Boolean) {
    val p = ensure(context)
    p.setMediaItem(MediaItem.fromUri(safeUri(uri)))
    p.prepare()
    if (autoplay) p.play()
  }

  fun setRate(rate: Float) {
    try {
      player?.setPlaybackSpeed(rate.coerceIn(0.25f, 4.0f))
    } catch (t: Throwable) {
      Log.w(TAG, "setRate failed", t)
    }
  }

  fun play() = player?.play()
  fun pause() = player?.pause()
  fun seek(ms: Long) = player?.seekTo(ms)
  fun stop() {
    player?.stop()
    player?.clearMediaItems()
  }

  fun release() {
    try { player?.release() } catch (_: Throwable) {}
    player = null
    boundView = null
  }

  fun stateJson(): String {
    val p = player ?: return "{\"positionMs\":0,\"durationMs\":0,\"isPlaying\":false,\"ended\":false}"
    return JSONObject()
      .put("positionMs", p.currentPosition)
      .put("durationMs", p.duration.coerceAtLeast(0L))
      .put("isPlaying", p.isPlaying)
      .put("ended", p.playbackState == Player.STATE_ENDED)
      .toString()
  }

  /** ENGINE 2: all selectable audio/text/video groups for dual-audio .mkv etc. */
  fun tracksJson(): String {
    val p = player ?: return "[]"
    val out = JSONArray()
    try {
      for ((gi, group) in p.currentTracks.groups.withIndex()) {
        val type = when (group.type) {
          androidx.media3.common.C.TRACK_TYPE_AUDIO -> "AUDIO"
          androidx.media3.common.C.TRACK_TYPE_TEXT -> "TEXT"
          androidx.media3.common.C.TRACK_TYPE_VIDEO -> "VIDEO"
          else -> "OTHER"
        }
        val o = JSONObject()
          .put("groupIndex", gi)
          .put("type", type)
          .put("name", if (group.mediaTrackGroup.length > 0) group.mediaTrackGroup.getFormat(0).id else "")
          .put("selected", group.isSelected)
        val arr = JSONArray()
        val mtg = group.mediaTrackGroup
        val override = p.trackSelectionParameters.overrides[mtg]
        val selectedIdx = override?.trackIndices?.firstOrNull() ?: 0
        for (ti in 0 until mtg.length) {
          val fmt = mtg.getFormat(ti)
          arr.put(
            JSONObject()
              .put("trackIndex", ti)
              .put("label", fmt.label ?: fmt.language ?: "Track ${ti + 1}")
              .put("selected", ti == selectedIdx)
          )
        }
        o.put("tracks", arr)
        out.put(o)
      }
    } catch (t: Throwable) {
      Log.w(TAG, "tracksJson failed", t)
    }
    return out.toString()
  }

  fun selectAudioTrack(groupIndex: Int, trackIndex: Int) {
    val p = player ?: return
    try {
      val group = p.currentTracks.groups.getOrNull(groupIndex) ?: return
      val params = p.trackSelectionParameters.buildUpon()
      params.clearOverridesOfType(androidx.media3.common.C.TRACK_TYPE_AUDIO)
      params.setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, listOf(trackIndex)))
      p.trackSelectionParameters = params.build()
      emitState()
    } catch (t: Throwable) {
      Log.w(TAG, "selectAudioTrack failed", t)
    }
  }
}
