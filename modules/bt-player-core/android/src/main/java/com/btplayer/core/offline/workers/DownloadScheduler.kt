package com.btplayer.core.offline.workers

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import com.btplayer.core.PoolRefillWorker
import java.util.concurrent.TimeUnit

object DownloadScheduler {
  fun start(context: Context, uniqueName: String, networkType: NetworkType) {
    val request = OneTimeWorkRequestBuilder<PoolRefillWorker>()
      .setConstraints(Constraints.Builder().setRequiredNetworkType(networkType).build())
      .setBackoffCriteria(BackoffPolicy.LINEAR, 30, TimeUnit.SECONDS)
      .build()
    WorkManager.getInstance(context.applicationContext)
      .enqueueUniqueWork(uniqueName, ExistingWorkPolicy.KEEP, request)
  }

  fun cancelPeriodic(context: Context, uniqueName: String) {
    WorkManager.getInstance(context.applicationContext).cancelUniqueWork(uniqueName)
  }

  fun schedulePeriodic(context: Context, uniqueName: String, networkType: NetworkType) {
    val request = PeriodicWorkRequestBuilder<PoolRefillWorker>(6, TimeUnit.HOURS)
      .setConstraints(Constraints.Builder().setRequiredNetworkType(networkType).build())
      .build()
    WorkManager.getInstance(context.applicationContext)
      .enqueueUniquePeriodicWork(uniqueName, ExistingPeriodicWorkPolicy.UPDATE, request)
  }
}
