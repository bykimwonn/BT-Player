package com.btplayer.core

import androidx.media3.common.VideoSize

/**
 * Geometry reported by Media3 for the decoded video output.
 *
 * [VideoSize.unappliedRotationDegrees] is deliberately the only automatic
 * rotation input: a zero value means the renderer has already taken care of
 * source metadata rotation, so the view must not apply it again. Media3 1.9.1
 * deprecates this field and reports zero because rotation is handled internally;
 * the nonzero path remains conditional and cannot duplicate that renderer work.
 */
internal data class VideoOrientation(
  val width: Int,
  val height: Int,
  val unappliedRotationDegrees: Int,
  val pixelWidthHeightRatio: Float
) {
  val metadataRotationDegrees: Int = normalizeDegrees(unappliedRotationDegrees)

  /** Display-space aspect ratio after metadata and user rotation are composed. */
  fun displayAspectRatio(manualRotationDegrees: Int): Float? {
    if (width <= 0 || height <= 0) return null
    val pixelRatio = pixelWidthHeightRatio.takeIf { it.isFinite() && it > 0f } ?: 1f
    val sourceRatio = width.toFloat() * pixelRatio / height.toFloat()
    if (!sourceRatio.isFinite() || sourceRatio <= 0f) return null
    val totalRotation = normalizeDegrees(metadataRotationDegrees + manualRotationDegrees)
    return if (totalRotation == 90 || totalRotation == 270) 1f / sourceRatio else sourceRatio
  }

  fun totalRotationDegrees(manualRotationDegrees: Int): Int =
    normalizeDegrees(metadataRotationDegrees + manualRotationDegrees)

  companion object {
    @Suppress("DEPRECATION")
    fun from(videoSize: VideoSize): VideoOrientation = VideoOrientation(
      width = videoSize.width,
      height = videoSize.height,
      unappliedRotationDegrees = videoSize.unappliedRotationDegrees,
      pixelWidthHeightRatio = videoSize.pixelWidthHeightRatio
    )

    fun normalizeDegrees(degrees: Int): Int = ((degrees % 360) + 360) % 360
  }
}
