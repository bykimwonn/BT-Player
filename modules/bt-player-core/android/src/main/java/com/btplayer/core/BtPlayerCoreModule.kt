package com.btplayer.core

import android.Manifest
import android.content.ComponentName
import android.util.Log
import com.google.mlkit.common.model.DownloadConditions
import com.google.mlkit.nl.translate.TranslatorOptions
import java.net.HttpURLConnection
import java.net.URL
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import expo.modules.interfaces.permissions.Permissions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import androidx.media3.session.MediaSessionService
import org.json.JSONObject

/**
 * BT Player native core: unified playback engine, DSP chain, FFT visualizer,
 * Musungo Force-One device monitoring, anti-kill helpers and the share-sheet
 * receiver.
 */
class BtPlayerCoreModule : Module() {

  private val mainHandler = Handler(Looper.getMainLooper())
  private var boundService: BTPlaybackService? = null
  private var serviceConnection: ServiceConnection? = null
  private val pendingOps = ArrayDeque<(BTPlaybackService) -> Unit>()

  /** Non-null React context — mirrors expo's `ReactContextLost` guard. */
  private val context: android.content.Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private var btMonitor: BluetoothProfileMonitor? = null

  override fun definition() = ModuleDefinition {
    Name("BtPlayerCore")

    Events(
      "onPlaybackState",
      "onTrackChanged",
      "onMediaError",
      "onSleepTimerExpired",
      "onAudioSessionReady",
      "onFft",
      "onVisualizerError",
      "onMusungoDevice",
      "onOutputDeviceChanged",
      "onShareText",
      "onPoolNeedsRefill",
      "onVideoState",
      "onPipAction",
      "onLiveCaption"
    )

    OnCreate {
      // §1 rule: no unguarded native calls on the boot path — one failing
      // initializer must never take the whole module down (it would white-loop
      // the app at launch). Everything is best-effort; failures land in logcat.
      try {
        installCrashHandler()
      } catch (t: Throwable) {
        Log.e("BtPlayerCore", "installCrashHandler failed", t)
      }
      try {
        BTPlaybackService.listener = serviceListener
        VisualizerBridge.getOrCreate(context).listener = visualizerListener
        btMonitor = BluetoothProfileMonitor(context).also {
          it.listener = monitorListener
          it.start()
        }
        // Surface a share payload that launched the app.
        appContext.currentActivity?.intent?.let { intent -> captureShareIntent(intent) }
        // Module 3: rolling offline pool + connectivity-driven refill.
        RollingPool.onNeedsRefill = {
          sendEvent("onPoolNeedsRefill", emptyMap())
        }
        RollingPool.start(context)
        VideoEngine.listener = { m -> sendEvent("onVideoState", m) }
        PiPHelper.actionListener = { a -> sendEvent("onPipAction", mapOf("action" to a)) }
      } catch (t: Throwable) {
        Log.e("BtPlayerCore", "OnCreate init failed", t)
      }
    }

    OnDestroy {
      RollingPool.stop()
      BTPlaybackService.listener = null
      VisualizerBridge.instance?.stop()
      btMonitor?.stop()
      btMonitor = null
      serviceConnection?.let { conn ->
        try {
          appContext.reactContext?.unbindService(conn)
        } catch (_: Exception) {
        }
      }
      serviceConnection = null
      boundService = null
      pendingOps.clear()
    }

    OnNewIntent { intent ->
      captureShareIntent(intent)
    }

    // region playback control

    Function("play") { withMainService { it.play() } }
    Function("pause") { withMainService { it.pause() } }
    Function("togglePlay") {
      withMainService {
        if (it.getState()["playing"] == true) it.pause() else it.play()
      }
    }
    Function("seekTo") { positionMs: Double -> withMainService { it.seekTo(positionMs) } }
    Function("next") { withMainService { it.next() } }
    Function("previous") { withMainService { it.previous() } }

    Function("setQueue") { itemsJson: String, startIndex: Int, startPositionMs: Double ->
      withMainService { it.setQueue(itemsJson, startIndex, startPositionMs) }
    }
    Function("removeQueueItem") { index: Int -> withMainService { it.removeQueueItem(index) } }
    Function("setShuffle") { enabled: Boolean -> withMainService { it.setShuffle(enabled) } }
    Function("setRepeatMode") { mode: Int -> withMainService { it.setRepeatMode(mode) } }
    Function("setCrossfadeSeconds") { seconds: Double ->
      withMainService { it.setCrossfadeSeconds(seconds) }
    }
    Function("setSleepTimer") { seconds: Int -> withMainService { it.setSleepTimer(seconds) } }
    Function("clearSleepTimer") { withMainService { it.setSleepTimer(0) } }
    Function("setABLoop") { aMs: Double, bMs: Double ->
      withMainService { it.setABLoop(aMs, bMs) }
    }
    Function("clearABLoop") { withMainService { it.clearABLoop() } }
    Function("setVolume") { percent: Double -> withMainService { it.setVolumePercent(percent) } }

    AsyncFunction<Map<String, Any?>>("getState") {
      // No service yet == nothing playing yet; JS retries on the next event.
      (boundService ?: BTPlaybackService.instance)?.getState() ?: emptyMap()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction<Double>("getVolume") {
      (boundService ?: BTPlaybackService.instance)?.getVolumePercent() ?: 100.0
    }.runOnQueue(Queues.MAIN)

    AsyncFunction<Int>("getAudioSessionId") {
      (boundService ?: BTPlaybackService.instance)?.getAudioSessionId() ?: 0
    }.runOnQueue(Queues.MAIN)

    AsyncFunction<Map<String, Any?>>("getCurrentTrack") {
      (boundService ?: BTPlaybackService.instance)?.getCurrentTrack() ?: emptyMap()
    }.runOnQueue(Queues.MAIN)

    // endregion

    // region DSP

    Function("dspAttach") { sessionId: Int ->
      if (sessionId <= 0) return@Function
      try {
        DspEngine.getOrCreate(context).attach(sessionId)
      } catch (t: Throwable) {
        Log.w("BtPlayerCore", "dspAttach($sessionId) failed", t)
      }
    }
    Function("dspDetach") {
      try {
        DspEngine.instance?.release()
      } catch (t: Throwable) {
        Log.w("BtPlayerCore", "dspDetach failed", t)
      }
    }
    Function("dspSetEq") { gains: List<Double> ->
      try {
        val arr = FloatArray(gains.size) { gains[it].toFloat() }
        DspEngine.getOrCreate(context).setEqGains(arr)
      } catch (t: Throwable) {
        Log.w("BtPlayerCore", "dspSetEq failed", t)
      }
    }
    Function("dspSetKnob") { name: String, value: Double ->
      try {
        val engine = DspEngine.getOrCreate(context)
        when (name) {
          "subBass" -> engine.setSubBass(value.toFloat())
          "widener" -> engine.setWidener(value.toFloat())
          "preAmp" -> engine.setPreAmp(value.toFloat())
        }
      } catch (t: Throwable) {
        Log.w("BtPlayerCore", "dspSetKnob($name) failed", t)
      }
    }
    Function("dspSetAutoLevelDb") { db: Double ->
      try { DspEngine.getOrCreate(context).setAutoLevel(db.toFloat()) }
      catch (t: Throwable) { Log.w("BtPlayerCore", "dspSetAutoLevelDb failed", t) }
    }
    Function("dspSetNightCinema") { enabled: Boolean ->
      try {
        DspEngine.getOrCreate(context).setNightCinema(enabled)
      } catch (t: Throwable) {
        Log.w("BtPlayerCore", "dspSetNightCinema failed", t)
      }
    }
    Function("dspSetSpeakerSafe") { active: Boolean ->
      try {
        DspEngine.getOrCreate(context).setSpeakerSafe(active)
      } catch (t: Throwable) {
        Log.w("BtPlayerCore", "dspSetSpeakerSafe failed", t)
      }
    }
    Function("dspSetLimiter") { thresholdDb: Double, attackMs: Double, releaseMs: Double ->
      try {
        DspEngine.getOrCreate(context)
          .setLimiter(thresholdDb.toFloat(), attackMs.toFloat(), releaseMs.toFloat())
      } catch (t: Throwable) {
        Log.w("BtPlayerCore", "dspSetLimiter failed", t)
      }
    }

    // endregion

    // region visualizer

    Function("startVisualizer") {
      try {
        VisualizerBridge.getOrCreate(context).start()
      } catch (t: Throwable) {
        Log.w("BtPlayerCore", "startVisualizer failed", t)
      }
    }
    Function("stopVisualizer") {
      try {
        VisualizerBridge.instance?.stop()
      } catch (t: Throwable) {
        Log.w("BtPlayerCore", "stopVisualizer failed", t)
      }
    }
    Function("isVisualizerRunning") { VisualizerBridge.instance?.isStarted == true }

    AsyncFunction("requestRecordAudioPermission") { promise: Promise ->
      Permissions.askForPermissionsWithPermissionsManager(
        appContext.permissions, promise, Manifest.permission.RECORD_AUDIO
      )
    }

    // endregion

    // region waveform

    AsyncFunction("analyzeWaveform") { uri: String, bars: Int ->
      WaveformDecoder.analyze(context, uri, bars)
    }.runOnQueue(Queues.DEFAULT)

    // endregion

    // region devices & anti-kill

    AsyncFunction<Map<String, Any?>>("getOutputDevice") {
      btMonitor?.currentOutputInfo() ?: mapOf(
        "name" to "Unknown output",
        "isBuiltinSpeaker" to false,
        "isBluetooth" to false,
        "musungo" to false
      )
    }

    AsyncFunction<Map<String, Any?>>("getAntiKillStatus") {
      AntiKillEngine.status(context)
    }

    Function("openBatteryOptimizationSettings") {
      AntiKillEngine.openBatteryOptimization(appContext.currentActivity, context)
    }
    Function("openNotificationSettings") {
      AntiKillEngine.openNotificationSettings(appContext.currentActivity)
    }
    Function("openAutostartSettings") {
      AntiKillEngine.openAutostartSettings(appContext.currentActivity, context)
    }
    Function("openBatterySaverSettings") {
      AntiKillEngine.openBatterySaverSettings(appContext.currentActivity, context)
    }

    // endregion

    // region engines 2-6 (native)

  val telemetryStore by lazy { TelemetryStore(context) }

  // Live-caption state (ENGINE 4 Mode B)
  var speechRecognizer: android.speech.SpeechRecognizer? = null
  var liveTranslateActive = false
  var liveSourceLang = "en"

  fun mlkitOptions(source: String, target: String): TranslatorOptions {
    val src = if (source.isBlank()) "en" else source
    val tgt = if (target.isBlank()) "en" else target
    return TranslatorOptions.Builder().setSourceLanguage(src).setTargetLanguage(tgt).build()
  }

  fun liveIntent(): Intent =
    Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
      putExtra(
        android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL,
        android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
      )
      if (liveSourceLang.isNotBlank()) {
        putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE, liveSourceLang)
      }
      putExtra(android.speech.RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
      putExtra(android.speech.RecognizerIntent.EXTRA_MAX_RESULTS, 1)
    }

  fun restartListening(delayMs: Long) {
    android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
      if (liveTranslateActive) {
        try { speechRecognizer?.startListening(liveIntent()) } catch (_: Throwable) {}
      }
    }, delayMs)
  }

  fun dispatchLive(original: String) {
    if (original.isBlank()) return
    try {
      val src = if (liveSourceLang.isNotBlank()) {
        liveSourceLang
      } else {
        try {
          val id = com.google.mlkit.nl.languageid.LanguageIdentification.getClient()
          val lang = com.google.android.gms.tasks.Tasks.await(id.identifyLanguage(original))
          id.close()
          if (lang == "und") "" else lang
        } catch (t: Throwable) {
          ""
        }
      }
      if (src.isBlank()) {
        sendEvent(
          "onLiveCaption",
          mapOf("type" to "caption", "original" to original, "translated" to "")
        )
        return
      }
      val translator = com.google.mlkit.nl.translate.Translation.getClient(mlkitOptions(src, "en"))
      translator.translate(original)
        .addOnSuccessListener { translated ->
          sendEvent(
            "onLiveCaption",
            mapOf("type" to "caption", "original" to original, "translated" to translated)
          )
          translator.close()
        }
        .addOnFailureListener {
          sendEvent(
            "onLiveCaption",
            mapOf("type" to "caption", "original" to original, "translated" to "")
          )
          translator.close()
        }
    } catch (t: Throwable) {
      sendEvent(
        "onLiveCaption",
        mapOf("type" to "caption", "original" to original, "translated" to "")
      )
    }
  }

  val liveListener = object : android.speech.RecognitionListener {
    override fun onPartialResults(partialResults: Bundle?) {
      val list =
        partialResults?.getStringArrayList(android.speech.SpeechRecognizer.RESULTS_RECOGNITION)
      list?.firstOrNull()?.let { dispatchLive(it) }
    }

    override fun onResults(results: Bundle?) {
      val list = results?.getStringArrayList(android.speech.SpeechRecognizer.RESULTS_RECOGNITION)
      list?.firstOrNull()?.let { dispatchLive(it) }
      if (liveTranslateActive) restartListening(150)
    }

    override fun onError(error: Int) {
      if (liveTranslateActive) restartListening(500)
    }

    override fun onReadyForSpeech(params: Bundle?) {}
    override fun onBeginningOfSpeech() {}
    override fun onRmsChanged(rmsdB: Float) {}
    override fun onBufferReceived(buffer: ByteArray?) {}
    override fun onEndOfSpeech() {}
    override fun onEvent(eventType: Int, params: Bundle?) {}
  }

  fun startLiveTranslate(source: String): String {
    val granted = android.content.pm.PackageManager.PERMISSION_GRANTED ==
      androidx.core.content.ContextCompat.checkSelfPermission(
        context, android.Manifest.permission.RECORD_AUDIO
      )
    if (!granted) return "denied"
    liveSourceLang = if (source.isBlank()) "en" else source
    android.os.Handler(android.os.Looper.getMainLooper()).post {
      try {
        speechRecognizer?.destroy()
        if (!android.speech.SpeechRecognizer.isRecognitionAvailable(context)) {
          sendEvent("onLiveCaption", mapOf("type" to "unavailable"))
          return@post
        }
        liveTranslateActive = true
        val r = android.speech.SpeechRecognizer.createSpeechRecognizer(context)
        speechRecognizer = r
        r.setRecognitionListener(liveListener)
        r.startListening(liveIntent())
      } catch (t: Throwable) {
        sendEvent(
          "onLiveCaption",
          mapOf("type" to "error", "message" to (t.message ?: "speech unavailable"))
        )
      }
    }
    return "ok"
  }

  fun stopLiveTranslate(): String {
    liveTranslateActive = false
    android.os.Handler(android.os.Looper.getMainLooper()).post {
      try { speechRecognizer?.destroy() } catch (_: Throwable) {}
      speechRecognizer = null
    }
    return "ok"
  }

  fun writeSidecar(parentUri: String, fileName: String, text: String): String {
    if (android.os.Build.VERSION.SDK_INT < 29) return ""
    return try {
      val cr = context.contentResolver
      var relative: String? = null
      if (parentUri.startsWith("content://")) {
        cr.query(
          android.net.Uri.parse(parentUri),
          arrayOf(android.provider.MediaStore.MediaColumns.RELATIVE_PATH),
          null, null, null
        )?.use { c ->
          if (c.moveToFirst()) relative = c.getString(0)
        }
      } else {
        val path = parentUri.removePrefix("file://")
        for (root in listOf("/storage/emulated/0/", "/sdcard/")) {
          if (path.startsWith(root)) {
            relative = path.removePrefix(root)
            break
          }
        }
      }
      val rel = relative ?: return ""
      val values = android.content.ContentValues().apply {
        put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, fileName)
        put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, rel)
        put(
          android.provider.MediaStore.MediaColumns.MIME_TYPE,
          if (fileName.endsWith(".lrc")) "text/plain" else "application/x-subrip"
        )
        put(android.provider.MediaStore.MediaColumns.IS_PENDING, 1)
      }
      val out = cr.insert(
        android.provider.MediaStore.Files.getContentUri(
          android.provider.MediaStore.VOLUME_EXTERNAL_PRIMARY
        ),
        values
      ) ?: return ""
      val stream = cr.openOutputStream(out) ?: return ""
      stream.use { it.write(text.toByteArray(Charsets.UTF_8)) }
      values.clear()
      values.put(android.provider.MediaStore.MediaColumns.IS_PENDING, 0)
      cr.update(out, values, null, null)
      out.toString()
    } catch (t: Throwable) {
      Log.w("BTPModule", "sidecar save failed", t)
      ""
    }
  }

  fun osdbHash(uriStr: String): String {
    var channel: java.nio.channels.FileChannel? = null
    var pfd: android.os.ParcelFileDescriptor? = null
    return try {
      val size: Long
      if (uriStr.startsWith("content://")) {
        val descriptor = context.contentResolver
          .openFileDescriptor(android.net.Uri.parse(uriStr), "r") ?: return ""
        pfd = descriptor
        channel = java.io.FileInputStream(descriptor.fileDescriptor).channel
        size = descriptor.statSize
      } else {
        val path = uriStr.removePrefix("file://")
        channel = java.io.FileInputStream(path).channel
        size = channel.size()
      }
      if (size <= 0) return ""
      fun sumRegion(ch: java.nio.channels.FileChannel, pos: Long, len: Int): Long {
        val buf = java.nio.ByteBuffer.allocate(len)
          .order(java.nio.ByteOrder.LITTLE_ENDIAN)
        ch.position(pos)
        while (buf.hasRemaining()) {
          if (ch.read(buf) < 0) break
        }
        buf.flip()
        var sum = 0L
        while (buf.remaining() >= 4) sum += buf.int.toLong() and 0xFFFFFFFFL
        return sum
      }
      val ch = channel
      var hash = sumRegion(ch, 0L, minOf(65536L, size).toInt())
      hash += size
      if (size > 65536L) hash += sumRegion(ch, size - 65536L, 65536)
      val unsigned = if (hash < 0) {
        java.math.BigInteger.ONE.shiftLeft(64).add(java.math.BigInteger.valueOf(hash))
      } else {
        java.math.BigInteger.valueOf(hash)
      }
      unsigned.toString()
    } catch (t: Throwable) {
      Log.w("BTPModule", "osdbHash failed", t)
      ""
    } finally {
      try { channel?.close() } catch (_: Throwable) {}
      try { pfd?.close() } catch (_: Throwable) {}
    }
  }

  fun wavHeader(rate: Int, dataLen: Int): ByteArray {
    val h = java.io.ByteArrayOutputStream(44)
    fun str(v: String) { h.write(v.toByteArray(Charsets.US_ASCII)) }
    fun u32(v: Int) {
      h.write(v and 0xff); h.write((v shr 8) and 0xff)
      h.write((v shr 16) and 0xff); h.write((v shr 24) and 0xff)
    }
    fun u16(v: Int) { h.write(v and 0xff); h.write((v shr 8) and 0xff) }
    str("RIFF"); u32(36 + dataLen); str("WAVE")
    str("fmt "); u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16)
    str("data"); u32(dataLen)
    return h.toByteArray()
  }

  fun captureIdentifyWav(seconds: Double): String {
    val rate = 16000
    val durMs = (seconds.coerceIn(3.0, 12.0) * 1000).toLong()
    val minBuf = android.media.AudioRecord.getMinBufferSize(
      rate,
      android.media.AudioFormat.CHANNEL_IN_MONO,
      android.media.AudioFormat.ENCODING_PCM_16BIT
    )
    if (minBuf <= 0) return ""
    val rec = try {
      android.media.AudioRecord(
        android.media.MediaRecorder.AudioSource.MIC,
        rate,
        android.media.AudioFormat.CHANNEL_IN_MONO,
        android.media.AudioFormat.ENCODING_PCM_16BIT,
        maxOf(minBuf, 8192)
      )
    } catch (t: Throwable) { return "" }
    if (rec.state != android.media.AudioRecord.STATE_INITIALIZED) {
      rec.release()
      return ""
    }
    val totalSamples = (rate * durMs / 1000).toInt()
    val outFile = java.io.File(context.cacheDir, "identify_capture.wav")
    var samplesRead = 0
    try {
      rec.startRecording()
      java.io.FileOutputStream(outFile).use { fos ->
        fos.write(ByteArray(44))
        val buf = ByteArray(4096)
        while (samplesRead < totalSamples) {
          val want = minOf(buf.size, (totalSamples - samplesRead) * 2)
          val n = rec.read(buf, 0, want)
          if (n <= 0) break
          fos.write(buf, 0, n)
          samplesRead += n / 2
        }
      }
      java.io.RandomAccessFile(outFile, "rw").use { raf ->
        raf.seek(0)
        raf.write(wavHeader(rate, samplesRead * 2))
      }
    } catch (t: Throwable) {
      Log.w("BTPModule", "capture failed", t)
      return ""
    } finally {
      try { rec.stop() } catch (_: Throwable) {}
      rec.release()
    }
    return if (samplesRead > 0) outFile.absolutePath else ""
  }

  // ── ENGINE 6: floating mini-window ──
  AsyncFunction("setPiPContext") { active: Boolean, w: Int, h: Int ->
    PiPHelper.active = active
    PiPHelper.aspectW = w.coerceIn(1, 64)
    PiPHelper.aspectH = h.coerceIn(1, 64)
    "ok"
  }

  AsyncFunction("enterPip") {
    val act = appContext.currentActivity
    if (act == null) {
      "no-activity"
    } else {
      android.os.Handler(android.os.Looper.getMainLooper()).post { PiPHelper.maybeEnter(act) }
      "ok"
    }
  }

  // ── ENGINE 2: universal FFmpeg video engine ──
  // runOnQueue(Queues.MAIN): the ExoPlayer was built on main — calling it from
  // expo's AsyncFunctionQueue trips media3's verifyApplicationThread (the
  // crash-3.log "wrong thread" IllegalStateException).
  AsyncFunction("videoOpen") { uri: String, autoplay: Boolean ->
    VideoEngine.open(context, uri, autoplay)
    "ok"
  }.runOnQueue(Queues.MAIN)

  AsyncFunction("videoPlay") {
    VideoEngine.play()
    "ok"
  }.runOnQueue(Queues.MAIN)

  AsyncFunction("videoPause") {
    VideoEngine.pause()
    "ok"
  }.runOnQueue(Queues.MAIN)

  AsyncFunction("videoSeek") { ms: Double ->
    VideoEngine.seek(ms.toLong())
    "ok"
  }.runOnQueue(Queues.MAIN)

  AsyncFunction("videoStop") {
    VideoEngine.stop()
    "ok"
  }.runOnQueue(Queues.MAIN)

  AsyncFunction("videoRelease") {
    VideoEngine.release()
    "ok"
  }.runOnQueue(Queues.MAIN)

  AsyncFunction("videoSetRate") { rate: Double ->
    VideoEngine.setRate(rate.toFloat())
    "ok"
  }.runOnQueue(Queues.MAIN)

  AsyncFunction("videoSetVolume") { percent: Double ->
    VideoEngine.setVolumePercent(percent)
    "ok"
  }.runOnQueue(Queues.MAIN)

  AsyncFunction("videoGetVolume") { VideoEngine.volumePercent() }.runOnQueue(Queues.MAIN)

  AsyncFunction("videoState") { VideoEngine.stateJson() }.runOnQueue(Queues.MAIN)

  AsyncFunction("videoTracks") { VideoEngine.tracksJson() }.runOnQueue(Queues.MAIN)

  AsyncFunction("videoSelectAudio") { g: Double, t: Double ->
    VideoEngine.selectAudioTrack(g.toInt(), t.toInt())
    "ok"
  }.runOnQueue(Queues.MAIN)

  // ── ENGINE 1: play telemetry + daily auto-favorites ──
  AsyncFunction("trackRecord") { trackId: String, positionMs: Double, durationMs: Double ->
    telemetryStore.record(trackId, positionMs.toLong(), durationMs.toLong())
    "ok"
  }

  AsyncFunction("dailyFavorites") { limit: Double -> telemetryStore.favorites(limit.toInt()) }

  /** Play-count map for the MOST PLAYED sort: { "<id>": { plays, last } }. */
  AsyncFunction("telemetryJson") { telemetryStore.allStatsJson() }

  /** Delete a MediaStore audio/video row by content URI (library delete). */
  AsyncFunction("deleteMedia") { uriStr: String ->
    try {
      context.contentResolver.delete(android.net.Uri.parse(uriStr), null, null) > 0
    } catch (t: Throwable) {
      Log.w("BtPlayerCore", "deleteMedia failed: $uriStr", t)
      false
    }
  }

  // ── ENGINE 3/4: .lrc / .srt sidecar writes beside the original file ──
  AsyncFunction("saveSidecarFile") { parentUri: String, fileName: String, text: String ->
    writeSidecar(parentUri, fileName, text)
  }

  // ── ENGINE 3: permanent offline lyrics cache (Android/media/<pkg>/Lyrics) ──
  AsyncFunction("saveAppFile") { fileName: String, text: String ->
    try {
      val base = java.io.File(android.os.Environment.getExternalStorageDirectory(), "Android/media/${context.packageName}")
      val dir = java.io.File(base, "Lyrics")
      if (!dir.exists()) dir.mkdirs()
      val safe = fileName.replace(Regex("[^A-Za-z0-9._-]"), "_")
      val f = java.io.File(dir, safe)
      f.writeText(text, Charsets.UTF_8)
      f.absolutePath
    } catch (t: Throwable) {
      Log.w("BTPModule", "saveAppFile failed", t)
      ""
    }
  }

  AsyncFunction("readAppFile") { fileName: String ->
    try {
      val base = java.io.File(android.os.Environment.getExternalStorageDirectory(), "Android/media/${context.packageName}")
      val safe = fileName.replace(Regex("[^A-Za-z0-9._-]"), "_")
      val f = java.io.File(java.io.File(base, "Lyrics"), safe)
      if (f.exists()) f.readText(Charsets.UTF_8) else ""
    } catch (t: Throwable) {
      ""
    }
  }

  // ── ENGINE 5: OpenSubtitles 64-bit hash + ambient identification capture ──
  AsyncFunction("osdbHash") { uri: String -> osdbHash(uri) }

  AsyncFunction("identifyCaptureMic") { seconds: Double ->
    val granted = android.content.pm.PackageManager.PERMISSION_GRANTED ==
      androidx.core.content.ContextCompat.checkSelfPermission(
        context, android.Manifest.permission.RECORD_AUDIO
      )
    if (granted) captureIdentifyWav(seconds) else "denied"
  }

  // ── ENGINE 4: ML Kit on-device translation ──
  AsyncFunction("translatePrepare") { source: String, target: String ->
    try {
      val translator = com.google.mlkit.nl.translate.Translation.getClient(mlkitOptions(source, target))
      try {
        // Task<Void>: await throws on failure (caught below -> "fail").
        com.google.android.gms.tasks.Tasks.await(
          translator.downloadModelIfNeeded(DownloadConditions.Builder().build())
        )
        "ok"
      } finally {
        translator.close()
      }
    } catch (t: Throwable) {
      "fail"
    }
  }

  AsyncFunction("translateText") { text: String, source: String, target: String ->
    try {
      val translator = com.google.mlkit.nl.translate.Translation.getClient(mlkitOptions(source, target))
      try {
        com.google.android.gms.tasks.Tasks.await(translator.translate(text))
      } finally {
        translator.close()
      }
    } catch (t: Throwable) {
      ""
    }
  }

  AsyncFunction("translateDetect") { text: String ->
    try {
      val id = com.google.mlkit.nl.languageid.LanguageIdentification.getClient()
      try {
        com.google.android.gms.tasks.Tasks.await(id.identifyLanguage(text))
      } finally {
        id.close()
      }
    } catch (t: Throwable) {
      "und"
    }
  }

  AsyncFunction("liveTranslateStart") { source: String -> startLiveTranslate(source) }

  AsyncFunction("liveTranslateStop") { stopLiveTranslate() }

  // ── ENGINE 2/6 surface: native FFmpeg video view hosted in React Native ──
  View(BtVideoView::class) {
    Prop("active") { view: BtVideoView, active: Boolean -> view.bind(active) }
    Prop("contentFit") { view: BtVideoView, fit: String -> view.setFit(fit) }
    Prop("rotation") { view: BtVideoView, deg: Int -> view.setRotationDeg(deg) }
  }

  // endregion

  // region share receiver

    AsyncFunction<String?>("getSharedText") { pendingShareText }

    Function("clearSharedText") { pendingShareText = null }

    // endregion

  // region connected accounts (Module 1)

  /**
   * Android CookieManager must accept cookies (first + third party) before
   * the auth WebViews open, and flush() persists sessions to disk so they
   * survive reboots.
   */
  Function("webSessionInit") {
    try {
      val cm = android.webkit.CookieManager.getInstance()
      cm.setAcceptCookie(true)
      cm.flush()
    } catch (t: Throwable) {
      Log.w("BtPlayerCore", "webSessionInit failed", t)
    }
  }

  Function("webSessionFlush") {
    try {
      android.webkit.CookieManager.getInstance().flush()
    } catch (t: Throwable) {
      Log.w("BtPlayerCore", "webSessionFlush failed", t)
    }
  }

  /**
   * Sign-out per spec: `removeAllCookies(null)` + flush — the instant privacy
   * reset. `service` selects which badge JS refreshes afterwards.
   */
  Function("webSessionClear") { service: String ->
    try {
      val cm = android.webkit.CookieManager.getInstance()
      cm.removeAllCookies(null)
      cm.flush()
    } catch (t: Throwable) {
      Log.w("BtPlayerCore", "webSessionClear($service) failed", t)
    }
  }

  /**
   * Cookie-attached HTTP GET: forwards the active WebView session cookies so
   * playlist syncs run *as the signed-in user* (RN fetch never sees them).
   * Returns the body, or "" on any failure — never throws.
   */
  AsyncFunction("webFetch") { url: String ->
    var conn: HttpURLConnection? = null
    try {
      val cm = android.webkit.CookieManager.getInstance()
      val cookie = cm.getCookie(url)
      conn = URL(url).openConnection() as HttpURLConnection
      conn.instanceFollowRedirects = true
      conn.connectTimeout = 15_000
      conn.readTimeout = 15_000
      conn.setRequestProperty(
        "User-Agent",
        "Mozilla/5.0 (Linux; Android 14; Redmi 14C Build/UP1A.231005.007) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
      )
      conn.setRequestProperty("Accept-Language", "en-US,en;q=0.9")
      if (!cookie.isNullOrEmpty()) conn.setRequestProperty("Cookie", cookie)
      val code = conn.responseCode
      if (code in 200..299) {
        conn.inputStream.bufferedReader().use { it.readText() }
      } else {
        ""
      }
    } catch (t: Throwable) {
      Log.w("BtPlayerCore", "webFetch failed: $url", t)
      ""
    } finally {
      try {
        conn?.disconnect()
      } catch (_: Throwable) {
      }
    }
  }

  /** `{youtube, tiktok}` — true when real auth cookies are present. */
  AsyncFunction("webSessionStatus") {
    try {
      val cm = android.webkit.CookieManager.getInstance()
      val google = cm.getCookie("https://accounts.google.com") ?: ""
      val yt = cm.getCookie("https://www.youtube.com") ?: ""
      val tt = cm.getCookie("https://www.tiktok.com") ?: ""
      // Modern Google logins may only expose __Secure-* cookie variants.
      val googleMarkers = listOf(
        "SID=", "APISID=", "HSID=", "LSID=",
        "__Secure-1PSID=", "__Secure-3PSID=", "__Secure-1PSIDTS="
      )
      val youtubeOk = googleMarkers.any { google.contains(it) } ||
        googleMarkers.any { yt.contains(it) }
      val tiktokOk = tt.contains("sessionid=") || tt.contains("sessionid_ss=")
      mapOf("youtube" to youtubeOk, "tiktok" to tiktokOk)
    } catch (t: Throwable) {
      Log.w("BtPlayerCore", "webSessionStatus failed", t)
      mapOf("youtube" to false, "tiktok" to false)
    }
  }

  // endregion

  // region rolling offline pool (Module 3)

  AsyncFunction("poolAddCandidates") { json: String ->
    RollingPool.addCandidates(json)
  }

  AsyncFunction("poolStatus") {
    RollingPool.statusJson()
  }

  /**
   * Frame-zero JPEG for a video URI — powers the Video workspace thumbnails.
   * Extracted once with MediaMetadataRetriever, then cached in cacheDir so
   * subsequent launches are a plain file read.
   */
  AsyncFunction("videoThumb") { uri: String ->
    try {
      val digest = java.security.MessageDigest.getInstance("MD5")
        .digest(uri.toByteArray())
        .joinToString("") { ((it.toInt() and 0xff) + 0x100).toString(16).substring(1) }
      val out = java.io.File(context.cacheDir, "vthumb_$digest.jpg")
      if (out.exists() && out.length() > 0L) {
        "file://${out.absolutePath}"
      } else {
        val retriever = android.media.MediaMetadataRetriever()
        try {
          retriever.setDataSource(context, android.net.Uri.parse(uri))
          val frame = retriever.getFrameAtTime(
            0,
            android.media.MediaMetadataRetriever.OPTION_CLOSEST_SYNC
          )
          if (frame == null) {
            ""
          } else {
            java.io.FileOutputStream(out).use { fos ->
              frame.compress(android.graphics.Bitmap.CompressFormat.JPEG, 72, fos)
            }
            frame.recycle()
            "file://${out.absolutePath}"
          }
        } finally {
          try {
            retriever.release()
          } catch (_: Throwable) {
          }
        }
      }
    } catch (t: Throwable) {
      Log.w("BtPlayerCore", "videoThumb failed", t)
      ""
    }
  }

  AsyncFunction("poolList") { offset: Int, limit: Int ->
    RollingPool.listJson(offset, limit)
  }

  AsyncFunction("poolMarkWatched") { videoId: String, currentIndex: Int ->
    RollingPool.markWatched(videoId, currentIndex)
  }

  AsyncFunction("poolOnFeedPage") { currentIndex: Int ->
    RollingPool.onFeedPageChanged(currentIndex)
  }

  AsyncFunction("poolSetPinned") { videoId: String, pinned: Boolean ->
    RollingPool.setPinned(videoId, pinned)
  }

  AsyncFunction("poolConfigure") { dataMode: String, targetSize: Int ->
    RollingPool.configure(dataMode, targetSize)
  }

  AsyncFunction("poolSaveNow") { json: String ->
    RollingPool.saveNow(json)
  }

  AsyncFunction("poolKickRefill") {
    RollingPool.scheduleRefill()
  }

  /** JS refill stats (fetch/resolve counts) surfaced in the feed ⋮ menu. */
  AsyncFunction("poolNote") { json: String ->
    RollingPool.noteRefill(json)
  }

  /** Explicit vault delete — file + row. */
  AsyncFunction("poolRemove") { videoId: String ->
    RollingPool.removeRow(videoId)
  }

  /**
   * Raw POST for on-device JSON APIs (YouTube `player` endpoint — resolves
   * direct stream URLs for the offline pool / background music). Returns the
   * response body, or "" on failure — never throws.
   */
  AsyncFunction("webPost") { url: String, body: String ->
    var conn: HttpURLConnection? = null
    try {
      val cm = android.webkit.CookieManager.getInstance()
      val cookie = cm.getCookie(url)
      conn = URL(url).openConnection() as HttpURLConnection
      conn.instanceFollowRedirects = true
      conn.connectTimeout = 15_000
      conn.readTimeout = 15_000
      conn.requestMethod = "POST"
      conn.doOutput = true
      conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
      conn.setRequestProperty("Accept", "application/json")
      conn.setRequestProperty("Origin", "https://www.youtube.com")
      conn.setRequestProperty("Referer", "https://www.youtube.com/")
      conn.setRequestProperty("Accept-Language", "en-US,en;q=0.9")
      // Keep the request headers aligned with the InnerTube client in the JSON
      // body. A generic Chrome UA paired with an ANDROID client payload can
      // return playability errors or stream URLs that the download client gets
      // rejected for (HTTP 403).
      val client = try {
        JSONObject(body).optJSONObject("context")?.optJSONObject("client")
      } catch (_: Throwable) {
        null
      }
      val clientName = client?.optString("clientName", "WEB") ?: "WEB"
      val clientVersion = client?.optString("clientVersion", "") ?: ""
      val clientCode = when (clientName) {
        "ANDROID" -> "3"
        "IOS" -> "5"
        "MWEB" -> "2"
        else -> "1"
      }
      conn.setRequestProperty("X-YouTube-Client-Name", clientCode)
      if (clientVersion.isNotEmpty()) {
        conn.setRequestProperty("X-YouTube-Client-Version", clientVersion)
      }
      conn.setRequestProperty(
        "User-Agent",
        if (clientName == "ANDROID") {
          "com.google.android.youtube/19.09.37 (Linux; U; Android 14) gzip"
        } else {
          "Mozilla/5.0 (Linux; Android 14; Redmi 14C Build/UP1A.231005.007) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
        }
      )
      if (!cookie.isNullOrEmpty()) conn.setRequestProperty("Cookie", cookie)
      conn.outputStream.use { out -> out.write(body.toByteArray(Charsets.UTF_8)) }
      val code = conn.responseCode
      if (code in 200..299) {
        conn.inputStream.bufferedReader().use { it.readText() }
      } else {
        ""
      }
    } catch (t: Throwable) {
      Log.w("BtPlayerCore", "webPost failed: $url", t)
      ""
    } finally {
      try {
        conn?.disconnect()
      } catch (_: Throwable) {
      }
    }
  }

  /** MediaStore title/artist edit (Music long-press → EDIT). */
  AsyncFunction("editTrackMediaMeta") { id: String, title: String, artist: String ->
    try {
      val uri = android.content.ContentUris.withAppendedId(
        android.provider.MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
        id.toLong()
      )
      val cv = android.content.ContentValues().apply {
        put(android.provider.MediaStore.Audio.Media.TITLE, title)
        put(android.provider.MediaStore.Audio.Media.ARTIST, artist)
      }
      context.contentResolver.update(uri, cv, null, null) > 0
    } catch (t: Throwable) {
      Log.w("BtPlayerCore", "editTrackMediaMeta failed", t)
      false
    }
  }

  /** Set the device ringtone from a MediaStore content URI. */
  AsyncFunction("setRingtone") { uriString: String ->
    try {
      val uri = android.net.Uri.parse(uriString)
      android.media.RingtoneManager.setActualDefaultRingtoneUri(
        context,
        android.media.RingtoneManager.TYPE_RINGTONE,
        uri
      )
      "OK"
    } catch (t: Throwable) {
      Log.w("BtPlayerCore", "setRingtone failed", t)
      "FAILED: ${t.message ?: t.javaClass.simpleName}"
    }
  }

  // endregion

  // region library helpers

  /**
   * Batch folder lookup for the FOLDERS chip: maps MediaStore ids to their
   * `RELATIVE_PATH` (e.g. `Music/`), chunked to stay under SQLite's bound
   * parameter limit. Never rejects — resolves to an empty map on failure.
   */
  AsyncFunction("getAssetFolders") { ids: List<String> ->
    val out = java.util.HashMap<String, String>()
    try {
      val uri = android.provider.MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
      val projection = arrayOf(
        android.provider.MediaStore.Audio.Media._ID,
        android.provider.MediaStore.Audio.Media.RELATIVE_PATH
      )
      for (chunk in ids.chunked(800)) {
        val safe = chunk.filter { it.isNotEmpty() && it.all { ch -> ch.isDigit() } }
        if (safe.isEmpty()) continue
        val selection = "${android.provider.MediaStore.Audio.Media._ID} IN (${safe.joinToString(",")})"
        context.contentResolver.query(uri, projection, selection, null, null)?.use { c ->
          val idIdx = c.getColumnIndexOrThrow(android.provider.MediaStore.Audio.Media._ID)
          val pathIdx = c.getColumnIndexOrThrow(android.provider.MediaStore.Audio.Media.RELATIVE_PATH)
          while (c.moveToNext()) {
            val path = (c.getString(pathIdx) ?: "").trimEnd('/')
            if (path.isNotEmpty()) out[c.getString(idIdx)] = path
          }
        }
      }
    } catch (t: Throwable) {
      Log.w("BtPlayerCore", "getAssetFolders failed", t)
    }
    out
  }

  /**
   * Embedded album art extractor: decodes the first `METADATA_KEY_CDTRACK`
   * picture to `cacheDir/albumart/<hash>.jpg` and resolves its content URI.
   * Resolves null when a file has no embedded picture — never throws.
   */
  AsyncFunction("getAlbumArt") { uriString: String ->
    try {
      val retriever = android.media.MediaMetadataRetriever()
      retriever.setDataSource(context, android.net.Uri.parse(uriString))
      val picture = try {
        retriever.embeddedPicture
      } finally {
        try {
          retriever.release()
        } catch (_: Throwable) {
        }
      }
      if (picture == null || picture.isEmpty()) {
        null
      } else {
        val dir = java.io.File(context.cacheDir, "albumart")
        dir.mkdirs()
        val file = java.io.File(dir, Integer.toHexString(uriString.hashCode()) + ".jpg")
        if (!file.exists() || file.length() == 0L) {
          file.writeBytes(picture)
        }
        android.net.Uri.fromFile(file).toString()
      }
    } catch (t: Throwable) {
      Log.w("BtPlayerCore", "getAlbumArt failed", t)
      null
    }
  }

  /**
   * Reload the JS bundle so a theme change re-captures every StyleSheet with
   * the new palette (styles are frozen at module load). The native playback
   * service and downloads keep running — audio survives the reload.
   *
   * Reflection: expo keeps react-android off this module's compile classpath,
   * so we call Application.getReactHost().reload(reason) dynamically.
   */
  Function("reloadApp") {
    try {
      val app = context.applicationContext
      val host = app.javaClass.getMethod("getReactHost").invoke(app)
      if (host == null) {
        Log.w("BtPlayerCore", "reloadApp: application has no reactHost")
      } else {
        mainHandler.postDelayed({
          try {
            Log.i("BtPlayerCore", "reloadApp: reloading JS for theme change")
            host.javaClass.getMethod("reload", String::class.java)
              .invoke(host, "theme-change")
          } catch (t: Throwable) {
            Log.w("BtPlayerCore", "reloadApp: reload failed", t)
          }
        }, 350L)
      }
    } catch (t: Throwable) {
      Log.w("BtPlayerCore", "reloadApp failed", t)
    }
  }

  // endregion

  }

  // region crash recovery

  /**
   * Zero-tolerance crash guard: every uncaught native exception is appended to
   * `Android/media/com.btplayer.app/logs/crash.log` (writable without
   * permissions on Android 13+), then the app relaunches its main activity
   * instead of staying dead after a force-close.
   */
  private fun installCrashHandler() {
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
      try {
        val dir = java.io.File(
          android.os.Environment.getExternalStorageDirectory(),
          "Android/media/${context.packageName}/logs"
        )
        dir.mkdirs()
        val stamp = java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.US)
          .format(java.util.Date())
        java.io.File(dir, "crash.log").appendText(
          "[$stamp] thread=${thread.name}\n$throwable\n" +
            throwable.stackTrace.joinToString("\n") { "    at $it" } +
            "\n    caused-by: ${throwable.cause}\n\n"
        )
      } catch (_: Throwable) {
      }
      // Recover the UI: enqueue a fresh launch, then restart the process so
      // the system hosts the new activity in a clean process. Rate-limited to
      // 3 relaunches per 60s so a startup crash can't blink-loop the device —
      // after that we keep logging but stop restarting.
      try {
        val prefs = context.getSharedPreferences("bt_crash_guard", Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        val windowStart = prefs.getLong("windowStart", 0L)
        val fresh = now - windowStart > 60_000L
        val count = if (fresh) 1 else prefs.getInt("count", 0) + 1
        // commit() (not apply()): we killProcess immediately after, which would
        // discard an async apply() and defeat the rate limit.
        prefs.edit()
          .putLong("windowStart", if (fresh) now else windowStart)
          .putInt("count", count)
          .commit()
        if (count <= 3) {
          val intent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
            addFlags(
              android.content.Intent.FLAG_ACTIVITY_NEW_TASK or
                android.content.Intent.FLAG_ACTIVITY_CLEAR_TASK
            )
          }
          if (intent != null) context.startActivity(intent)
        } else {
          Log.e("BtPlayerCore", "crash loop detected ($count in 60s) — suppressing relaunch")
        }
      } catch (_: Throwable) {
      }
      try {
        android.os.Process.killProcess(android.os.Process.myPid())
        Runtime.getRuntime().exit(0)
      } catch (_: Throwable) {
        try {
          previous?.uncaughtException(thread, throwable)
        } catch (_: Throwable) {
        }
      }
    }
  }

  // endregion

  // region service plumbing

  private fun withMainService(op: (BTPlaybackService) -> Unit) {
    mainHandler.post {
      val service = boundService ?: BTPlaybackService.instance
      if (service != null) {
        op(service)
        return@post
      }
      pendingOps.add(op)
      startAndBindService()
      mainHandler.postDelayed({ flushPendingIfReady() }, 250L)
    }
  }

  private fun startAndBindService() {
    val ctx = appContext.reactContext ?: return
    val intent = Intent(ctx, BTPlaybackService::class.java).setAction(MediaSessionService.SERVICE_INTERFACE)
    try {
      ctx.startService(intent)
    } catch (_: Exception) {
      // Background start restrictions — retry once the app is interactive.
    }
    if (serviceConnection == null) {
      val conn = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
          boundService = (binder as BTPlaybackService.LocalBinder).getService()
          flushPendingIfReady()
        }

        override fun onServiceDisconnected(name: ComponentName?) {
          boundService = null
        }
      }
      serviceConnection = conn
      try {
        ctx.bindService(intent, conn, Context.BIND_AUTO_CREATE)
      } catch (_: Exception) {
      }
    }
    flushPendingIfReady()
  }

  private fun flushPendingIfReady() {
    val service = boundService ?: BTPlaybackService.instance ?: return
    while (pendingOps.isNotEmpty()) {
      val op = pendingOps.removeFirst()
      mainHandler.post { op(service) }
    }
  }

  // endregion

  // region listeners

  private val serviceListener = object : BTPlaybackService.Listener {
    override fun onPlaybackState(state: Map<String, Any?>) = sendEvent("onPlaybackState", state)
    override fun onTrackChanged(item: Map<String, Any?>) = sendEvent("onTrackChanged", item)
    override fun onMediaError(message: String) = sendEvent("onMediaError", mapOf("message" to message))
    override fun onSleepTimerExpired() = sendEvent("onSleepTimerExpired", emptyMap<String, Any?>())
    override fun onAudioSessionReady(sessionId: Int) =
      sendEvent("onAudioSessionReady", mapOf("sessionId" to sessionId))
  }

  private val visualizerListener = object : VisualizerBridge.Listener {
    override fun onFft(bins: FloatArray) = sendEvent("onFft", mapOf("bins" to bins))
    override fun onVisualizerError(message: String) =
      sendEvent("onVisualizerError", mapOf("message" to message))
  }

  private val monitorListener = object : BluetoothProfileMonitor.Listener {
    override fun onMusungoDevice(name: String) = sendEvent("onMusungoDevice", mapOf("name" to name))
    override fun onOutputDeviceChanged(name: String, isBuiltinSpeaker: Boolean, isBluetooth: Boolean) =
      sendEvent(
        "onOutputDeviceChanged",
        mapOf(
          "name" to name,
          "isBuiltinSpeaker" to isBuiltinSpeaker,
          "isBluetooth" to isBluetooth
        )
      )
  }

  // endregion

  // region share

  private fun captureShareIntent(intent: Intent?) {
    if (intent == null) return
    if (intent.action != Intent.ACTION_SEND) return
    val text = intent.getStringExtra(Intent.EXTRA_TEXT)
      ?: intent.getStringExtra(Intent.EXTRA_SUBJECT)
      ?: return
    if (text.isBlank()) return
    pendingShareText = text
    sendEvent("onShareText", mapOf("text" to text))
  }

  // endregion

  companion object {
    @Volatile
    private var pendingShareText: String? = null
  }
}
