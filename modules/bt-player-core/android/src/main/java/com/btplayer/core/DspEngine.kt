package com.btplayer.core

import android.content.Context
import android.media.audiofx.BassBoost
import android.media.audiofx.DynamicsProcessing
import android.media.audiofx.LoudnessEnhancer
import android.media.audiofx.Virtualizer
import android.util.Log

/**
 * Native DSP chain shared by music, Ghost Mode and video.
 *
 * Signal path (effects attach to one audio session in creation order):
 *   BassBoost → Virtualizer → LoudnessEnhancer → DynamicsProcessing
 *                                                        ├─ postEq  (10-band EQ)
 *                                                        ├─ mbc     (Night Cinema stage)
 *                                                        └─ limiter (−1.0 dB / 1 ms / 60 ms — always on)
 *
 * Attach targets: music/ghost → the service ExoPlayer's audioSessionId;
 * video/feed → session 0 (output mix). Exactly one target is active at a time.
 */
class DspEngine private constructor(private val context: Context) {

  companion object {
    const val TAG = "BtDsp"
    const val BAND_COUNT = 10

    /** Post-EQ cutoffs (Hz) — display labels are 31 Hz … 16 kHz. */
    val BAND_CUTOFFS = floatArrayOf(62f, 125f, 250f, 500f, 1000f, 2000f, 4000f, 8000f, 16000f, 20000f)

    @Volatile
    var instance: DspEngine? = null

    fun getOrCreate(context: Context): DspEngine {
      return instance ?: synchronized(this) {
        instance ?: DspEngine(context.applicationContext).also { instance = it }
      }
    }
  }

  private var bassBoost: BassBoost? = null
  private var virtualizer: Virtualizer? = null
  private var loudness: LoudnessEnhancer? = null
  private var dynamics: DynamicsProcessing? = null

  private var sessionId: Int = -1

  // Desired state — re-applied on every attach.
  var eqGains: FloatArray = FloatArray(BAND_COUNT)          // dB, ±12
    private set
  var subBassPercent: Float = 0f                            // 0–100 → BassBoost strength
    private set
  var widenerPercent: Float = 0f                            // 0–100 → Virtualizer strength
    private set
  var preAmpPercent: Float = 0f                             // 0–100 → 0–600 mB
    private set
  var volumeBoostMb: Float = 0f                             // from volume > 100%
  private var currentAutoLevelDb: Float = 0f                // bounded track normalization attenuation
  private val gainRampHandler = android.os.Handler(android.os.Looper.getMainLooper())
  private var gainRampToken = 0
  var nightCinemaEnabled: Boolean = false
    private set
  var speakerSafeActive: Boolean = false
    private set

  private var limiterThresholdDb: Float = -1.0f
  private var limiterAttackMs: Float = 1.0f
  private var limiterReleaseMs: Float = 60.0f

  /** Speaker-safe shelf applied additively when the builtin speaker is active. */
  private val SPEAKER_SHELF = floatArrayOf(-12f, -6f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f)

  @Synchronized
  fun attach(newSessionId: Int) {
    // Zero-tolerance guard: never touch the audio HAL with an invalid session.
    // The EQ screen stays in preview mode until a real session is published.
    if (newSessionId <= 0) {
      Log.i(TAG, "attach refused: audioSessionId=$newSessionId (preview mode)")
      return
    }
    if (newSessionId == sessionId && dynamics != null) return
    release()
    sessionId = newSessionId
    try {
      bassBoost = BassBoost(0, newSessionId).also {
        it.setEnabled(subBassPercent > 0f)
      }
    } catch (e: Throwable) {
      Log.w(TAG, "BassBoost unavailable on session $newSessionId", e)
      bassBoost = null
    }
    try {
      virtualizer = Virtualizer(0, newSessionId).also {
        it.setEnabled(widenerPercent > 0f)
      }
    } catch (e: Throwable) {
      Log.w(TAG, "Virtualizer unavailable on session $newSessionId", e)
      virtualizer = null
    }
    try {
      loudness = LoudnessEnhancer(newSessionId)
    } catch (e: Throwable) {
      Log.w(TAG, "LoudnessEnhancer unavailable on session $newSessionId", e)
      loudness = null
    }
    try {
      val config = DynamicsProcessing.Config.Builder(
        DynamicsProcessing.VARIANT_FAVOR_FREQUENCY_RESOLUTION,
        2,           // stereo
        false, 0,    // preEq not used
        true, BAND_COUNT,  // MBC always in the chain (Night Cinema toggles it at runtime)
        true, BAND_COUNT,  // postEq = the 10-band EQ
        true         // limiter always in the chain
      ).build()
      dynamics = DynamicsProcessing(0, newSessionId, config)
      configureDynamics()
    } catch (e: Throwable) {
      Log.w(TAG, "DynamicsProcessing unavailable on session $newSessionId", e)
      dynamics = null
    }
    applyAll()
  }

  @Synchronized
  fun release() {
    listOfNotNull(bassBoost, virtualizer, loudness, dynamics).forEach { fx ->
      try {
        fx.setEnabled(false)
        fx.release()
      } catch (_: Throwable) {
      }
    }
    bassBoost = null
    virtualizer = null
    loudness = null
    dynamics = null
    sessionId = -1
  }

  @Synchronized
  fun setEqGains(gains: FloatArray) {
    // Never throw across the bridge — pad/truncate to 10 bands instead.
    val normalized = FloatArray(BAND_COUNT)
    for (i in 0 until BAND_COUNT) {
      normalized[i] = gains.getOrElse(i) { 0f }.coerceIn(-12f, 12f)
    }
    eqGains = normalized
    applyEq()
  }

  @Synchronized
  fun setSubBass(percent: Float) {
    subBassPercent = percent.coerceIn(0f, 100f)
    try {
      bassBoost?.run {
        setStrength((subBassPercent / 100f * 1000f).toInt().toShort())
        setEnabled(subBassPercent > 0f)
      }
    } catch (e: Throwable) {
      Log.w(TAG, "setSubBass failed", e)
    }
  }

  @Synchronized
  fun setWidener(percent: Float) {
    widenerPercent = percent.coerceIn(0f, 100f)
    try {
      virtualizer?.run {
        setStrength((widenerPercent / 100f * 1000f).toInt().toShort())
        setEnabled(widenerPercent > 0f)
      }
    } catch (e: Throwable) {
      Log.w(TAG, "setWidener failed", e)
    }
  }

  @Synchronized
  fun setPreAmp(percent: Float) {
    preAmpPercent = percent.coerceIn(0f, 100f)
    applyLoudness()
  }

  @Synchronized
  fun setVolumeBoost(mb: Float) {
    volumeBoostMb = mb.coerceIn(0f, 600f)
    applyLoudness()
  }

  @Synchronized
  fun setAutoLevelDb(db: Float) {
    val from = currentAutoLevelDb
    val to = db.coerceIn(-5f, 0f)
    val token = ++gainRampToken
    // Short bounded envelope over 400 ms, so track changes do not cause a gain step.
    for (step in 1..8) {
      gainRampHandler.postDelayed({
        synchronized(this) {
          if (token != gainRampToken) return@synchronized
          currentAutoLevelDb = from + (to - from) * (step / 8f)
          applyLoudness()
        }
      }, step * 50L)
    }
  }

  @Synchronized
  fun setNightCinema(enabled: Boolean) {
    nightCinemaEnabled = enabled
    val dp = dynamics ?: return
    try {
      for (ch in 0 until dp.channelCount) {
        val mbc = dp.getMbcByChannelIndex(ch)
        mbc.setEnabled(enabled)
        dp.setMbcByChannelIndex(ch, mbc)
      }
      applyEq()
    } catch (e: Throwable) {
      Log.w(TAG, "Night Cinema toggle failed", e)
    }
  }

  @Synchronized
  fun setSpeakerSafe(active: Boolean) {
    if (speakerSafeActive == active) return
    speakerSafeActive = active
    applyEq()
  }

  @Synchronized
  fun setLimiter(thresholdDb: Float, attackMs: Float, releaseMs: Float) {
    limiterThresholdDb = thresholdDb.coerceIn(-20f, 0f)
    limiterAttackMs = attackMs.coerceIn(0.1f, 100f)
    limiterReleaseMs = releaseMs.coerceIn(1f, 1000f)
    applyLimiter()
  }

  // region internals

  private fun configureDynamics() {
    val dp = dynamics ?: return
    try {
      for (ch in 0 until dp.channelCount) {
        // Static band cutoffs.
        for (band in 0 until BAND_COUNT) {
          val eqBand = DynamicsProcessing.EqBand(true, BAND_CUTOFFS[band], 0f)
          dp.setPostEqBandByChannelIndex(ch, band, eqBand)
        }
        // MBC bands: gentle programme compression for Night Cinema.
        for (band in 0 until BAND_COUNT) {
          val mbcBand = DynamicsProcessing.MbcBand(
            true, BAND_CUTOFFS[band],
            10f,    // attack ms
            250f,   // release ms
            2.0f,   // ratio
            -18f,   // threshold dBFS
            6f,     // knee dB
            -60f,   // noise gate threshold
            1.0f,   // expander ratio
            0f, 0f  // pre/post gain
          )
          dp.setMbcBandByChannelIndex(ch, band, mbcBand)
        }
        val mbc = dp.getMbcByChannelIndex(ch)
        mbc.setEnabled(nightCinemaEnabled)
        dp.setMbcByChannelIndex(ch, mbc)
      }
      applyLimiter()
    } catch (e: Throwable) {
      Log.w(TAG, "configureDynamics failed", e)
    }
  }

  private fun applyEq() {
    val dp = dynamics ?: return
    try {
      for (ch in 0 until dp.channelCount) {
        for (band in 0 until BAND_COUNT) {
          var gain = eqGains[band]
          if (nightCinemaEnabled && (band == 5 || band == 6)) gain += 2f  // 2–4 kHz dialogue lift
          if (speakerSafeActive) gain += SPEAKER_SHELF[band]
          gain = gain.coerceIn(-12f, 12f)
          dp.setPostEqBandByChannelIndex(ch, band, DynamicsProcessing.EqBand(true, BAND_CUTOFFS[band], gain))
        }
      }
    } catch (e: Throwable) {
      Log.w(TAG, "applyEq failed", e)
    }
  }

  private fun applyLimiter() {
    val dp = dynamics ?: return
    try {
      for (ch in 0 until dp.channelCount) {
        val limiter = dp.getLimiterByChannelIndex(ch)
        limiter.threshold = limiterThresholdDb
        limiter.attackTime = limiterAttackMs
        limiter.releaseTime = limiterReleaseMs
        limiter.ratio = 20f
        limiter.postGain = 0f
        limiter.linkGroup = 0
        limiter.setEnabled(true)
        dp.setLimiterByChannelIndex(ch, limiter)
      }
    } catch (e: Throwable) {
      Log.w(TAG, "applyLimiter failed", e)
    }
  }

  private fun applyLoudness() {
    val lx = loudness ?: return
    try {
      val targetMb = (preAmpPercent / 100f * 600f + volumeBoostMb + currentAutoLevelDb * 100f).coerceIn(-500f, 1000f)
      lx.setTargetGain(targetMb.toInt())
      lx.setEnabled(targetMb != 0f)
    } catch (e: Throwable) {
      Log.w(TAG, "applyLoudness failed", e)
    }
  }

  private fun applyAll() {
    try {
      bassBoost?.run {
        setStrength((subBassPercent / 100f * 1000f).toInt().toShort())
        setEnabled(subBassPercent > 0f)
      }
    } catch (e: Throwable) {
      Log.w(TAG, "BassBoost apply failed", e)
    }
    try {
      virtualizer?.run {
        setStrength((widenerPercent / 100f * 1000f).toInt().toShort())
        setEnabled(widenerPercent > 0f)
      }
    } catch (e: Throwable) {
      Log.w(TAG, "Virtualizer apply failed", e)
    }
    try {
      applyLoudness()
      applyEq()
      applyLimiter()
      dynamics?.setEnabled(true)
    } catch (e: Throwable) {
      Log.w(TAG, "Dynamics apply failed", e)
    }
  }

  // endregion
}
