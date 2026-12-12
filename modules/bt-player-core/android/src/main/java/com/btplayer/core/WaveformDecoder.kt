package com.btplayer.core

import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.util.Log
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.sqrt

/**
 * Decodes a media file to PCM with MediaExtractor + MediaCodec and reduces it
 * to `bars` RMS amplitude values (0..255) for the waveform scrubber.
 * Runs off the JS thread; callers await the returned IntArray.
 */
object WaveformDecoder {
  private const val TAG = "BtWaveform"
  private const val TIMEOUT_US = 10_000L

  fun analyze(context: Context, uriString: String, bars: Int): IntArray {
    require(bars in 8..4096) { "bars must be 8..4096" }
    val uri = Uri.parse(uriString)
    val extractor = MediaExtractor()
    var codec: MediaCodec? = null
    return try {
      extractor.setDataSource(context, uri, null)

      var trackIndex = -1
      var format: MediaFormat? = null
      for (i in 0 until extractor.trackCount) {
        val f = extractor.getTrackFormat(i)
        val mime = f.getString(MediaFormat.KEY_MIME) ?: continue
        if (mime.startsWith("audio/")) {
          trackIndex = i
          format = f
          break
        }
      }
      require(trackIndex >= 0) { "no audio track in $uriString" }
      extractor.selectTrack(trackIndex)

      val mime = format!!.getString(MediaFormat.KEY_MIME)!!
      val sampleRate = if (format.containsKey(MediaFormat.KEY_SAMPLE_RATE)) format.getInteger(MediaFormat.KEY_SAMPLE_RATE) else 44100
      val channelCount = if (format.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) format.getInteger(MediaFormat.KEY_CHANNEL_COUNT) else 2
      val durationUs = if (format.containsKey(MediaFormat.KEY_DURATION)) format.getLong(MediaFormat.KEY_DURATION) else 0L

      codec = MediaCodec.createDecoderByType(mime)
      codec.configure(format, null, null, 0)
      codec.start()

      val totalFrames = if (durationUs > 0 && sampleRate > 0) durationUs * sampleRate / 1_000_000 else 0L
      val sums = LongArray(bars)
      val counts = LongArray(bars)
      var framesRead = 0L

      val info = MediaCodec.BufferInfo()
      var inputDone = false
      var outputDone = false
      var drainAttempts = 0
      val scratch = ShortArray(8192)

      while (!outputDone) {
        if (!inputDone) {
          val inIndex = codec.dequeueInputBuffer(TIMEOUT_US)
          if (inIndex >= 0) {
            val inBuf = codec.getInputBuffer(inIndex)!!
            val size = extractor.readSampleData(inBuf, 0)
            if (size < 0) {
              codec.queueInputBuffer(inIndex, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputDone = true
            } else {
              codec.queueInputBuffer(inIndex, 0, size, extractor.sampleTime, 0)
              extractor.advance()
            }
          }
        }

        val outIndex = codec.dequeueOutputBuffer(info, TIMEOUT_US)
        when {
          outIndex >= 0 -> {
            val outBuf = codec.getOutputBuffer(outIndex)!!
            if (info.size > 0) {
              outBuf.position(info.offset)
              outBuf.limit(info.offset + info.size)
              val bytes = ByteArray(info.size)
              outBuf.get(bytes)
              val shorts = ByteBuffer.wrap(bytes).order(ByteOrder.nativeOrder()).asShortBuffer()
              val frameCount = shorts.remaining() / channelCount
              for (f in 0 until frameCount) {
                var acc = 0L
                for (c in 0 until channelCount) {
                  acc += abs(shorts.get(f * channelCount + c).toInt())
                }
                val avg = acc / channelCount
                val bar = if (totalFrames > 0) {
                  ((framesRead + f) * bars / totalFrames).toInt()
                } else {
                  0
                }
                if (bar in 0 until bars) {
                  sums[bar] += avg
                  counts[bar]++
                }
              }
              framesRead += frameCount
            }
            codec.releaseOutputBuffer(outIndex, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
          }
          outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> Unit
          outIndex == MediaCodec.INFO_TRY_AGAIN_LATER -> {
            if (inputDone) {
              drainAttempts++
              if (drainAttempts > 2000) outputDone = true
            }
          }
        }
      }

      // If duration was unknown, distribute collected frames evenly across bars.
      if (totalFrames == 0L && framesRead > 0) {
        val perBar = framesRead / bars
        if (perBar > 0) {
          // Sums were all accumulated into bar 0 — redistribute by chunking is
          // not possible without re-decode; scale bar 0 across the strip instead.
          val avg0 = if (counts[0] > 0) sums[0] / counts[0] else 0L
          for (b in 0 until bars) {
            sums[b] = avg0
            counts[b] = 1
          }
        }
      }

      // RMS → perceptual 0..255, normalized to the loudest bar.
      val avgs = FloatArray(bars)
      var maxAvg = 0f
      for (b in 0 until bars) {
        val avg = if (counts[b] > 0) sums[b].toDouble() / counts[b] else 0.0
        val rms = sqrt(avg / 32768.0).toFloat()
        avgs[b] = rms
        if (rms > maxAvg) maxAvg = rms
      }
      val scale = if (maxAvg > 0.001f) 1f / maxAvg else 0f
      IntArray(bars) { b -> (avgs[b] * scale * 255f).toInt().coerceIn(0, 255) }
    } catch (e: Exception) {
      Log.w(TAG, "waveform analysis failed for $uriString", e)
      IntArray(bars)
    } finally {
      try {
        codec?.stop()
        codec?.release()
      } catch (_: Exception) {
      }
      extractor.release()
    }
  }
}
