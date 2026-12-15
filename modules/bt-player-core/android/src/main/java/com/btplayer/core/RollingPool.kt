package com.btplayer.core

import android.content.ContentValues
import android.content.Context
import android.content.SharedPreferences
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import androidx.sqlite.db.SupportSQLiteDatabase
import com.btplayer.core.offline.data.OfflineVaultDatabase
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Environment
import android.os.StatFs
import android.util.Log
import androidx.work.NetworkType
import androidx.work.WorkerParameters
import com.btplayer.core.offline.workers.DownloadScheduler
import com.btplayer.core.offline.workers.DownloadWorker
import com.btplayer.core.offline.engine.MediaDownloadException
import com.btplayer.core.offline.engine.DownloadManager
import com.btplayer.core.offline.engine.MediaDownloader
import java.io.File
import java.security.MessageDigest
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
 * - Room-managed queue plus a sequential WorkManager downloader, exact
 *   "10 videos ahead" auto-delete sweep, pin protection, 2.0 GB free-storage
 *   guardrail, and automatic refill on connectivity.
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
  private var roomDb: OfflineVaultDatabase? = null
  private var networkCallback: ConnectivityManager.NetworkCallback? = null

  // region lifecycle

  fun start(context: Context) {
    if (::appContext.isInitialized) return
    appContext = context.applicationContext
    prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    roomDb = OfflineVaultDatabase.get(appContext)
    // Touch Room's database now so schema validation/migrations happen before
    // WorkManager starts claiming queued rows.
    roomDb?.openHelper?.writableDatabase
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
      if (mode == "WIFI_ONLY_OFFLINE_ONLY") {
        DownloadScheduler.cancelPeriodic(appContext, "pool_periodic")
        return
      }
      val networkType = if (mode == "WIFI_ONLY") NetworkType.UNMETERED else NetworkType.CONNECTED
      DownloadScheduler.schedulePeriodic(appContext, "pool_periodic", networkType)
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
    // Room is process-scoped because WorkManager can outlive the JS module.
    // Keep its singleton open for any worker that is already running.
    roomDb = null
    onNeedsRefill = null
  }

  private fun room(): OfflineVaultDatabase =
    roomDb ?: if (::appContext.isInitialized) {
      OfflineVaultDatabase.get(appContext).also { roomDb = it }
    } else {
      throw IllegalStateException("Offline Vault database not started")
    }

  private fun dao() = room().downloadDao()

  private fun database(): RoomSqlDatabase = RoomSqlDatabase(room().openHelper.writableDatabase)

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
          if (id.isEmpty() || !MediaDownloader.isAuthorizedDirectMp4Url(url)) continue
          // Only the configured, authorized direct-MP4 resolver is accepted.
          // Never queue YouTube watch pages, googlevideo extraction URLs, or arbitrary web pages.
          val existing = db.rawQuery(
            "SELECT status, attempts FROM rolling_feed_pool WHERE video_id=?",
            arrayOf(id)
          ).use { c -> if (c.moveToFirst()) c.getString(0) to c.getInt(1) else null }
          if (existing != null) {
            if ((existing.first == STATUS_QUEUED && existing.second > 0) || existing.first == "FAILED") {
              val changed = db.update(
                "rolling_feed_pool",
                ContentValues().apply {
                  put("stream_url", url)
                  put("title", o.optString("title", "Untitled"))
                  put("creator", o.optString("creator", "Unknown"))
                  put("topic_tag", o.optString("topic", "For You"))
                  put("duration_ms", o.optLong("durationMs", 0L))
                  put("attempts", 0)
                  put("progress", 0)
                  put("error", null as String?)
                  put("status", STATUS_QUEUED)
                },
                "video_id=? AND ((status=? AND attempts>0) OR status='FAILED')",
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
          "DELETE FROM rolling_feed_pool WHERE status='$STATUS_QUEUED' AND attempts>=$MAX_ATTEMPTS AND is_pinned=0",
          emptyArray()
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
      dao().queuedCount(MAX_ATTEMPTS) > 0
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
      val stats = DownloadManager(dao()).statistics(MAX_ATTEMPTS)
      val ready = stats["READY"] ?: 0
      val queued = stats["QUEUED"] ?: 0
      val downloading = stats["DOWNLOADING"] ?: 0
      val watched = count("SELECT COUNT(*) FROM rolling_feed_pool WHERE status='$STATUS_WATCHED'")
      val pinned = count("SELECT COUNT(*) FROM rolling_feed_pool WHERE is_pinned=1 AND status!='$STATUS_PURGED'")
      val purged = count("SELECT COUNT(*) FROM rolling_feed_pool WHERE status='$STATUS_PURGED'")
      JSONObject()
        .put("ready", ready)
        .put("queued", queued)
        .put("downloading", downloading)
        .put("failed", stats["FAILED"] ?: 0)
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
      DownloadScheduler.start(appContext, WORK_NAME, networkType)
    } catch (t: Throwable) {
      Log.w(TAG, "scheduleRefill failed", t)
    }
  }

  fun deficit(): Int {
    val ready = try {
      dao().readyCount()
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

  // region download engine (sequential, 2 GB guardrail)

  /**
   * Processes queued rows one at a time until the queue drains or the storage
   * guardrail trips. Returns true when WorkManager should retry transient failure.
   */
  suspend fun drainQueue(): Boolean {
    while (true) {
      if (!isOnline() || !hasRoomForMoreShards() || !hasFreeSpace()) return false
      val row = claimNext() ?: return false
      when (downloadRow(row)) {
        DownloadOutcome.SUCCESS, DownloadOutcome.FAILED_PERMANENT -> Unit
        DownloadOutcome.RETRY -> return true
      }
    }
  }

  private data class Row(
    val videoId: String,
    val url: String,
    val title: String = "Untitled",
    val creator: String = "Unknown",
    val topic: String = "For You",
    val durationMs: Long = 0L,
    val attempts: Int = 0
  )

  private enum class DownloadOutcome { SUCCESS, FAILED_PERMANENT, RETRY }

  private fun claimNext(): Row? {
    return try {
      val db = database()
      db.beginTransaction()
      try {
        var row: Row? = null
        db.rawQuery(
          "SELECT video_id, stream_url, title, creator, topic_tag, duration_ms, attempts FROM rolling_feed_pool " +
            "WHERE status='$STATUS_QUEUED' AND attempts<$MAX_ATTEMPTS " +
            "ORDER BY feed_index ASC LIMIT 1",
          null
        ).use { c ->
          if (c.moveToFirst()) {
            row = Row(
              c.getString(0), c.getString(1), c.getString(2), c.getString(3),
              c.getString(4), c.getLong(5), c.getInt(6)
            )
          }
        }
        val claimed = row
        if (claimed != null) {
          val n = db.update(
            "rolling_feed_pool",
            ContentValues().apply { put("status", STATUS_DOWNLOADING) },
            "video_id=? AND status=? AND attempts<$MAX_ATTEMPTS",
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
      true
    }
  }

  private fun downloadRow(row: Row): DownloadOutcome {
    val dir: File
    val dest: File
    try {
      dir = pickShard()
      dest = File(dir, "${safeFileKey(row.videoId)}.mp4")
      if (dest.exists() && hasMp4Signature(dest)) {
        finalizeRow(row.videoId, dest, dest.length())
        return DownloadOutcome.SUCCESS
      }
      if (dest.exists()) dest.delete()
      MediaDownloader().download(row.url, dest) { progress ->
        dao().updateProgress(row.videoId, progress.coerceIn(0, 100))
      }
      finalizeRow(row.videoId, dest, dest.length())
      return DownloadOutcome.SUCCESS
    } catch (t: Throwable) {
      Log.w(TAG, "download failed for ${row.videoId}: ${t.message}")
      val message = t.message ?: "Download failed"
      val retryable = (t as? MediaDownloadException)?.retryable == true
      val nextAttempts = row.attempts + 1
      val nextStatus = if (retryable && nextAttempts < MAX_ATTEMPTS) STATUS_QUEUED else "FAILED"
      try {
        database().update(
          "rolling_feed_pool",
          ContentValues().apply {
            put("status", nextStatus)
            put("attempts", nextAttempts)
            put("progress", 0)
            put("error", message.take(500))
          },
          "video_id=?",
          arrayOf(row.videoId)
        )
        val failedCandidate = JSONObject()
          .put("videoId", row.videoId)
          .put("title", row.title)
          .put("creator", row.creator)
          .put("topic", row.topic)
          .put("durationMs", row.durationMs)
          .toString()
        prefs.edit()
          .putString("lastDownloadError", "${row.videoId}: $message")
          .putString("lastFailedCandidate", failedCandidate)
          .putLong("lastDownloadAt", System.currentTimeMillis())
          .apply()
      } catch (dbError: Throwable) {
        Log.w(TAG, "failed to record download failure", dbError)
      }
      return if (nextStatus == STATUS_QUEUED) DownloadOutcome.RETRY else DownloadOutcome.FAILED_PERMANENT
    }
  }

  private fun safeFileKey(mediaKey: String): String =
    MessageDigest.getInstance("SHA-256").digest(mediaKey.toByteArray(Charsets.UTF_8))
      .take(16).joinToString("") { "%02x".format(it) }

  private fun hasMp4Signature(file: File): Boolean = try {
    file.inputStream().use { input ->
      val header = ByteArray(12)
      var size = 0
      while (size < header.size) {
        val n = input.read(header, size, header.size - size)
        if (n < 0) break
        size += n
      }
      size >= 12 && header[4] == 'f'.code.toByte() && header[5] == 't'.code.toByte() &&
        header[6] == 'y'.code.toByte() && header[7] == 'p'.code.toByte()
    }
  } catch (_: Throwable) {
    false
  }

  private fun finalizeRow(videoId: String, file: File, size: Long) {
    try {
      database().update(
        "rolling_feed_pool",
        ContentValues().apply {
          put("status", STATUS_READY)
          put("local_file_path", file.absolutePath)
          put("file_size_bytes", size)
          put("progress", 100)
          putNull("error")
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

  /** User-initiated save accepts only a direct authorized MP4 and uses the same sequential queue. */
  fun saveNow(json: String): String {
    return try {
      val candidate = JSONObject(json)
      val mediaKey = candidate.optString("videoId").trim()
      val url = candidate.optString("url").trim()
      if (mediaKey.isEmpty() || !MediaDownloader.isAuthorizedDirectMp4Url(url)) {
        return "ERROR: use an authorized direct HTTPS .mp4 URL"
      }
      val previous = database().rawQuery(
        "SELECT status FROM rolling_feed_pool WHERE video_id=?",
        arrayOf(mediaKey)
      ).use { if (it.moveToFirst()) it.getString(0) else null }
      if (previous == STATUS_READY || previous == STATUS_WATCHED) return "ALREADY_READY"
      if (previous == STATUS_DOWNLOADING || previous == STATUS_QUEUED) return "ALREADY_QUEUED"
      val inserted = addCandidates(JSONArray().put(candidate).toString())
      if (inserted > 0 || hasQueuedWork()) {
        // The Worker remains the only downloader, preserving one-at-a-time
        // processing for both automatic and user-requested saves.
        val networkType = if (dataMode() == "WIFI_ONLY") NetworkType.UNMETERED else NetworkType.CONNECTED
        DownloadScheduler.start(appContext, WORK_NAME, networkType)
        "QUEUED"
      } else {
        "ERROR: candidate could not be queued"
      }
    } catch (t: Throwable) {
      Log.w(TAG, "saveNow failed", t)
      "ERROR: ${t.message}"
    }
  }

  // endregion

  // region database compatibility

  /**
   * Room owns creation, validation and migrations. This thin adapter keeps the
   * rolling-pool's existing atomic SQL operations on Room's SupportSQLiteDatabase.
   */
  private class RoomSqlDatabase(private val delegate: SupportSQLiteDatabase) {
    fun rawQuery(sql: String, args: Array<String>?): Cursor =
      if (args == null) delegate.query(sql) else delegate.query(sql, args)

    fun update(table: String, values: ContentValues, where: String, args: Array<String>): Int =
      delegate.update(table, SQLiteDatabase.CONFLICT_NONE, values, where, args)

    fun delete(table: String, where: String, args: Array<String>): Int =
      delegate.delete(table, where, args)

    fun insertWithOnConflict(table: String, nullColumnHack: String?, values: ContentValues, conflict: Int): Long =
      delegate.insert(table, conflict, values)

    fun execSQL(sql: String, args: Array<String>) = delegate.execSQL(sql, args)
    fun beginTransaction() = delegate.beginTransaction()
    fun setTransactionSuccessful() = delegate.setTransactionSuccessful()
    fun endTransaction() = delegate.endTransaction()
  }

  // endregion
}

/** Compatibility worker name retained for already-scheduled WorkManager jobs. */
class PoolRefillWorker(context: Context, params: WorkerParameters) : DownloadWorker(context, params)
