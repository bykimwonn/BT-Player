package com.btplayer.core.offline.engine

import okhttp3.OkHttpClient
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class MediaDownloaderTest {
  @Test
  fun everyHttpErrorResponseIsClassifiedAndSurfaced() {
    val held = HeldCertificate.Builder().addSubjectAltName("localhost").build()
    val certificates = HandshakeCertificates.Builder()
      .heldCertificate(held)
      .addTrustedCertificate(held.certificate)
      .build()
    val client = OkHttpClient.Builder()
      .sslSocketFactory(certificates.sslSocketFactory(), certificates.trustManager)
      .build()
    val server = MockWebServer()
    server.useHttps(certificates.sslSocketFactory(), false)
    server.start()
    val temp = createTempDir(prefix = "vault-http-test-")

    try {
      val url = server.url("/authorized.mp4").newBuilder().scheme("https").build().toString()
      val downloader = MediaDownloader(client)
      for (status in 400..599) {
        server.enqueue(MockResponse().setResponseCode(status).setBody("error"))
        try {
          downloader.download(url, File(temp, "$status.mp4")) {}
          throw AssertionError("Expected HTTP $status to fail")
        } catch (error: MediaDownloadException) {
          assertEquals(status, error.httpStatus)
          val expectedRetryable = status == 408 || status == 425 || status == 429 || status in 500..599
          assertEquals("retry policy for HTTP $status", expectedRetryable, error.retryable)
        }
      }
    } finally {
      server.shutdown()
      temp.deleteRecursively()
    }
  }

  @Test
  fun onlyAuthorizedDirectHttpsMp4UrlsAreAccepted() {
    assertTrue(MediaDownloader.isAuthorizedDirectMp4Url("https://cdn.example.org/media/clip.mp4?sig=abc"))
    assertFalse(MediaDownloader.isAuthorizedDirectMp4Url("http://cdn.example.org/media/clip.mp4"))
    assertFalse(MediaDownloader.isAuthorizedDirectMp4Url("https://www.youtube.com/watch?v=abcdefghijk"))
    assertFalse(MediaDownloader.isAuthorizedDirectMp4Url("https://r4---sn.googlevideo.com/videoplayback?id=1"))
    assertFalse(MediaDownloader.isAuthorizedDirectMp4Url("https://cdn.example.org/watch?id=clip"))
  }
}
