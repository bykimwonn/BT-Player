package com.btplayer.core.offline.engine

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.Locale
import java.util.concurrent.TimeUnit

class MediaDownloadException(
  message: String,
  val retryable: Boolean,
  val httpStatus: Int? = null
) : IOException(message)

/** Downloads only caller-authorized direct MP4 links. It never resolves media pages. */
class MediaDownloader(
  private val client: OkHttpClient = OkHttpClient.Builder()
    .connectTimeout(30, TimeUnit.SECONDS)
    .readTimeout(90, TimeUnit.SECONDS)
    .callTimeout(10, TimeUnit.MINUTES)
    .followRedirects(true)
    .build()
) {
  fun download(url: String, destination: File, onProgress: (Int) -> Unit) {
    if (!isAuthorizedDirectMp4Url(url)) {
      throw MediaDownloadException("Only authorized HTTPS .mp4 URLs are allowed", retryable = false)
    }

    val request = Request.Builder()
      .url(url)
      .header("User-Agent", "BTPlayer/1.0 Android")
      .header("Accept", "video/mp4,application/octet-stream;q=0.9,*/*;q=0.5")
      .build()

    client.newCall(request).execute().use { response ->
      if (!response.isSuccessful) {
        val code = response.code
        throw MediaDownloadException("HTTP $code", retryable = isRetryableHttpStatus(code), httpStatus = code)
      }

      val finalUrl = response.request.url
      if (finalUrl.isHttps.not() || isBlockedHost(finalUrl.host)) {
        throw MediaDownloadException("Redirect to a disallowed media host", retryable = false)
      }

      val body = response.body
        ?: throw MediaDownloadException("Empty response body", retryable = true)
      val contentType = body.contentType()?.toString()?.lowercase(Locale.ROOT).orEmpty()
      if (contentType.isNotEmpty() &&
        !contentType.startsWith("video/mp4") &&
        !contentType.startsWith("application/octet-stream")
      ) {
        throw MediaDownloadException("Rejected non-MP4 content-type", retryable = false)
      }

      val parent = destination.parentFile
        ?: throw MediaDownloadException("Invalid destination path", retryable = false)
      if (!parent.exists() && !parent.mkdirs()) {
        throw MediaDownloadException("Could not create vault directory", retryable = true)
      }
      val part = File(parent, destination.name + ".part")
      part.delete()
      val total = body.contentLength()
      var transferred = 0L
      try {
        BufferedInputStream(body.byteStream()).use { input ->
          val signature = ByteArray(MP4_HEADER_LENGTH)
          var signatureLength = 0
          while (signatureLength < signature.size) {
            val count = input.read(signature, signatureLength, signature.size - signatureLength)
            if (count < 0) break
            signatureLength += count
          }
          if (!isMp4Signature(signature, signatureLength)) {
            throw MediaDownloadException("Response is not an ISO Base Media MP4 file", retryable = false)
          }

          FileOutputStream(part).use { output ->
            output.write(signature, 0, signatureLength)
            transferred += signatureLength
            val buffer = ByteArray(BUFFER_SIZE)
            while (true) {
              val count = input.read(buffer)
              if (count < 0) break
              output.write(buffer, 0, count)
              transferred += count
              if (total > 0L) onProgress(((transferred * 100L) / total).toInt().coerceIn(0, 99))
            }
            output.fd.sync()
          }
        }

        if (part.length() < MP4_HEADER_LENGTH) {
          throw MediaDownloadException("Downloaded file is incomplete", retryable = true)
        }
        if (destination.exists() && !destination.delete()) {
          throw MediaDownloadException("Could not replace existing vault file", retryable = true)
        }
        if (!part.renameTo(destination)) {
          part.copyTo(destination, overwrite = true)
          if (!part.delete()) part.deleteOnExit()
        }
        onProgress(100)
      } catch (error: Throwable) {
        part.delete()
        if (error is MediaDownloadException) throw error
        if (error is IOException) throw MediaDownloadException(error.message ?: "Network download failed", retryable = true)
        throw error
      }
    }
  }

  companion object {
    private const val BUFFER_SIZE = 64 * 1024
    private const val MP4_HEADER_LENGTH = 12
    private val BLOCKED_HOSTS = listOf("youtube.com", "youtube-nocookie.com", "youtu.be", "googlevideo.com")

    fun isAuthorizedDirectMp4Url(rawUrl: String): Boolean {
      return try {
        val uri = rawUrl.toHttpUrlOrNull() ?: return false
        uri.isHttps && uri.encodedPath.lowercase(Locale.ROOT).endsWith(".mp4") && !isBlockedHost(uri.host)
      } catch (_: Throwable) {
        false
      }
    }

    fun isRetryableHttpStatus(code: Int): Boolean =
      code == 408 || code == 425 || code == 429 || code in 500..599

    private fun isBlockedHost(host: String): Boolean {
      val normalized = host.lowercase(Locale.ROOT).trimEnd('.')
      return BLOCKED_HOSTS.any { normalized == it || normalized.endsWith(".$it") }
    }

    private fun isMp4Signature(bytes: ByteArray, length: Int): Boolean =
      length >= MP4_HEADER_LENGTH &&
        bytes[4] == 'f'.code.toByte() &&
        bytes[5] == 't'.code.toByte() &&
        bytes[6] == 'y'.code.toByte() &&
        bytes[7] == 'p'.code.toByte()
  }
}
