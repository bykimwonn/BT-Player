package com.btplayer.core

import androidx.media3.common.VideoSize
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class VideoOrientationTest {
  @Test
  fun portraitAndLandscapeAspectRatiosArePreserved() {
    assertEquals(9f / 16f, orientation(9, 16).displayAspectRatio(0)!!, 0.0001f)
    assertEquals(16f / 9f, orientation(16, 9).displayAspectRatio(0)!!, 0.0001f)
  }

  @Test
  fun unappliedMetadataRotationSwapsDisplayRatioAtQuarterTurns() {
    val landscape = orientation(1920, 1080, rotation = 90)
    assertEquals(9f / 16f, landscape.displayAspectRatio(0)!!, 0.0001f)
    assertEquals(9f / 16f, orientation(1920, 1080, rotation = 270).displayAspectRatio(0)!!, 0.0001f)
    assertEquals(16f / 9f, orientation(1920, 1080, rotation = 180).displayAspectRatio(0)!!, 0.0001f)
  }

  @Test
  fun pixelAspectRatioIsAppliedBeforeDisplayRotation() {
    val anamorphic = orientation(720, 576, rotation = 90, pixelRatio = 16f / 15f)
    assertEquals(576f / (720f * (16f / 15f)), anamorphic.displayAspectRatio(0)!!, 0.0001f)
  }

  @Test
  @Suppress("DEPRECATION")
  fun currentMedia3VersionReportsDecoderAppliedRotationAsZero() {
    val media3VideoSize = VideoSize(1920, 1080, 90, 1f)
    assertEquals(0, media3VideoSize.unappliedRotationDegrees)
    assertEquals(0, VideoOrientation.from(media3VideoSize).totalRotationDegrees(0))
  }

  @Test
  fun manualRotationIsAdditiveAndResetRestoresMetadataOrientation() {
    val source = orientation(1920, 1080, rotation = 90)
    assertEquals(180, source.totalRotationDegrees(90))
    assertEquals(16f / 9f, source.displayAspectRatio(90)!!, 0.0001f)
    assertEquals(90, source.totalRotationDegrees(0))
    assertEquals(9f / 16f, source.displayAspectRatio(0)!!, 0.0001f)
  }

  @Test
  fun rotationsAreNormalizedAndMissingDimensionsHaveNoRatio() {
    assertEquals(270, orientation(1920, 1080, rotation = -90).metadataRotationDegrees)
    assertEquals(0, orientation(1920, 1080, rotation = 450).metadataRotationDegrees)
    assertNull(orientation(0, 1080).displayAspectRatio(0))
  }

  private fun orientation(
    width: Int,
    height: Int,
    rotation: Int = 0,
    pixelRatio: Float = 1f
  ) = VideoOrientation(width, height, rotation, pixelRatio)
}
