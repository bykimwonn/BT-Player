package com.btplayer.core

import android.content.ContentValues
import android.content.Context
import android.content.SharedPreferences
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Environment
import android.os.StatFs
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.CoroutineWorker
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

/**
 * Module 3 — TikTok-style 3,000-video rolling offline pool.
 *
 * - Sharded storage `Android/media/<pkg>/OfflinePool/shard_00..29` (100 files
 *   per shard, `.nomedia` keeps the Gallery clean).
 * - SQLite index `rolling_feed_pool` with video_id PK (no duplicate downloads),
 *   sequential feed_index, status lifecycle
 *   QUEUED → DOWNLOADING → UNWATCHED_READY → WATCHED_BUFFER → PURGED.
 * - Look-ahead prefetch worker (max 3 concurrent) under WorkManager network
 *   constraints, exact "10 videos ahead" auto-delete sweep, pin protection,
 *   2.0 GB free-storage guardrail, and automatic refill on connectivity.
 */
object RollingPool {
  private const val TAG = "RollingPool"
  const val WORK_NAME = "pool_refill"
  private const val PREFS = "bt_pool_prefs"
  private const val MIN_FREE_BYTES = 2L * 1024L * 1024L * 1024L // 2.0 GB
  private const val MAX_ATTEMPTS = 3
  private const val SHARD_COUNT = 30
  private const val SHARD_MAX_FILES = 100
  private const val CACHE_PURGE_WINDOW = 10

  val STATUS_QUEUED = "QUEUED"
  val STATUS_DOWNLOADING = "DOWNLOADING"
  val STATUS_READY = "UNWATCHED_READY"
  val STATUS_WATCHED = "WATCHED_BUFFER"
  val STATUS_PURGED = "PURGED"

  /** Set by the module so the pool can ask JS for fresh candidates. */
  @Volatile
  var onNeedsRefill: (() -> Unit)? = null

  private lateinit var appContext: Context
  private lateinit var prefs: SharedPreferences
  private var db: PoolDb? = null
  private var networkCallback: ConnectivityManager.NetworkCallback? = null

  // region lifecycle

  fun start(context: Context) {
    if (::appContext.isInitialized) return
    appContext = context.applicationContext
    prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    db = PoolDb(appContext)
    registerNetworkCallback()
    scheduleRefill()
    scheduleBackground()
  }

  /**
   * Periodic background refill (every 6h) — WorkManager persists this across
   * process death and reboots, so queued downloads keep flowing even when the
   * app is never opened. Constraints follow the data mode (WI-FI ONLY ⇒
   * UNMETERED). Re-enqueued with UPDATE on every configure() so mode changes
   * take effect immediately.
   */
  private fun scheduleBackground() {
    try {
      val mode = dataMode()
      if (mode == "WIFI_ONLY_OFFLINE_ONLY") return
      val networkType = if (mode == "WIFI_ONLY") NetworkType.UNMETERED else NetworkType.CONNECTED
      val constraints = Constraints.Builder()
        .setRequiredNetworkType(networkType)
        .build()
      val request = PeriodicWorkRequestBuilder<PoolRefillWorker>(6, TimeUnit.HOURS)
        .setConstraints(constraints)
        .build()
      WorkManager.getInstance(appContext)
        .enqueueUniquePeriodicWork("pool_periodic", ExistingPeriodicWorkPolicy.UPDATE, request)
    } catch (t: Throwable) {
      Log.w(TAG, "scheduleBackground failed", t)
    }
  }

  fun stop() {
    networkCallback?.let { cb ->
      try {
        val cm = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        cm.unregisterNetworkCallback(cb)
      } catch (_: Throwable) {
      }
    }
    networkCallback = null
    try {
      db?.close()
    } catch (_: Throwable) {
    }
    db = null
    onNeedsRefill = null
  }

  private fun database(): SQLiteDatabase {
    val d = db ?: throw IllegalStateException("RollingPool not started")
    return d.writableDatabase
  }

  // endregion

  // region configuration

  fun configure(dataMode: String, targetSize: Int) {
    prefs.edit()
      .putString("dataMode", dataMode)
      .putInt("targetSize", targetSize.coerceIn(500, 3000))
      .apply()
    scheduleRefill()
    scheduleBackground()
  }

  fun dataMode(): String = prefs.getString("dataMode", "WIFI_AGGRESSIVE") ?: "WIFI_AGGRESSIVE"

  fun targetSize(): Int = prefs.getInt("targetSize", 3000)

  fun currentIndex(): Int = prefs.getInt("currentIndex", 0)

  // endregion

  // region sharded storage

  fun poolRoot(): File =
    File(Environment.getExternalStorageDirectory(), "Android/media/${appContext.packageName}/OfflinePool")

  private fun shardDir(index: Int): File {
    val dir = File(poolRoot(), "shard_%02d".format(index))
    if (!dir.exists()) {
      dir.mkdirs()
      File(dir, ".nomedia").createNewFile()
    }
    return dir
  }

  /** First shard with fewer than [SHARD_MAX_FILES] files — stays ≤100/folder. */
  private fun pickShard(): File {
    for (i in 0 until SHARD_COUNT) {
      val dir = File(poolRoot(), "shard_%02d".format(i))
      val count = dir.listFiles()?.count { it.isFile && !it.name.startsWith(".") } ?: 0
      if (count < SHARD_MAX_FILES) return shardDir(i)
    }
    return shardDir(SHARD_COUNT - 1) // pool full — caller stops before this
  }

  fun hasRoomForMoreShards(): Boolean {
    for (i in 0 until SHARD_COUNT) {
      val dir = File(poolRoot(), "shard_%02d".format(i))
      val count = dir.listFiles()?.count { it.isFile && !it.name.startsWith(".") } ?: 0
      if (count < SHARD_MAX_FILES) return true
    }
    return false
  }

  // endregion

  // region index operations

  /** Insert candidates (video_id PK — duplicates are silently ignored). */
  fun addCandidates(json: String): Int {
    return try {
      val arr = JSONArray(json)
      val db = database()
      var added = 0
      db.beginTransaction()
      try {
        for (i in 0 until arr.length()) {
          val o = arr.getJSONObject(i)
          val id = o.optString("videoId").trim()
          val url = o.optString("url").trim()
          if (id.isEmpty() || url.isEmpty()) continue
          // A failed URL is usually short-lived or rejected (403). The next
          // feed cycle resolves a fresh URL for the same id; refresh only a
          // failed queued row, never replace a ready or currently-downloading row.
          val existing = db.rawQuery(
            "SELECT status, attempts FROM rolling_feed_pool WHERE video_id=?",
            arrayOf(id)
          ).use { c -> if (c.moveToFirst()) c.getString(0) to c.getInt(1) else null }
          if (existing != null) {
            if (existing.first == STATUS_QUEUED && existing.second > 0) {
              val changed = db.update(
                "rolling_feed_pool",
                ContentValues().apply {
                  put("stream_url", url)
                  put("title", o.optString("title", "Untitled"))
                  put("creator", o.optString("creator", "Unknown"))
                  put("topic_tag", o.optString("topic", "For You"))
                  put("duration_ms", o.optLong("durationMs", 0L))
                  put("attempts", 0)
                },
                "video_id=? AND status=? AND attempts>0",
                arrayOf(id, STATUS_QUEUED)
              )
              if (changed > 0) added++
            }
            continue
          }
          val cv = ContentValues().apply {
            put("video_id", id)
            put("stream_url", url)
            put("title", o.optString("title", "Untitled"))
            put("creator", o.optString("creator", "Unknown"))
            put("topic_tag", o.optString("topic", "For You"))
            put("duration_ms", o.optLong("durationMs", 0L))
            put("status", STATUS_QUEUED)
            put("is_pinned", 0)
            put("attempts", 0)
            put("created_at", System.currentTimeMillis())
            put(
              "feed_index",
              db.rawQuery("SELECT IFNULL(MAX(feed_index),0)+1 FROM rolling_feed_pool", null).use { c ->
                c.moveToFirst()
                c.getInt(0)
              }
            )
          }
          val rowId = db.insertWithOnConflict("rolling_feed_pool", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
          if (rowId != -1L) added++
        }
        db.setTransactionSuccessful()
      } finally {
        db.endTransaction()
      }
      // Recycle rows that burned every attempt (expired stream URLs etc.) so
      // claimNext never keeps hitting dead entries ahead of fresh candidates.
      try {
        db.execSQL(
          "DELETE FROM rolling_feed_pool WHERE status='$STATUS_QUEUED' AND attempts>=$MAX_ATTEMPTS AND is_pinned=0"
        )
      } catch (_: Throwable) {
      }
      if (added > 0) {
        prefs.edit().putLong("lastRefillAt", System.currentTimeMillis()).apply()
        scheduleRefill()
      }
      added
    } catch (t: Throwable) {
      Log.w(TAG, "addCandidates failed", t)
      0
    }
  }

  /** JS-side refill stats (last fetch/resolve counts) for the ⋮ diagnostics. */
  fun noteRefill(json: String) {
    try {
      prefs.edit().putString("lastRefillNote", json).apply()
    } catch (_: Throwable) {
    }
  }

  /** Explicit delete from the vault — removes the file and the row. */
  fun removeRow(videoId: String): Boolean {
    return try {
      val path = database().rawQuery(
        "SELECT local_file_path FROM rolling_feed_pool WHERE video_id=?",
        arrayOf(videoId)
      ).use { c -> if (c.moveToFirst()) c.getString(0) else null }
      if (!path.isNullOrEmpty()) {
        try {
          File(path).delete()
        } catch (_: Throwable) {
        }
      }
      database().delete("rolling_feed_pool", "video_id=?", arrayOf(videoId)) > 0
    } catch (t: Throwable) {
      Log.w(TAG, "removeRow failed", t)
      false
    }
  }

  /** True while downloadable work remains (prevents empty-worker requeue loops). */
  fun hasQueuedWork(): Boolean {
    return try {
      database().rawQuery(
        "SELECT COUNT(*) FROM rolling_feed_pool WHERE status='$STATUS_QUEUED' AND attempts<$MAX_ATTEMPTS",
        null
      ).use { if (it.moveToFirst()) it.getInt(0) > 0 else false }
    } catch (_: Throwable) {
      false
    }
  }

  /** Live pill status: `{ready, queued, downloading, watched, pinned, target, purged}`. */
  fun statusJson(): String {
    return try {
      val db = database()
      fun count(sql: String): Int {
        db.rawQuery(sql, null).use { c ->
          return if (c.moveToFirst()) c.getInt(0) else 0
        }
      }
      val ready = count("SELECT COUNT(*) FROM rolling_feed_pool WHERE status='$STATUS_READY'")
      val queued = count("SELECT COUNT(*) FROM rolling_feed_pool WHERE status='$STATUS_QUEUED' AND attempts<$MAX_ATTEMPTS")
      val downloading = count("SELECT COUNT(*) FROM rolling_feed_pool WHERE status='$STATUS_DOWNLOADING'")
      val watched = count("SELECT COUNT(*) FROM rolling_feed_pool WHERE status='$STATUS_WATCHED'")
      val pinned = count("SELECT COUNT(*) FROM rolling_feed_pool WHERE is_pinned=1 AND status!='$STATUS_PURGED'")
      val purged = count("SELECT COUNT(*) FROM rolling_feed_pool WHERE status='$STATUS_PURGED'")
      JSONObject()
        .put("ready", ready)
        .put("queued", queued)
        .put("downloading", downloading)
        .put("watched", watched)
        .put("pinned", pinned)
        .put("purged", purged)
        .put("target", targetSize())
        .put("currentIndex", currentIndex())
        .put("dataMode", dataMode())
        .put("lastRefillAt", prefs.getLong("lastRefillAt", 0L))
        .put("lastRefillNote", prefs.getString("lastRefillNote", "") ?: "")
        .put("lastDownloadError", prefs.getString("lastDownloadError", "") ?: "")
        .put("lastFailedCandidate", prefs.getString("lastFailedCandidate", "") ?: "")
        .toString()
    } catch (t: Throwable) {
      Log.w(TAG, "statusJson failed", t)
      "{}"
    }
  }

  /** Paginated ready rows (LIMIT 30) in sequential feed order for offline playback. */
  fun listJson(offset: Int, limit: Int): String {
    return try {
      val db = database()
      val arr = JSONArray()
      db.rawQuery(
        "SELECT video_id, title, creator, topic_tag, duration_ms, local_file_path, is_pinned, feed_index " +
          "FROM rolling_feed_pool WHERE status='$STATUS_READY' AND local_file_path IS NOT NULL " +
          "ORDER BY feed_index ASC LIMIT ? OFFSET ?",
        arrayOf(limit.coerceIn(1, 300).toString(), offset.coerceAtLeast(0).toString())
      ).use { c ->
        while (c.moveToNext()) {
          val path = c.getString(5) ?: continue
          arr.put(
            JSONObject()
              .put("videoId", c.getString(0))
              .put("title", c.getString(1))
              .put("creator", c.getString(2))
              .put("topic", c.getString(3))
              .put("durationMs", c.getLong(4))
              .put("localPath", path)
              .put("pinned", c.getInt(6) == 1)
              .put("feedIndex", c.getInt(7))
          )
        }
      }
      arr.toString()
    } catch (t: Throwable) {
      Log.w(TAG, "listJson failed", t)
      "[]"
    }
  }

  /** ≥5s / ≥70% watch threshold hit — park the row in the sweep window. */
  fun markWatched(videoId: String, currentIndex: Int) {
    try {
      saveCurrentIndex(currentIndex)
      database().update(
        "rolling_feed_pool",
        ContentValues().apply {
          put("status", STATUS_WATCHED)
          put("watched_at_index", currentIndex)
        },
        "video_id=? AND status=?",
        arrayOf(videoId, STATUS_READY)
      )
    } catch (t: Throwable) {
      Log.w(TAG, "markWatched failed", t)
    }
  }

  fun setPinned(videoId: String, pinned: Boolean) {
    try {
      database().update(
        "rolling_feed_pool",
        ContentValues().apply { put("is_pinned", if (pinned) 1 else 0) },
        "video_id=?",
        arrayOf(videoId)
      )
    } catch (t: Throwable) {
      Log.w(TAG, "setPinned failed", t)
    }
  }

  private fun saveCurrentIndex(index: Int) {
    prefs.edit().putInt("currentIndex", index).apply()
  }

  /**
   * Exact "10-videos-ahead" sweep, run on every feed page change: delete the
   * file, purge cached stream segments, mark PURGED (row kept so the video
   * is never re-downloaded). Pinned rows are exempt.
   */
  fun onFeedPageChanged(currentIndex: Int): String {
    saveCurrentIndex(currentIndex)
    var purged = 0
    try {
      val db = database()
      val expired = ArrayList<Pair<String, String>>()
      db.rawQuery(
        "SELECT video_id, stream_url FROM rolling_feed_pool " +
          "WHERE status='$STATUS_WATCHED' AND is_pinned=0 AND watched_at_index IS NOT NULL " +
          "AND (? - watched_at_index) >= $CACHE_PURGE_WINDOW",
        arrayOf(currentIndex.toString())
      ).use { c ->
        while (c.moveToNext()) expired.add(c.getString(0) to (c.getString(1) ?: ""))
      }
      for ((id, url) in expired) {
        try {
          val cursor = db.rawQuery(
            "SELECT local_file_path FROM rolling_feed_pool WHERE video_id=?",
            arrayOf(id)
          )
          val path = cursor.use { if (it.moveToFirst()) it.getString(0) else null }
          if (path != null) {
            val f = File(path)
            if (f.exists()) f.delete()
          }
        } catch (_: Throwable) {
        }
        try {
          if (url.isNotEmpty()) BTPlaybackService.sharedCache?.removeResource(url)
        } catch (_: Throwable) {
        }
        db.update(
          "rolling_feed_pool",
          ContentValues().apply {
            put("status", STATUS_PURGED)
            putNull("local_file_path")
            put("file_size_bytes", 0)
          },
          "video_id=?",
          arrayOf(id)
        )
        purged++
      }
    } catch (t: Throwable) {
      Log.w(TAG, "sweep failed", t)
    }
    scheduleRefill()
    return purged.toString()
  }

  // endregion

  // region refill scheduling

  fun scheduleRefill() {
    try {
      val mode = dataMode()
      if (mode == "WIFI_ONLY_OFFLINE_ONLY") return
      if (!isOnline()) return
      if (!hasRoomForMoreShards()) return
      if (deficit() <= 0 && !needsLookAhead()) return

      val networkType = when (mode) {
        "WIFI_ONLY" -> NetworkType.UNMETERED
        else -> NetworkType.CONNECTED
      }
      val constraints = Constraints.Builder()
        .setRequiredNetworkType(networkType)
        .build()
      val request = OneTimeWorkRequestBuilder<PoolRefillWorker>()
        .setConstraints(constraints)
        .setBackoffCriteria(BackoffPolicy.LINEAR, 30, TimeUnit.SECONDS)
        .build()
      WorkManager.getInstance(appContext)
        .enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.KEEP, request)
    } catch (t: Throwable) {
      Log.w(TAG, "scheduleRefill failed", t)
    }
  }

  fun deficit(): Int {
    val ready = try {
      database().rawQuery("SELECT COUNT(*) FROM rolling_feed_pool WHERE status='$STATUS_READY'", null).use {
        if (it.moveToFirst()) it.getInt(0) else 0
      }
    } catch (_: Throwable) {
      0
    }
    return (targetSize() - ready).coerceAtLeast(0)
  }

  /** SMART_MOBILE: only look ahead `currentIndex + 10`. */
  private fun needsLookAhead(): Boolean {
    if (dataMode() != "SMART_MOBILE") return deficit() > 0
    val ahead = try {
      database().rawQuery(
        "SELECT COUNT(*) FROM rolling_feed_pool WHERE status IN ('$STATUS_READY','$STATUS_QUEUED','$STATUS_DOWNLOADING')",
        null
      ).use { if (it.moveToFirst()) it.getInt(0) else 0 }
    } catch (_: Throwable) {
      0
    }
    return ahead < currentIndex() + 10
  }

  fun isOnline(): Boolean {
    return try {
      val cm = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
      val caps = cm.getNetworkCapabilities(cm.activeNetwork)
      caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
    } catch (_: Throwable) {
      false
    }
  }

  private fun registerNetworkCallback() {
    try {
      val cm = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
      val cb = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
          try {
            scheduleRefill()
            if (deficit() > 0 || needsLookAhead()) onNeedsRefill?.invoke()
          } catch (t: Throwable) {
            Log.w(TAG, "network callback failed", t)
          }
        }
      }
      cm.registerDefaultNetworkCallback(cb)
      networkCallback = cb
    } catch (t: Throwable) {
      Log.w(TAG, "registerNetworkCallback failed", t)
    }
  }

  // endregion

  // region download engine (max 3 concurrent, 2 GB guardrail)

  /**
   * Claims and downloads QUEUED rows until the queue drains or the storage
   * guardrail trips. Returns the number of rows fully processed.
   */
  suspend fun drainQueue(): Int {
    var processed = 0
    while (true) {
      if (!isOnline()) break
      if (!hasRoomForMoreShards()) break
      if (!hasFreeSpace()) {
        Log.i(TAG, "storage below 2.0 GB — refill paused")
        break
      }
      val row = claimNext() ?: break
      downloadRow(row)
      processed++
    }
    return processed
  }

  private data class Row(
    val videoId: String,
    val url: String,
    val title: String = "Untitled",
    val creator: String = "Unknown",
    val topic: String = "For You",
    val durationMs: Long = 0L
  )

  private fun claimNext(): Row? {
    return try {
      val db = database()
      db.beginTransaction()
      try {
        var row: Row? = null
        db.rawQuery(
          "SELECT video_id, stream_url, title, creator, topic_tag, duration_ms FROM rolling_feed_pool " +
            "WHERE status='$STATUS_QUEUED' AND attempts<$MAX_ATTEMPTS " +
            "ORDER BY feed_index ASC LIMIT 1",
          null
        ).use { c ->
          if (c.moveToFirst()) {
            row = Row(
              c.getString(0), c.getString(1), c.getString(2), c.getString(3),
              c.getString(4), c.getLong(5)
            )
          }
        }
        val claimed = row ?: null
        if (claimed != null) {
          val n = db.update(
            "rolling_feed_pool",
            ContentValues().apply { put("status", STATUS_DOWNLOADING) },
            "video_id=? AND status=?",
            arrayOf(claimed.videoId, STATUS_QUEUED)
          )
          if (n == 0) null else claimed.also { db.setTransactionSuccessful() }
        } else {
          db.setTransactionSuccessful()
          null
        }
      } finally {
        db.endTransaction()
      }
    } catch (t: Throwable) {
      Log.w(TAG, "claimNext failed", t)
      null
    }
  }

  private fun hasFreeSpace(): Boolean {
    return try {
      val root = poolRoot().also { it.mkdirs() }
      StatFs(root.path).availableBytes >= MIN_FREE_BYTES
    } catch (_: Throwable) {
      true // unknown — let the download proceed rather than stall forever
    }
  }

  private fun downloadRow(row: Row) {
    val tmp: File
    val dest: File
    try {
      val dir = pickShard()
      tmp = File(dir, "${row.videoId}.part")
      dest = File(dir, "${row.videoId}.mp4")
      if (dest.exists() && dest.length() > 0) {
        finalizeRow(row.videoId, dest, dest.length())
        return
      }
    } catch (t: Throwable) {
      failRow(row.videoId)
      return
    }

    var conn: HttpURLConnection? = null
    try {
      conn = URL(row.url).openConnection() as HttpURLConnection
      conn.instanceFollowRedirects = true
      conn.connectTimeout = 15_000
      conn.readTimeout = 30_000
      // Match the Android player client used to obtain the signed URL. Some
      // googlevideo hosts reject generic Chrome UAs or requests without a
      // YouTube origin/referrer, returning 403 for an otherwise valid URL.
      conn.setRequestProperty("User-Agent", "com.google.android.youtube/19.09.37 (Linux; U; Android 14) gzip")
      conn.setRequestProperty("Referer", "https://www.youtube.com/")
      conn.setRequestProperty("Origin", "https://www.youtube.com")
      conn.setRequestProperty("Accept", "*/*")
      conn.setRequestProperty("Accept-Encoding", "identity")
      conn.setRequestProperty("Range", "bytes=0-")
      val cookie = android.webkit.CookieManager.getInstance().getCookie("https://www.youtube.com")
      if (!cookie.isNullOrEmpty()) conn.setRequestProperty("Cookie", cookie)
      val code = conn.responseCode
      if (code !in 200..299) throw java.io.IOException("HTTP $code")
      // Guard: a watch-page / consent / error response must never be saved as
      // a playable file — reject HTML/JSON and let attempts++ recycle the row.
      val ct = (conn.contentType ?: "").lowercase()
      if (ct.contains("text/html") || ct.contains("application/json") || ct.contains("text/plain")) {
        throw java.io.IOException("non-video content-type=$ct")
      }
      conn.inputStream.use { input ->
        FileOutputStream(tmp).use { out ->
          val buf = ByteArray(64 * 1024)
          while (true) {
            val n = input.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
          }
          out.fd.sync()
        }
      }
      if (!tmp.renameTo(dest)) {
        dest.delete()
        if (!tmp.renameTo(dest)) throw java.io.IOException("rename failed")
      }
      finalizeRow(row.videoId, dest, dest.length())
    } catch (t: Throwable) {
      Log.w(TAG, "download failed for ${row.videoId}: ${t.message}")
      try {
        val failedCandidate = JSONObject()
          .put("videoId", row.videoId)
          .put("title", row.title)
          .put("creator", row.creator)
          .put("topic", row.topic)
          .put("durationMs", row.durationMs)
          .toString()
        prefs.edit()
          .putString("lastDownloadError", "${row.videoId}: ${t.message}")
          .putString("lastFailedCandidate", failedCandidate)
          .putLong("lastDownloadAt", System.currentTimeMillis())
          .apply()
      } catch (_: Throwable) {
      }
      try {
        tmp.delete()
      } catch (_: Throwable) {
      }
      failRow(row.videoId)
    } finally {
      try {
        conn?.disconnect()
      } catch (_: Throwable) {
      }
    }
  }

  private fun finalizeRow(videoId: String, file: File, size: Long) {
    try {
      database().update(
        "rolling_feed_pool",
        ContentValues().apply {
          put("status", STATUS_READY)
          put("local_file_path", file.absolutePath)
          put("file_size_bytes", size)
          putNull("watched_at_index")
        },
        "video_id=?",
        arrayOf(videoId)
      )
      try {
        val failed = prefs.getString("lastFailedCandidate", "") ?: ""
        if (failed.isNotEmpty() && JSONObject(failed).optString("videoId") == videoId) {
          prefs.edit().remove("lastFailedCandidate").remove("lastDownloadError").apply()
        }
      } catch (_: Throwable) {
      }
    } catch (t: Throwable) {
      Log.w(TAG, "finalizeRow failed", t)
    }
  }

  private fun failRow(videoId: String) {
    try {
      database().execSQL(
        "UPDATE rolling_feed_pool SET status=?, attempts=attempts+1 WHERE video_id=?",
        arrayOf(STATUS_QUEUED, videoId)
      )
    } catch (t: Throwable) {
      Log.w(TAG, "failRow failed", t)
    }
  }

  /** User-initiated one-tap SAVE — bypasses mode guardrails (explicit consent). */
  fun saveNow(json: String): String {
    return try {
      val o = JSONObject(json)
      val id = o.optString("videoId").trim()
      val url = o.optString("url").trim()
      if (id.isEmpty() || url.isEmpty()) return "ERROR: missing videoId/url"
      val exists = database().rawQuery(
        "SELECT status FROM rolling_feed_pool WHERE video_id=?",
        arrayOf(id)
      ).use { if (it.moveToFirst()) it.getString(0) else null }
      if (exists == STATUS_READY || exists == STATUS_WATCHED) return "ALREADY_READY"
      addCandidates(JSONArray().put(o).toString())
      val row = claimNextById(id) ?: return "ERROR: queue full"
      downloadRow(row)
      val status = database().rawQuery(
        "SELECT status FROM rolling_feed_pool WHERE video_id=?",
        arrayOf(id)
      ).use { if (it.moveToFirst()) it.getString(0) else "ERROR" }
      status
    } catch (t: Throwable) {
      Log.w(TAG, "saveNow failed", t)
      "ERROR: ${t.message}"
    }
  }

  private fun claimNextById(videoId: String): Row? {
    return try {
      val db = database()
      val url = db.rawQuery(
        "SELECT stream_url FROM rolling_feed_pool WHERE video_id=?",
        arrayOf(videoId)
      ).use { if (it.moveToFirst()) it.getString(0) else null } ?: return null
      db.update(
        "rolling_feed_pool",
        ContentValues().apply { put("status", STATUS_DOWNLOADING) },
        "video_id=? AND status!=?",
        arrayOf(videoId, STATUS_READY)
      )
      Row(videoId, url)
    } catch (t: Throwable) {
      Log.w(TAG, "claimNextById failed", t)
      null
    }
  }

  // endregion

  // region database

  private class PoolDb(context: Context) :
    SQLiteOpenHelper(context, "rolling_feed_pool.db", null, 1) {
    override fun onCreate(db: SQLiteDatabase) {
      db.execSQL(
        "CREATE TABLE rolling_feed_pool (" +
          "video_id TEXT PRIMARY KEY, " +
          "feed_index INTEGER NOT NULL, " +
          "title TEXT NOT NULL DEFAULT '', " +
          "creator TEXT NOT NULL DEFAULT '', " +
          "topic_tag TEXT NOT NULL DEFAULT 'For You', " +
          "duration_ms INTEGER NOT NULL DEFAULT 0, " +
          "stream_url TEXT NOT NULL, " +
          "local_file_path TEXT, " +
          "file_size_bytes INTEGER NOT NULL DEFAULT 0, " +
          "status TEXT NOT NULL DEFAULT 'QUEUED', " +
          "watched_at_index INTEGER, " +
          "is_pinned INTEGER NOT NULL DEFAULT 0, " +
          "attempts INTEGER NOT NULL DEFAULT 0, " +
          "created_at INTEGER NOT NULL DEFAULT 0)"
      )
      db.execSQL("CREATE INDEX idx_pool_status ON rolling_feed_pool(status)")
      db.execSQL("CREATE INDEX idx_pool_feed ON rolling_feed_pool(feed_index)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
      // Schema v1 — future migrations land here.
    }
  }

  // endregion
}

/**
 * Look-ahead prefetch worker: up to 3 concurrent downloads from the QUEUED
 * set under the user's data-mode network constraint. Re-schedules itself
 * (linear 30s backoff) while a deficit remains, stopping on storage pressure.
 */
class PoolRefillWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
  override suspend fun doWork(): Result {
    return try {
      coroutineScope<Unit> {
        val a = async<Int> { RollingPool.drainQueue() }
        val b = async<Int> { RollingPool.drainQueue() }
        val c = async<Int> { RollingPool.drainQueue() }
        a.await()
        b.await()
        c.await()
      }
      // The queue is drained: ask JS for fresh candidates when the pool is
      // still short — this is what keeps the engine topped up while the app
      // is open, independent of network-transition events.
      if (RollingPool.deficit() > 0) {
        try {
          RollingPool.onNeedsRefill?.invoke()
        } catch (_: Throwable) {
        }
      }
      // Requeue only while real downloads remain — never idle-loop on deficit
      // (fresh candidates arrive via addCandidates / onNeedsRefill).
      if (RollingPool.hasQueuedWork() && RollingPool.isOnline() && RollingPool.hasRoomForMoreShards()) {
        RollingPool.scheduleRefill()
      }
      Result.success()
    } catch (t: Throwable) {
      Log.w("RollingPool", "refill worker failed", t)
      Result.retry()
    }
  }
}
