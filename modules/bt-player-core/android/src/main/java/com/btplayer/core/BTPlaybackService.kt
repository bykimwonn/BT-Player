package com.btplayer.core

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Binder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import android.content.pm.ServiceInfo
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.MediaStyleNotificationHelper
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.exoplayer.drm.DrmSessionManagerProvider
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import android.util.Log
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/**
 * Persistent MediaSessionService hosting the unified audio engine.
 *
 * - Single ExoPlayer playlist fed from JS (dual queues live in JS: AudioQueueManager
 *   feeds this service and the app UI controls audio).
 * - Equal-power crossfade across the gapless boundary (single-player volume envelope).
 * - Native A-B loop and sleep timer that keep working while the app is backgrounded.
 * - Notification actions are routed through [PlaybackActionReceiver].
 */
@OptIn(UnstableApi::class)
class BTPlaybackService : MediaSessionService() {

  interface Listener {
    fun onPlaybackState(state: Map<String, Any?>)
    fun onTrackChanged(item: Map<String, Any?>)
    fun onMediaError(message: String)
    fun onSleepTimerExpired()
    fun onAudioSessionReady(sessionId: Int)
  }

  inner class LocalBinder : Binder() {
    fun getService(): BTPlaybackService = this@BTPlaybackService
  }

  private val binder = LocalBinder()
  private val mainHandler = Handler(Looper.getMainLooper())

  private var player: ExoPlayer? = null
  /** Mutable mirror of the app-owned queue; Media3 Player exposes no mutable mediaItems list. */
  private var queueItems: MutableList<MediaItem> = mutableListOf()
  private var mediaSession: MediaSession? = null

  private var crossfadeMs: Int = 0
  private var fadeInActive: Boolean = false
  private var lastTransitionAt: Long = 0L

  var abLoopA: Long? = null
  var abLoopB: Long? = null

  private var sleepAtMs: Long? = null
  private val sleepRunnable = Runnable {
    player?.playWhenReady = false
    sleepAtMs = null
    listener?.onSleepTimerExpired()
    emitState()
  }

  private var tickerTick: Long = 0L
  private val ticker = object : Runnable {
    override fun run() {
      val p = player ?: return
      if (!p.isPlaying) return
      applyCrossfade()
      checkAbLoop()
      tickerTick++
      if (tickerTick % 2 == 0L) emitState()
      mainHandler.postDelayed(this, TICK_MS)
    }
  }

  private val playerListener = object : Player.Listener {
    override fun onIsPlayingChanged(isPlaying: Boolean) {
      if (isPlaying) {
        mainHandler.removeCallbacks(ticker)
        tickerTick = 0
        mainHandler.postDelayed(ticker, TICK_MS)
        // ExoPlayer assigns its audio session lazily — publish it shortly after
        // playback starts so JS can attach the DSP chain to the exact session.
        mainHandler.postDelayed({
          val id = player?.audioSessionId ?: 0
          if (id != 0 && id != C.AUDIO_SESSION_ID_UNSET) {
            listener?.onAudioSessionReady(id)
          }
        }, 400L)
      } else {
        mainHandler.removeCallbacks(ticker)
        player?.volume = 1f
      }
      emitState()
    }

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
      if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED && mediaItem != null) {
        // Manual seek inside the same item — keep fade state.
      } else if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO) {
        fadeInActive = crossfadeMs > 0
        lastTransitionAt = System.currentTimeMillis()
      }
      emitTrack()
      emitState()
    }

    override fun onPlaybackStateChanged(playbackState: Int) {
      emitState()
    }

    override fun onPlayerError(error: PlaybackException) {
      listener?.onMediaError(error.errorCodeName + ": " + (error.message ?: "playback error"))
      emitState()
    }

    override fun onShuffleModeEnabledChanged(shuffleEnabled: Boolean) = emitState()

    override fun onRepeatModeChanged(repeatMode: Int) = emitState()
  }

  override fun onCreate() {
    super.onCreate()
    instance = this
    val audioAttributes = AudioAttributes.Builder()
      .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
      .setUsage(C.USAGE_MEDIA)
      .build()

    // Module 2: 500 MB SimpleCache — http(s) sources are cached for offline
    // replay; local content/file sources bypass the cache (never copied in).
    val mediaCache = try {
      synchronized(BTPlaybackService::class.java) {
        sharedCache ?: SimpleCache(
          File(cacheDir, "bt_media_cache"),
          LeastRecentlyUsedCacheEvictor(500L * 1024L * 1024L),
          StandaloneDatabaseProvider(this)
        ).also { sharedCache = it }
      }
    } catch (t: Throwable) {
      Log.w("BtPlayback", "media cache unavailable", t)
      null
    }

    val audioOnlyTracks = DefaultTrackSelector(this).apply {
      parameters = buildUponParameters()
        .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, true)
        .build()
    }
    val exoBuilder = ExoPlayer.Builder(this)
      .setTrackSelector(audioOnlyTracks)
      .setAudioAttributes(audioAttributes, true)
      .setHandleAudioBecomingNoisy(true)
      .setWakeMode(C.WAKE_MODE_NETWORK)
    if (mediaCache != null) {
      exoBuilder.setMediaSourceFactory(HybridMediaSourceFactory(this, mediaCache))
    }
    val exo = exoBuilder.build()
    exo.addListener(playerListener)
    player = exo

    mediaSession = MediaSession.Builder(this, exo)
      .setId(BT_PLAYER_SESSION_ID)
      .setCallback(object : MediaSession.Callback {
        // Default callback forwards media-button / Bluetooth / Auto events to the player.
      })
      .build()
    addSession(mediaSession!!)

    createNotificationChannel()
  }

  override fun onBind(intent: Intent?): IBinder {
    super.onBind(intent)
    return binder
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? =
    mediaSession

  override fun onUpdateNotification(session: MediaSession, startInForegroundRequired: Boolean) {
    val notification = try {
      buildNotification(session)
    } catch (e: Throwable) {
      Log.w("BtPlayback", "notification build failed", e)
      null
    } ?: return
    if (startInForegroundRequired) {
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          ServiceCompat.startForeground(
            this,
            NOTIFICATION_ID,
            notification,
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
          )
        } else {
          startForeground(NOTIFICATION_ID, notification)
        }
      } catch (_: Exception) {
        // Already in foreground or the system refused — notification still posted below.
        notificationManager().notify(NOTIFICATION_ID, notification)
      }
    } else {
      notificationManager().notify(NOTIFICATION_ID, notification)
    }
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    // stopWithTask=false — keep media alive when the task is swiped away.
    if (player?.isPlaying != true) {
      stopSelf()
    }
  }

  override fun onDestroy() {
    mainHandler.removeCallbacksAndMessages(null)
    DspEngine.instance?.release()
    VisualizerBridge.instance?.stop()
    mediaSession?.run {
      player.playWhenReady = false
      release()
    }
    mediaSession = null
    player?.release()
    player = null
    if (instance === this) instance = null
    super.onDestroy()
  }

  // region JS-facing control surface

  fun play() {
    player?.playWhenReady = true
    fadeInActive = crossfadeMs > 0 && (player?.currentMediaItemIndex ?: 0) > 0
    emitState()
  }

  fun pause() {
    player?.playWhenReady = false
    emitState()
  }

  fun seekTo(positionMs: Double) {
    player?.seekTo(positionMs.toLong())
    emitState()
  }

  fun next() {
    if (player?.hasNextMediaItem() == true) player?.seekToNextMediaItem()
    emitState()
  }

  fun previous() {
    val p = player ?: return
    if (p.currentPosition > 3_000 || !p.hasPreviousMediaItem()) {
      p.seekTo(0)
    } else {
      p.seekToPreviousMediaItem()
    }
    emitState()
  }

  /** [itemsJson] is a JSON array of {id, uri, title, artist, durationMs}. */
  fun setQueue(itemsJson: String, startIndex: Int, startPositionMs: Double) {
    val p = player ?: return
    val arr = try {
      JSONArray(itemsJson)
    } catch (e: Throwable) {
      Log.w("BtPlayback", "setQueue: malformed items JSON", e)
      listener?.onMediaError("setQueue: malformed items JSON")
      return
    }
    val items = ArrayList<MediaItem>(arr.length())
    for (i in 0 until arr.length()) {
      val o = arr.getJSONObject(i)
      val meta = MediaMetadata.Builder()
        .setTitle(o.optString("title", null))
        .setArtist(o.optString("artist", null))
        .build()
      items.add(
        MediaItem.Builder()
          .setUri(safeUri(o.getString("uri")))
          .setMediaId(o.optString("id", o.getString("uri")))
          .setMediaMetadata(meta)
          .build()
      )
    }
    queueItems = items.toMutableList()
    p.setMediaItems(items, startIndex.coerceIn(0, (items.size - 1).coerceAtLeast(0)), startPositionMs.toLong())
    p.prepare()
    fadeInActive = false
    emitTrack()
    emitState()
  }

  /** Remove one queue entry while preserving the current track position. */
  fun removeQueueItem(index: Int) {
    val p = player ?: return
    val items = queueItems.toMutableList()
    if (index < 0 || index >= items.size) return
    if (items.size == 1) {
      p.stop()
      p.clearMediaItems()
      queueItems.clear()
      emitTrack()
      emitState()
      return
    }
    val currentIdx = p.currentMediaItemIndex
    val wasReady = p.playWhenReady
    val pos = p.currentPosition
    items.removeAt(index)
    queueItems = items.toMutableList()
    val newIndex =
      if (index < currentIdx) currentIdx - 1 else currentIdx.coerceAtMost(items.size - 1)
    val resumeMs = if (index == currentIdx) 0L else pos
    p.setMediaItems(items, newIndex, resumeMs)
    p.prepare()
    p.playWhenReady = wasReady
    emitTrack()
    emitState()
  }

  fun setShuffle(enabled: Boolean) {
    player?.shuffleModeEnabled = enabled
    emitState()
  }

  fun setRepeatMode(mode: Int) {
    player?.repeatMode = when (mode) {
      1 -> Player.REPEAT_MODE_ALL
      2 -> Player.REPEAT_MODE_ONE
      else -> Player.REPEAT_MODE_OFF
    }
    emitState()
  }

  fun setCrossfadeSeconds(seconds: Double) {
    crossfadeMs = (seconds * 1000).toInt().coerceIn(0, 12_000)
    if (crossfadeMs == 0) player?.volume = 1f
    emitState()
  }

  fun setSleepTimer(seconds: Int) {
    mainHandler.removeCallbacks(sleepRunnable)
    if (seconds <= 0) {
      sleepAtMs = null
    } else {
      sleepAtMs = System.currentTimeMillis() + seconds * 1000L
      mainHandler.postDelayed(sleepRunnable, seconds * 1000L)
    }
    emitState()
  }

  fun setABLoop(aMs: Double, bMs: Double) {
    abLoopA = aMs.toLong()
    abLoopB = bMs.toLong()
  }

  fun clearABLoop() {
    abLoopA = null
    abLoopB = null
  }

  fun getState(): Map<String, Any?> {
    val p = player
    return mapOf(
      "playing" to (p?.isPlaying == true),
      "positionMs" to (p?.currentPosition ?: 0L).toDouble(),
      "durationMs" to (p?.duration?.takeIf { it > 0 } ?: 0L).toDouble(),
      "index" to (p?.currentMediaItemIndex ?: -1),
      "queueSize" to (p?.mediaItemCount ?: 0),
      "hasNext" to (p?.hasNextMediaItem() ?: false),
      "hasPrev" to (p?.hasPreviousMediaItem() ?: false),
      "shuffle" to (p?.shuffleModeEnabled ?: false),
      "repeatMode" to (p?.repeatMode ?: Player.REPEAT_MODE_OFF),
      "crossfadeMs" to crossfadeMs,
      "sleepRemainingMs" to sleepRemainingMs().toDouble(),
      "abLoopA" to (abLoopA?.toDouble() ?: -1.0),
      "abLoopB" to (abLoopB?.toDouble() ?: -1.0)
    )
  }

  fun getAudioSessionId(): Int = player?.audioSessionId ?: 0

  fun getCurrentTrack(): Map<String, Any?>? {
    val item = player?.currentMediaItem ?: return null
    return mapOf(
      "id" to item.mediaId,
      "uri" to (item.localConfiguration?.uri?.toString() ?: ""),
      "title" to (item.mediaMetadata.title ?: ""),
      "artist" to (item.mediaMetadata.artist ?: ""),
      "durationMs" to (player?.duration?.takeIf { it > 0 } ?: 0L).toDouble(),
      "index" to (player?.currentMediaItemIndex ?: 0)
    )
  }

  fun setVolumePercent(percent: Double) {
    // 0–100% maps to the AudioManager music stream; 100–150% drives the
    // LoudnessEnhancer inside DspEngine (setVolumeBoost).
    val am = getSystemService(Context.AUDIO_SERVICE) as android.media.AudioManager
    val max = am.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC)
    val streamPercent = percent.coerceIn(0.0, 100.0)
    am.setStreamVolume(
      android.media.AudioManager.STREAM_MUSIC,
      (streamPercent / 100.0 * max).toInt().coerceIn(0, max),
      0
    )
    val boostMb = if (percent > 100.0) ((percent - 100.0) * 12.0).coerceAtMost(600.0) else 0.0
    DspEngine.instance?.setVolumeBoost(boostMb.toFloat())
  }

  fun getVolumePercent(): Double {
    val am = getSystemService(Context.AUDIO_SERVICE) as android.media.AudioManager
    val max = am.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC)
    val cur = am.getStreamVolume(android.media.AudioManager.STREAM_MUSIC)
    val base = if (max > 0) cur * 100.0 / max else 100.0
    val boost = DspEngine.instance?.volumeBoostMb ?: 0f
    return base + (boost / 12.0)
  }

  // endregion

  // region internals

  /**
   * Filenames like `ANGATAFE (Clip officiel)(MP3_160K).mp3` must never reach
   * Uri.parse unencoded. Scheme URIs (content://, file://, http…) pass through
   * untouched; bare filesystem paths are encoded via Uri.fromFile.
   */
  private fun safeUri(raw: String): String {
    return try {
      if (raw.isEmpty() || raw.contains("://")) raw
      else Uri.fromFile(java.io.File(raw)).toString()
    } catch (_: Throwable) {
      raw
    }
  }

  private fun applyCrossfade() {
    val p = player ?: return
    if (crossfadeMs <= 0 || !p.isPlaying) return
    val duration = p.duration
    if (duration <= 0) return

    var volume = 1f
    if (p.hasNextMediaItem()) {
      val remaining = duration - p.currentPosition
      if (remaining < crossfadeMs) {
        // Equal-power fade-out: sin curve from 1 → 0 across the window.
        val t = (remaining.toFloat() / crossfadeMs).coerceIn(0f, 1f)
        volume = kotlin.math.sin(t * (Math.PI / 2).toFloat())
      }
    }
    if (fadeInActive) {
      val t = (p.currentPosition.toFloat() / (crossfadeMs / 2f)).coerceIn(0f, 1f)
      volume = minOf(volume, kotlin.math.sin(t * (Math.PI / 2).toFloat()))
      if (t >= 1f) fadeInActive = false
    }
    p.volume = volume
  }

  private fun checkAbLoop() {
    val a = abLoopA ?: return
    val b = abLoopB ?: return
    val p = player ?: return
    if (b > a && p.currentPosition >= b) {
      p.seekTo(a)
    }
  }

  private fun sleepRemainingMs(): Long {
    val at = sleepAtMs ?: return -1L
    return (at - System.currentTimeMillis()).coerceAtLeast(0L)
  }

  private fun emitState() {
    try {
      listener?.onPlaybackState(getState())
    } catch (_: Throwable) {
    }
  }

  private fun emitTrack() {
    try {
      getCurrentTrack()?.let { listener?.onTrackChanged(it) }
    } catch (_: Throwable) {
    }
  }

  private fun notificationManager(): NotificationManager =
    getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  private fun createNotificationChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(CHANNEL_ID, "BT Player playback", NotificationManager.IMPORTANCE_LOW)
      channel.setShowBadge(false)
      notificationManager().createNotificationChannel(channel)
    }
  }

  private fun buildNotification(session: MediaSession): android.app.Notification? {
    val p = session.player
    if (p.currentMediaItem == null) return null

    val title = p.currentMediaItem?.mediaMetadata?.title?.toString() ?: "BT Player"
    val artist = p.currentMediaItem?.mediaMetadata?.artist?.toString() ?: ""

    val contentIntent = packageManager.getLaunchIntentForPackage(packageName)?.let { intent ->
      intent.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
      PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    fun actionIntent(action: String): PendingIntent {
      val intent = Intent(this, PlaybackActionReceiver::class.java).setAction(action)
      return PendingIntent.getBroadcast(
        this, action.hashCode(), intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    }

    val playPauseAction = if (p.isPlaying) {
      NotificationCompat.Action(
        android.R.drawable.ic_media_pause, "Pause", actionIntent(PlaybackActionReceiver.ACTION_PLAY_PAUSE)
      )
    } else {
      NotificationCompat.Action(
        android.R.drawable.ic_media_play, "Play", actionIntent(PlaybackActionReceiver.ACTION_PLAY_PAUSE)
      )
    }

    val builder = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.ic_media_play)
      .setContentTitle(title)
      .setContentText(artist)
      .setContentIntent(contentIntent)
      .setOngoing(p.isPlaying)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .addAction(
        NotificationCompat.Action(
          android.R.drawable.ic_media_previous, "Previous", actionIntent(PlaybackActionReceiver.ACTION_PREVIOUS)
        )
      )
      .addAction(playPauseAction)
      .addAction(
        NotificationCompat.Action(
          android.R.drawable.ic_media_next, "Next", actionIntent(PlaybackActionReceiver.ACTION_NEXT)
        )
      )
      .setStyle(MediaStyleNotificationHelper.MediaStyle(session).setShowActionsInCompactView(0, 1, 2))

    return builder.build()
  }

  // endregion

  companion object {
    const val CHANNEL_ID = "bt-player-playback"
    const val NOTIFICATION_ID = 0xB7B1
    const val BT_PLAYER_SESSION_ID = "bt_player_core_session"
    const val TICK_MS = 250L

    /** Shared 500 MB LRU cache for streamed audio. */
    @Volatile
    var sharedCache: androidx.media3.datasource.cache.Cache? = null

    @Volatile
    var instance: BTPlaybackService? = null

    @Volatile
    var listener: Listener? = null
  }
}


/**
 * HTTP(S) audio goes through [CacheDataSource] for zero-data replay,
 * while `content://` and `file://` sources use [DefaultDataSource] directly
 * so local files are never copied into (and never evict) the cache.
 */
@UnstableApi
internal class HybridMediaSourceFactory(
  private val context: Context,
  private val cache: androidx.media3.datasource.cache.Cache,
) : MediaSource.Factory {
  private val cachedFactory = ProgressiveMediaSource.Factory(
    CacheDataSource.Factory()
      .setCache(cache)
      .setUpstreamDataSourceFactory(DefaultHttpDataSource.Factory())
  )
  private val localFactory = ProgressiveMediaSource.Factory(DefaultDataSource.Factory(context))

  override fun createMediaSource(mediaItem: MediaItem): MediaSource {
    val scheme = mediaItem.localConfiguration?.uri?.scheme?.lowercase()
    return if (scheme == "http" || scheme == "https") {
      cachedFactory.createMediaSource(mediaItem)
    } else {
      localFactory.createMediaSource(mediaItem)
    }
  }

  override fun getSupportedTypes(): IntArray = intArrayOf(C.TYPE_OTHER)

  // Fluent factory config is a no-op here: both delegate factories keep
  // media3 defaults (no DRM, standard retry policy).
  override fun setDrmSessionManagerProvider(p0: DrmSessionManagerProvider): MediaSource.Factory = this

  override fun setLoadErrorHandlingPolicy(p0: LoadErrorHandlingPolicy): MediaSource.Factory = this

  companion object {
    fun create(context: Context): HybridMediaSourceFactory {
      val shared = synchronized(BTPlaybackService::class.java) {
        BTPlaybackService.sharedCache ?: run {
          val dir = java.io.File(context.cacheDir, "bt_media_cache")
          val fresh = androidx.media3.datasource.cache.SimpleCache(
            dir,
            androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor(500L * 1024L * 1024L),
            androidx.media3.database.StandaloneDatabaseProvider(context)
          )
          BTPlaybackService.sharedCache = fresh
          fresh
        }
      }
      return HybridMediaSourceFactory(context, shared)
    }
  }
}
