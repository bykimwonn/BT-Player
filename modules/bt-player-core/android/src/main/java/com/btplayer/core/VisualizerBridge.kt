package com.btplayer.core

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.audiofx.Visualizer
import androidx.core.content.ContextCompat
import android.os.Handler
import android.os.Looper
import android.util.Log
import kotlin.math.abs
import kotlin.math.hypot

/**
 * Reads live FFT from the output mix (audio session 0) and reduces it to the
 * 64 logarithmically spaced 0–255 bins the JS visualizer renders at 60 fps.
 *
 * Smoothing: fast attack (0.6), slow release (0.15) so beats snap and tails glide.
 */
class VisualizerBridge private constructor(private val context: Context) {

  interface Listener {
    fun onFft(bins: FloatArray)
    fun onVisualizerError(message: String)
  }

  companion object {
    const val TAG = "BtVisualizer"
    const val BIN_COUNT = 64
    private const val MIN_FREQ = 20f
    private const val MAX_FREQ = 20000f
    private const val ATTACK = 0.6f
    private const val RELEASE = 0.15f

    @Volatile
    var instance: VisualizerBridge? = null

    fun getOrCreate(context: Context): VisualizerBridge {
      return instance ?: synchronized(this) {
        instance ?: VisualizerBridge(context.applicationContext).also { instance = it }
      }
    }
  }

  var listener: Listener? = null

  private var visualizer: Visualizer? = null
  private var smoothed = FloatArray(BIN_COUNT)
  private var fftSize = 0
  private var sampleRate = 44100
  private var started = false

  @Synchronized
  fun start(): Boolean {
    if (started) return true
    // RECORD_AUDIO is required to attach the capture — check before touching
    // the HAL so a denied grant can never crash the Stage screen.
    val granted = ContextCompat.checkSelfPermission(
      context, Manifest.permission.RECORD_AUDIO
    ) == PackageManager.PERMISSION_GRANTED
    if (!granted) {
      Log.w(TAG, "RECORD_AUDIO not granted — visualizer stays off")
      listener?.onVisualizerError("RECORD_AUDIO permission not granted")
      return false
    }
    // Session 0 = output mix, the only valid capture target for post-DSP FFT.
    // Negative/unset ids are rejected outright.
    return try {
      val viz = Visualizer(0)
      val maxRate = Visualizer.getMaxCaptureRate().coerceAtMost(20000)
      viz.setDataCaptureListener(
        object : Visualizer.OnDataCaptureListener {
          override fun onWaveFormDataCapture(v: Visualizer?, waveform: ByteArray?, samplingRate: Int) {}

          override fun onFftDataCapture(v: Visualizer?, fft: ByteArray?, samplingRate: Int) {
            if (fft != null) processFft(fft, samplingRate)
          }
        },
        maxRate,
        false,
        true
      )
      viz.setCaptureSize(Visualizer.getCaptureSizeRange()[1])
      fftSize = viz.captureSize
      viz.setEnabled(true)
      visualizer = viz
      started = true
      true
    } catch (e: Throwable) {
      Log.w(TAG, "Visualizer start failed", e)
      try {
        listener?.onVisualizerError(e.message ?: "visualizer unavailable")
      } catch (_: Throwable) {
      }
      started = false
      false
    }
  }

  @Synchronized
  fun stop() {
    try {
      visualizer?.setEnabled(false)
      visualizer?.release()
    } catch (_: Throwable) {
    }
    visualizer = null
    started = false
    smoothed = FloatArray(BIN_COUNT)
  }

  val isStarted: Boolean get() = started

  private fun processFft(fft: ByteArray, samplingRate: Int) {
    // Runs on the audio HAL callback thread — an escaping exception would kill
    // the process, so the entire body is fenced.
    try {
      processFftInner(fft, samplingRate)
    } catch (e: Throwable) {
      Log.w(TAG, "FFT processing failed", e)
    }
  }

  private fun processFftInner(fft: ByteArray, samplingRate: Int) {
    sampleRate = samplingRate
    // Android FFT layout: [0]=DC, [1]=Nyquist, then interleaved real/imag pairs.
    val usableBins = fftSize / 2
    if (usableBins < 2) return
    val nyquist = samplingRate / 2f
    val raw = FloatArray(BIN_COUNT)

    for (bin in 0 until BIN_COUNT) {
      val f0 = MIN_FREQ * Math.pow((MAX_FREQ / MIN_FREQ).toDouble(), bin.toDouble() / BIN_COUNT).toFloat()
      val f1 = MIN_FREQ * Math.pow((MAX_FREQ / MIN_FREQ).toDouble(), (bin + 1).toDouble() / BIN_COUNT).toFloat()
      val idx0 = ((f0 / nyquist) * (usableBins - 1)).toInt().coerceIn(0, usableBins - 1)
      val idx1 = ((f1 / nyquist) * (usableBins - 1)).toInt().coerceIn(idx0, usableBins - 1)

      var sum = 0f
      var count = 0
      for (i in idx0..idx1) {
        // Layout: [0]=DC, [1]=Nyquist, pairs (re, im) at [2i], [2i+1].
        val re = fft[2 * i].toInt()
        val im = fft[2 * i + 1].toInt()
        sum += hypot(re.toFloat(), im.toFloat())
        count++
      }
      val avg = if (count > 0) sum / count else 0f
      // Perceptual scaling: magnitude → 0..255.
      raw[bin] = (kotlin.math.sqrt(avg / 64f).coerceIn(0f, 1f) * 255f)
    }

    for (bin in 0 until BIN_COUNT) {
      smoothed[bin] = if (raw[bin] > smoothed[bin]) {
        smoothed[bin] + (raw[bin] - smoothed[bin]) * ATTACK
      } else {
        smoothed[bin] + (raw[bin] - smoothed[bin]) * RELEASE
      }
    }
    try {
      listener?.onFft(smoothed.copyOf())
    } catch (_: Throwable) {
    }
  }
}
