package com.btplayer.core.offline.workers

import android.content.Context
import android.util.Log
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.btplayer.core.RollingPool
import com.btplayer.core.offline.data.OfflineVaultDatabase
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Runs a single sequential queue drain; WorkManager owns retry/backoff. */
open class DownloadWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
  override suspend fun doWork(): Result {
    return try {
      RollingPool.start(applicationContext)
      OfflineVaultDatabase.get(applicationContext).downloadDao().recoverInterruptedDownloads()
      val retry = withContext(Dispatchers.IO) { RollingPool.drainQueue() }
      if (retry) return Result.retry()
      if (RollingPool.deficit() > 0) {
        try {
          RollingPool.onNeedsRefill?.invoke()
        } catch (_: Throwable) {
        }
      }
      Result.success()
    } catch (error: Throwable) {
      Log.e("BT_OFFLINE_VAULT", "Worker failed", error)
      Result.retry()
    }
  }
}
